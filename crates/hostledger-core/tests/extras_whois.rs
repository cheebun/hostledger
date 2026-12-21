//! extras Task 4: the whois `Lookup` against a local mock source that counts requests — stored
//! success, retries, failures that keep the old data, the source's `429` cooldown, the
//! one-per-second throttle, single flight, and addresses that must never be sent. Time is a
//! manual clock: no test waits on the wall clock for a throttle or a cooldown. No test reaches
//! the internet.

use std::collections::VecDeque;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use hostledger_core::db::Db;
use hostledger_core::extras::repo::{self as whois_repo, Data, Stored};
use hostledger_core::extras::whois::{Clock, Lookup, Outcome, Timing};
use tokio::sync::Notify;
use url::Url;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

/// Every message a lookup may record (SPEC-extras "HTTP API").
const FIXED: [&str; 8] = [
    "request timed out",
    "connection failed",
    "request failed",
    "response too large",
    "invalid response",
    "reserved range",
    "lookup failed",
    "HTTP ",
];

const SECOND: Duration = Duration::from_secs(1);

const OK_BODY: &str = r#"{"success":true,"country":"Japan","country_code":"jp","region":"Tokyo",
    "city":"Tokyo","connection":{"asn":2516,"org":"KDDI","isp":"KDDI Corporation"}}"#;

fn tokyo() -> Data {
    let s = |v: &str| Some(v.to_owned());
    Data {
        country: s("Japan"),
        country_code: s("JP"),
        region: s("Tokyo"),
        city: s("Tokyo"),
        asn: Some(2516),
        org: s("KDDI"),
        isp: s("KDDI Corporation"),
    }
}

fn ip(s: &str) -> IpAddr {
    s.parse().unwrap()
}

// --- mock source ----------------------------------------------------------------------------

enum Reply {
    Json(u16, String),
    /// `429` with this `Retry-After`, if any.
    TooMany(Option<&'static str>),
    /// Never answers within the test timeout.
    Hang,
    /// Answers `OK_BODY` once notified.
    Wait(Arc<Notify>),
    /// `302` to this location.
    Redirect(String),
}

#[derive(Clone)]
struct Mock {
    replies: Arc<Mutex<VecDeque<Reply>>>,
    hits: Arc<AtomicUsize>,
    /// Path and query of every request, in order.
    seen: Arc<Mutex<Vec<String>>>,
    user_agent: Arc<Mutex<Option<String>>>,
    url: Url,
}

impl Mock {
    async fn start() -> R<Mock> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let mock = Mock {
            replies: Arc::default(),
            hits: Arc::default(),
            seen: Arc::default(),
            user_agent: Arc::default(),
            url: Url::parse(&format!("http://{}", listener.local_addr()?))?,
        };
        let app = Router::new().fallback(serve_mock).with_state(mock.clone());
        tokio::spawn(axum::serve(listener, app).into_future());
        Ok(mock)
    }

