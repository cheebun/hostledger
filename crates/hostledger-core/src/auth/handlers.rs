//! `/api/auth/{session,login,logout}` (SPEC-auth "HTTP API").

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::PoisonError;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::Deserialize;

use super::client_ip::client_ip;
use super::principal::Principal;
use super::{AuthError, password, session, users};
use crate::http::error::json_error;
use crate::http::{AppError, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/auth/session", get(current))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
}

fn session_body(email: &str, csrf_token: &str) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "email": email, "csrf_token": csrf_token }))
}

async fn current(
    State(app): State<AppState>,
    principal: Option<Extension<Principal>>,
) -> Result<Response, AppError> {
    let Some(Extension(Principal::Session {
        user_id,
        csrf_token,
        ..
    })) = principal
    else {
        return Ok(json_error(StatusCode::UNAUTHORIZED, "unauthorized"));
    };
    Ok(
        match users::find_by_id(&app.db, user_id)
            .await
            .map_err(AuthError::from)?
        {
            Some(user) => session_body(&user.email, &csrf_token).into_response(),
            None => json_error(StatusCode::UNAUTHORIZED, "unauthorized"),
        },
    )
}

#[derive(Deserialize)]
struct LoginBody {
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
}

/// `application/json`, parameters and case aside.
fn is_json(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|m| m.trim().eq_ignore_ascii_case("application/json"))
}

/// host[:port] of an `Origin` value; `None` for `null` or anything without a scheme.
fn origin_authority(origin: &str) -> Option<&str> {
    let (_, rest) = origin.split_once("://")?;
    Some(rest.split('/').next().unwrap_or(rest)).filter(|a| !a.is_empty())
}

/// No `Origin` (non-browser clients) passes. Only host[:port] is compared, not the scheme: behind a
/// TLS proxy the browser says `https` while this process sees plain HTTP, so the scheme proves nothing.
/// The proxy must forward the original `Host` header.
fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let origin = origin.to_str().ok().and_then(origin_authority);
    matches!((origin, host), (Some(o), Some(h)) if o.eq_ignore_ascii_case(h))
}

/// Login log target. The email is attacker-controlled, so it is Debug-quoted: a newline or `from=` inside it
/// cannot forge a line or a second `from=`.
const LOG: &str = "hostledger::auth";

async fn login(
    State(app): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    if !is_json(&headers) {
        return Ok(json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "content type must be application/json",
        ));
    }
    if !same_origin(&headers) {
        return Ok(json_error(StatusCode::FORBIDDEN, "origin not allowed"));
    }
    let Ok(body) = serde_json::from_slice::<LoginBody>(&body) else {
        return Ok(json_error(StatusCode::BAD_REQUEST, "invalid JSON body"));
    };
    let mut fields = BTreeMap::new();
    if body.email.trim().is_empty() {
        fields.insert("email".to_owned(), "required".to_owned());
    }
    if body.password.is_empty() {
        fields.insert("password".to_owned(), "required".to_owned());
    }
    if !fields.is_empty() {
        return Err(AppError::Validation(fields));
    }

    let ip = client_ip(
        &headers,
        peer.map(|Extension(ConnectInfo(p))| p),
        app.config.behind_tls_proxy,
    );
    let now = Instant::now();
    let checked = app
        .throttle
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .check(ip, &body.email, now);
    if let Err(refused) = checked {
        if refused.log {
            tracing::warn!(target: LOG, from = %ip, "login rate-limited");
        }
        let d = refused.retry_after;
        let secs = (d.as_secs() + u64::from(d.subsec_nanos() > 0)).max(1);
        let mut res = json_error(StatusCode::TOO_MANY_REQUESTS, "too many attempts");
        res.headers_mut()
            .insert(header::RETRY_AFTER, header::HeaderValue::from(secs));
        return Ok(res);
    }

    let user = users::find_by_email(&app.db, &body.email)
        .await
        .map_err(AuthError::from)?;
    let ok = match &user {
        Some(u) => password::verify(body.password, u.password_hash.clone()).await?,
        None => {
            // Same bcrypt work as a real check, so timing does not reveal whether the email exists.
            password::verify_dummy(body.password).await?;
            false
        }
    };
    let Some(user) = user.filter(|_| ok) else {
        tracing::warn!(target: LOG, from = %ip, user = ?body.email, "login failed");
        return Ok(json_error(
            StatusCode::UNAUTHORIZED,
            "invalid email or password",
        ));
    };
    let (value, csrf) = session::create(&app.db, user.id).await?;
    app.throttle
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .succeeded(ip);
    tracing::info!(target: LOG, from = %ip, user = ?user.email, "login ok");
    let cookie = session::set_cookie(Some(&value), app.config.behind_tls_proxy);
    Ok((
        [(header::SET_COOKIE, cookie)],
        session_body(&user.email, &csrf),
    )
        .into_response())
}

/// Reached only with a principal and, for a session, a valid CSRF header (see `principal::guard`).
async fn logout(
    State(app): State<AppState>,
    Extension(principal): Extension<Principal>,
) -> Result<Response, AppError> {
    let Principal::Session { token_hash, .. } = principal;
    session::delete(&app.db, &token_hash).await?;
    let cookie = session::set_cookie(None, app.config.behind_tls_proxy);
    Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_authority_parsing() {
        assert_eq!(
            origin_authority("https://a.example:8443"),
            Some("a.example:8443")
        );
        assert_eq!(origin_authority("http://a.example"), Some("a.example"));
        assert_eq!(origin_authority("http://[::1]:8080"), Some("[::1]:8080"));
        assert_eq!(origin_authority("null"), None);
        assert_eq!(origin_authority("http://"), None);
    }
}
