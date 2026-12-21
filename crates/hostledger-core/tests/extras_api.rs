//! extras Task 5: `GET /api/whois` and `POST /api/whois/lookup` (SPEC-extras "HTTP API") against
//! a local mock source that counts requests, auth and CSRF, and the orphan prune in the daily job.
//! No test reaches the internet.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::http::{Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use hostledger_core::auth::{session, tokens, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::extras::repo::{self as whois_repo, Data};
use hostledger_core::extras::whois::{Lookup, Timing};
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use url::Url;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

const EMAIL: &str = "owner@example.com";
const PASSWORD: &str = "correct horse battery";
const HOST: &str = "ledger.example:8080";
const LOOKUP: &str = "/api/whois/lookup";

const OK_BODY: &str = r#"{"success":true,"country":"Japan","country_code":"jp","region":"Tokyo",
    "city":"Tokyo","connection":{"asn":2516,"org":"KDDI","isp":"KDDI Corporation"}}"#;

// --- mock source ----------------------------------------------------------------------------

#[derive(Clone)]
struct Mock {
    /// Status and body of the next replies; past them, `500` with an upstream-looking body.
    replies: Arc<Mutex<VecDeque<(u16, &'static str)>>>,
    hits: Arc<AtomicUsize>,
    url: Url,
}

impl Mock {
    async fn start() -> R<Mock> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let mock = Mock {
            replies: Arc::default(),
            hits: Arc::default(),
            url: Url::parse(&format!("http://{}/?key=SECRETKEY", listener.local_addr()?))?,
        };
        let app = Router::new().fallback(serve_mock).with_state(mock.clone());
        tokio::spawn(axum::serve(listener, app).into_future());
        Ok(mock)
    }

    fn script(&self, replies: &[(u16, &'static str)]) {
        *self.replies.lock().unwrap() = replies.iter().copied().collect();
    }

    fn hits(&self) -> usize {
        self.hits.load(Ordering::SeqCst)
    }
}

async fn serve_mock(State(m): State<Mock>) -> Response {
    m.hits.fetch_add(1, Ordering::SeqCst);
    let (code, body) = m
        .replies
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or((500, "upstream stack trace SECRETKEY"));
    (
        StatusCode::from_u16(code).unwrap(),
        [(header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response()
}

// --- database, app, requests ----------------------------------------------------------------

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
    app: Router,
    sess: Sess,
}

struct Sess {
    cookie: String,
    csrf: String,
}

#[derive(Clone, Copy)]
enum As<'a> {
    Nobody,
    /// Cookie, and whether the CSRF header is sent.
    Session(&'a Sess, bool),
    Bearer(&'a str),
}

struct Res {
    status: StatusCode,
    retry_after: Option<String>,
    body: String,
}

impl Res {
    fn json(&self) -> R<Value> {
        Ok(serde_json::from_str(&self.body)?)
    }

    /// The single `fields` entry of a `422`.
    fn field(&self) -> R<(String, String)> {
        assert_eq!(
            self.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{}",
            self.body
        );
        let v = self.json()?;
        assert_eq!(v["error"], "validation failed", "{}", self.body);
        let fields = v["fields"].as_object().ok_or("no fields")?;
        assert_eq!(fields.len(), 1, "{}", self.body);
        let (k, msg) = fields.iter().next().ok_or("empty fields")?;
        Ok((k.clone(), msg.as_str().unwrap_or_default().to_owned()))
    }
}

/// A migrated database with the owner, a misc service holding `ips`, and an app whose lookup
/// talks to a local mock (`whois` false: `HOSTLEDGER_WHOIS_URL` empty), signed in.
async fn env(tag: &str, whois: bool, ips: &[&str]) -> R<Env> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "hostledger-extras-api-{tag}-{}-{nanos}",
        std::process::id()
    )));
    std::fs::create_dir_all(&tmp.0)?;
    let db = Db::connect(
        &format!("sqlite://{}", tmp.0.join("t.db").display()),
        Duration::from_secs(2),
    )
    .await?;
    db.migrate().await?;
    users::create(&db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    let mock = Mock::start().await?;
    let url = mock.url.to_string();
    let cfg = Config::from_lookup(|k| {
        (k == "HOSTLEDGER_WHOIS_URL").then(|| if whois { url.clone() } else { String::new() })
    })?;
    let mut state = AppState::new(db.clone(), Arc::new(cfg))?;
    assert_eq!(state.whois.enabled(), whois, "built from the config");
    // A frozen clock: the throttle window never passes by itself. No retry waits.
    let frozen = Instant::now();
    state.whois = Arc::new(Lookup::with(
        whois.then(|| mock.url.clone()),
        Timing {
            timeout: Duration::from_millis(500),
            waits: [Duration::ZERO, Duration::ZERO],
        },
        Arc::new(move || frozen),
    ));
    let app = http::router(state);
    let sess = sign_in(&app).await?;
    let env = Env {
        _tmp: tmp,
        db,
        mock,
        app,
        sess,
    };
    if !ips.is_empty() {
        let res = env
            .call(
                Method::POST,
                "/api/misc",
                As::Session(&env.sess, true),
                Some(json!({
                    "name": "vpn", "price_cents": 500, "currency": "USD", "term": "monthly",
                    "ips": ips,
                })),
            )
            .await?;
        assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    }
    Ok(env)
}

async fn sign_in(app: &Router) -> R<Sess> {
    let req = Request::post("/api/auth/login")
        .header("host", HOST)
        .header("content-type", "application/json")
        .body(Body::from(
            json!({ "email": EMAIL, "password": PASSWORD }).to_string(),
        ))?;
    let res = app.clone().oneshot(req).await?;
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix(&format!("{}=", session::COOKIE)))
        .and_then(|s| s.split(';').next())
        .ok_or("no set-cookie")?
        .to_owned();
    let v: Value = serde_json::from_slice(&res.into_body().collect().await?.to_bytes())?;
    let csrf = v["csrf_token"].as_str().ok_or("no csrf")?.to_owned();
    Ok(Sess { cookie, csrf })
}

impl Env {
    async fn call(&self, method: Method, path: &str, who: As<'_>, body: Option<Value>) -> R<Res> {
        let mut b = Request::builder()
            .method(method)
            .uri(path)
            .header("host", HOST);
        match who {
            As::Nobody => {}
            As::Session(s, csrf) => {
                b = b.header("cookie", format!("{}={}", session::COOKIE, s.cookie));
                if csrf {
                    b = b.header("x-csrf-token", &s.csrf);
                }
            }
            As::Bearer(t) => b = b.header("authorization", format!("Bearer {t}")),
        }
        if body.is_some() {
            b = b.header("content-type", "application/json");
        }
        let req = b.body(Body::from(
            body.as_ref().map(Value::to_string).unwrap_or_default(),
        ))?;
        let res = self.app.clone().oneshot(req).await?;
        let status = res.status();
        let retry_after = res
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let bytes = res.into_body().collect().await?.to_bytes();
        Ok(Res {
            status,
            retry_after,
            body: String::from_utf8(bytes.to_vec())?,
        })
    }

