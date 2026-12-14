//! auth Task 2: login / logout / session, cookie attributes, protected `/api`, CSRF, login hardening.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::response::Response;
use axum::routing::post;
use hostledger_core::auth::{session, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const EMAIL: &str = "owner@example.com";
const PASSWORD: &str = "correct horse battery";
const HOST: &str = "ledger.example:8080";
const UNAUTHORIZED: &str = r#"{"error":"unauthorized"}"#;
const BAD_LOGIN: &str = r#"{"error":"invalid email or password"}"#;
const BAD_CSRF: &str = r#"{"error":"csrf token missing or invalid"}"#;

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-session-{tag}-{}-{nanos}",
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

/// Seeds the owner with a cheap hash (cost 4) so tests stay fast; verify reads the cost from the hash.
async fn seed(db: &Db) -> Result<i64, Box<dyn std::error::Error>> {
    sqlx::query("DELETE FROM users").execute(&db.pool).await?;
    users::create(db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    Ok(users::owner(db).await?.ok_or("no user")?.id)
}

/// The full app plus one protected, unsafe test route.
fn app(db: &Db, behind_tls_proxy: bool) -> Result<Router, Box<dyn std::error::Error>> {
    let cfg = Config::from_lookup(|k| {
        (k == "HOSTLEDGER_BEHIND_TLS_PROXY" && behind_tls_proxy).then(|| "1".to_owned())
    })?;
    let state = AppState::new(db.clone(), Arc::new(cfg))?;
    let routes = http::routes().route("/api/test/write", post(|| async { "written" }));
    Ok(http::with_middleware(routes, state))
}

struct Res {
    status: StatusCode,
    res: Response,
    body: String,
}

impl Res {
    fn header(&self, name: &str) -> Option<&str> {
        self.res.headers().get(name).and_then(|v| v.to_str().ok())
    }

    fn json(&self) -> Result<serde_json::Value, serde_json::Error> {
        serde_json::from_str(&self.body)
    }
}

async fn send(app: &Router, req: Request<Body>) -> Result<Res, Box<dyn std::error::Error>> {
    let res = app.clone().oneshot(req).await?;
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await?.to_bytes();
    Ok(Res {
        status: parts.status,
        res: Response::from_parts(parts, Body::empty()),
        body: String::from_utf8(bytes.to_vec())?,
    })
}

fn login_req(body: &str) -> Request<Body> {
    Request::post("/api/auth/login")
        .header("host", HOST)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}

fn creds(email: &str, password: &str) -> String {
    serde_json::json!({ "email": email, "password": password }).to_string()
}

/// Returns (cookie value, csrf token).
async fn login(app: &Router) -> Result<(String, String), Box<dyn std::error::Error>> {
    let res = send(app, login_req(&creds(EMAIL, PASSWORD))).await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let set = res.header("set-cookie").ok_or("no set-cookie")?;
    let value = set
        .strip_prefix("hostledger_session=")
        .and_then(|s| s.split(';').next())
        .ok_or("bad set-cookie")?;
    let csrf = res.json()?["csrf_token"]
        .as_str()
        .ok_or("no csrf")?
        .to_owned();
    Ok((value.to_owned(), csrf))
}

fn with_cookie(method: Method, path: &str, cookie: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .header("cookie", format!("hostledger_session={cookie}"))
        .body(Body::empty())
        .unwrap()
}

async fn session_count(db: &Db) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM sessions")
        .fetch_one(&db.pool)
        .await
}

// --- scenarios, shared by the SQLite tests and the PG suite ---------------------------------

async fn login_session_logout(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;

    // Email is trimmed and lower-cased before lookup.
    let res = send(&app, login_req(&creds("  Owner@Example.COM ", PASSWORD))).await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    let body = res.json()?;
    assert_eq!(body["email"], EMAIL);
    let csrf = body["csrf_token"].as_str().ok_or("csrf")?.to_owned();
    assert!(csrf.len() >= 43, "{csrf}");
    let set = res.header("set-cookie").ok_or("set-cookie")?.to_owned();
    let value = set
        .strip_prefix("hostledger_session=")
        .and_then(|s| s.split(';').next())
        .ok_or("prefix")?
        .to_owned();
    // 32 bytes, base64url, unpadded.
    assert_eq!(value.len(), 43, "{value}");
    assert!(
        value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    );
    assert_eq!(
        set,
        format!("hostledger_session={value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800")
    );

    // Only the SHA-256 hex of the cookie is stored, with a 7-day absolute expiry.
    let (stored, expires, created): (String, i64, i64) =
        sqlx::query_as("SELECT token_hash, expires_at, created_at FROM sessions")
            .fetch_one(&db.pool)
            .await?;
    assert_eq!(stored, session::hash_token(&value));
    assert_eq!(stored.len(), 64);
    assert_ne!(stored, value);
    assert_eq!(expires - created, 7 * 24 * 3600);

    let res = send(&app, with_cookie(Method::GET, "/api/auth/session", &value)).await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.json()?,
        serde_json::json!({ "email": EMAIL, "csrf_token": csrf })
    );

    // Logout is a cookie-authenticated POST, so it needs the CSRF header.
    let res = send(&app, with_cookie(Method::POST, "/api/auth/logout", &value)).await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    assert_eq!(res.body, BAD_CSRF);
    assert_eq!(session_count(db).await?, 1);

    let mut req = with_cookie(Method::POST, "/api/auth/logout", &value);
    req.headers_mut().insert("x-csrf-token", csrf.parse()?);
    let res = send(&app, req).await?;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    assert_eq!(
        res.header("set-cookie"),
        Some("hostledger_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
    );
    assert_eq!(session_count(db).await?, 0);

    let res = send(&app, with_cookie(Method::GET, "/api/auth/session", &value)).await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    Ok(())
}

async fn secure_cookie_behind_tls_proxy(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, true)?;
    let res = send(&app, login_req(&creds(EMAIL, PASSWORD))).await?;
    let set = res.header("set-cookie").ok_or("set-cookie")?;
    assert!(
        set.ends_with("; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800; Secure"),
        "{set}"
    );
    let (value, csrf) = login(&app).await?;
    let mut req = with_cookie(Method::POST, "/api/auth/logout", &value);
    req.headers_mut().insert("x-csrf-token", csrf.parse()?);
    let res = send(&app, req).await?;
    assert_eq!(
        res.header("set-cookie"),
        Some("hostledger_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure")
    );
    Ok(())
}

