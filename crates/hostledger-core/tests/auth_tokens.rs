//! auth Task 4: API tokens (create / list / revoke, Bearer, `last_used_at`) and password change.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::routing::post;
use hostledger_core::auth::{session, tokens, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

const EMAIL: &str = "owner@example.com";
const PASSWORD: &str = "correct horse battery";
const HOST: &str = "ledger.example:8080";
const UNAUTHORIZED: &str = r#"{"error":"unauthorized"}"#;
const SESSION_REQUIRED: &str = r#"{"error":"session required"}"#;
const BAD_CSRF: &str = r#"{"error":"csrf token missing or invalid"}"#;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-tokens-{tag}-{}-{nanos}",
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

/// Owner at bcrypt cost 4 so tests stay fast.
async fn seed(db: &Db) -> R<i64> {
    sqlx::query("DELETE FROM users").execute(&db.pool).await?;
    users::create(db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    Ok(users::owner(db).await?.ok_or("no user")?.id)
}

/// The full app plus one ordinary protected, unsafe route.
fn app(db: &Db) -> R<Router> {
    let cfg = Config::from_lookup(|_| None)?;
    let state = AppState::new(db.clone(), Arc::new(cfg))?;
    let routes = http::routes().route("/api/test/write", post(|| async { "written" }));
    Ok(http::with_middleware(routes, state))
}

struct Res {
    status: StatusCode,
    body: String,
}

impl Res {
    fn json(&self) -> Result<Value, serde_json::Error> {
        serde_json::from_str(&self.body)
    }
}

async fn send(app: &Router, req: Request<Body>) -> R<Res> {
    let res = app.clone().oneshot(req).await?;
    let status = res.status();
    let bytes = res.into_body().collect().await?.to_bytes();
    Ok(Res {
        status,
        body: String::from_utf8(bytes.to_vec())?,
    })
}

/// Who sends a request.
#[derive(Clone, Copy)]
enum As<'a> {
    Nobody,
    /// Cookie value and, for unsafe methods, the CSRF header.
    Session(&'a Sess, bool),
    /// A raw `Authorization` header value.
    Auth(&'a str),
}

struct Sess {
    cookie: String,
    csrf: String,
}

fn req(method: Method, path: &str, who: As, body: Option<&str>) -> Request<Body> {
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
        As::Auth(v) => b = b.header("authorization", v),
    }
    if body.is_some() {
        b = b.header("content-type", "application/json");
    }
    b.body(Body::from(body.unwrap_or_default().to_owned()))
        .unwrap()
}

fn bearer(token: &str) -> String {
    format!("Bearer {token}")
}

async fn login_with(app: &Router, password: &str) -> R<Res> {
    let body = json!({ "email": EMAIL, "password": password }).to_string();
    send(
        app,
        req(Method::POST, "/api/auth/login", As::Nobody, Some(&body)),
    )
    .await
}

/// Logs in and returns the session (cookie + CSRF), read from `Set-Cookie`.
async fn sign_in(app: &Router) -> R<Sess> {
    let body = json!({ "email": EMAIL, "password": PASSWORD }).to_string();
    let res = app
        .clone()
        .oneshot(req(
            Method::POST,
            "/api/auth/login",
            As::Nobody,
            Some(&body),
        ))
        .await?;
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("hostledger_session="))
        .and_then(|s| s.split(';').next())
        .ok_or("no set-cookie")?
        .to_owned();
    let bytes = res.into_body().collect().await?.to_bytes();
    let v: Value = serde_json::from_slice(&bytes)?;
    let csrf = v["csrf_token"].as_str().ok_or("no csrf")?.to_owned();
    Ok(Sess { cookie, csrf })
}

/// POST /api/tokens as `s`; returns the 201 body.
async fn create_token(app: &Router, s: &Sess, name: &str) -> R<Value> {
    let body = json!({ "name": name }).to_string();
    let res = send(
        app,
        req(
            Method::POST,
            "/api/tokens",
            As::Session(s, true),
            Some(&body),
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::CREATED, "{}", res.body);
    Ok(res.json()?)
}

async fn last_used(db: &Db, id: i64) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT last_used_at FROM api_tokens WHERE id = $1")
        .bind(id)
        .fetch_one(&db.pool)
        .await
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

// --- scenarios, shared by the SQLite tests and the PG suite ---------------------------------

async fn token_lifecycle(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;

    // Signed out and without CSRF.
    let res = send(&app, req(Method::GET, "/api/tokens", As::Nobody, None)).await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.body, UNAUTHORIZED);
    let res = send(
        &app,
        req(
            Method::POST,
            "/api/tokens",
            As::Session(&s, false),
            Some(r#"{"name":"ci"}"#),
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    assert_eq!(res.body, BAD_CSRF);

    // Create: the token is shown once, the name trimmed; only its SHA-256 is stored.
    let created = create_token(&app, &s, "  ci  ").await?;
    let obj = created.as_object().ok_or("object")?;
    let mut keys: Vec<_> = obj.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["created_at", "id", "name", "token"]);
    assert_eq!(created["name"], "ci");
    let id = created["id"].as_i64().ok_or("id")?;
    let token = created["token"].as_str().ok_or("token")?.to_owned();
    let rest = token.strip_prefix("hl_").ok_or("prefix")?;
    assert_eq!(rest.len(), 43, "{token}");
    assert!(
        rest.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    );
    let stored: String = sqlx::query_scalar("SELECT token_hash FROM api_tokens WHERE id = $1")
        .bind(id)
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(stored, session::hash_token(&token));

    let second = create_token(&app, &s, "backup").await?;
    let second_id = second["id"].as_i64().ok_or("id")?;
    assert!(second_id > id);

    // List: ordered by id, never the token or its hash.
    let res = send(
        &app,
        req(Method::GET, "/api/tokens", As::Session(&s, false), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        res.json()?,
        json!([
            { "id": id, "name": "ci", "created_at": created["created_at"], "last_used_at": null },
            { "id": second_id, "name": "backup", "created_at": second["created_at"], "last_used_at": null },
        ])
    );
    assert!(!res.body.contains(&token) && !res.body.contains(&stored));

    // Bearer reaches an ordinary protected write without CSRF and without a cookie.
    let auth = bearer(&token);
    let res = send(
        &app,
        req(Method::POST, "/api/test/write", As::Auth(&auth), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK, "{}", res.body);
    assert_eq!(res.body, "written");
    let res = send(&app, req(Method::GET, "/api/nope", As::Auth(&auth), None)).await?;
    assert_eq!(res.status, StatusCode::NOT_FOUND);

    // Revoke: 204, then that token is 401 and the other one still works.
    let path = format!("/api/tokens/{id}");
    let res = send(
        &app,
        req(Method::DELETE, &path, As::Session(&s, false), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    let res = send(
        &app,
        req(Method::DELETE, &path, As::Session(&s, true), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
    assert!(res.body.is_empty());
    let res = send(
        &app,
        req(Method::POST, "/api/test/write", As::Auth(&auth), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.body, UNAUTHORIZED);
    let other = bearer(second["token"].as_str().ok_or("token")?);
    let res = send(
        &app,
        req(Method::POST, "/api/test/write", As::Auth(&other), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK);

    // Unknown, already revoked and non-numeric ids are 404.
    for path in [
        path.as_str(),
        "/api/tokens/999999",
        "/api/tokens/abc",
        "/api/tokens/-1",
    ] {
        let res = send(&app, req(Method::DELETE, path, As::Session(&s, true), None)).await?;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(res.body, r#"{"error":"not found"}"#, "{path}");
    }
    Ok(())
}

async fn other_users_token_is_404(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;
    users::create(db, "other@example.com", "x").await?;
    let other = users::find_by_email(db, "other@example.com")
        .await?
        .ok_or("other")?
        .id;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO api_tokens (user_id, name, token_hash, created_at) \
         VALUES ($1, 'theirs', 'h', 0) RETURNING id",
    )
    .bind(other)
    .fetch_one(&db.pool)
    .await?;
    let res = send(
        &app,
        req(
            Method::DELETE,
            &format!("/api/tokens/{id}"),
            As::Session(&s, true),
            None,
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(left, 1);
    // Nor is it listed, and the same name is free for the owner.
    let res = send(
        &app,
        req(Method::GET, "/api/tokens", As::Session(&s, false), None),
    )
    .await?;
    assert_eq!(res.json()?, json!([]));
    create_token(&app, &s, "theirs").await?;
    Ok(())
}

async fn token_names(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;
    // 64 two-byte characters (128 bytes) is fine: the limit counts characters.
    create_token(&app, &s, &"é".repeat(64)).await?;
    create_token(&app, &s, "ci").await?;

    let long = "a".repeat(65);
    let long_wide = "é".repeat(65);
    for (body, msg) in [
        (json!({ "name": "" }).to_string(), "required"),
        (json!({ "name": "   " }).to_string(), "required"),
        ("{}".to_owned(), "required"),
        (
            json!({ "name": long }).to_string(),
            "must be at most 64 characters",
        ),
        (
            json!({ "name": long_wide }).to_string(),
            "must be at most 64 characters",
        ),
        (json!({ "name": "ci" }).to_string(), "already in use"),
        (json!({ "name": " ci " }).to_string(), "already in use"),
    ] {
        let res = send(
            &app,
            req(
                Method::POST,
                "/api/tokens",
                As::Session(&s, true),
                Some(&body),
            ),
        )
        .await?;
        assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(
            res.json()?,
            json!({ "error": "validation failed", "fields": { "name": msg } }),
            "{body}"
        );
    }
    for body in ["not json", r#"{"name":1}"#, "null"] {
        let res = send(
            &app,
            req(
                Method::POST,
                "/api/tokens",
                As::Session(&s, true),
                Some(body),
            ),
        )
        .await?;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(res.body, r#"{"error":"invalid JSON body"}"#);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(count, 2);
    Ok(())
}

async fn bearer_header_forms(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;
    let token = create_token(&app, &s, "ci").await?["token"]
        .as_str()
        .ok_or("token")?
        .to_owned();
    let rest = token.strip_prefix("hl_").ok_or("prefix")?;

    for (header, ok) in [
        (format!("Bearer {token}"), true),
        (format!("bearer {token}"), true),
        (format!("BEARER {token}"), true),
        ("Bearer".to_owned(), false),
        ("Bearer ".to_owned(), false),
        ("Bearer hl_".to_owned(), false),
        (format!("Bearer xx_{rest}"), false),
        (format!("Bearer {rest}"), false),
        (format!("Basic {token}"), false),
        (format!("Bearer {token}x"), false),
        (token.clone(), false),
        ("Bearer hl_unknown".to_owned(), false),
    ] {
        let res = send(
            &app,
            req(Method::POST, "/api/test/write", As::Auth(&header), None),
        )
        .await?;
        let want = if ok {
            StatusCode::OK
        } else {
            StatusCode::UNAUTHORIZED
        };
        assert_eq!(res.status, want, "{header:?}");
        if !ok {
            assert_eq!(res.body, UNAUTHORIZED);
        }
    }

    // With the header present the cookie is never used, even a valid one with CSRF.
    let mut r = req(Method::POST, "/api/test/write", As::Session(&s, true), None);
    r.headers_mut().insert("authorization", "Basic x".parse()?);
    assert_eq!(send(&app, r).await?.status, StatusCode::UNAUTHORIZED);
    Ok(())
}

async fn bearer_needs_session_routes(db: &Db) -> TestResult {
    let user_id = seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;
    let created = create_token(&app, &s, "ci").await?;
    let id = created["id"].as_i64().ok_or("id")?;
    let auth = bearer(created["token"].as_str().ok_or("token")?);
    let pw = json!({ "current_password": PASSWORD, "new_password": "brand new pass" }).to_string();

    let item = format!("/api/tokens/{id}");
    for (method, path, body) in [
        (Method::GET, "/api/tokens", None),
        (Method::POST, "/api/tokens", Some(r#"{"name":"minted"}"#)),
        (Method::DELETE, item.as_str(), None),
        (Method::PUT, "/api/auth/password", Some(pw.as_str())),
        (Method::POST, "/api/auth/logout", None),
    ] {
        let res = send(&app, req(method.clone(), path, As::Auth(&auth), body)).await?;
        assert_eq!(res.status, StatusCode::FORBIDDEN, "{method} {path}");
        assert_eq!(res.body, SESSION_REQUIRED, "{method} {path}");
    }
    // Nothing changed: one token, same password, session alive.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_tokens")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(count, 1);
    let user = users::find_by_id(db, user_id).await?.ok_or("user")?;
    assert!(bcrypt::verify(PASSWORD, &user.password_hash)?);
    let res = send(
        &app,
        req(
            Method::GET,
            "/api/auth/session",
            As::Session(&s, false),
            None,
        ),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK);

    // The session endpoint reports sessions only.
    let res = send(
        &app,
        req(Method::GET, "/api/auth/session", As::Auth(&auth), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.body, UNAUTHORIZED);
    Ok(())
}

async fn last_used_at_throttled(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let s = sign_in(&app).await?;
    let created = create_token(&app, &s, "ci").await?;
    let id = created["id"].as_i64().ok_or("id")?;
    let auth = bearer(created["token"].as_str().ok_or("token")?);
    let call = || {
        send(
            &app,
            req(Method::POST, "/api/test/write", As::Auth(&auth), None),
        )
    };
    assert_eq!(last_used(db, id).await?, None);

    // First use writes it.
    let before = unix_now();
    assert_eq!(call().await?.status, StatusCode::OK);
    let first = last_used(db, id).await?.ok_or("not written")?;
    assert!(first >= before && first <= unix_now(), "{first}");

    // Within 60 s it is not written again.
    let recent = unix_now() - 30;
    sqlx::query("UPDATE api_tokens SET last_used_at = $1 WHERE id = $2")
        .bind(recent)
        .bind(id)
        .execute(&db.pool)
        .await?;
    assert_eq!(call().await?.status, StatusCode::OK);
    assert_eq!(last_used(db, id).await?, Some(recent));

    // Older than 60 s: written again.
    sqlx::query("UPDATE api_tokens SET last_used_at = $1 WHERE id = $2")
        .bind(unix_now() - 61)
        .bind(id)
        .execute(&db.pool)
        .await?;
    let before = unix_now();
    assert_eq!(call().await?.status, StatusCode::OK);
    assert!(last_used(db, id).await?.ok_or("gone")? >= before);

    // The repository with an injected clock: once, then not again until 60 s have passed.
    sqlx::query("UPDATE api_tokens SET last_used_at = NULL WHERE id = $1")
        .bind(id)
        .execute(&db.pool)
        .await?;
    let t = 1_000_000;
    assert!(tokens::touch(db, id, t).await?);
    assert!(!tokens::touch(db, id, t).await?);
    assert!(!tokens::touch(db, id, t + 59).await?);
    assert!(!tokens::touch(db, id, t + 60).await?);
    assert_eq!(last_used(db, id).await?, Some(t));
    assert!(tokens::touch(db, id, t + 61).await?);
    assert_eq!(last_used(db, id).await?, Some(t + 61));

    // The list shows it.
    let res = send(
        &app,
        req(Method::GET, "/api/tokens", As::Session(&s, false), None),
    )
    .await?;
    assert_eq!(res.json()?[0]["last_used_at"], t + 61);
    Ok(())
}

async fn password_change(db: &Db) -> TestResult {
    seed(db).await?;
    let app = app(db)?;
    let current = sign_in(&app).await?;
    let other = sign_in(&app).await?;
    let token = create_token(&app, &current, "ci").await?["token"]
        .as_str()
        .ok_or("token")?
        .to_owned();
    let put = |s: &Sess, csrf: bool, body: &str| {
        req(
            Method::PUT,
            "/api/auth/password",
            As::Session(s, csrf),
            Some(body),
        )
    };
    let change =
        |cur: &str, new: &str| json!({ "current_password": cur, "new_password": new }).to_string();
    let session_ok = |s: &Sess| {
        send(
            &app,
            req(
                Method::GET,
                "/api/auth/session",
                As::Session(s, false),
                None,
            ),
        )
    };

    let res = send(
        &app,
        put(&current, false, &change(PASSWORD, "brand new pass")),
    )
    .await?;
    assert_eq!(res.status, StatusCode::FORBIDDEN);
    assert_eq!(res.body, BAD_CSRF);

    let new_msg = "must be 8 to 72 bytes";
    for (body, fields) in [
        (
            change("wrong password", "brand new pass"),
            json!({ "current_password": "incorrect" }),
        ),
        (
            change("", "brand new pass"),
            json!({ "current_password": "incorrect" }),
        ),
        (
            change(PASSWORD, "seven77"),
            json!({ "new_password": new_msg }),
        ),
        (
            change(PASSWORD, &"a".repeat(73)),
            json!({ "new_password": new_msg }),
        ),
        // 37 two-byte characters = 74 bytes: the limit counts bytes.
        (
            change(PASSWORD, &"é".repeat(37)),
            json!({ "new_password": new_msg }),
        ),
        (
            change("wrong password", ""),
            json!({ "current_password": "incorrect", "new_password": new_msg }),
        ),
        (
            "{}".to_owned(),
            json!({ "current_password": "incorrect", "new_password": new_msg }),
        ),
    ] {
        let res = send(&app, put(&current, true, &body)).await?;
        assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(
            res.json()?,
            json!({ "error": "validation failed", "fields": fields }),
            "{body}"
        );
        assert!(!res.body.contains(PASSWORD));
    }
    let res = send(&app, put(&current, true, "not json")).await?;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    // Nothing changed yet.
    assert_eq!(session_ok(&other).await?.status, StatusCode::OK);

    // 72 bytes exactly is accepted.
    let new = "n".repeat(72);
    let res = send(&app, put(&current, true, &change(PASSWORD, &new))).await?;
    assert_eq!(res.status, StatusCode::NO_CONTENT, "{}", res.body);
    assert!(res.body.is_empty());

    assert_eq!(session_ok(&current).await?.status, StatusCode::OK);
    assert_eq!(session_ok(&other).await?.status, StatusCode::UNAUTHORIZED);
    // API tokens are not sessions; they survive.
    let auth = bearer(&token);
    let res = send(
        &app,
        req(Method::POST, "/api/test/write", As::Auth(&auth), None),
    )
    .await?;
    assert_eq!(res.status, StatusCode::OK);

    assert_eq!(
        login_with(&app, PASSWORD).await?.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(login_with(&app, &new).await?.status, StatusCode::OK);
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

sqlite_test!(create_list_use_and_revoke_tokens, token_lifecycle);
sqlite_test!(
    another_users_token_cannot_be_revoked,
    other_users_token_is_404
);
sqlite_test!(token_names_are_validated, token_names);
sqlite_test!(bearer_scheme_and_prefix_are_checked, bearer_header_forms);
sqlite_test!(
    bearer_is_refused_on_session_only_routes,
    bearer_needs_session_routes
);
sqlite_test!(
    last_used_at_written_at_most_once_a_minute,
    last_used_at_throttled
);
sqlite_test!(
    password_change_keeps_only_the_current_session,
    password_change
);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_tokens_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        token_lifecycle(&db).await?;
        other_users_token_is_404(&db).await?;
        token_names(&db).await?;
        bearer_header_forms(&db).await?;
        bearer_needs_session_routes(&db).await?;
        last_used_at_throttled(&db).await?;
        password_change(&db).await?;
        reset(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
