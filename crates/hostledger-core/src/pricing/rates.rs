//! Exchange rates fetched from `HOSTLEDGER_RATES_URL` and stored in `exchange_rates`
//! (SPEC-pricing "Exchange rates"). Fixed point throughout: `per_usd_e10` is units of the currency
//! per 1 USD × 10¹⁰, parsed from the JSON number's decimal text, never through a float.

use std::collections::BTreeMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use sqlx::Row;
use url::Url;

use super::convert::{Rates, USD_E10};
use super::dates::parse_date;
use crate::db::Db;

/// Listed first by `/api/currencies` and the forms, in this order.
pub const COMMON: [&str; 7] = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY"];
/// A manual refresh is allowed once per this period.
pub const REFRESH_INTERVAL: Duration = Duration::from_secs(60);
const BODY_CAP: usize = 1 << 20;

/// Per-request timeout and the waits between the three tries.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub timeout: Duration,
    pub backoff: [Duration; 2],
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(10),
            backoff: [Duration::from_secs(1), Duration::from_secs(3)],
        }
    }
}

/// One per process (in `AppState`): holds the HTTP client, runs one fetch at a time and throttles
/// manual refreshes.
pub struct Fetcher {
    source: Option<Source>,
    running: tokio::sync::Mutex<()>,
    last_manual: Mutex<Option<Instant>>,
}

struct Source {
    url: Url,
    /// `Err`: the client could not be built (e.g. no CA certificates); every fetch records it.
    client: Result<reqwest::Client, String>,
    backoff: [Duration; 2],
}

/// What a fetch did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fetched {
    /// Number of currencies written (USD not counted).
    Stored(usize),
    /// The stored rates were kept; the message was recorded as `last_error`.
    Failed(String),
    /// Another fetch was running; nothing done.
    Busy,
    /// `HOSTLEDGER_RATES_URL` is empty.
    Disabled,
}

impl Fetcher {
    pub fn new(url: Option<Url>) -> Self {
        Self::with_timing(url, Timing::default())
    }

    pub fn with_timing(url: Option<Url>, timing: Timing) -> Self {
        Self {
            source: url.map(|url| Source {
                url,
                client: client(timing.timeout),
                backoff: timing.backoff,
            }),
            running: tokio::sync::Mutex::new(()),
            last_manual: Mutex::new(None),
        }
    }

    pub fn enabled(&self) -> bool {
        self.source.is_some()
    }

    /// Records a manual refresh at `now`, or returns how long until one is allowed.
    pub fn claim_manual(&self, now: Instant) -> Result<(), Duration> {
        let mut last = self
            .last_manual
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(since) = last.map(|t| now.saturating_duration_since(t))
            && since < REFRESH_INTERVAL
        {
            return Err(REFRESH_INTERVAL - since);
        }
        *last = Some(now);
        Ok(())
    }

    /// Downloads and stores the rates; on failure keeps them and records the error. `Err` only for
    /// database errors.
    pub async fn fetch(&self, db: &Db) -> Result<Fetched, sqlx::Error> {
        let Some(src) = &self.source else {
            return Ok(Fetched::Disabled);
        };
        let Ok(_running) = self.running.try_lock() else {
            return Ok(Fetched::Busy);
        };
        match download(src).await {
            Ok(parsed) => {
                store(db, &parsed, crate::auth::now()).await?;
                tracing::info!(
                    currencies = parsed.rates.len(),
                    source_date = %parsed.date,
                    "exchange rates updated"
                );
                Ok(Fetched::Stored(parsed.rates.len()))
            }
            Err(msg) => {
                tracing::warn!(error = %msg, "exchange-rate fetch failed, keeping the stored rates");
                sqlx::query(
                    "UPDATE exchange_rates_meta SET last_error_at = $1, last_error = $2 WHERE id = 1",
                )
                .bind(crate::auth::now())
                .bind(&msg)
                .execute(&db.pool)
                .await?;
                Ok(Fetched::Failed(msg))
            }
        }
    }
}

fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    // reqwest is built without a crypto provider (aws-lc does not cross-compile everywhere); ring
    // is installed process-wide. Err means one is installed already, which is just as good.
    // Deprecated for lacking post-quantum key exchange; acceptable for public rate data, and the
    // only provider that builds for every image platform.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .user_agent(format!("hostledger-core/{}", crate::VERSION))
        .timeout(timeout)
        .connect_timeout(timeout)
        // A redirect could downgrade to http or leave the configured host; the source is a fixed URL.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| {
            tracing::warn!(error = ?e.without_url(), "exchange rates: HTTPS client setup failed");
            "HTTPS client setup failed".to_owned()
        })
}

/// A failed try: the message to record and whether another try may help.
struct Failure {
    msg: String,
    retry: bool,
}

fn fail(msg: impl Into<String>, retry: bool) -> Failure {
    Failure {
        msg: msg.into(),
        retry,
    }
}

/// Up to three tries; parse errors and 4xx are not retried. Messages never hold the URL or body.
async fn download(src: &Source) -> Result<Parsed, String> {
    let client = src.client.as_ref().map_err(Clone::clone)?;
    let mut waits = src.backoff.iter();
    loop {
        match try_once(client, &src.url).await {
            Ok(parsed) => return Ok(parsed),
            Err(f) => match waits.next() {
                Some(wait) if f.retry => tokio::time::sleep(*wait).await,
                _ => return Err(f.msg),
            },
        }
    }
}

fn transport(e: &reqwest::Error) -> Failure {
    let msg = if e.is_timeout() {
        "request timed out"
    } else if e.is_connect() {
        "connection failed"
    } else {
        "request failed"
    };
    fail(msg, true)
}

async fn try_once(client: &reqwest::Client, url: &Url) -> Result<Parsed, Failure> {
    let mut res = client
        .get(url.clone())
        .send()
        .await
        .map_err(|e| transport(&e))?;
    let status = res.status();
    if !status.is_success() {
        let retry = status.is_server_error() || status.as_u16() == 429;
        return Err(fail(format!("HTTP {}", status.as_u16()), retry));
    }
    let too_large = || fail("response larger than 1 MiB", false);
    if res.content_length().is_some_and(|n| n > BODY_CAP as u64) {
        return Err(too_large());
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| transport(&e))? {
        if body.len() + chunk.len() > BODY_CAP {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    parse(&body).map_err(|msg| fail(msg, false))
}

/// A response that passed every check.
#[derive(Debug, PartialEq, Eq)]
pub struct Parsed {
    /// `YYYY-MM-DD`, as the source dated the rates.
    pub date: String,
    /// Code → `per_usd_e10`, USD excluded (it is always 10¹⁰).
    pub rates: BTreeMap<String, i64>,
}

fn is_code(s: &str) -> bool {
    s.len() == 3 && s.bytes().all(|b| b.is_ascii_uppercase())
}

/// Strict: a JSON object with `date` (`YYYY-MM-DD`) and a non-empty `rates` object of
/// 3-letter code → positive number; `base`, when present, must be `USD`. Any violation rejects
/// the whole response.
pub fn parse(body: &[u8]) -> Result<Parsed, String> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "invalid JSON")?;
    let obj = v.as_object().ok_or("response is not a JSON object")?;
    if obj.get("base").is_some_and(|b| b.as_str() != Some("USD")) {
        return Err("base currency is not USD".into());
    }
    let date = obj
        .get("date")
        .and_then(Value::as_str)
        .filter(|d| parse_date(d).is_some())
        .ok_or("missing or invalid date")?;
    let rates = obj
        .get("rates")
        .and_then(Value::as_object)
        .filter(|r| !r.is_empty())
        .ok_or("missing or empty rates")?;
    let mut out = BTreeMap::new();
    for (code, value) in rates {
        if !is_code(code) {
            return Err("invalid currency code".into());
        }
        let rate = value
            .as_number()
            .and_then(|n| parse_e10(&n.to_string()))
            .ok_or_else(|| format!("invalid rate for {code}"))?;
        if code != "USD" {
            out.insert(code.clone(), rate);
        }
    }
    Ok(Parsed {
        date: date.to_owned(),
        rates: out,
    })
}

