//! IP whois lookups (SPEC-extras lead defaults 5, 6, 9–11): which addresses may be sent, the
//! request URL, strict parsing of the answer, and [`Lookup`], which owns the client, the
//! one-per-second throttle, single flight and the cooldown after the source's `429`.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use reqwest::StatusCode;
use reqwest::header::{HeaderMap, RETRY_AFTER};
use serde_json::{Map, Value};
use url::Url;

use super::repo::{self, Data, Stored};
use crate::db::Db;
use crate::outbound::{self, Failure, fail};

/// The only query sent besides the address in the path.
pub const FIELDS: &str = "success,message,country,country_code,region,city,connection.asn,\
     connection.org,connection.isp";
/// At most one lookup starts per this period, process-wide.
pub const INTERVAL: Duration = Duration::from_secs(1);
/// Cooldown after the source's `429` without a usable `Retry-After`.
pub const COOLDOWN_DEFAULT: Duration = Duration::from_secs(3600);
pub const COOLDOWN_CAP: Duration = Duration::from_secs(24 * 3600);
const BODY_CAP: usize = 64 * 1024;
const TEXT_CAP: usize = 200;

/// Never sent (lead default 6). IPv4-mapped IPv6 (`::ffff:0:0/96`) is judged by its IPv4.
const V4_RESERVED: [(Ipv4Addr, u32); 14] = [
    (Ipv4Addr::new(0, 0, 0, 0), 8),
    (Ipv4Addr::new(10, 0, 0, 0), 8),
    (Ipv4Addr::new(100, 64, 0, 0), 10),
    (Ipv4Addr::new(127, 0, 0, 0), 8),
    (Ipv4Addr::new(169, 254, 0, 0), 16),
    (Ipv4Addr::new(172, 16, 0, 0), 12),
    (Ipv4Addr::new(192, 0, 0, 0), 24),
    (Ipv4Addr::new(192, 0, 2, 0), 24),
    (Ipv4Addr::new(192, 168, 0, 0), 16),
    (Ipv4Addr::new(198, 18, 0, 0), 15),
    (Ipv4Addr::new(198, 51, 100, 0), 24),
    (Ipv4Addr::new(203, 0, 113, 0), 24),
    (Ipv4Addr::new(224, 0, 0, 0), 4),
    (Ipv4Addr::new(240, 0, 0, 0), 4),
];
const V6_RESERVED: [(Ipv6Addr, u32); 8] = [
    (Ipv6Addr::UNSPECIFIED, 128),
    (Ipv6Addr::LOCALHOST, 128),
    (Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96),
    (Ipv6Addr::new(0x100, 0, 0, 0, 0, 0, 0, 0), 64),
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7),
    (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10),
    (Ipv6Addr::new(0xff00, 0, 0, 0, 0, 0, 0, 0), 8),
];

/// Whether `ip` may be sent to the source: outside every reserved range.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !V4_RESERVED
            .iter()
            .any(|(net, len)| within(u32::from(v4).into(), u32::from(*net).into(), *len, 32)),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_public(IpAddr::V4(v4)),
            None => !V6_RESERVED
                .iter()
                .any(|(net, len)| within(v6.into(), (*net).into(), *len, 128)),
        },
    }
}

/// Whether the top `len` of `bits` bits of `ip` and `net` agree.
fn within(ip: u128, net: u128, len: u32, bits: u32) -> bool {
    let shift = bits.saturating_sub(len);
    ip.checked_shr(shift).unwrap_or(0) == net.checked_shr(shift).unwrap_or(0)
}

/// `<base>/<address>?fields=…`; a query already on the base (an API key) is kept.
pub fn request_url(base: &Url, ip: IpAddr) -> Url {
    let mut url = base.clone();
    // Err only for a cannot-be-a-base URL; config admits http(s) URLs only.
    if let Ok(mut path) = url.path_segments_mut() {
        path.pop_if_empty().push(&ip.to_string());
    }
    let query = match base.query() {
        Some(q) if !q.is_empty() => format!("{q}&fields={FIELDS}"),
        _ => format!("fields={FIELDS}"),
    };
    url.set_query(Some(&query));
    url
}

