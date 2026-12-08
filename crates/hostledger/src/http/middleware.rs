//! Security headers on every response, and conversion of handler panics into a 500.

use std::any::Any;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::Response;

use super::AppState;
use super::error::{SERVER_ERROR_MSG, json_error};

pub async fn security_headers(State(app): State<AppState>, req: Request, next: Next) -> Response {
    // Hashed assets carry their own immutable cache policy, so they are not forced to no-store.
    let assets = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    if !assets {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    // HSTS only when HOSTLEDGER_BEHIND_TLS_PROXY is set: this binary never terminates TLS itself.
    if app.config.behind_tls_proxy {
        h.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    h.insert(header::CONTENT_SECURITY_POLICY, app.csp.clone());
    res
}

pub fn panic_response(err: Box<dyn Any + Send + 'static>) -> Response {
    let msg = err
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| err.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("<non-string panic>");
    tracing::error!(panic = msg, "handler panicked; returned 500");
    json_error(StatusCode::INTERNAL_SERVER_ERROR, SERVER_ERROR_MSG)
}