async fn bad_credentials(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    for (email, pw) in [(EMAIL, "wrong password"), ("nobody@example.com", PASSWORD)] {
        let res = send(&app, login_req(&creds(email, pw))).await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{email}");
        assert_eq!(res.body, BAD_LOGIN, "{email}");
        assert_eq!(res.header("set-cookie"), None);
    }
    assert_eq!(session_count(db).await?, 0);
    Ok(())
}

async fn expired_and_unknown_sessions(db: &Db) -> TestResult {
    let user_id = seed(db).await?;
    let app = app(db, false)?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) \
         VALUES ($1, $2, 'c', 0, 1)",
    )
    .bind(session::hash_token("expired-cookie"))
    .bind(user_id)
    .execute(&db.pool)
    .await?;

    for cookie in ["expired-cookie", "never-issued", ""] {
        let res = send(&app, with_cookie(Method::GET, "/api/auth/session", cookie)).await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{cookie:?}");
        assert_eq!(res.body, UNAUTHORIZED);
    }
    let res = send(&app, Request::get("/api/auth/session").body(Body::empty())?).await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);

    // A successful login sweeps expired rows.
    assert_eq!(session_count(db).await?, 1);
    login(&app).await?;
    let left: String = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&db.pool)
        .await?;
    assert_ne!(left, session::hash_token("expired-cookie"));
    assert_eq!(session_count(db).await?, 1);
    Ok(())
}