    /// The next requests get these replies, in order; past them, `500`.
    fn script(&self, replies: Vec<Reply>) {
        *self.replies.lock().unwrap() = replies.into();
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    fn seen(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
}

async fn serve_mock(State(m): State<Mock>, uri: Uri, headers: HeaderMap) -> Response {
    m.hits.fetch_add(1, Ordering::SeqCst);
    m.seen.lock().unwrap().push(uri.to_string());
    *m.user_agent.lock().unwrap() = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let reply = m.replies.lock().unwrap().pop_front();
    let json = |code: u16, body: String| {
        (
            StatusCode::from_u16(code).unwrap(),
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response()
    };
    match reply {
        Some(Reply::Json(code, body)) => json(code, body),
        Some(Reply::TooMany(after)) => {
            let mut res = json(429, r#"{"success":false}"#.to_owned());
            if let Some(a) = after {
                res.headers_mut()
                    .insert(header::RETRY_AFTER, a.parse().unwrap());
            }
            res
        }
        Some(Reply::Hang) => {
            tokio::time::sleep(Duration::from_secs(30)).await;
            json(200, OK_BODY.to_owned())
        }
        Some(Reply::Wait(n)) => {
            n.notified().await;
            json(200, OK_BODY.to_owned())
        }
        Some(Reply::Redirect(to)) => {
            (StatusCode::FOUND, [(header::LOCATION, to)], String::new()).into_response()
        }
        None => json(500, String::new()),
    }
}

// --- clock, database, lookup ----------------------------------------------------------------

#[derive(Clone)]
struct ManualClock(Arc<Mutex<Instant>>);

impl ManualClock {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(Instant::now())))
    }

    fn clock(&self) -> Clock {
        let t = self.0.clone();
        Arc::new(move || *t.lock().unwrap())
    }

    fn advance(&self, d: Duration) {
        *self.0.lock().unwrap() += d;
    }
}

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Env {
    _tmp: TempDir,
    db: Db,
    mock: Mock,
    clock: ManualClock,
    lookup: Arc<Lookup>,
}

/// Short timeout and no retry waits, so failing tests stay fast.
fn timing() -> Timing {
    Timing {
        timeout: Duration::from_millis(300),
        waits: [Duration::ZERO, Duration::ZERO],
    }
}

async fn env(tag: &str) -> R<Env> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "hostledger-extras-whois-{tag}-{}-{nanos}",
        std::process::id()
    )));
    std::fs::create_dir_all(&tmp.0)?;
    let db = Db::connect(
        &format!("sqlite://{}", tmp.0.join("t.db").display()),
        Duration::from_secs(2),
    )
    .await?;
    db.migrate().await?;
    let mock = Mock::start().await?;
    let clock = ManualClock::new();
    let lookup = Arc::new(Lookup::with(
        Some(mock.url.clone()),
        timing(),
        clock.clock(),
    ));
    Ok(Env {
        _tmp: tmp,
        db,
        mock,
        clock,
        lookup,
    })
}

impl Env {
    async fn lookup(&self, addr: &str) -> R<Outcome> {
        Ok(self.lookup.lookup(&self.db, ip(addr)).await?)
    }

    /// A lookup that must end with a stored row; the throttle window is passed first.
    async fn done(&self, addr: &str) -> R<Stored> {
        self.clock.advance(SECOND);
        match self.lookup(addr).await? {
            Outcome::Done(s) => Ok(*s),
            other => Err(format!("expected a finished lookup, got {other:?}").into()),
        }
    }
}

fn assert_fixed(s: &Stored) {
    let msg = s.last_error.as_deref().unwrap_or_default();
    assert!(
        FIXED.iter().any(|f| msg.starts_with(f)),
        "{msg:?} is not a fixed message"
    );
    for leak in ["127.0.0.1", "http", &s.address, "success", "KDDI"] {
        assert!(!msg.contains(leak), "{msg:?} leaks {leak:?}");
    }
}

// --- tests ----------------------------------------------------------------------------------

#[tokio::test]
async fn success_is_stored_and_only_the_address_is_sent() -> TestResult {
    let e = env("ok").await?;
    e.mock.script(vec![
        Reply::Json(200, OK_BODY.to_owned()),
        Reply::Json(200, OK_BODY.to_owned()),
    ]);
    let s = e.done("1.1.1.1").await?;
    assert_eq!(
        (s.address.as_str(), &s.data, s.last_error.as_deref()),
        ("1.1.1.1", &tokyo(), None)
    );
    assert!(s.fetched_at.is_some_and(|t| t > 0));
    let stored = whois_repo::load(&e.db, &["1.1.1.1".to_owned()]).await?;
    assert_eq!(stored.get("1.1.1.1"), Some(&s));

    let v6 = e.done("2606:4700::1111").await?;
    assert_eq!(v6.address, "2606:4700::1111");
    let fields = "fields=success,message,country,country_code,region,city,connection.asn,\
                  connection.org,connection.isp";
    assert_eq!(
        e.mock.seen(),
        [
            format!("/1.1.1.1?{fields}"),
            format!("/2606:4700::1111?{fields}")
        ]
    );
    let ua = e
        .mock
        .user_agent
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default();
    assert!(ua.starts_with("hostledger-core/"), "{ua}");
    Ok(())
}