/// Strict reading of the source's answer (lead default 11). `Err` is a fixed message.
pub fn parse(body: &[u8]) -> Result<Data, &'static str> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "invalid response")?;
    let obj = v.as_object().ok_or("invalid response")?;
    match obj.get("success").and_then(Value::as_bool) {
        None => return Err("invalid response"),
        Some(false) if obj.get("message").and_then(Value::as_str) == Some("Reserved range") => {
            return Err("reserved range");
        }
        Some(false) => return Err("lookup failed"),
        Some(true) => {}
    }
    let conn = obj.get("connection").and_then(Value::as_object);
    let text = |o: Option<&Map<String, Value>>, k: &str| {
        o.and_then(|o| o.get(k))
            .and_then(Value::as_str)
            .and_then(clean)
    };
    Ok(Data {
        country: text(Some(obj), "country"),
        country_code: text(Some(obj), "country_code")
            .filter(|c| c.len() == 2 && c.bytes().all(|b| b.is_ascii_alphabetic()))
            .map(|c| c.to_ascii_uppercase()),
        region: text(Some(obj), "region"),
        city: text(Some(obj), "city"),
        asn: conn
            .and_then(|c| c.get("asn"))
            .and_then(Value::as_u64)
            .filter(|n| (1..1 << 32).contains(n))
            .and_then(|n| i64::try_from(n).ok()),
        org: text(conn, "org"),
        isp: text(conn, "isp"),
    })
}

/// Control characters dropped, trimmed, at most [`TEXT_CAP`] characters; empty → `None`.
fn clean(s: &str) -> Option<String> {
    let kept: String = s.chars().filter(|c| !c.is_control()).collect();
    let capped: String = kept.trim().chars().take(TEXT_CAP).collect();
    let out = capped.trim_end();
    (!out.is_empty()).then(|| out.to_owned())
}

/// The source's `Retry-After` in seconds, capped at [`COOLDOWN_CAP`]; [`COOLDOWN_DEFAULT`] when
/// missing or not a number of seconds.
fn cooldown(headers: &HeaderMap) -> Duration {
    let secs = headers
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
    match secs {
        // All digits: only overflow fails, and that is past the cap anyway.
        Some(s) => s
            .parse::<u64>()
            .map_or(COOLDOWN_CAP, |n| Duration::from_secs(n).min(COOLDOWN_CAP)),
        None => COOLDOWN_DEFAULT,
    }
}

/// Per-try timeout (connect and total) and the waits between the three tries.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub timeout: Duration,
    pub waits: [Duration; 2],
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(5),
            waits: [Duration::from_secs(1), Duration::from_secs(2)],
        }
    }
}

/// The time source for the throttle and the cooldown; tests pass a manual one.
pub type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// What a lookup did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The row after a success, or after a failure was recorded (old data kept).
    Done(Box<Stored>),
    /// Nothing sent: throttled, busy, or the source's cooldown; retry after this long.
    Throttled(Duration),
    /// Nothing sent: a private or reserved address.
    NotPublic,
    /// Nothing sent: `HOSTLEDGER_WHOIS_URL` is empty.
    Disabled,
}

/// One per process (in `AppState`).
pub struct Lookup {
    source: Option<Source>,
    clock: Clock,
    running: tokio::sync::Mutex<()>,
    gate: Mutex<Gate>,
}

struct Source {
    url: Url,
    /// `Err`: the client could not be built; every lookup records it.
    client: Result<reqwest::Client, String>,
    waits: [Duration; 2],
}

#[derive(Default)]
struct Gate {
    last_start: Option<Instant>,
    cooldown_until: Option<Instant>,
}

impl Lookup {
    pub fn new(url: Option<Url>) -> Self {
        Self::with(url, Timing::default(), Arc::new(Instant::now))
    }

    pub fn with(url: Option<Url>, timing: Timing, clock: Clock) -> Self {
        Self {
            source: url.map(|url| Source {
                url,
                client: outbound::client(timing.timeout),
                waits: timing.waits,
            }),
            clock,
            running: tokio::sync::Mutex::new(()),
            gate: Mutex::new(Gate::default()),
        }
    }

    pub fn enabled(&self) -> bool {
        self.source.is_some()
    }

