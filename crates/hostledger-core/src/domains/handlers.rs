//! `/api/domains`, `/api/domains/stats` and `/api/domains/{id}` (SPEC-services "HTTP API"). Auth and CSRF are enforced by
//! `auth::principal::guard`.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::model::{DomainInput, DomainRequest, suffix};
use super::repo::{self, Domain};
use crate::common::{id, list_params, price_json, stats_json};
use crate::http::error::parse_body;
use crate::http::{AppError, AppState};
use crate::pricing::dates::format_date;
use crate::pricing::{Rates, rates};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/domains", get(list).post(create))
        // A static segment, so it wins over `{id}`.
        .route("/api/domains/stats", get(stats))
        .route("/api/domains/{id}", get(read).put(update).delete(remove))
}

/// The request body: `400` for unparsable JSON, `422` for invalid fields.
fn input(body: &Bytes) -> Result<DomainInput, Response> {
    let req: DomainRequest = parse_body(body)?;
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
    let items: Vec<Value> = page.items.iter().map(|d| domain_json(d, &rates)).collect();
    Ok(Json(json!({ "items": items, "total": page.total })).into_response())
}

/// Counts, and the active recurring domains' sums ([`stats_json`]).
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
    let domain = repo::get(&app.db, id(&raw_id)?)
        .await?
        .ok_or(AppError::NotFound)?;
    respond(&app, StatusCode::OK, &domain).await
}

async fn create(State(app): State<AppState>, body: Bytes) -> Result<Response, AppError> {
    let input = match input(&body) {
        Ok(i) => i,
        Err(res) => return Ok(res),
    };
    let domain = repo::create(&app.db, &input).await?;
    respond(&app, StatusCode::CREATED, &domain).await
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
    let domain = repo::update(&app.db, id, &input).await?;
    respond(&app, StatusCode::OK, &domain).await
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

async fn respond(app: &AppState, status: StatusCode, d: &Domain) -> Result<Response, AppError> {
    let rates = rates::load(&app.db).await?;
    Ok((status, Json(domain_json(d, &rates))).into_response())
}

/// The domain as the API returns it: stored fields, the read-only `suffix`, the registrar as
/// `{id, name}` and the shared price and computed-money fields.
fn domain_json(d: &Domain, rates: &Rates) -> Value {
    let i = &d.input;
    let mut v = json!({
        "id": d.id,
        "name": i.name,
        "suffix": suffix(&i.name),
        "registrar": d.registrar,
        "ns1": i.ns1,
        "ns2": i.ns2,
        "ns3": i.ns3,
        "active": i.active,
        "owned_since": i.owned_since.map(format_date),
        "labels": d.labels,
        "ips": i.ips,
        "notes": i.notes,
        "created_at": d.created_at,
        "updated_at": d.updated_at,
    });
    if let Value::Object(m) = &mut v {
        m.extend(price_json(&i.price, i.original.as_ref(), rates));
    }
    v
}