#[tokio::test]
async fn server_errors_and_transport_errors_are_retried() -> TestResult {
    let e = env("retry").await?;
    e.mock.script(vec![
        Reply::Json(503, String::new()),
        Reply::Json(200, OK_BODY.to_owned()),
    ]);
    assert_eq!(e.done("1.1.1.1").await?.data, tokyo());
    assert_eq!(e.mock.hits(), 2, "5xx then success");

    e.mock
        .script(vec![Reply::Hang, Reply::Json(200, OK_BODY.to_owned())]);
    assert_eq!(e.done("8.8.8.8").await?.data, tokyo());
    assert_eq!(e.mock.hits(), 4, "timeout then success");

    // Three tries, then the last failure is recorded.
    e.mock.script(vec![]);
    let s = e.done("9.9.9.9").await?;
    assert_eq!(s.last_error.as_deref(), Some("HTTP 500"));
    assert_fixed(&s);
    assert_eq!(e.mock.hits(), 7, "three tries");

    e.mock.script(vec![Reply::Hang, Reply::Hang, Reply::Hang]);
    let s = e.done("9.9.9.9").await?;
    assert_eq!(s.last_error.as_deref(), Some("request timed out"));
    assert_eq!(e.mock.hits(), 10);
    Ok(())
}

#[tokio::test]
async fn a_redirect_is_not_followed() -> TestResult {
    let e = env("redirect").await?;
    // Followed, the target would answer a success.
    let target = Mock::start().await?;
    target.script(
        (0..3)
            .map(|_| Reply::Json(200, OK_BODY.to_owned()))
            .collect(),
    );
    e.mock
        .script(vec![Reply::Redirect(format!("{}1.1.1.1", target.url))]);
    let s = e.done("1.1.1.1").await?;
    assert_eq!(target.hits(), 0, "the redirect target got no request");
    assert_eq!(e.mock.hits(), 1, "a 3xx is not retried");
    assert_eq!(s.last_error.as_deref(), Some("HTTP 302"));
    assert_eq!((&s.data, s.fetched_at), (&Data::default(), None));
    assert_fixed(&s);
    Ok(())
}

#[tokio::test]
async fn client_errors_and_bad_bodies_are_not_retried() -> TestResult {
    let e = env("no-retry").await?;
    let cases = [
        (Reply::Json(404, String::new()), "HTTP 404"),
        (Reply::Json(301, String::new()), "HTTP 301"),
        (Reply::Json(200, "not json".to_owned()), "invalid response"),
        (Reply::Json(200, "[1]".to_owned()), "invalid response"),
        (
            Reply::Json(200, "x".repeat(64 * 1024 + 1)),
            "response too large",
        ),
        (
            Reply::Json(
                200,
                r#"{"success":false,"message":"Reserved range"}"#.to_owned(),
            ),
            "reserved range",
        ),
        (
            Reply::Json(
                200,
                r#"{"success":false,"message":"Invalid IP address"}"#.to_owned(),
            ),
            "lookup failed",
        ),
    ];
    for (n, (reply, want)) in cases.into_iter().enumerate() {
        e.mock
            .script(vec![reply, Reply::Json(200, OK_BODY.to_owned())]);
        let s = e.done("1.1.1.1").await?;
        assert_eq!(s.last_error.as_deref(), Some(want));
        assert_fixed(&s);
        assert_eq!(e.mock.hits(), n + 1, "{want}: one request");
    }
    Ok(())
}

#[tokio::test]
async fn a_failure_keeps_the_old_data() -> TestResult {
    let e = env("keep").await?;
    e.mock.script(vec![Reply::Json(200, OK_BODY.to_owned())]);
    let ok = e.done("1.1.1.1").await?;
    e.mock.script(vec![]);
    let failed = e.done("1.1.1.1").await?;
    assert_eq!(failed.data, tokyo());
    assert_eq!(failed.fetched_at, ok.fetched_at);
    assert_eq!(failed.last_error.as_deref(), Some("HTTP 500"));
    assert!(failed.last_error_at.is_some());
    Ok(())
}

