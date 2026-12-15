//! pricing Task 3: exchange rates fetched from a local mock source, stored, kept on failure, and
//! served by `/api/currencies`, `/api/rates` and `/api/rates/refresh`. SQLite always; PostgreSQL
//! when `TEST_DATABASE_URL` is set. No test reaches the internet.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use hostledger_core::auth::{session, tokens, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use hostledger_core::pricing::rates::{self, Fetched, Fetcher, Meta, Timing};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use url::Url;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

const HOST: &str = "ledger.example:8080";

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-rates-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// --- mock rate source ------------------------------------------------------------------------

#[derive(Clone)]
enum Reply {
    Status(u16, String),
    /// Never answers within the test timeout.
    Hang,
}

#[derive(Clone)]
struct Mock {
    reply: Arc<Mutex<Reply>>,
    hits: Arc<AtomicUsize>,
    user_agent: Arc<Mutex<Option<String>>>,
    url: Url,
}

impl Mock {
    async fn start() -> R<Mock> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = Url::parse(&format!(
            "http://{}/v1/latest?base=USD",
            listener.local_addr()?
        ))?;
        let mock = Mock {
            reply: Arc::new(Mutex::new(Reply::Status(500, String::new()))),
            hits: Arc::default(),
            user_agent: Arc::default(),
            url,
        };
        let app = Router::new()
            .route("/v1/latest", axum::routing::get(serve_mock))
            .with_state(mock.clone());
        tokio::spawn(axum::serve(listener, app).into_future());
        Ok(mock)
    }

    fn set(&self, reply: Reply) {
        *self.reply.lock().unwrap() = reply;
    }

    fn ok(&self, rates: Value) {
        self.set(Reply::Status(200, body("2026-12-14", rates)));
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }

    /// Short timeout and backoff so failing tests stay fast.
    fn fetcher(&self) -> Fetcher {
        Fetcher::with_timing(
            Some(self.url.clone()),
            Timing {
                timeout: Duration::from_millis(400),
                backoff: [Duration::from_millis(10), Duration::from_millis(10)],
            },
        )
    }
}

async fn serve_mock(State(m): State<Mock>, headers: HeaderMap) -> Response {
    m.hits.fetch_add(1, Ordering::SeqCst);
    *m.user_agent.lock().unwrap() = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let reply = m.reply.lock().unwrap().clone();
    match reply {
        Reply::Status(code, body) => (
            StatusCode::from_u16(code).unwrap(),
            [(header::CONTENT_TYPE, "application/json")],
            body,
        )
            .into_response(),
        Reply::Hang => {
            tokio::time::sleep(Duration::from_secs(30)).await;
            StatusCode::OK.into_response()
        }
    }
}

fn body(date: &str, rates: Value) -> String {
    json!({ "amount": 1.0, "base": "USD", "date": date, "rates": rates }).to_string()
}

// --- database --------------------------------------------------------------------------------

/// No rates, an empty meta row and no users.
async fn reset(db: &Db) -> TestResult {
    for sql in [
        "DELETE FROM exchange_rates",
        "UPDATE exchange_rates_meta SET source_date = NULL, fetched_at = NULL, \
         last_error_at = NULL, last_error = NULL",
        "DELETE FROM sessions",
        "DELETE FROM api_tokens",
        "DELETE FROM users",
    ] {
        sqlx::query(sql).execute(&db.pool).await?;
    }
    Ok(())
}

fn e10(pairs: &[(&str, i64)]) -> hostledger_core::pricing::Rates {
    pairs.iter().map(|(c, v)| ((*c).to_owned(), *v)).collect()
}

// --- fetcher scenarios -----------------------------------------------------------------------