/// A non-negative decimal (`154.37`, `1e-5`, `2E+3`) × 10¹⁰, rounded half up once. `None` for
/// anything else, for a result that rounds to 0, or one that does not fit `i64`.
pub fn parse_e10(s: &str) -> Option<i64> {
    let (mantissa, exp) = match s.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.parse::<i32>().ok()?),
        None => (s, 0),
    };
    let (int, frac) = match mantissa.split_once('.') {
        Some((_, "")) => return None,
        Some((i, f)) => (i, f),
        None => (mantissa, ""),
    };
    let all_digits = |p: &str| p.bytes().all(|b| b.is_ascii_digit());
    if int.is_empty() || !all_digits(int) || !all_digits(frac) {
        return None;
    }
    // value × 10¹⁰ = digits × 10^shift.
    let shift = exp
        .checked_add(10)?
        .checked_sub(i32::try_from(frac.len()).ok()?)?;
    let joined = format!("{int}{frac}");
    let digits = joined.trim_start_matches('0').as_bytes();
    let (kept, round_up) = match usize::try_from(-i64::from(shift)) {
        // Dropping `n` digits: the first dropped one decides the rounding.
        Ok(n) if n > digits.len() => (&digits[..0], false),
        Ok(n) => {
            let cut = digits.len() - n;
            (&digits[..cut], digits.get(cut).is_some_and(|d| *d >= b'5'))
        }
        Err(_) => (digits, false),
    };
    let mut v: i64 = 0;
    for d in kept {
        v = v.checked_mul(10)?.checked_add(i64::from(d - b'0'))?;
    }
    if round_up {
        v = v.checked_add(1)?;
    }
    for _ in 0..shift.max(0) {
        // Stops at the first overflow; v ≥ 1 here unless the value was 0.
        if v == 0 {
            break;
        }
        v = v.checked_mul(10)?;
    }
    (v > 0).then_some(v)
}

/// `per_usd_e10` as a decimal string with 10 places: 9213000000 → `0.9213000000`.
pub fn format_e10(v: i64) -> String {
    let sign = if v < 0 { "-" } else { "" };
    let a = v.unsigned_abs();
    let unit = USD_E10.unsigned_abs();
    format!("{sign}{}.{:010}", a / unit, a % unit)
}

/// [`COMMON`] first, then every other code, sorted.
pub fn currencies<'a>(stored: impl IntoIterator<Item = &'a String>) -> Vec<String> {
    let mut rest: Vec<&String> = stored
        .into_iter()
        .filter(|c| !COMMON.contains(&c.as_str()))
        .collect();
    rest.sort();
    rest.dedup();
    COMMON
        .iter()
        .map(|c| (*c).to_owned())
        .chain(rest.into_iter().cloned())
        .collect()
}

/// Every stored rate: the pricing library's input.
pub async fn load(db: &Db) -> Result<Rates, sqlx::Error> {
    let rows = sqlx::query("SELECT currency, per_usd_e10 FROM exchange_rates")
        .fetch_all(&db.pool)
        .await?;
    rows.iter()
        .map(|r| Ok((r.try_get("currency")?, r.try_get("per_usd_e10")?)))
        .collect()
}

/// The single `exchange_rates_meta` row.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct Meta {
    pub source_date: Option<String>,
    pub fetched_at: Option<i64>,
    pub last_error_at: Option<i64>,
    pub last_error: Option<String>,
}