async fn protected_api(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    // Signed out: every non-public /api path is 401, unknown ones included (no 404 leak).
    for (method, path) in [
        (Method::GET, "/api"),
        (Method::GET, "/api/"),
        (Method::GET, "/api/nope"),
        (Method::POST, "/api/nope"),
        (Method::POST, "/api/auth/logout"),
        (Method::POST, "/api/test/write"),
    ] {
        let res = send(
            &app,
            Request::builder()
                .method(&method)
                .uri(path)
                .body(Body::empty())?,
        )
        .await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert_eq!(res.body, UNAUTHORIZED, "{path}");
        assert_eq!(
            res.header("content-type"),
            Some("application/json; charset=utf-8")
        );
    }
    // Public routes.
    let res = send(&app, Request::get("/api/version").body(Body::empty())?).await?;
    assert_eq!(res.status, StatusCode::OK);
    let res = send(&app, Request::get("/healthz").body(Body::empty())?).await?;
    assert_eq!(res.status, StatusCode::OK);
    // Wrong method on a public route keeps the JSON 405.
    let res = send(&app, Request::post("/api/version").body(Body::empty())?).await?;
    assert_eq!(res.status, StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(res.body, r#"{"error":"method not allowed"}"#);

    // Signed in: unknown /api paths are a plain 404.
    let (value, _) = login(&app).await?;
    let res = send(&app, with_cookie(Method::GET, "/api/nope", &value)).await?;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.body, r#"{"error":"not found"}"#);
    Ok(())
}

async fn csrf(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    let (value, token) = login(&app).await?;
    let wrong_len = format!("{token}x");
    let mut flipped = token.clone().into_bytes();
    flipped[0] = if flipped[0] == b'A' { b'B' } else { b'A' };
    let flipped = String::from_utf8(flipped)?;

    for (header, want) in [
        (None, StatusCode::FORBIDDEN),
        (Some(""), StatusCode::FORBIDDEN),
        (Some(flipped.as_str()), StatusCode::FORBIDDEN),
        (Some(wrong_len.as_str()), StatusCode::FORBIDDEN),
        (Some(token.as_str()), StatusCode::OK),
    ] {
        for method in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            let mut req = with_cookie(method.clone(), "/api/test/write", &value);
            if let Some(h) = header {
                req.headers_mut().insert("x-csrf-token", h.parse()?);
            }
            let res = send(&app, req).await?;
            // PUT/PATCH/DELETE pass CSRF and then hit the route's 405.
            let want = match (want, &method) {
                (StatusCode::OK, m) if m != Method::POST => StatusCode::METHOD_NOT_ALLOWED,
                (w, _) => w,
            };
            assert_eq!(res.status, want, "{method} {header:?}");
            if want == StatusCode::FORBIDDEN {
                assert_eq!(res.body, BAD_CSRF);
                assert!(!res.body.contains(&token));
            }
        }
    }
    // Safe methods need no header.
    for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
        let res = send(
            &app,
            with_cookie(method.clone(), "/api/auth/session", &value),
        )
        .await?;
        assert_ne!(res.status, StatusCode::FORBIDDEN, "{method}");
        assert_ne!(res.status, StatusCode::UNAUTHORIZED, "{method}");
    }
    Ok(())
}

async fn authorization_header_skips_cookie(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    let (value, csrf) = login(&app).await?;
    let mut req = with_cookie(Method::POST, "/api/test/write", &value);
    req.headers_mut().insert("x-csrf-token", csrf.parse()?);
    req.headers_mut()
        .insert("authorization", "Bearer hl_unknown".parse()?);
    let res = send(&app, req).await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    // Public routes stay reachable.
    let mut req = Request::get("/api/version").body(Body::empty())?;
    req.headers_mut()
        .insert("authorization", "Bearer hl_unknown".parse()?);
    assert_eq!(send(&app, req).await?.status, StatusCode::OK);
    Ok(())
}

