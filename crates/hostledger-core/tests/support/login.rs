//! Shared by `auth_throttle` and `auth_log`: a seeded SQLite database and login requests from a given peer.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use hostledger_core::auth::users;
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

pub type TestResult = Result<(), Box<dyn std::error::Error>>;

pub const EMAIL: &str = "owner@example.com";
pub const PASSWORD: &str = "correct horse battery";
pub const HOST: &str = "ledger.example:8080";
pub const TOO_MANY: &str = r#"{"error":"too many attempts"}"#;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-throttle-{tag}-{}-{nanos}",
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

/// A migrated SQLite database with the owner seeded at bcrypt cost 4 (fast wrong-password checks).
pub async fn with_db<F, Fut>(tag: &str, f: F) -> TestResult
where
    F: FnOnce(Db) -> Fut,
    Fut: Future<Output = TestResult>,
{
    let tmp = TempDir::new(tag);
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    db.migrate().await?;
    users::create(&db, EMAIL, &bcrypt::hash(PASSWORD, 4)?).await?;
    let result = f(db.clone()).await;
    db.close().await;
    result
}

/// Each call has its own limiters.
pub fn app(db: &Db, behind_tls_proxy: bool) -> Result<Router, Box<dyn std::error::Error>> {
    let cfg = Config::from_lookup(|k| {
        (k == "HOSTLEDGER_BEHIND_TLS_PROXY" && behind_tls_proxy).then(|| "1".to_owned())
    })?;
    Ok(http::router(AppState::new(db.clone(), Arc::new(cfg))?))
}

pub struct Res {
    pub status: StatusCode,
    pub retry_after: Option<String>,
    pub body: String,
}

/// POST /api/auth/login from `peer`, as `into_make_service_with_connect_info` would see it.
pub async fn login(
    app: &Router,
    peer: &str,
    xff: Option<&str>,
    email: &str,
    password: &str,
) -> Result<Res, Box<dyn std::error::Error>> {
    let mut req = Request::post("/api/auth/login")
        .header("host", HOST)
        .header("content-type", "application/json");
    if let Some(xff) = xff {
        req = req.header("x-forwarded-for", xff);
    }
    let mut req = req.body(Body::from(
        serde_json::json!({ "email": email, "password": password }).to_string(),
    ))?;
    req.extensions_mut()
        .insert(ConnectInfo(SocketAddr::new(peer.parse()?, 40000)));
    let res = app.clone().oneshot(req).await?;
    let status = res.status();
    let retry_after = res
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = res.into_body().collect().await?.to_bytes();
    Ok(Res {
        status,
        retry_after,
        body: String::from_utf8(bytes.to_vec())?,
    })
}

pub fn assert_refused(res: &Res) {
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS, "{}", res.body);
    assert_eq!(res.body, TOO_MANY);
    let secs: u64 = res
        .retry_after
        .as_deref()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    assert!(
        (1..=60).contains(&secs),
        "Retry-After {:?}",
        res.retry_after
    );
}