    async fn get(&self, query: &str) -> R<Res> {
        let path = format!("/api/whois{query}");
        self.call(Method::GET, &path, As::Session(&self.sess, true), None)
            .await
    }

    async fn post(&self, address: &str) -> R<Res> {
        self.call(
            Method::POST,
            LOOKUP,
            As::Session(&self.sess, true),
            Some(json!({ "address": address })),
        )
        .await
    }
}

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

fn empty_item(address: &str, public: bool) -> Value {
    json!({
        "address": address, "public": public,
        "country": null, "country_code": null, "region": null, "city": null, "asn": null,
        "org": null, "isp": null, "fetched_at": null, "last_error_at": null, "last_error": null,
    })
}

fn tokyo_item(address: &str, fetched_at: i64) -> Value {
    json!({
        "address": address, "public": true,
        "country": "Japan", "country_code": "JP", "region": "Tokyo", "city": "Tokyo",
        "asn": 2516, "org": "KDDI", "isp": "KDDI Corporation",
        "fetched_at": fetched_at, "last_error_at": null, "last_error": null,
    })
}

/// Nothing about the source's URL (host aside), its key or its body is ever returned.
fn assert_no_leak(res: &Res) {
    for leak in ["SECRETKEY", "http", "stack trace", "key="] {
        assert!(!res.body.contains(leak), "{} leaks {leak:?}", res.body);
    }
}

// --- GET /api/whois -------------------------------------------------------------------------

#[tokio::test]
async fn get_lists_stored_unknown_and_private_in_request_order() -> TestResult {
    let e = env("get", true, &[]).await?;
    whois_repo::store_success(&e.db, "1.1.1.1", &tokyo(), 1_700_000_000).await?;
    whois_repo::store_success(&e.db, "2001:db8::1", &tokyo(), 1_700_000_000).await?;
    // Not canonical, duplicated (also after canonicalisation) and a private address.
    let res = e
        .get("?addresses=8.8.8.8,1.1.1.1,10.0.0.1,2606:4700:0:0::1111,1.1.1.1,2606:4700::1111,2001:DB8::1")
        .await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let v = res.json()?;
    assert_eq!(v["enabled"], true);
    assert_eq!(v["source"], "127.0.0.1", "host name only");
    assert_eq!(
        v["items"],
        json!([
            empty_item("8.8.8.8", true),
            tokyo_item("1.1.1.1", 1_700_000_000),
            empty_item("10.0.0.1", false),
            empty_item("2606:4700::1111", true),
            // Documentation range: never public, so stored data is not shown.
            empty_item("2001:db8::1", false),
        ])
    );
    assert_no_leak(&res);
    assert_eq!(e.mock.hits(), 0, "GET never calls the source");
    Ok(())
}

#[tokio::test]
async fn get_refuses_bad_address_lists() -> TestResult {
    let e = env("get-422", true, &[]).await?;
    let many = (0..257).map(|i| format!("1.1.{}.{}", i / 256, i % 256));
    let too_many = format!("?addresses={}", many.collect::<Vec<_>>().join(","));
    let at_most = (0..256).map(|i| format!("1.1.{}.{}", i / 256, i % 256));
    let max = format!("?addresses={}", at_most.collect::<Vec<_>>().join(","));
    for q in [
        "",
        "?addresses=",
        "?addresses=1.1.1.1,",
        "?addresses=1.1.1.1,nope",
        "?addresses=1.1.1.1%20",
        &too_many,
    ] {
        let res = e.get(q).await?;
        assert_eq!(res.field()?.0, "addresses", "{q}");
    }
    let res = e.get(&max).await?;
    assert_eq!(res.status, StatusCode::OK, "256 is allowed: {}", res.body);
    assert_eq!(res.json()?["items"].as_array().map(Vec::len), Some(256));
    assert_eq!(e.mock.hits(), 0);
    Ok(())
}

#[tokio::test]
async fn disabled_get_says_so_and_post_is_409() -> TestResult {
    let e = env("disabled", false, &["1.1.1.1"]).await?;
    whois_repo::store_success(&e.db, "1.1.1.1", &tokyo(), 1_700_000_000).await?;
    let res = e.get("?addresses=1.1.1.1").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let v = res.json()?;
    assert_eq!((&v["enabled"], &v["source"]), (&json!(false), &Value::Null));
    assert_eq!(
        v["items"],
        json!([tokyo_item("1.1.1.1", 1_700_000_000)]),
        "still shown"
    );
    let res = e.post("1.1.1.1").await?;
    assert_eq!(res.status, StatusCode::CONFLICT, "{}", res.body);
    assert_eq!(res.json()?, json!({ "error": "IP lookups are disabled" }));
    assert_eq!(e.mock.hits(), 0);
    Ok(())
}

// --- POST /api/whois/lookup -----------------------------------------------------------------

#[tokio::test]
async fn lookup_stores_and_returns_the_item() -> TestResult {
    let e = env("post", true, &["2606:4700::1111"]).await?;
    e.mock.script(&[(200, OK_BODY)]);
    // Any spelling of an attached address is looked up as its canonical form.
    let res = e.post("2606:4700:0:0:0:0:0:1111").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let v = res.json()?;
    let fetched_at = v["fetched_at"].as_i64().ok_or("no fetched_at")?;
    assert_eq!(v, tokyo_item("2606:4700::1111", fetched_at));
    assert_no_leak(&res);
    assert_eq!(e.mock.hits(), 1);
    let listed = e.get("?addresses=2606:4700::1111").await?.json()?;
    assert_eq!(listed["items"], json!([v]), "GET shows the stored row");
    Ok(())
}

#[tokio::test]
async fn a_failed_lookup_is_200_with_the_old_data() -> TestResult {
    let e = env("post-fail", true, &["1.1.1.1"]).await?;
    whois_repo::store_success(&e.db, "1.1.1.1", &tokyo(), 1_700_000_000).await?;
    // Three 5xx tries; the mock's body names the key and must not come back.
    let res = e.post("1.1.1.1").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let v = res.json()?;
    assert_eq!(e.mock.hits(), 3, "5xx retried twice");
    let mut want = tokyo_item("1.1.1.1", 1_700_000_000);
    want["last_error"] = json!("HTTP 500");
    want["last_error_at"] = v["last_error_at"].clone();
    assert!(v["last_error_at"].as_i64().is_some(), "{v}");
    assert_eq!(v, want);
    assert_no_leak(&res);
    Ok(())
}

#[tokio::test]
async fn invalid_private_and_unattached_are_refused_before_any_call() -> TestResult {
    let e = env("post-422", true, &["1.1.1.1", "10.0.0.1"]).await?;
    for (body, msg) in [
        (json!({ "address": "nope" }), "not a valid IP address"),
        (json!({ "address": " 1.1.1.1" }), "not a valid IP address"),
        (json!({}), "not a valid IP address"),
        (json!({ "address": "10.0.0.1" }), "not a public address"),
        (
            json!({ "address": "::ffff:10.0.0.1" }),
            "not a public address",
        ),
        (
            json!({ "address": "9.9.9.9" }),
            "not attached to any service",
        ),
    ] {
        let res = e
            .call(
                Method::POST,
                LOOKUP,
                As::Session(&e.sess, true),
                Some(body.clone()),
            )
            .await?;
        assert_eq!(
            res.field()?,
            ("address".to_owned(), msg.to_owned()),
            "{body}"
        );
    }
    let res = e
        .call(
            Method::POST,
            LOOKUP,
            As::Session(&e.sess, true),
            Some(json!("1.1.1.1")),
        )
        .await?;
    assert_eq!(res.status, StatusCode::BAD_REQUEST, "{}", res.body);
    assert_eq!(e.mock.hits(), 0, "nothing sent");
    Ok(())
}

#[tokio::test]
async fn validation_comes_before_the_disabled_check() -> TestResult {
    let e = env("order", false, &[]).await?;
    assert_eq!(e.post("10.0.0.1").await?.field()?.1, "not a public address");
    assert_eq!(
        e.post("9.9.9.9").await?.field()?.1,
        "not attached to any service"
    );
    Ok(())
}

#[tokio::test]
async fn a_second_lookup_inside_a_second_is_429_with_retry_after() -> TestResult {
    let e = env("throttle", true, &["1.1.1.1", "8.8.8.8"]).await?;
    e.mock.script(&[(200, OK_BODY), (200, OK_BODY)]);
    assert_eq!(e.post("1.1.1.1").await?.status, StatusCode::OK);
    let res = e.post("8.8.8.8").await?;
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS, "{}", res.body);
    assert_eq!(res.json()?, json!({ "error": "too many lookups" }));
    assert_eq!(res.retry_after.as_deref(), Some("1"));
    assert_eq!(e.mock.hits(), 1, "no request while throttled");
    Ok(())
}

