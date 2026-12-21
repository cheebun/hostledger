//! HTTP surface: router, middleware, error envelope, `/api/version`, and the dashboard from
//! `HOSTLEDGER_DASHBOARD_DIR` (SPEC-core-dashboard).

pub mod error;
mod middleware;
mod spa;

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router, middleware as mw};
use tower_http::catch_panic::CatchPanicLayer;

use crate::config::Config;
use crate::db::Db;
pub use error::AppError;

/// Baseline Content-Security-Policy required by SPEC-foundation; the dashboard's script hashes
/// are appended to `script-src` when one is configured.
pub const BASE_CSP: &str = "default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub config: Arc<Config>,
    /// Sent on every response: `BASE_CSP` plus the dashboard's inline-script hashes.
    pub csp: HeaderValue,
    dashboard: Option<Arc<spa::Dashboard>>,
    /// Who references catalog entries; `catalogs::usage::REFS` outside tests.
    pub catalog_usage: &'static [crate::catalogs::usage::Usage],
    /// Tables the due-date sweep visits; `pricing::due::TABLES` outside tests.
    pub due_tables: &'static [crate::pricing::due::DueTable],
    /// Exchange-rate fetcher for `HOSTLEDGER_RATES_URL`; one per process.
    pub rates: Arc<crate::pricing::rates::Fetcher>,
    /// Whois lookups for `HOSTLEDGER_WHOIS_URL`; one per process, run only on request.
    pub whois: Arc<crate::extras::whois::Lookup>,
    /// Never held across an `.await`.
    pub(crate) throttle: Arc<Mutex<crate::auth::limiter::LoginThrottle>>,
}

impl AppState {
    /// Fails if `HOSTLEDGER_DASHBOARD_DIR` is set but lacks the shell or a valid hashes file.
    pub fn new(db: Db, config: Arc<Config>) -> anyhow::Result<Self> {
        let (dashboard, csp) = match &config.dashboard_dir {
            Some(dir) => {
                let (dashboard, csp) = spa::load(dir)?;
                (Some(Arc::new(dashboard)), csp)
            }
            None => (None, HeaderValue::from_static(BASE_CSP)),
        };
        Ok(Self {
            db,
            csp,
            dashboard,
            catalog_usage: crate::catalogs::usage::REFS,
            due_tables: crate::pricing::due::TABLES,
            rates: Arc::new(crate::pricing::rates::Fetcher::new(
                config.rates_url.clone(),
            )),
            whois: Arc::new(crate::extras::whois::Lookup::new(config.whois_url.clone())),
            throttle: Arc::default(),
            config,
        })
    }
}

/// The full app: routes plus middleware.
pub fn router(state: AppState) -> Router {
    with_middleware(routes(), state)
}

/// Routes without middleware or state; tests may add routes before `with_middleware`.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/api/version", get(version))
        .merge(crate::auth::handlers::routes())
        .merge(crate::catalogs::handlers::routes())
        .merge(crate::pricing::handlers::routes())
        .merge(crate::servers::handlers::routes())
        .merge(crate::domains::handlers::routes())
        .merge(crate::misc::handlers::routes())
        .merge(crate::extras::handlers::routes())
        .fallback(fallback)
        .method_not_allowed_fallback(method_not_allowed)
}

/// Wrong method on an existing route: JSON under `/api` (error contract), axum's empty 405 elsewhere.
/// axum adds the `Allow` header to either response.
async fn method_not_allowed(req: Request) -> Response {
    let path = req.uri().path();
    if path == "/api" || path.starts_with("/api/") {
        return error::json_error(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }
    StatusCode::METHOD_NOT_ALLOWED.into_response()
}

/// The single catch-all; nested routers without a fallback inherit it.
async fn fallback(State(app): State<AppState>, req: Request) -> Response {
    let path = req.uri().path();
    if path == "/api" || path.starts_with("/api/") {
        return AppError::NotFound.into_response();
    }
    spa::serve(app.dashboard.as_deref(), req).await
}

/// Public: the dashboard checks compatibility before login.
async fn version() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "name": "hostledger-core", "version": crate::VERSION }))
}

/// Outermost first: security headers (so panic 500s get them too), panic -> 500 JSON, then the
/// `/api` auth guard (public-route list, principal, CSRF), which also covers the fallback.
pub fn with_middleware(r: Router<AppState>, state: AppState) -> Router {
    r.layer(mw::from_fn_with_state(
        state.clone(),
        crate::auth::principal::guard,
    ))
    .layer(CatchPanicLayer::custom(middleware::panic_response))
    .layer(mw::from_fn_with_state(
        state.clone(),
        middleware::security_headers,
    ))
    .with_state(state)
}

/// Serves until `shutdown` resolves, then stops accepting and lets in-flight
/// requests finish for at most `drain` before returning.
pub async fn serve(
    listener: tokio::net::TcpListener,
    app: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
    drain: Duration,
) -> std::io::Result<()> {
    let (signalled_tx, signalled_rx) = tokio::sync::oneshot::channel();
    // The peer address is the login limiters' key (see `auth::client_ip`).
    let server = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown.await;
        let _ = signalled_tx.send(());
    })
    .into_future();
    tokio::pin!(server);
    tokio::select! {
        r = &mut server => return r,
        _ = signalled_rx => {}
    }
    match tokio::time::timeout(drain, &mut server).await {
        Ok(r) => r,
        Err(_) => {
            tracing::warn!(
                ?drain,
                "in-flight requests still running after drain timeout, exiting"
            );
            Ok(())
        }
    }
}

async fn healthz(State(app): State<AppState>) -> (StatusCode, &'static str) {
    // The 2 s cap keeps the probe answering even when every pool connection is busy.
    match tokio::time::timeout(Duration::from_secs(2), app.db.ping()).await {
        Ok(Ok(())) => (StatusCode::OK, "ok\n"),
        _ => (StatusCode::SERVICE_UNAVAILABLE, "unhealthy\n"),
    }
}