    /// Looks `ip` up and stores the result or the failure. `Err` only for database errors.
    pub async fn lookup(&self, db: &Db, ip: IpAddr) -> Result<Outcome, sqlx::Error> {
        if !is_public(ip) {
            return Ok(Outcome::NotPublic);
        }
        let Some(src) = &self.source else {
            return Ok(Outcome::Disabled);
        };
        // Never queued: a second click while one runs is told to come back.
        let Ok(_running) = self.running.try_lock() else {
            return Ok(Outcome::Throttled(INTERVAL));
        };
        if let Err(wait) = self.claim() {
            return Ok(Outcome::Throttled(wait));
        }
        let address = ip.to_string();
        let (result, source_cooldown) = download(src, ip).await;
        if let Some(d) = source_cooldown {
            self.gate().cooldown_until = Some((self.clock)() + d);
        }
        let row = match result {
            Ok(data) => repo::store_success(db, &address, &data, crate::auth::now()).await?,
            Err(msg) => {
                tracing::warn!(error = %msg, "whois lookup failed, keeping the stored data");
                repo::store_failure(db, &address, &msg, crate::auth::now()).await?
            }
        };
        Ok(Outcome::Done(Box::new(row)))
    }

    fn gate(&self) -> std::sync::MutexGuard<'_, Gate> {
        self.gate.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts a lookup now, or returns how long until the cooldown or the throttle allows one.
    fn claim(&self) -> Result<(), Duration> {
        let now = (self.clock)();
        let mut gate = self.gate();
        if let Some(until) = gate.cooldown_until.filter(|u| *u > now) {
            return Err(until - now);
        }
        if let Some(since) = gate.last_start.map(|t| now.saturating_duration_since(t))
            && since < INTERVAL
        {
            return Err(INTERVAL - since);
        }
        gate.last_start = Some(now);
        Ok(())
    }
}

/// Up to three tries; only transport errors and 5xx are retried. Also returns the cooldown the
/// source asked for with a `429`. Messages never hold the URL, the body or the address.
async fn download(src: &Source, ip: IpAddr) -> (Result<Data, String>, Option<Duration>) {
    let client = match &src.client {
        Ok(c) => c,
        Err(msg) => return (Err(msg.clone()), None),
    };
    let url = request_url(&src.url, ip);
    let asked = Mutex::new(None);
    let result = outbound::with_retries(&src.waits, || try_once(client, &url, &asked)).await;
    let asked = asked.into_inner().unwrap_or_else(PoisonError::into_inner);
    (result, asked)
}

