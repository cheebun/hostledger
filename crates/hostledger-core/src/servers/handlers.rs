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
use super::repo::{self, Server, Status};
use crate::http::error::parse_body;
use crate::http::{AppError, AppState};
use crate::pricing::dates::format_date;
use crate::pricing::{FieldErrors, Rates, Savings, annualize_in, discount, initial_change, rates};

/// Computed amounts are in this currency until `settings` adds the choice (SPEC-pricing).
const DISPLAY_CURRENCY: &str = "USD";
const DEFAULT_LIMIT: i64 = 100;
const MAX_LIMIT: i64 = 1000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/servers", get(list).post(create))
        // A static segment, so it wins over `{id}`.
        .route("/api/servers/stats", get(stats))
        .route("/api/servers/{id}", get(read).put(update).delete(remove))
}

/// Non-numeric ids are just unknown: `404`, like a missing row.
fn id(segment: &str) -> Result<i64, AppError> {
    segment.parse().map_err(|_| AppError::NotFound)
}

/// `status`, `limit` and `offset`; every bad one is reported under its own key.
fn list_params(q: &HashMap<String, String>) -> Result<(Status, i64, i64), AppError> {
    let mut errs = FieldErrors::new();
    let status = match q.get("status").map(String::as_str) {
        None | Some("all") => Status::All,
        Some("active") => Status::Active,
        Some("inactive") => Status::Inactive,
        Some(_) => {
            errs.insert("status".into(), "must be all, active or inactive".into());
            Status::All
        }
    };
    let mut number =
        |key: &str, default: i64, range: std::ops::RangeInclusive<i64>, msg: &str| match q
            .get(key)
            .map(|v| v.parse::<i64>())
        {
            None => default,
            Some(Ok(n)) if range.contains(&n) => n,
            Some(_) => {
                errs.insert(key.to_owned(), msg.to_owned());
                default
            }
        };
    let limit = number(
        "limit",
        DEFAULT_LIMIT,
        1..=MAX_LIMIT,
        "must be a whole number from 1 to 1000",
    );
    let offset = number("offset", 0, 0..=i64::MAX, "must be a whole number from 0");
    if errs.is_empty() {
        Ok((status, limit, offset))
    } else {
        Err(AppError::Validation(errs))
    }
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

/// The server as the API returns it: stored fields, catalog `{id, name}` objects and the amounts
/// computed in [`DISPLAY_CURRENCY`] (null for `one_time` or a missing rate).
fn server_json(s: &Server, rates: &Rates) -> Value {
    let i = &s.input;
    let (monthly, yearly) = annualize_in(&i.price, DISPLAY_CURRENCY, rates).unzip();
    let discount = i
        .original
        .as_ref()
        .and_then(|o| discount(&i.price, o, DISPLAY_CURRENCY, rates))
        .map(|d| {
            let (cents, kind) = match d.savings {
                Savings::Yearly(c) => (c, "yearly"),
                Savings::OneTime(c) => (c, "one_time"),
            };
            json!({
                "ratio_bp": d.ratio_bp,
                "off_percent": d.off_percent,
                "savings_cents": cents,
                "savings": kind,
            })
        });
    let initial_change_bp = i
        .initial
        .as_ref()
        .and_then(|init| initial_change(&i.price, init, rates));
    let disks: Vec<Value> = i
        .disks
        .iter()
        .map(|d| json!({ "size_mb": d.size_mb, "media": d.media }))
        .collect();
    json!({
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
        "price_cents": i.price.price_cents,
        "currency": i.price.currency,
        "term": i.price.term.as_str(),
        "next_due_date": i.price.next_due_date.map(format_date),
        "auto_renew": i.price.auto_renew,
        "original_price_cents": i.original.as_ref().map(|o| o.price_cents),
        "original_currency": i.original.as_ref().map(|o| &o.currency),
        "original_term": i.original.as_ref().map(|o| o.term.as_str()),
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
        "display_currency": DISPLAY_CURRENCY,
        "monthly_cents": monthly,
        "yearly_cents": yearly,
        "discount": discount,
        "initial_change_bp": initial_change_bp,
    })
}