async fn success_stores_and_survives_reopen(db: &Db, url: &str) -> TestResult {
    reset(db).await?;
    let mock = Mock::start().await?;
    mock.ok(json!({ "EUR": 0.9213, "JPY": 154.37 }));
    assert_eq!(mock.fetcher().fetch(db).await?, Fetched::Stored(2));
    let ua = mock.user_agent.lock().unwrap().clone().unwrap_or_default();
    assert_eq!(ua, format!("hostledger-core/{}", hostledger_core::VERSION));

    let want = e10(&[
        ("EUR", 9_213_000_000),
        ("JPY", 1_543_700_000_000),
        ("USD", 10_000_000_000),
    ]);
    assert_eq!(rates::load(db).await?, want);
    let meta = rates::meta(db).await?;
    assert_eq!(meta.source_date.as_deref(), Some("2026-12-14"));
    assert!(meta.fetched_at.is_some());
    assert_eq!(
        (meta.last_error_at, meta.last_error.as_deref()),
        (None, None)
    );

    // A fresh pool on the same database: the rates are stored, not cached.
    let again = Db::connect(url, Duration::from_secs(5)).await?;
    let (stored, meta_again) = (rates::load(&again).await, rates::meta(&again).await);
    again.close().await;
    assert_eq!(stored?, want);
    assert_eq!(meta_again?, meta);
    Ok(())
}

async fn failures_keep_the_rates(db: &Db) -> TestResult {
    reset(db).await?;
    let mock = Mock::start().await?;
    let fetcher = mock.fetcher();
    mock.ok(json!({ "EUR": 0.9213 }));
    assert_eq!(fetcher.fetch(db).await?, Fetched::Stored(1));
    let good = rates::load(db).await?;
    let fetched_at = rates::meta(db).await?.fetched_at;

    let date_only = json!({ "base": "USD", "rates": { "EUR": 0.5 } }).to_string();
    let cases: Vec<(Reply, &str, usize)> = vec![
        (Reply::Status(200, "{not json".into()), "invalid JSON", 1),
        (
            Reply::Status(200, body("2026-12-15", json!({ "EUR": -0.5 }))),
            "invalid rate for EUR",
            1,
        ),
        (
            Reply::Status(200, body("2026-12-15", json!({ "EUR": 0.5, "E1R": 0.5 }))),
            "invalid currency code",
            1,
        ),
        (Reply::Status(200, date_only), "missing or invalid date", 1),
        (Reply::Status(404, String::new()), "HTTP 404", 1),
        // Server errors and timeouts are tried three times.
        (Reply::Status(500, String::new()), "HTTP 500", 3),
        (Reply::Hang, "request timed out", 3),
        (
            Reply::Status(200, " ".repeat((1 << 20) + 1)),
            "response larger than 1 MiB",
            1,
        ),
    ];
    for (reply, msg, tries) in cases {
        mock.set(reply);
        let before = mock.hits();
        assert_eq!(
            fetcher.fetch(db).await?,
            Fetched::Failed(msg.to_owned()),
            "{msg}"
        );
        assert_eq!(mock.hits() - before, tries, "{msg}");
        assert_eq!(rates::load(db).await?, good, "{msg}");
        let meta = rates::meta(db).await?;
        assert_eq!(meta.last_error.as_deref(), Some(msg));
        assert!(meta.last_error_at.is_some(), "{msg}");
        assert_eq!(meta.source_date.as_deref(), Some("2026-12-14"), "{msg}");
        assert_eq!(meta.fetched_at, fetched_at, "{msg}");
    }

    // The next good fetch clears the error.
    mock.ok(json!({ "EUR": 0.95 }));
    assert_eq!(fetcher.fetch(db).await?, Fetched::Stored(1));
    let meta = rates::meta(db).await?;
    assert_eq!((meta.last_error_at, meta.last_error), (None, None));
    Ok(())
}

async fn partial_response_keeps_missing_currencies(db: &Db) -> TestResult {
    reset(db).await?;
    let mock = Mock::start().await?;
    let fetcher = mock.fetcher();
    mock.ok(json!({ "EUR": 0.9213, "GBP": 0.7891, "JPY": 154.37 }));
    fetcher.fetch(db).await?;
    mock.set(Reply::Status(
        200,
        body("2026-12-15", json!({ "EUR": 0.93 })),
    ));
    assert_eq!(fetcher.fetch(db).await?, Fetched::Stored(1));
    assert_eq!(
        rates::load(db).await?,
        e10(&[
            ("EUR", 9_300_000_000),
            ("GBP", 7_891_000_000),
            ("JPY", 1_543_700_000_000),
            ("USD", 10_000_000_000),
        ])
    );
    assert_eq!(
        rates::meta(db).await?.source_date.as_deref(),
        Some("2026-12-15")
    );
    Ok(())
}

