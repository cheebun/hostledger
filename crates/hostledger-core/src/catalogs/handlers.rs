//! `/api/catalogs` and `/api/catalogs/{kind}[/{id}]` (SPEC-catalogs "HTTP API"). Auth and CSRF are
//! enforced by `auth::principal::guard`.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;

use super::repo::{self, Deleted, Renamed};
use super::{Kind, Name};
use crate::http::error::{field_error, json_response, parse_body};
use crate::http::{AppError, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/catalogs", get(counts))
        .route("/api/catalogs/{kind}", get(list).post(create))
        .route("/api/catalogs/{kind}/{id}", patch(rename).delete(remove))
}

#[derive(Deserialize)]
struct NameBody {
    #[serde(default)]
    name: String,
}

fn kind(segment: &str) -> Result<Kind, AppError> {
    Kind::parse(segment).ok_or(AppError::NotFound)
}

/// Non-numeric ids are just unknown: `404`, like a missing row.
fn id(segment: &str) -> Result<i64, AppError> {
    segment.parse().map_err(|_| AppError::NotFound)
}

/// The body's `name`, validated: `400` for unparsable JSON, `422 fields.name` for a bad name.
fn name(body: &Bytes) -> Result<Name, Response> {
    let body: NameBody = parse_body(body)?;
    Name::parse(&body.name).map_err(|msg| field_error("name", msg).into_response())
}

async fn counts(State(app): State<AppState>) -> Result<Response, AppError> {
    let map: serde_json::Map<String, serde_json::Value> = repo::counts(&app.db)
        .await?
        .into_iter()
        .map(|(k, n)| (k.table().to_owned(), n.into()))
        .collect();
    Ok(Json(map).into_response())
}

async fn list(
    State(app): State<AppState>,
    Path(segment): Path<String>,
) -> Result<Response, AppError> {
    let kind = kind(&segment)?;
    Ok(Json(repo::list(&app.db, kind, app.catalog_usage).await?).into_response())
}

/// Find-or-create: `201` for a new entry, `200` for the existing one with the same key.
async fn create(
    State(app): State<AppState>,
    Path(segment): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let kind = kind(&segment)?;
    let name = match name(&body) {
        Ok(n) => n,
        Err(res) => return Ok(res),
    };
    let (entry, created) = repo::find_or_create(&app.db, kind, app.catalog_usage, &name).await?;
    let status = if created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(entry)).into_response())
}

async fn rename(
    State(app): State<AppState>,
    Path((segment, raw_id)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, AppError> {
    let kind = kind(&segment)?;
    let id = id(&raw_id)?;
    let name = match name(&body) {
        Ok(n) => n,
        Err(res) => return Ok(res),
    };
    match repo::rename(&app.db, kind, app.catalog_usage, id, &name).await? {
        Renamed::Done(entry) => Ok(Json(entry).into_response()),
        Renamed::NotFound => Err(AppError::NotFound),
        Renamed::Taken => Err(field_error("name", "already exists")),
    }
}

async fn remove(
    State(app): State<AppState>,
    Path((segment, raw_id)): Path<(String, String)>,
) -> Result<Response, AppError> {
    let kind = kind(&segment)?;
    let id = id(&raw_id)?;
    match repo::delete(&app.db, kind, app.catalog_usage, id).await? {
        Deleted::Done => Ok(StatusCode::NO_CONTENT.into_response()),
        Deleted::NotFound => Err(AppError::NotFound),
        Deleted::InUse(used) => Ok(json_response(
            StatusCode::CONFLICT,
            serde_json::json!({ "error": "in use", "used": used }),
        )),
    }
}