async fn login_validation(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    for (body, fields) in [
        // serde reads an empty array as a struct with every field missing.
        (
            "[]",
            serde_json::json!({ "email": "required", "password": "required" }),
        ),
        (
            r#"{}"#,
            serde_json::json!({ "email": "required", "password": "required" }),
        ),
        (
            r#"{"email":"  ","password":"x"}"#,
            serde_json::json!({ "email": "required" }),
        ),
        (
            r#"{"email":"a@b","password":""}"#,
            serde_json::json!({ "password": "required" }),
        ),
    ] {
        let res = send(&app, login_req(body)).await?;
        assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(
            res.json()?,
            serde_json::json!({ "error": "validation failed", "fields": fields }),
            "{body}"
        );
    }
    for body in ["not json", r#"{"email":1,"password":"x"}"#, "null"] {
        let res = send(&app, login_req(body)).await?;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(res.body, r#"{"error":"invalid JSON body"}"#);
    }
    Ok(())
}

async fn login_hardening(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db, false)?;
    let body = creds(EMAIL, PASSWORD);

    // Not JSON: 415, before the body is even parsed.
    for ct in [
        None,
        Some("text/plain"),
        Some("application/x-www-form-urlencoded"),
        Some("application/jsonx"),
    ] {
        let mut req = login_req(&body);
        req.headers_mut().remove("content-type");
        if let Some(ct) = ct {
            req.headers_mut().insert("content-type", ct.parse()?);
        }
        let res = send(&app, req).await?;
        assert_eq!(res.status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{ct:?}");
        assert_eq!(
            res.body,
            r#"{"error":"content type must be application/json"}"#
        );
    }
    let mut req = login_req(&body);
    req.headers_mut()
        .insert("content-type", "Application/JSON; charset=utf-8".parse()?);
    assert_eq!(send(&app, req).await?.status, StatusCode::OK);

    // Origin: authority must equal Host; the scheme is not compared.
    for (origin, want) in [
        ("http://ledger.example:8080", StatusCode::OK),
        ("https://LEDGER.example:8080", StatusCode::OK),
        ("http://evil.example:8080", StatusCode::FORBIDDEN),
        ("http://ledger.example", StatusCode::FORBIDDEN),
        ("http://ledger.example:8081", StatusCode::FORBIDDEN),
        ("http://ledger.example:8080.evil", StatusCode::FORBIDDEN),
        ("null", StatusCode::FORBIDDEN),
        ("", StatusCode::FORBIDDEN),
    ] {
        let mut req = login_req(&body);
        req.headers_mut().insert("origin", origin.parse()?);
        let res = send(&app, req).await?;
        assert_eq!(res.status, want, "{origin:?}");
        if want == StatusCode::FORBIDDEN {
            assert_eq!(res.body, r#"{"error":"origin not allowed"}"#);
            assert_eq!(res.header("set-cookie"), None);
        }
    }
    Ok(())
}

async fn reset(db: &Db) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM users").execute(&db.pool).await?;
    Ok(())
}

// --- SQLite: one temp file per test ---------------------------------------------------------

macro_rules! sqlite_test {
    ($name:ident, $scenario:ident) => {
        #[tokio::test]
        async fn $name() -> TestResult {
            let tmp = TempDir::new(stringify!($name));
            let url = format!("sqlite://{}", tmp.0.join("t.db").display());
            let db = Db::connect(&url, Duration::from_secs(2)).await?;
            db.migrate().await?;
            let result = $scenario(&db).await;
            db.close().await;
            result
        }
    };
}

sqlite_test!(login_session_and_logout, login_session_logout);
sqlite_test!(
    cookie_is_secure_behind_tls_proxy,
    secure_cookie_behind_tls_proxy
);
sqlite_test!(wrong_password_and_unknown_email_are_401, bad_credentials);
sqlite_test!(
    expired_and_unknown_cookies_are_401,
    expired_and_unknown_sessions
);
sqlite_test!(api_is_protected_except_public_routes, protected_api);
sqlite_test!(csrf_required_for_cookie_writes, csrf);
sqlite_test!(
    authorization_header_never_falls_back_to_cookie,
    authorization_header_skips_cookie
);
sqlite_test!(login_missing_fields_are_422, login_validation);
sqlite_test!(login_requires_json_and_same_origin, login_hardening);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_session_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        login_session_logout(&db).await?;
        secure_cookie_behind_tls_proxy(&db).await?;
        bad_credentials(&db).await?;
        expired_and_unknown_sessions(&db).await?;
        protected_api(&db).await?;
        csrf(&db).await?;
        authorization_header_skips_cookie(&db).await?;
        login_validation(&db).await?;
        login_hardening(&db).await?;
        reset(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