#[tokio::test]
async fn the_sources_429_is_answered_with_its_cooldown() -> TestResult {
    let e = env("cooldown", true, &["1.1.1.1"]).await?;
    e.mock.script(&[(429, r#"{"success":false}"#)]);
    // The first call records the source's refusal; the next is refused locally for an hour.
    let res = e.post("1.1.1.1").await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_eq!(res.json()?["last_error"], "HTTP 429");
    let res = e.post("1.1.1.1").await?;
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS, "{}", res.body);
    assert_eq!(res.retry_after.as_deref(), Some("3600"));
    assert_eq!(e.mock.hits(), 1);
    Ok(())
}

// --- auth -----------------------------------------------------------------------------------

#[tokio::test]
async fn signed_out_is_401_bearer_works_and_cookie_post_needs_csrf() -> TestResult {
    let e = env("auth", true, &["1.1.1.1"]).await?;
    let get = "/api/whois?addresses=1.1.1.1";
    let body = || Some(json!({ "address": "1.1.1.1" }));
    for (method, path, b) in [(Method::GET, get, None), (Method::POST, LOOKUP, body())] {
        let res = e.call(method, path, As::Nobody, b).await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{path}");
    }
    let res = e
        .call(Method::POST, LOOKUP, As::Session(&e.sess, false), body())
        .await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN, "{}", res.body);
    assert_eq!(e.mock.hits(), 0);

    let owner: i64 = sqlx::query_scalar("SELECT id FROM users")
        .fetch_one(&e.db.pool)
        .await?;
    let token = tokens::create(&e.db, owner, "ci")
        .await?
        .ok_or("token exists")?
        .token;
    let res = e.call(Method::GET, get, As::Bearer(&token), None).await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    e.mock.script(&[(200, OK_BODY)]);
    let res = e
        .call(Method::POST, LOOKUP, As::Bearer(&token), body())
        .await?;
    assert_eq!(
        res.status,
        StatusCode::OK,
        "Bearer needs no CSRF: {}",
        res.body
    );
    assert_eq!(e.mock.hits(), 1);
    Ok(())
}

// --- daily prune ----------------------------------------------------------------------------

#[tokio::test]
async fn the_daily_job_prunes_orphaned_rows() -> TestResult {
    let e = env("prune", true, &["1.1.1.1"]).await?;
    whois_repo::store_success(&e.db, "1.1.1.1", &tokyo(), 1).await?;
    whois_repo::store_failure(&e.db, "8.8.8.8", "lookup failed", 1).await?;
    let today = time::OffsetDateTime::now_utc().date();
    hostledger_core::pricing::scheduler::daily(&e.db, hostledger_core::pricing::due::TABLES, today)
        .await;
    let left = whois_repo::load(&e.db, &["1.1.1.1".to_owned(), "8.8.8.8".to_owned()]).await?;
    assert!(left.contains_key("1.1.1.1"), "attached row kept");
    assert!(!left.contains_key("8.8.8.8"), "orphan pruned");
    Ok(())
}
