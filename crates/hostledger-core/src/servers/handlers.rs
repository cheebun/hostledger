//! `/api/servers`, `/api/servers/stats` and `/api/servers/{id}` (SPEC-servers "HTTP API"). Auth and CSRF are enforced
//! by `auth::principal::guard`.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::model::{Mode, ServerRequest};
use super::repo::{self, Server};
use crate::common::{DISPLAY_CURRENCY, id, list_params, price_json};
use crate::http::error::parse_body;
use crate::http::{AppError, AppState};
use crate::pricing::dates::format_date;
use crate::pricing::{Rates, annualize_in, initial_change, rates};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/servers", get(list).post(create))
        // A static segment, so it wins over `{id}`.
        .route("/api/servers/stats", get(stats))
        .route("/api/servers/{id}", get(read).put(update).delete(remove))
}

/// The request body validated for `mode`: `400` for unparsable JSON, `422` for invalid fields.
fn input(body: &Bytes, mode: Mode) -> Result<super::model::ServerInput, Response> {
    let req: ServerRequest = parse_body(body)?;
    req.validate(mode)
        .map_err(|errs| AppError::Validation(errs).into_response())
}

async fn list(
    State(app): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, AppError> {
    let (status, limit, offset) = list_params(&q)?;
    let page = repo::list(&app.db, status, limit, offset).await?;
    let rates = rates::load(&app.db).await?;
    let items: Vec<Value> = page.items.iter().map(|s| server_json(s, &rates)).collect();
    Ok(Json(json!({ "items": items, "total": page.total })).into_response())
}

/// Counts, and the active recurring servers' monthly / yearly sums in [`DISPLAY_CURRENCY`];
/// those a missing rate leaves out are counted in `not_converted`.
async fn stats(State(app): State<AppState>) -> Result<Response, AppError> {
    let stats = repo::stats(&app.db).await?;
    let rates = rates::load(&app.db).await?;
    let (mut monthly, mut yearly, mut not_converted) = (0i128, 0i128, 0i64);
    for price in &stats.recurring {
        match annualize_in(price, DISPLAY_CURRENCY, &rates) {
            Some((m, y)) => {
                monthly += i128::from(m);
                yearly += i128::from(y);
            }
            None => not_converted += 1,
        }
    }
    let cents = |v: i128| i64::try_from(v).map_err(|e| AppError::Internal(e.into()));
    Ok(Json(json!({
        "total": stats.total,
        "active": stats.active,
        "keep": stats.keep,
        "monthly_cents": cents(monthly)?,
        "yearly_cents": cents(yearly)?,
        "currency": DISPLAY_CURRENCY,
        "not_converted": not_converted,
    }))
    .into_response())
}

async fn read(
    State(app): State<AppState>,
    Path(raw_id): Path<String>,
) -> Result<Response, AppError> {
    let server = repo::get(&app.db, id(&raw_id)?)
        .await?
        .ok_or(AppError::NotFound)?;
    respond(&app, StatusCode::OK, &server).await
}

async fn create(State(app): State<AppState>, body: Bytes) -> Result<Response, AppError> {
    let input = match input(&body, Mode::Create) {
        Ok(i) => i,
        Err(res) => return Ok(res),
    };
    let server = repo::create(&app.db, &input).await?;
    respond(&app, StatusCode::CREATED, &server).await
}

async fn update(
    State(app): State<AppState>,
    Path(raw_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let id = id(&raw_id)?;
    let input = match input(&body, Mode::Update) {
        Ok(i) => i,
        Err(res) => return Ok(res),
    };
    let server = repo::update(&app.db, id, &input).await?;
    respond(&app, StatusCode::OK, &server).await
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

async fn respond(app: &AppState, status: StatusCode, s: &Server) -> Result<Response, AppError> {
    let rates = rates::load(&app.db).await?;
    Ok((status, Json(server_json(s, &rates))).into_response())
}

/// The server as the API returns it: stored fields, catalog `{id, name}` objects and the shared
/// price and computed-money fields.
fn server_json(s: &Server, rates: &Rates) -> Value {
    let i = &s.input;
    let initial_change_bp = i
        .initial
        .as_ref()
        .and_then(|init| initial_change(&i.price, init, rates));
    let disks: Vec<Value> = i
        .disks
        .iter()
        .map(|d| json!({ "size_mb": d.size_mb, "media": d.media }))
        .collect();
    let mut v = json!({
        "id": s.id,
        "hostname": i.hostname,
        "plan": i.plan,
        "provider": s.provider,
        "location": s.location,
        "os": s.os,
        "virt": i.virt,
        "cpu_cores": i.cpu_cores,
        "cpu_model": i.cpu_model,
        "ram_mb": i.ram_mb,
        "disks": disks,
        "bandwidth_mb": i.bandwidth_mb,
        "port_speed_mbps": i.port_speed_mbps,
        "network_type": i.network_type,
        "initial_price_cents": i.initial.as_ref().map(|p| p.price_cents),
        "initial_currency": i.initial.as_ref().map(|p| &p.currency),
        "promo": i.promo,
        "flash": i.flash,
        "keep": i.keep,
        "active": i.active,
        "transferrable": i.transferrable,
        "owned_since": i.owned_since.map(format_date),
        "show_public": i.show_public,
        "labels": s.labels,
        "ips": i.ips,
        "notes": i.notes,
        "created_at": s.created_at,
        "updated_at": s.updated_at,
        "initial_change_bp": initial_change_bp,
    });
    if let Value::Object(m) = &mut v {
        m.extend(price_json(&i.price, i.original.as_ref(), rates));
    }
    v
}
