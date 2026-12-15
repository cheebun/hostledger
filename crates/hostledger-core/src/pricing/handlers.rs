//! `/api/currencies`, `/api/rates` and `/api/rates/refresh` (SPEC-pricing "HTTP API"). Auth and
//! CSRF are enforced by `auth::principal::guard`.

use std::collections::BTreeMap;
use std::time::Instant;

use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;

use super::rates::{self, Fetched};
use crate::http::error::{json_error, json_response};
use crate::http::{AppError, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/currencies", get(currencies))
        .route("/api/rates", get(list))
        .route("/api/rates/refresh", post(refresh))
}

async fn currencies(State(app): State<AppState>) -> Result<Response, AppError> {
    let stored = rates::load(&app.db).await?;
    Ok(Json(rates::currencies(stored.keys())).into_response())
}

async fn list(State(app): State<AppState>) -> Result<Response, AppError> {
    let meta = rates::meta(&app.db).await?;
    let stored: BTreeMap<String, String> = rates::load(&app.db)
        .await?
        .into_iter()
        .map(|(code, v)| (code, rates::format_e10(v)))
        .collect();
    Ok(Json(json!({
        "base": "USD",
        "enabled": app.rates.enabled(),
        "source_date": meta.source_date,
        "fetched_at": meta.fetched_at,
        "last_error_at": meta.last_error_at,
        "last_error": meta.last_error,
        "rates": stored,
    }))
    .into_response())
}

/// `202` and the fetch runs in the background; once a minute per process.
async fn refresh(State(app): State<AppState>) -> Response {
    if !app.rates.enabled() {
        return json_error(StatusCode::CONFLICT, "rate fetching is disabled");
    }
    if let Err(wait) = app.rates.claim_manual(Instant::now()) {
        let secs = (wait.as_secs() + u64::from(wait.subsec_nanos() > 0)).max(1);
        let mut res = json_error(
            StatusCode::TOO_MANY_REQUESTS,
            "refreshed less than a minute ago",
        );
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(secs));
        return res;
    }
    let (db, fetcher) = (app.db.clone(), app.rates.clone());
    tokio::spawn(async move {
        match fetcher.fetch(&db).await {
            Ok(Fetched::Busy) => tracing::info!("rate refresh: a fetch is already running"),
            Ok(_) => {}
            Err(e) => tracing::error!(error = %e, "rate refresh: database error"),
        }
    });
    json_response(StatusCode::ACCEPTED, json!({ "status": "started" }))
}
