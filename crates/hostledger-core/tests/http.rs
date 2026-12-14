//! Task 5: HTTP core — healthz, /api 404 envelope, panic -> 500, security headers, shutdown.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppError, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// Baseline policy from SPEC-foundation; sent as is when no dashboard is configured.
const EXPECTED_BASE_CSP: &str = "default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";
const JSON_TYPE: &str = "application/json; charset=utf-8";

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        Self(std::env::temp_dir().join(format!(
            "hostledger-http-{tag}-{}-{nanos}",
            std::process::id()
        )))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// SQLite temp file always; PG too when TEST_DATABASE_URL is set. Keep the TempDir alive.
async fn backends(tag: &str) -> Result<Vec<(Db, Option<TempDir>)>, Box<dyn std::error::Error>> {
    let tmp = TempDir::new(tag);
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let mut out = vec![(Db::connect(&url, Duration::from_secs(2)).await?, Some(tmp))];
    match std::env::var("TEST_DATABASE_URL") {
        Ok(url) => out.push((Db::connect(&url, Duration::from_secs(10)).await?, None)),
        Err(_) => eprintln!("skipping PG variant: TEST_DATABASE_URL is unset"),
    }
    Ok(out)
}

fn state(db: Db, behind_tls_proxy: bool) -> Result<AppState, Box<dyn std::error::Error>> {
    let cfg = Config::from_lookup(|k| {
        (k == "HOSTLEDGER_BEHIND_TLS_PROXY" && behind_tls_proxy).then(|| "1".to_owned())
    })?;
    Ok(AppState::new(db, Arc::new(cfg))?)
}

/// Full middleware stack plus test-only routes.
fn app(state: AppState) -> Router {
    let routes = http::routes()
        .route("/panic", get(|| async { panic!("boom") }))
        .route(
            "/sleep/{ms}",
            get(
                |axum::extract::Path(ms): axum::extract::Path<u64>| async move {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    "slept"
                },
            ),
        );
    http::with_middleware(routes, state)
}

async fn call(app: &Router, path: &str) -> Result<(Response, String), Box<dyn std::error::Error>> {
    let res = app
        .clone()
        .oneshot(Request::get(path).body(Body::empty())?)
        .await?;
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await?.to_bytes();
    Ok((
        Response::from_parts(parts, Body::empty()),
        String::from_utf8(bytes.to_vec())?,
    ))
}

fn header<'a>(res: &'a Response, name: &str) -> Option<&'a str> {
    res.headers().get(name).and_then(|v| v.to_str().ok())
}

fn assert_security_headers(res: &Response, hsts: bool) {
    let want = [
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "same-origin"),
        ("cache-control", "no-store"),
    ];
    for (name, value) in want {
        assert_eq!(header(res, name), Some(value), "{name} on {}", res.status());
    }
    // No dashboard configured here, so no script hashes (tests/spa.rs covers them).
    assert_eq!(
        header(res, "content-security-policy"),
        Some(EXPECTED_BASE_CSP),
        "{}",
        res.status()
    );
    let got = header(res, "strict-transport-security");
    assert_eq!(got, hsts.then_some("max-age=31536000"), "{}", res.status());
}

#[tokio::test]
async fn healthz_ok_then_unhealthy_after_close() -> TestResult {
    for (db, _tmp) in backends("healthz").await? {
        let app = app(state(db.clone(), false)?);
        let (res, body) = call(&app, "/healthz").await?;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(body, "ok\n");
        assert!(header(&res, "content-type").is_some_and(|t| t.starts_with("text/plain")));

        db.close().await;
        let start = Instant::now();
        let (res, body) = call(&app, "/healthz").await?;
        assert!(
            start.elapsed() < Duration::from_millis(2500),
            "{:?}",
            start.elapsed()
        );
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body, "unhealthy\n");
        assert!(header(&res, "content-type").is_some_and(|t| t.starts_with("text/plain")));
    }
    Ok(())
}