async fn disabled_and_busy(db: &Db) -> TestResult {
    reset(db).await?;
    assert_eq!(Fetcher::new(None).fetch(db).await?, Fetched::Disabled);

    let mock = Mock::start().await?;
    mock.set(Reply::Hang);
    let fetcher = Arc::new(mock.fetcher());
    let first = tokio::spawn({
        let (f, db) = (fetcher.clone(), db.clone());
        async move { f.fetch(&db).await }
    });
    while mock.hits() == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(fetcher.fetch(db).await?, Fetched::Busy);
    assert_eq!(
        first.await??,
        Fetched::Failed("request timed out".to_owned())
    );
    Ok(())
}

// --- HTTP API --------------------------------------------------------------------------------

struct Res {
    status: StatusCode,
    retry_after: Option<String>,
    body: Value,
}

#[derive(Clone, Copy)]
enum As<'a> {
    Nobody,
    /// Cookie and CSRF token (`None`: header left out).
    Session(&'a str, Option<&'a str>),
    Bearer(&'a str),
}

async fn call(app: &Router, method: Method, path: &str, who: As<'_>) -> R<Res> {
    let mut b = Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST);
    match who {
        As::Nobody => {}
        As::Session(cookie, csrf) => {
            b = b.header("cookie", format!("{}={cookie}", session::COOKIE));
            if let Some(csrf) = csrf {
                b = b.header("x-csrf-token", csrf);
            }
        }
        As::Bearer(t) => b = b.header("authorization", format!("Bearer {t}")),
    }
    let res = app.clone().oneshot(b.body(Body::empty())?).await?;
    let status = res.status();
    let retry_after = res
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = res.into_body().collect().await?.to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Ok(Res {
        status,
        retry_after,
        body,
    })
}

fn app_with(db: &Db, rates_url: &str, fetcher: Option<Fetcher>) -> R<Router> {
    let cfg = Config::from_lookup(|k| (k == "HOSTLEDGER_RATES_URL").then(|| rates_url.to_owned()))?;
    let mut state = AppState::new(db.clone(), Arc::new(cfg))?;
    if let Some(f) = fetcher {
        state.rates = Arc::new(f);
    }
    Ok(http::router(state))
}

/// Owner (bcrypt cost 4), a session (cookie, csrf) and a Bearer token.
async fn owner(db: &Db) -> R<(String, String, String)> {
    users::create(db, "owner@example.com", &bcrypt::hash("correct horse", 4)?).await?;
    let id = users::owner(db).await?.ok_or("no user")?.id;
    let (cookie, csrf) = session::create(db, id).await?;
    let token = tokens::create(db, id, "ci").await?.ok_or("no token")?.token;
    Ok((cookie, csrf, token))
}

