//! `/api/misc`, `/api/misc/stats` and `/api/misc/{id}` (SPEC-services "HTTP API"). Auth and CSRF are enforced by
//! `auth::principal::guard`.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::model::{MiscInput, MiscRequest};
use super::repo::{self, Misc};
use crate::common::{id, list_params, price_json, stats_json};
use crate::http::error::parse_body;
use crate::http::{AppError, AppState};
use crate::pricing::dates::format_date;
use crate::pricing::{Rates, rates};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/misc", get(list).post(create))
        // A static segment, so it wins over `{id}`.
        .route("/api/misc/stats", get(stats))
        .route("/api/misc/{id}", get(read).put(update).delete(remove))
}

/// The request body: `400` for unparsable JSON, `422` for invalid fields.
fn input(body: &Bytes) -> Result<MiscInput, Response> {
    let req: MiscRequest = parse_body(body)?;
    req.validate()
        .map_err(|errs| AppError::Validation(errs).into_response())
}

async fn list(
    State(app): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, AppError> {
    let (status, limit, offset) = list_params(&q)?;
    let page = repo::list(&app.db, status, limit, offset).await?;
    let rates = rates::load(&app.db).await?;
    let items: Vec<Value> = page.items.iter().map(|m| misc_json(m, &rates)).collect();
    Ok(Json(json!({ "items": items, "total": page.total })).into_response())
}

/// Counts, and the active recurring misc services' sums ([`stats_json`]).
async fn stats(State(app): State<AppState>) -> Result<Response, AppError> {
    let stats = repo::stats(&app.db).await?;
    let rates = rates::load(&app.db).await?;
    Ok(Json(stats_json(
        stats.total,
        stats.active,
        &stats.recurring,
        &rates,
    )?)
    .into_response())
}

async fn read(
    State(app): State<AppState>,
    Path(raw_id): Path<String>,
) -> Result<Response, AppError> {
    let misc = repo::get(&app.db, id(&raw_id)?)
        .await?
        .ok_or(AppError::NotFound)?;
    respond(&app, StatusCode::OK, &misc).await
}

async fn create(State(app): State<AppState>, body: Bytes) -> Result<Response, AppError> {
    let input = match input(&body) {
        Ok(i) => i,
        Err(res) => return Ok(res),
    };
    let misc = repo::create(&app.db, &input).await?;
    respond(&app, StatusCode::CREATED, &misc).await
}

async fn update(
    State(app): State<AppState>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let id = id(&raw_id)?;
    let input = match input(&body) {
        Ok(i) => i,
        Err(res) => return Ok(res),
    };
    let misc = repo::update(&app.db, id, &input).await?;
    respond(&app, StatusCode::OK, &misc).await
}

async fn remove(
    State(app): State<AppState>,
    Path(raw_id): Path<String>,
) -> Result<Response, AppError> {
    if repo::delete(&app.db, id(&raw_id)?).await? {
        Ok(StatusCode::NO_CONTENT.into_response())
    } else {
        Err(AppError::NotFound)
    }
}

async fn respond(app: &AppState, status: StatusCode, m: &Misc) -> Result<Response, AppError> {
    let rates = rates::load(&app.db).await?;
    Ok((status, Json(misc_json(m, &rates))).into_response())
}

/// The misc service as the API returns it: stored fields, the provider as `{id, name}` or
/// `null`, and the shared price and computed-money fields.
fn misc_json(m: &Misc, rates: &Rates) -> Value {
    let i = &m.input;
    let mut v = json!({
        "id": m.id,
        "name": i.name,
        "provider": m.provider,
        "active": i.active,
        "owned_since": i.owned_since.map(format_date),
        "labels": m.labels,
        "ips": i.ips,
        "notes": i.notes,
        "created_at": m.created_at,
        "updated_at": m.updated_at,
    });
    if let Value::Object(m) = &mut v {
        m.extend(price_json(&i.price, i.original.as_ref(), rates));
    }
    v
}