#[tokio::test]
async fn api_unknown_routes_are_401_json_when_signed_out() -> TestResult {
    for (db, _tmp) in backends("api404").await? {
        let app = app(state(db.clone(), false)?);
        // Signed in they are 404 (tests/auth_session.rs); signed out the API is not mapped.
        for path in ["/api", "/api/", "/api/nope", "/api/a/b?x=1"] {
            let (res, body) = call(&app, path).await?;
            assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{path}");
            assert_eq!(header(&res, "content-type"), Some(JSON_TYPE), "{path}");
            assert_eq!(body, r#"{"error":"unauthorized"}"#, "{path}");
        }
        // Not under /api and no dashboard configured: the plain-text hint (tests/spa.rs covers it).
        for path in ["/apix", "/nope"] {
            let (res, body) = call(&app, path).await?;
            assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
            assert_eq!(
                header(&res, "content-type"),
                Some("text/plain; charset=utf-8"),
                "{path}"
            );
            assert_eq!(body, "UI not configured: set HOSTLEDGER_DASHBOARD_DIR\n");
        }
        db.close().await;
    }
    Ok(())
}

#[tokio::test]
async fn api_version_is_public_json() -> TestResult {
    let (db, _tmp) = backends("version").await?.swap_remove(0);
    let app = app(state(db.clone(), false)?);
    let (res, body) = call(&app, "/api/version").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(header(&res, "content-type"), Some("application/json"));
    let want = format!(
        r#"{{"name":"hostledger-core","version":"{}"}}"#,
        option_env!("HOSTLEDGER_VERSION").unwrap_or("dev")
    );
    assert_eq!(body, want);
    assert_eq!(
        hostledger_core::VERSION,
        option_env!("HOSTLEDGER_VERSION").unwrap_or("dev")
    );
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn wrong_method_on_api_route_is_405_json() -> TestResult {
    let (db, _tmp) = backends("api405").await?.swap_remove(0);
    let app = app(state(db.clone(), false)?);
    let res = app
        .clone()
        .oneshot(Request::post("/api/version").body(Body::empty())?)
        .await?;
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(header(&res, "allow"), Some("GET,HEAD"));
    assert_eq!(header(&res, "content-type"), Some(JSON_TYPE));
    assert_security_headers(&res, false);
    let body = res.into_body().collect().await?.to_bytes();
    assert_eq!(
        std::str::from_utf8(&body)?,
        r#"{"error":"method not allowed"}"#
    );

    // Non-/api routes keep axum's empty 405.
    let res = app
        .clone()
        .oneshot(Request::post("/healthz").body(Body::empty())?)
        .await?;
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(header(&res, "allow"), Some("GET,HEAD"));
    let body = res.into_body().collect().await?.to_bytes();
    assert!(body.is_empty());
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn security_headers_on_200_404_500() -> TestResult {
    for (db, _tmp) in backends("headers").await? {
        for tls in [false, true] {
            let app = app(state(db.clone(), tls)?);
            for (path, status) in [
                ("/healthz", StatusCode::OK),
                ("/api/nope", StatusCode::UNAUTHORIZED),
                ("/nope", StatusCode::NOT_FOUND),
                ("/api/version", StatusCode::OK),
                ("/panic", StatusCode::INTERNAL_SERVER_ERROR),
            ] {
                let (res, _) = call(&app, path).await?;
                assert_eq!(res.status(), status, "{path}");
                assert_security_headers(&res, tls);
            }
        }
        db.close().await;
    }
    Ok(())
}

#[tokio::test]
async fn panic_is_500_json_and_server_keeps_serving() -> TestResult {
    let (db, _tmp) = backends("panic").await?.swap_remove(0);
    let (addr, stop, server) =
        spawn(app(state(db.clone(), false)?), Duration::from_secs(1)).await?;

    let res = raw_get(addr, "/panic").await?;
    assert!(res.starts_with("HTTP/1.1 500"), "{res}");
    assert!(
        res.to_ascii_lowercase()
            .contains(&format!("content-type: {JSON_TYPE}")),
        "{res}"
    );
    assert!(
        res.ends_with(r#"{"error":"internal server error"}"#),
        "{res}"
    );
    assert!(!res.contains("boom"), "{res}");

    let res = raw_get(addr, "/healthz").await?;
    assert!(res.starts_with("HTTP/1.1 200"), "{res}");
    assert!(res.ends_with("ok\n"), "{res}");

    let _ = stop.send(());
    server.await??;
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn app_error_responses() -> TestResult {
    let fields = BTreeMap::from([
        ("name".to_owned(), "required".to_owned()),
        ("note".to_owned(), "bad \"quote\" \\ \n".to_owned()),
    ]);
    let cases = [
        (
            AppError::Validation(fields),
            StatusCode::UNPROCESSABLE_ENTITY,
            r#"{"error":"validation failed","fields":{"name":"required","note":"bad \"quote\" \\ \n"}}"#,
        ),
        (
            AppError::Validation(BTreeMap::new()),
            StatusCode::UNPROCESSABLE_ENTITY,
            r#"{"error":"validation failed","fields":{}}"#,
        ),
        (
            AppError::NotFound,
            StatusCode::NOT_FOUND,
            r#"{"error":"not found"}"#,
        ),
        (
            AppError::Internal(anyhow::anyhow!("db password=hunter2 leaked")),
            StatusCode::INTERNAL_SERVER_ERROR,
            r#"{"error":"internal server error"}"#,
        ),
    ];
    for (err, status, want) in cases {
        let res = err.into_response();
        assert_eq!(res.status(), status);
        assert_eq!(header(&res, "content-type"), Some(JSON_TYPE));
        let body = res.into_body().collect().await?.to_bytes();
        assert_eq!(std::str::from_utf8(&body)?, want);
    }
    Ok(())
}

#[tokio::test]
async fn shutdown_drains_in_flight_request() -> TestResult {
    let (db, _tmp) = backends("drain").await?.swap_remove(0);
    let (addr, stop, server) =
        spawn(app(state(db.clone(), false)?), Duration::from_secs(5)).await?;

    let slow = tokio::spawn(raw_get(addr, "/sleep/300"));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let _ = stop.send(());
    let res = slow.await??;
    assert!(
        res.starts_with("HTTP/1.1 200") && res.ends_with("slept"),
        "{res}"
    );
    tokio::time::timeout(Duration::from_secs(2), server).await???;
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn shutdown_gives_up_after_drain_timeout() -> TestResult {
    let (db, _tmp) = backends("draincap").await?.swap_remove(0);
    let (addr, stop, server) =
        spawn(app(state(db.clone(), false)?), Duration::from_millis(300)).await?;

    let _stuck = tokio::spawn(raw_get(addr, "/sleep/60000"));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let start = Instant::now();
    let _ = stop.send(());
    tokio::time::timeout(Duration::from_secs(2), server).await???;
    assert!(
        start.elapsed() >= Duration::from_millis(300),
        "{:?}",
        start.elapsed()
    );
    db.close().await;
    Ok(())
}

type Server = tokio::task::JoinHandle<std::io::Result<()>>;

async fn spawn(
    app: Router,
    drain: Duration,
) -> Result<(SocketAddr, tokio::sync::oneshot::Sender<()>, Server), Box<dyn std::error::Error>> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(http::serve(
        listener,
        app,
        async move {
            let _ = rx.await;
        },
        drain,
    ));
    Ok((addr, tx, server))
}

/// Minimal HTTP/1.1 GET over a blocking socket; returns the raw response.
async fn raw_get(addr: SocketAddr, path: &str) -> std::io::Result<String> {
    let req = format!("GET {path} HTTP/1.1\r\nHost: t\r\nConnection: close\r\n\r\n");
    tokio::task::spawn_blocking(move || {
        let mut s = std::net::TcpStream::connect(addr)?;
        s.write_all(req.as_bytes())?;
        let mut out = String::new();
        s.read_to_string(&mut out)?;
        Ok(out)
    })
    .await?
}
