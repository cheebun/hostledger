//! `GET /api/whois` and `POST /api/whois/lookup` (SPEC-extras "HTTP API"). Auth and CSRF are
//! enforced by `auth::principal::guard`. Nothing here returns the source's URL (it may carry a
//! key) beyond its host name, or anything the source sent besides the parsed fields.

use std::collections::HashMap;
use std::net::IpAddr;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::repo::{self, Stored};
use super::whois::{Outcome, is_public};
use crate::http::error::{field_error, json_error, parse_body};
use crate::http::{AppError, AppState};

/// Most addresses one `GET` may ask for.
const MAX_ADDRESSES: usize = 256;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/whois", get(list))
        .route("/api/whois/lookup", post(lookup))
}

/// `?addresses=a,b,…`: one item per distinct address in request order, from one query; never
/// calls the source.
async fn list(
    State(app): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, AppError> {
    let raw: Vec<&str> = q
        .get("addresses")
        .map(|s| s.split(',').collect())
        .unwrap_or_default();
    if raw.len() > MAX_ADDRESSES {
        return Err(field_error("addresses", "at most 256 addresses"));
    }
    let mut addresses: Vec<String> = Vec::with_capacity(raw.len());
    // An empty value splits into one empty entry, refused here as not an address.
    for r in raw {
        let Ok(ip) = r.parse::<IpAddr>() else {
            return Err(field_error(
                "addresses",
                "1 to 256 IP addresses, separated by commas",
            ));
        };
        let ip = ip.to_string();
        if !addresses.contains(&ip) {
            addresses.push(ip);
        }
    }
    if addresses.is_empty() {
        return Err(field_error(
            "addresses",
            "1 to 256 IP addresses, separated by commas",
        ));
    }
    let stored = repo::load(&app.db, &addresses).await?;
    let items: Vec<Value> = addresses
        .iter()
        .map(|a| {
            let public = a.parse().is_ok_and(is_public);
            // Data for a non-public address is never shown, even if a row exists (an import).
            item(a, public, stored.get(a).filter(|_| public))
        })
        .collect();
    Ok(Json(json!({
        "enabled": app.whois.enabled(),
        "source": app.config.whois_url.as_ref().and_then(|u| u.host_str()),
        "items": items,
    }))
    .into_response())
}

#[derive(Deserialize)]
struct LookupRequest {
    address: Option<String>,
}

/// Checks in the spec's order (valid, public, attached, enabled, throttle), then one lookup.
async fn lookup(State(app): State<AppState>, body: Bytes) -> Result<Response, AppError> {
    let req: LookupRequest = match parse_body(&body) {
        Ok(r) => r,
        Err(res) => return Ok(res),
    };
    let Some(ip) = req.address.and_then(|a| a.parse::<IpAddr>().ok()) else {
        return Err(field_error("address", "not a valid IP address"));
    };
    if !is_public(ip) {
        return Err(field_error("address", "not a public address"));
    }
    if !repo::is_attached(&app.db, &ip.to_string()).await? {
        return Err(field_error("address", "not attached to any service"));
    }
    match app.whois.lookup(&app.db, ip).await? {
        Outcome::Done(s) => Ok(Json(item(&s.address, true, Some(&s))).into_response()),
        Outcome::Disabled => Ok(json_error(StatusCode::CONFLICT, "IP lookups are disabled")),
        Outcome::Throttled(wait) => {
            let secs = (wait.as_secs() + u64::from(wait.subsec_nanos() > 0)).max(1);
            let mut res = json_error(StatusCode::TOO_MANY_REQUESTS, "too many lookups");
            res.headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(secs));
            Ok(res)
        }
        // Checked above; kept so a change in `Lookup` cannot send a private address silently.
        Outcome::NotPublic => Err(field_error("address", "not a public address")),
    }
}

/// The API item: every field present, null when unknown.
fn item(address: &str, public: bool, s: Option<&Stored>) -> Value {
    let d = s.map(|s| &s.data);
    json!({
        "address": address,
        "public": public,
        "country": d.and_then(|d| d.country.as_deref()),
        "country_code": d.and_then(|d| d.country_code.as_deref()),
        "region": d.and_then(|d| d.region.as_deref()),
        "city": d.and_then(|d| d.city.as_deref()),
        "asn": d.and_then(|d| d.asn),
        "org": d.and_then(|d| d.org.as_deref()),
        "isp": d.and_then(|d| d.isp.as_deref()),
        "fetched_at": s.and_then(|s| s.fetched_at),
        "last_error_at": s.and_then(|s| s.last_error_at),
        "last_error": s.and_then(|s| s.last_error.as_deref()),
    })
}