async fn api(db: &Db) -> TestResult {
    reset(db).await?;
    let (cookie, csrf, token) = owner(db).await?;
    let mock = Mock::start().await?;
    mock.ok(json!({ "EUR": 0.9213, "CHF": 0.8, "BRL": 5.5, "JPY": 154.37 }));
    let app = app_with(db, mock.url.as_str(), Some(mock.fetcher()))?;
    let me = As::Session(&cookie, Some(&csrf));

    // Signed out: 401 everywhere.
    for (m, p) in [
        (Method::GET, "/api/currencies"),
        (Method::GET, "/api/rates"),
        (Method::POST, "/api/rates/refresh"),
    ] {
        let res = call(&app, m, p, As::Nobody).await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{p}");
    }

    // Nothing stored yet: the common seven, no rates.
    let res = call(&app, Method::GET, "/api/currencies", me).await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.body,
        json!(["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY"])
    );
    let res = call(&app, Method::GET, "/api/rates", me).await?;
    assert_eq!(
        res.body,
        json!({ "base": "USD", "enabled": true, "source_date": null, "fetched_at": null,
                "last_error_at": null, "last_error": null, "rates": {} })
    );

    // A cookie write without the CSRF header is refused before anything runs.
    let res = call(
        &app,
        Method::POST,
        "/api/rates/refresh",
        As::Session(&cookie, None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    assert_eq!(mock.hits(), 0);

    let res = call(&app, Method::POST, "/api/rates/refresh", me).await?;
    assert_eq!(res.status, StatusCode::ACCEPTED, "{}", res.body);
    let mut fetched = Meta::default();
    for _ in 0..200 {
        fetched = rates::meta(db).await?;
        if fetched.fetched_at.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(fetched.source_date.as_deref(), Some("2026-12-14"));

    let res = call(&app, Method::POST, "/api/rates/refresh", me).await?;
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS);
    let secs: u64 = res.retry_after.as_deref().unwrap_or("0").parse()?;
    assert!((1..=60).contains(&secs), "Retry-After {secs}");
    assert_eq!(mock.hits(), 1);

    let res = call(&app, Method::GET, "/api/currencies", me).await?;
    assert_eq!(
        res.body,
        json!([
            "USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY", "BRL", "CHF"
        ])
    );

    // Bearer reads the rates too.
    let res = call(&app, Method::GET, "/api/rates", As::Bearer(&token)).await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.body["rates"],
        json!({ "BRL": "5.5000000000", "CHF": "0.8000000000", "EUR": "0.9213000000",
                "JPY": "154.3700000000", "USD": "1.0000000000" })
    );
    assert_eq!(res.body["base"], "USD");
    assert_eq!(res.body["source_date"], "2026-12-14");
    assert!(res.body["fetched_at"].is_i64());
    assert_eq!(res.body["last_error"], Value::Null);

    // Fetching turned off: 409, nothing requested.
    let off = app_with(db, "", None)?;
    let res = call(&off, Method::POST, "/api/rates/refresh", me).await?;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert_eq!(res.body, json!({ "error": "rate fetching is disabled" }));
    assert_eq!(mock.hits(), 1);
    let res = call(&off, Method::GET, "/api/rates", me).await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body["enabled"], false);
    Ok(())
}

// --- SQLite: one temp file per test ---------------------------------------------------------

macro_rules! sqlite_test {
    ($name:ident, |$db:ident, $url:ident| $body:expr) => {
        #[tokio::test]
        async fn $name() -> TestResult {
            let tmp = TempDir::new(stringify!($name));
            let $url = format!("sqlite://{}", tmp.0.join("t.db").display());
            let $db = Db::connect(&$url, Duration::from_secs(2)).await?;
            $db.migrate().await?;
            let result = $body.await;
            $db.close().await;
            result
        }
    };
}

sqlite_test!(
    success_stores_the_rates_and_they_survive_a_reopen,
    |db, url| { success_stores_and_survives_reopen(&db, &url) }
);
sqlite_test!(
    failures_keep_the_stored_rates_and_record_the_error,
    |db, _url| { failures_keep_the_rates(&db) }
);
sqlite_test!(a_partial_response_keeps_missing_currencies, |db, _url| {
    partial_response_keeps_missing_currencies(&db)
});
sqlite_test!(one_fetch_at_a_time_and_none_when_disabled, |db, _url| {
    disabled_and_busy(&db)
});
sqlite_test!(currencies_rates_and_refresh_api, |db, _url| api(&db));

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_rates_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        success_stores_and_survives_reopen(&db, &url).await?;
        failures_keep_the_rates(&db).await?;
        partial_response_keeps_missing_currencies(&db).await?;
        disabled_and_busy(&db).await?;
        api(&db).await?;
        reset(&db).await
    }
    .await;
    db.close().await;
    result
}
