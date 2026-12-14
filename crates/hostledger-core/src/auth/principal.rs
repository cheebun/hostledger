//! Who is calling: resolved once per `/api` request by [`guard`], which also enforces the public-route
//! list and CSRF. Handlers read it as `Extension<Principal>`.

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use super::{AuthError, csrf, now, session, tokens};
use crate::http::AppState;
use crate::http::error::json_error;

/// `/api` routes reachable without a principal (method is checked by the router).
const PUBLIC: &[&str] = &["/api/version", "/api/auth/session", "/api/auth/login"];

/// A Bearer token cannot manage tokens, change the password or log out.
fn session_only(path: &str) -> bool {
    matches!(
        path,
        "/api/tokens" | "/api/auth/password" | "/api/auth/logout"
    ) || path.starts_with("/api/tokens/")
}

#[derive(Clone, Debug)]
pub enum Principal {
    /// Cookie-authenticated; unsafe methods need the CSRF header.
    Session {
        user_id: i64,
        csrf_token: String,
        token_hash: String,
    },
    /// `Authorization: Bearer hl_…`; no CSRF, never reaches session-only routes.
    Token { token_id: i64, user_id: i64 },
}

async fn resolve(app: &AppState, headers: &HeaderMap) -> Result<Option<Principal>, AuthError> {
    // An Authorization header never falls back to the cookie, whatever is wrong with it.
    if let Some(value) = headers.get(header::AUTHORIZATION) {
        let Some(token) = tokens::bearer(value) else {
            return Ok(None);
        };
        let Some(found) = tokens::find(&app.db, token).await? else {
            return Ok(None);
        };
        let t = now();
        if tokens::due(found.last_used_at, t)
            && let Err(e) = tokens::touch(&app.db, found.id, t).await
        {
            // Bookkeeping only: the request is still served.
            tracing::warn!(token_id = found.id, error = %e, "could not record token use");
        }
        return Ok(Some(Principal::Token {
            token_id: found.id,
            user_id: found.user_id,
        }));
    }
    let Some(value) = session::cookie(headers, session::COOKIE) else {
        return Ok(None);
    };
    Ok(session::find(&app.db, value)
        .await?
        .map(|s| Principal::Session {
            user_id: s.user_id,
            csrf_token: s.csrf_token,
            token_hash: s.token_hash,
        }))
}

/// Outside `/api` this does nothing (dashboard and `/healthz` stay public, no database work).
pub async fn guard(State(app): State<AppState>, mut req: Request, next: Next) -> Response {
    let path = req.uri().path();
    if path != "/api" && !path.starts_with("/api/") {
        return next.run(req).await;
    }
    let public = PUBLIC.contains(&path);
    let principal = match resolve(&app, req.headers()).await {
        Ok(p) => p,
        Err(e) => return crate::http::AppError::from(e).into_response(),
    };
    match &principal {
        // Unknown paths too, so a signed-out caller cannot map the API.
        None if !public => return json_error(StatusCode::UNAUTHORIZED, "unauthorized"),
        Some(Principal::Token { .. }) if session_only(path) => {
            return json_error(StatusCode::FORBIDDEN, "session required");
        }
        // Login is the only public write; it has its own Content-Type and Origin checks.
        Some(Principal::Session { csrf_token, .. })
            if !public
                && !csrf::is_safe(req.method())
                && !csrf::valid(req.headers(), csrf_token) =>
        {
            return json_error(StatusCode::FORBIDDEN, "csrf token missing or invalid");
        }
        _ => {}
    }
    if let Some(p) = principal {
        req.extensions_mut().insert(p);
    }
    next.run(req).await
}
