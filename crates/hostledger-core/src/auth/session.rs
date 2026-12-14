//! Browser sessions: the `hostledger_session` cookie and the `sessions` table (SPEC-auth "Session cookie").
//! The database only ever sees the SHA-256 of the cookie value.

use axum::http::{HeaderMap, HeaderValue, header};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use sqlx::Row;

use super::{AuthError, now};
use crate::db::Db;

pub const COOKIE: &str = "hostledger_session";
/// Absolute, from login; no sliding.
pub const LIFETIME_SECS: i64 = 7 * 24 * 3600;

pub struct Session {
    pub user_id: i64,
    pub csrf_token: String,
    pub token_hash: String,
}

/// 32 random bytes, base64url without padding.
pub(crate) fn random_token() -> Result<String, AuthError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Lower-case hex SHA-256.
pub fn hash_token(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Starts a session and returns (cookie value, csrf token). Expired rows are swept first.
pub async fn create(db: &Db, user_id: i64) -> Result<(String, String), AuthError> {
    let value = random_token()?;
    let csrf = random_token()?;
    let t = now();
    sqlx::query("DELETE FROM sessions WHERE expires_at <= $1")
        .bind(t)
        .execute(&db.pool)
        .await?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(hash_token(&value))
    .bind(user_id)
    .bind(&csrf)
    .bind(t)
    .bind(t + LIFETIME_SECS)
    .execute(&db.pool)
    .await?;
    Ok((value, csrf))
}

/// The live session for a cookie value, if any.
pub async fn find(db: &Db, value: &str) -> Result<Option<Session>, AuthError> {
    let token_hash = hash_token(value);
    let row = sqlx::query(
        "SELECT user_id, csrf_token FROM sessions WHERE token_hash = $1 AND expires_at > $2",
    )
    .bind(&token_hash)
    .bind(now())
    .fetch_optional(&db.pool)
    .await?;
    Ok(match row {
        Some(row) => Some(Session {
            user_id: row.try_get("user_id")?,
            csrf_token: row.try_get("csrf_token")?,
            token_hash,
        }),
        None => None,
    })
}

pub async fn delete(db: &Db, token_hash: &str) -> Result<(), AuthError> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(token_hash)
        .execute(&db.pool)
        .await?;
    Ok(())
}

/// The first `name` cookie across all `Cookie` headers; surrounding double quotes are removed.
pub(crate) fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(n, _)| *n == name)
        .map(|(_, v)| {
            let v = v.trim();
            v.strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .unwrap_or(v)
        })
}

/// `Set-Cookie` for a new session, or (`value: None`) one that clears it.
pub(crate) fn set_cookie(value: Option<&str>, secure: bool) -> HeaderValue {
    let max_age = if value.is_some() { LIFETIME_SECS } else { 0 };
    let secure = if secure { "; Secure" } else { "" };
    let s = format!(
        "{COOKIE}={}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}{secure}",
        value.unwrap_or_default()
    );
    // Only base64url characters are ever interpolated, so this cannot fail.
    HeaderValue::from_str(&s).unwrap_or(HeaderValue::from_static(""))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append(header::COOKIE, v.parse().unwrap());
        }
        h
    }

    #[test]
    fn parses_cookie_header() {
        let h = headers(&["a=1; hostledger_session=abc ;b=2"]);
        assert_eq!(cookie(&h, COOKIE), Some("abc"));
        assert_eq!(cookie(&h, "b"), Some("2"));
    }

    #[test]
    fn quoted_value_is_unquoted() {
        assert_eq!(
            cookie(&headers(&[r#"hostledger_session="q-1""#]), COOKIE),
            Some("q-1")
        );
    }

    #[test]
    fn missing_cookie() {
        assert_eq!(cookie(&headers(&[]), COOKIE), None);
        assert_eq!(
            cookie(&headers(&["x_hostledger_session=1; junk"]), COOKIE),
            None
        );
    }

    #[test]
    fn first_duplicate_wins_across_headers() {
        let h = headers(&[
            "hostledger_session=first; hostledger_session=second",
            "hostledger_session=third",
        ]);
        assert_eq!(cookie(&h, COOKIE), Some("first"));
        let h = headers(&["other=1", "hostledger_session=next-header"]);
        assert_eq!(cookie(&h, COOKIE), Some("next-header"));
    }

    #[test]
    fn hash_is_sha256_hex() {
        assert_eq!(
            hash_token("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn token_is_43_url_safe_chars() {
        let t = random_token().unwrap();
        assert_eq!(t.len(), 43);
        assert!(
            t.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        );
    }
}