#[tokio::test]
async fn the_sources_429_starts_a_cooldown() -> TestResult {
    // (Retry-After sent, the cooldown it starts)
    let cases = [
        (Some("120"), 120),
        (None, 3600),
        (Some("not a number"), 3600),
        (Some("999999"), 86_400),
    ];
    for (after, secs) in cases {
        let e = env("cooldown").await?;
        e.mock.script(vec![Reply::TooMany(after)]);
        let s = e.done("1.1.1.1").await?;
        assert_eq!(s.last_error.as_deref(), Some("HTTP 429"), "{after:?}");
        assert_eq!(e.mock.hits(), 1, "a 429 is not retried");

        // From here on, nothing is sent until the cooldown ends.
        let cooldown = Duration::from_secs(secs);
        e.clock.advance(SECOND);
        assert_eq!(
            e.lookup("8.8.8.8").await?,
            Outcome::Throttled(cooldown - SECOND),
            "{after:?}"
        );
        e.clock
            .advance(cooldown - SECOND - Duration::from_millis(1));
        assert_eq!(
            e.lookup("8.8.8.8").await?,
            Outcome::Throttled(Duration::from_millis(1))
        );
        assert_eq!(e.mock.hits(), 1, "{after:?}: no request in the cooldown");

        e.clock.advance(Duration::from_millis(1));
        e.mock.script(vec![Reply::Json(200, OK_BODY.to_owned())]);
        assert!(matches!(e.lookup("8.8.8.8").await?, Outcome::Done(_)));
        assert_eq!(e.mock.hits(), 2, "{after:?}: sent once the cooldown ended");
    }
    Ok(())
}

#[tokio::test]
async fn one_lookup_per_second() -> TestResult {
    let e = env("throttle").await?;
    e.mock.script(vec![
        Reply::Json(200, OK_BODY.to_owned()),
        Reply::Json(200, OK_BODY.to_owned()),
    ]);
    e.done("1.1.1.1").await?;
    assert_eq!(e.lookup("8.8.8.8").await?, Outcome::Throttled(SECOND));
    e.clock.advance(Duration::from_millis(999));
    assert_eq!(
        e.lookup("8.8.8.8").await?,
        Outcome::Throttled(Duration::from_millis(1))
    );
    assert_eq!(e.mock.hits(), 1, "no request while throttled");
    e.clock.advance(Duration::from_millis(1));
    assert!(matches!(e.lookup("8.8.8.8").await?, Outcome::Done(_)));
    assert_eq!(e.mock.hits(), 2);
    Ok(())
}

#[tokio::test]
async fn one_lookup_at_a_time() -> TestResult {
    let e = env("busy").await?;
    let release = Arc::new(Notify::new());
    e.mock.script(vec![Reply::Wait(release.clone())]);
    let first = {
        let (lookup, db) = (e.lookup.clone(), e.db.clone());
        tokio::spawn(async move { lookup.lookup(&db, ip("1.1.1.1")).await })
    };
    // Bounded so a regression fails instead of hanging; not a timing assertion.
    tokio::time::timeout(Duration::from_secs(5), async {
        while e.mock.hits() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await?;
    // Past the throttle window, but the first lookup is still running.
    e.clock.advance(Duration::from_secs(5));
    assert_eq!(e.lookup("8.8.8.8").await?, Outcome::Throttled(SECOND));
    release.notify_one();
    assert!(matches!(first.await??, Outcome::Done(s) if s.data == tokyo()));
    assert_eq!(e.mock.hits(), 1, "the busy lookup sent nothing");
    Ok(())
}

#[tokio::test]
async fn private_and_reserved_addresses_are_never_sent() -> TestResult {
    let e = env("private").await?;
    for addr in [
        "10.0.0.1",
        "192.168.1.1",
        "127.0.0.1",
        "100.64.0.1",
        "198.51.100.7",
        "::1",
        "fe80::1",
        "fd00::1",
        "2001:db8::1",
        "::ffff:192.168.0.1",
    ] {
        e.clock.advance(SECOND);
        assert_eq!(e.lookup(addr).await?, Outcome::NotPublic, "{addr}");
    }
    assert_eq!(e.mock.hits(), 0);
    let none = whois_repo::load(&e.db, &["10.0.0.1".to_owned()]).await?;
    assert!(none.is_empty(), "nothing recorded for a private address");
    Ok(())
}

#[tokio::test]
async fn disabled_without_a_url() -> TestResult {
    let e = env("off").await?;
    let off = Lookup::with(None, timing(), e.clock.clock());
    assert!(!off.enabled());
    assert!(e.lookup.enabled());
    assert_eq!(off.lookup(&e.db, ip("1.1.1.1")).await?, Outcome::Disabled);
    assert_eq!(e.mock.hits(), 0);
    Ok(())
}
