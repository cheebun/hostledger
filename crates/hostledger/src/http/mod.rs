//! HTTP surface: router, middleware, error envelope (Task 5), embedded SPA (Task 6), licence (Task 7).

pub mod error;
mod middleware;
mod spa;

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Router, middleware as mw};
use tower_http::catch_panic::CatchPanicLayer;

use crate::config::Config;
use crate::db::Db;
pub use error::AppError;

/// Baseline Content-Security-Policy required by SPEC-foundation; the build's script hashes
/// are appended to `script-src`.
pub const BASE_CSP: &str = "default-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub config: Arc<Config>,
    /// Sent on every response: `BASE_CSP` plus the web build's inline-script hashes.
    pub csp: HeaderValue,
}

impl AppState {
    /// Fails if the embedded web build lacks the shell or a valid hashes file.
    pub fn new(db: Db, config: Arc<Config>) -> anyhow::Result<Self> {
        Ok(Self {
            db,
            config,
            csp: spa::csp()?,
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
        .fallback(fallback)
}

/// The single catch-all; nested routers without a fallback inherit it.
async fn fallback(method: Method, uri: Uri) -> Response {
    let path = uri.path();
    if path == "/api" || path.starts_with("/api/") {
        return AppError::NotFound.into_response();
    }
    spa::serve(&method, path)
}

/// Outermost first: security headers (so panic 500s get them too), then panic -> 500 JSON.
pub fn with_middleware(r: Router<AppState>, state: AppState) -> Router {
    r.layer(CatchPanicLayer::custom(middleware::panic_response))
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
    let server = axum::serve(listener, app)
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