pub async fn meta(db: &Db) -> Result<Meta, sqlx::Error> {
    let row = sqlx::query(
        "SELECT source_date, fetched_at, last_error_at, last_error \
         FROM exchange_rates_meta WHERE id = 1",
    )
    .fetch_optional(&db.pool)
    .await?;
    let Some(r) = row else {
        return Ok(Meta::default());
    };
    Ok(Meta {
        source_date: r.try_get("source_date")?,
        fetched_at: r.try_get("fetched_at")?,
        last_error_at: r.try_get("last_error_at")?,
        last_error: r.try_get("last_error")?,
    })
}

/// Every rate plus USD in one transaction; codes absent from `parsed` keep their rows.
async fn store(db: &Db, parsed: &Parsed, now: i64) -> Result<(), sqlx::Error> {
    let mut tx = db.pool.begin().await?;
    let all = parsed.rates.iter().map(|(c, r)| (c.as_str(), *r));
    for (code, rate) in all.chain([("USD", USD_E10)]) {
        sqlx::query(
            "INSERT INTO exchange_rates (currency, per_usd_e10, updated_at) VALUES ($1, $2, $3) \
             ON CONFLICT (currency) DO UPDATE \
             SET per_usd_e10 = excluded.per_usd_e10, updated_at = excluded.updated_at",
        )
        .bind(code)
        .bind(rate)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE exchange_rates_meta SET source_date = $1, fetched_at = $2, \
         last_error_at = NULL, last_error = NULL WHERE id = 1",
    )
    .bind(&parsed.date)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_decimals_exactly_to_e10() {
        let cases = [
            ("0.9213", 9_213_000_000),
            ("154.37", 1_543_700_000_000),
            ("1", USD_E10),
            ("18417", 184_170_000_000_000),
            ("154.0", 1_540_000_000_000),
            ("1e-5", 100_000),
            ("1E-5", 100_000),
            ("2.5e+3", 25_000_000_000_000),
            ("2e3", 20_000_000_000_000),
            ("0.00000000005", 1),
            ("0.00000000004999", 0),
            ("0.12345678904", 1_234_567_890),
            ("0.12345678905", 1_234_567_891),
            ("0.123456789049999999999", 1_234_567_890),
            ("0.99999999995", USD_E10),
            ("007.5", 75_000_000_000),
            ("123456789.123456789012", 1_234_567_891_234_567_890),
        ];
        for (s, want) in cases {
            let want = (want > 0).then_some(want);
            assert_eq!(parse_e10(s), want, "{s}");
        }
    }

    #[test]
    fn rejects_what_is_not_a_positive_decimal() {
        for bad in [
            "",
            "-1",
            "-0.5",
            "+1",
            "0",
            "0.0",
            "0e5",
            "abc",
            "1.",
            ".5",
            "1..2",
            "1e",
            "1e+",
            "1.2.3",
            "1 ",
            " 1",
            "NaN",
            "inf",
            "1e400",
            "9223372036854775807",
            "1e-99999999999",
        ] {
            assert_eq!(parse_e10(bad), None, "{bad:?}");
        }
        // The largest that fits: i64::MAX × 10⁻¹⁰.
        assert_eq!(parse_e10("922337203.6854775807"), Some(i64::MAX));
        assert_eq!(parse_e10("922337203.6854775808"), None);
    }

    #[test]
    fn json_numbers_keep_their_decimal_text() {
        // What `parse` sees: serde_json's text of the number, not a float product.
        for (json, want) in [
            ("0.9213", 9_213_000_000),
            ("154.37", 1_543_700_000_000),
            ("1e-5", 100_000),
            ("161.87", 1_618_700_000_000),
            ("18417", 184_170_000_000_000),
        ] {
            let n: serde_json::Number = serde_json::from_str(json).unwrap();
            assert_eq!(parse_e10(&n.to_string()), Some(want), "{json} → {n}");
        }
    }

    fn ok_body(rates: &str) -> String {
        format!(r#"{{"amount":1.0,"base":"USD","date":"2026-12-14","rates":{rates}}}"#)
    }

    #[test]
    fn parses_a_valid_response() {
        let p = parse(ok_body(r#"{"EUR":0.92989,"JPY":161.87,"USD":1}"#).as_bytes()).unwrap();
        assert_eq!(p.date, "2026-12-14");
        assert_eq!(
            p.rates,
            BTreeMap::from([
                ("EUR".to_owned(), 9_298_900_000),
                ("JPY".to_owned(), 1_618_700_000_000)
            ])
        );
        // `base` is optional.
        let p = parse(br#"{"date":"2026-12-14","rates":{"GBP":0.77681}}"#).unwrap();
        assert_eq!(p.rates.len(), 1);
    }

    #[test]
    fn rejects_the_whole_response_on_any_violation() {
        let cases: [(&str, &str); 14] = [
            ("not json", "invalid JSON"),
            ("[1,2]", "response is not a JSON object"),
            (r#"{"rates":{"EUR":0.9}}"#, "missing or invalid date"),
            (
                r#"{"date":"2026-02-30","rates":{"EUR":0.9}}"#,
                "missing or invalid date",
            ),
            (
                r#"{"date":20261214,"rates":{"EUR":0.9}}"#,
                "missing or invalid date",
            ),
            (r#"{"date":"2026-12-14"}"#, "missing or empty rates"),
            (
                r#"{"date":"2026-12-14","rates":{}}"#,
                "missing or empty rates",
            ),
            (
                r#"{"date":"2026-12-14","rates":[]}"#,
                "missing or empty rates",
            ),
            (
                r#"{"date":"2026-12-14","rates":{"EUR":0.9,"eur":0.9}}"#,
                "invalid currency code",
            ),
            (
                r#"{"date":"2026-12-14","rates":{"EURO":0.9}}"#,
                "invalid currency code",
            ),
            (
                r#"{"date":"2026-12-14","rates":{"EUR":-0.9}}"#,
                "invalid rate for EUR",
            ),
            (
                r#"{"date":"2026-12-14","rates":{"EUR":0}}"#,
                "invalid rate for EUR",
            ),
            (
                r#"{"date":"2026-12-14","rates":{"EUR":"0.9"}}"#,
                "invalid rate for EUR",
            ),
            (
                r#"{"base":"EUR","date":"2026-12-14","rates":{"USD":1.08}}"#,
                "base currency is not USD",
            ),
        ];
        for (body, want) in cases {
            assert_eq!(parse(body.as_bytes()), Err(want.to_owned()), "{body}");
        }
    }

    #[test]
    fn formats_ten_decimals() {
        assert_eq!(format_e10(9_213_000_000), "0.9213000000");
        assert_eq!(format_e10(1_543_700_000_000), "154.3700000000");
        assert_eq!(format_e10(USD_E10), "1.0000000000");
        assert_eq!(format_e10(1), "0.0000000001");
    }

    #[test]
    fn lists_common_currencies_first_then_the_rest_sorted() {
        let stored: Vec<String> = ["ZAR", "EUR", "CHF", "USD", "BRL", "CHF"]
            .map(str::to_owned)
            .into();
        assert_eq!(
            currencies(&stored),
            [
                "USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY", "BRL", "CHF", "ZAR"
            ]
        );
        assert_eq!(currencies(&Vec::new()), COMMON);
    }

    #[test]
    fn manual_refresh_once_a_minute() {
        let f = Fetcher::new(None);
        let t0 = Instant::now();
        assert_eq!(f.claim_manual(t0), Ok(()));
        assert_eq!(
            f.claim_manual(t0 + Duration::from_secs(15)),
            Err(Duration::from_secs(45))
        );
        assert_eq!(f.claim_manual(t0 + REFRESH_INTERVAL), Ok(()));
    }
}
