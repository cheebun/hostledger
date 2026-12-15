//! `AppError` and the JSON error envelope (`{"error":"<msg>"}`) of the /api error contract
//! (SPEC-foundation).

use std::collections::BTreeMap;

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;

/// Body text of every 500 response; part of the /api error contract.
pub const SERVER_ERROR_MSG: &str = "internal server error";

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("not found")]
    NotFound,
    /// Field name -> message.
    #[error("validation failed")]
    Validation(BTreeMap<String, String>),
    /// Detail is logged, never sent to the client.
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

/// `422` with a single field message.
pub fn field_error(field: &str, msg: &str) -> AppError {
    AppError::Validation(BTreeMap::from([(field.to_owned(), msg.to_owned())]))
}

/// The request body as `T`; anything unparsable is `400 invalid JSON body`.
pub fn parse_body<T: serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, Response> {
    serde_json::from_slice(body)
        .map_err(|_| json_error(StatusCode::BAD_REQUEST, "invalid JSON body"))
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        match self {
            AppError::NotFound => json_error(StatusCode::NOT_FOUND, "not found"),
            AppError::Validation(fields) => json_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({ "error": "validation failed", "fields": fields }),
            ),
            AppError::Internal(e) => {
                tracing::error!(error = ?e, "internal error");
                json_error(StatusCode::INTERNAL_SERVER_ERROR, SERVER_ERROR_MSG)
            }
        }
    }
}

/// `{"error": msg}`.
pub fn json_error(status: StatusCode, msg: &str) -> Response {
    json_response(status, json!({ "error": msg }))
}

/// JSON with the content type fixed by the /api error contract (SPEC-foundation).
pub fn json_response(status: StatusCode, body: serde_json::Value) -> Response {
    let mut res = (status, Json(body)).into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    res
}