async fn try_once(
    client: &reqwest::Client,
    url: &Url,
    asked: &Mutex<Option<Duration>>,
) -> Result<Data, Failure> {
    let res = client
        .get(url.clone())
        .send()
        .await
        .map_err(|e| outbound::transport(&e))?;
    let status = res.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        *asked.lock().unwrap_or_else(PoisonError::into_inner) = Some(cooldown(res.headers()));
    }
    if !status.is_success() {
        return Err(fail(
            format!("HTTP {}", status.as_u16()),
            status.is_server_error(),
        ));
    }
    let body = outbound::read_capped(res, BODY_CAP, "response too large").await?;
    parse(&body).map_err(|msg| fail(msg, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    /// Per range: its first and last address, and the addresses just outside it when those
    /// fall in no other range.
    const EDGES: [(&str, &str, Option<&str>, Option<&str>); 22] = [
        ("0.0.0.0", "0.255.255.255", None, Some("1.0.0.0")),
        (
            "10.0.0.0",
            "10.255.255.255",
            Some("9.255.255.255"),
            Some("11.0.0.0"),
        ),
        (
            "100.64.0.0",
            "100.127.255.255",
            Some("100.63.255.255"),
            Some("100.128.0.0"),
        ),
        (
            "127.0.0.0",
            "127.255.255.255",
            Some("126.255.255.255"),
            Some("128.0.0.0"),
        ),
        (
            "169.254.0.0",
            "169.254.255.255",
            Some("169.253.255.255"),
            Some("169.255.0.0"),
        ),
        (
            "172.16.0.0",
            "172.31.255.255",
            Some("172.15.255.255"),
            Some("172.32.0.0"),
        ),
        (
            "192.0.0.0",
            "192.0.0.255",
            Some("191.255.255.255"),
            Some("192.0.1.0"),
        ),
        (
            "192.0.2.0",
            "192.0.2.255",
            Some("192.0.1.255"),
            Some("192.0.3.0"),
        ),
        (
            "192.168.0.0",
            "192.168.255.255",
            Some("192.167.255.255"),
            Some("192.169.0.0"),
        ),
        (
            "198.18.0.0",
            "198.19.255.255",
            Some("198.17.255.255"),
            Some("198.20.0.0"),
        ),
        (
            "198.51.100.0",
            "198.51.100.255",
            Some("198.51.99.255"),
            Some("198.51.101.0"),
        ),
        (
            "203.0.113.0",
            "203.0.113.255",
            Some("203.0.112.255"),
            Some("203.0.114.0"),
        ),
        // Above 224/4 is 240/4; above 240/4 nothing.
        (
            "224.0.0.0",
            "239.255.255.255",
            Some("223.255.255.255"),
            None,
        ),
        ("240.0.0.0", "255.255.255.255", None, None),
        // :: and ::1 are next to each other.
        ("::", "::", None, None),
        ("::1", "::1", None, Some("::2")),
        (
            "64:ff9b::",
            "64:ff9b::ffff:ffff",
            Some("64:ff9a:ffff:ffff:ffff:ffff:ffff:ffff"),
            Some("64:ff9b::1:0:0"),
        ),
        (
            "100::",
            "100::ffff:ffff:ffff:ffff",
            Some("ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
            Some("100:0:0:1::"),
        ),
        (
            "2001:db8::",
            "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff",
            Some("2001:db7:ffff:ffff:ffff:ffff:ffff:ffff"),
            Some("2001:db9::"),
        ),
        (
            "fc00::",
            "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
            Some("fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
            Some("fe00::"),
        ),
        (
            "fe80::",
            "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
            Some("fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
            Some("fec0::"),
        ),
        (
            "ff00::",
            "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
            Some("feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
            None,
        ),
    ];

    #[test]
    fn every_reserved_range_is_refused_at_its_edges() {
        for (first, last, below, above) in EDGES {
            assert!(!is_public(ip(first)), "{first} is reserved");
            assert!(!is_public(ip(last)), "{last} is reserved");
            for out in [below, above].into_iter().flatten() {
                assert!(is_public(ip(out)), "{out} is public");
            }
        }
        assert_eq!(EDGES.len(), V4_RESERVED.len() + V6_RESERVED.len());
    }

    #[test]
    fn mapped_ipv6_is_judged_by_its_ipv4() {
        for private in [
            "::ffff:0.0.0.0",
            "::ffff:10.0.0.1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.1.1",
            "::ffff:255.255.255.255",
        ] {
            assert!(!is_public(ip(private)), "{private}");
        }
        for public in ["::ffff:1.1.1.1", "::ffff:8.8.8.8"] {
            assert!(is_public(ip(public)), "{public}");
        }
        for public in ["1.1.1.1", "8.8.8.8", "2606:4700::1111", "2a00:1450::1"] {
            assert!(is_public(ip(public)), "{public}");
        }
    }

    #[test]
    fn the_url_carries_the_address_in_the_path_and_the_fields() {
        let q = format!("?fields={FIELDS}");
        for (base, addr, want) in [
            ("https://ipwho.is", "1.1.1.1", "https://ipwho.is/1.1.1.1"),
            (
                "https://ipwho.is/",
                "2606:4700::1111",
                "https://ipwho.is/2606:4700::1111",
            ),
            (
                "http://127.0.0.1:9/whois/",
                "::ffff:1.1.1.1",
                "http://127.0.0.1:9/whois/::ffff:1.1.1.1",
            ),
            (
                "http://127.0.0.1:9/whois",
                "8.8.8.8",
                "http://127.0.0.1:9/whois/8.8.8.8",
            ),
        ] {
            let url = request_url(&Url::parse(base).unwrap(), ip(addr));
            assert_eq!(url.as_str(), format!("{want}{q}"), "{base}");
        }
        let keyed = request_url(
            &Url::parse("https://ipwho.is/?key=k").unwrap(),
            ip("1.1.1.1"),
        );
        assert_eq!(
            keyed.as_str(),
            format!("https://ipwho.is/1.1.1.1?key=k&fields={FIELDS}")
        );
        assert_eq!(
            FIELDS,
            "success,message,country,country_code,region,city,connection.asn,connection.org,\
             connection.isp"
        );
    }

    fn s(v: &str) -> Option<String> {
        Some(v.to_owned())
    }

    #[test]
    fn parses_a_success() {
        let body = br#"{"ip":"1.1.1.1","success":true,"type":"IPv4","country":"Japan",
            "country_code":"jp","region":"Tokyo","city":"Tokyo","latitude":35.6,
            "connection":{"asn":2516,"org":"KDDI","isp":"KDDI Corporation","domain":"kddi.com"}}"#;
        assert_eq!(
            parse(body),
            Ok(Data {
                country: s("Japan"),
                country_code: s("JP"),
                region: s("Tokyo"),
                city: s("Tokyo"),
                asn: Some(2516),
                org: s("KDDI"),
                isp: s("KDDI Corporation"),
            })
        );
        // Everything but `success` is optional; wrong types are dropped.
        assert_eq!(parse(br#"{"success":true}"#), Ok(Data::default()));
        assert_eq!(
            parse(br#"{"success":true,"country":7,"connection":"x","city":null}"#),
            Ok(Data::default())
        );
    }

    #[test]
    fn refuses_what_is_not_a_success() {
        for (body, want) in [
            (
                &br#"{"success":false,"message":"Reserved range"}"#[..],
                "reserved range",
            ),
            (
                br#"{"success":false,"message":"Invalid IP address"}"#,
                "lookup failed",
            ),
            (br#"{"success":false}"#, "lookup failed"),
            (b"not json", "invalid response"),
            (b"", "invalid response"),
            (b"[1,2]", "invalid response"),
            (b"\"success\"", "invalid response"),
            (br#"{"country":"Japan"}"#, "invalid response"),
            (br#"{"success":"true"}"#, "invalid response"),
            (br#"{"success":1}"#, "invalid response"),
        ] {
            assert_eq!(parse(body), Err(want), "{}", String::from_utf8_lossy(body));
        }
    }

    #[test]
    fn strings_are_cleaned_and_capped() {
        let long = "é".repeat(250);
        let body = serde_json::json!({
            "success": true,
            "country": "  Ja\u{0}pan\n ",
            "region": " \t ",
            "city": "\u{7}",
            "connection": {"org": long, "isp": format!("{} tail", " ".repeat(5))},
        });
        let d = parse(body.to_string().as_bytes()).unwrap();
        assert_eq!(d.country, s("Japan"));
        assert_eq!((d.region, d.city), (None, None), "empty after cleaning");
        assert_eq!(d.org, Some("é".repeat(200)));
        assert_eq!(d.isp, s("tail"));
    }

    #[test]
    fn country_code_must_be_two_letters() {
        for (cc, want) in [
            ("JP", s("JP")),
            ("jp", s("JP")),
            (" de ", s("DE")),
            ("J", None),
            ("JPN", None),
            ("J1", None),
            ("", None),
            ("ÉÉ", None),
        ] {
            let body = serde_json::json!({"success": true, "country_code": cc});
            assert_eq!(
                parse(body.to_string().as_bytes()).unwrap().country_code,
                want,
                "{cc:?}"
            );
        }
    }

    #[test]
    fn asn_must_be_a_positive_32_bit_integer() {
        for (asn, want) in [
            ("2516", Some(2516)),
            ("1", Some(1)),
            ("4294967295", Some(4_294_967_295)),
            ("4294967296", None),
            ("0", None),
            ("-5", None),
            ("2516.0", None),
            ("2516.5", None),
            ("\"2516\"", None),
            ("null", None),
            ("1e3", None),
        ] {
            let body = format!(r#"{{"success":true,"connection":{{"asn":{asn}}}}}"#);
            assert_eq!(parse(body.as_bytes()).unwrap().asn, want, "{asn}");
        }
    }

    #[test]
    fn retry_after_is_capped_and_defaults_to_an_hour() {
        let at = |v: Option<&str>| {
            let mut h = HeaderMap::new();
            if let Some(v) = v {
                h.insert(RETRY_AFTER, v.parse().unwrap());
            }
            cooldown(&h)
        };
        assert_eq!(at(Some("120")), Duration::from_secs(120));
        assert_eq!(at(Some(" 30 ")), Duration::from_secs(30));
        assert_eq!(at(Some("0")), Duration::ZERO);
        assert_eq!(at(Some("86401")), COOLDOWN_CAP);
        assert_eq!(at(Some("18446744073709551616")), COOLDOWN_CAP);
        assert_eq!(at(None), COOLDOWN_DEFAULT);
        assert_eq!(at(Some("-1")), COOLDOWN_DEFAULT);
        assert_eq!(at(Some("Wed, 21 Oct 2026 07:28:00 GMT")), COOLDOWN_DEFAULT);
    }
}
