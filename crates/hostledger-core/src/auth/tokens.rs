//! API tokens: the `api_tokens` table and the `Authorization: Bearer` header (SPEC-auth "API tokens").
//! Like sessions, only the SHA-256 of a token is stored.

use axum::http::HeaderValue;
use serde::Serialize;
use sqlx::Row;

use super::session::{hash_token, random_token};
use super::{AuthError, now};
use crate::db::Db;

pub const PREFIX: &str = "hl_";
/// `last_used_at` is rewritten only when older than this.
pub const TOUCH_INTERVAL_SECS: i64 = 60;

#[derive(Serialize)]
pub struct ApiToken {
    pub id: i64,
    pub name: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

/// The token value is shown here only, once.
#[derive(Serialize)]
pub struct Created {
    pub id: i64,
    pub name: String,
    pub created_at: i64,
    pub token: String,
}

pub struct Found {
    pub id: i64,
    pub user_id: i64,
    pub last_used_at: Option<i64>,
}

/// The token in `Bearer <token>` (scheme case-insensitive), if it carries our prefix.
pub(crate) fn bearer(value: &HeaderValue) -> Option<&str> {
    let (scheme, token) = value.to_str().ok()?.trim().split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && token.len() > PREFIX.len())
        .then_some(token)
        .filter(|t| t.starts_with(PREFIX))
}

pub async fn list(db: &Db, user_id: i64) -> Result<Vec<ApiToken>, sqlx::Error> {
    sqlx::query(
        "SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id = $1 ORDER BY id",
    )
    .bind(user_id)
    .fetch_all(&db.pool)
    .await?
    .into_iter()
    .map(|row| {
        Ok(ApiToken {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            created_at: row.try_get("created_at")?,
            last_used_at: row.try_get("last_used_at")?,
        })
    })
    .collect()
}

/// `None` when the user already has a token with this name. `name` must be validated by the caller.
pub async fn create(db: &Db, user_id: i64, name: &str) -> Result<Option<Created>, AuthError> {
    let token = format!("{PREFIX}{}", random_token()?);
    let t = now();
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO api_tokens (user_id, name, token_hash, created_at) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (user_id, name) DO NOTHING RETURNING id",
    )
    .bind(user_id)
    .bind(name)
    .bind(hash_token(&token))
    .bind(t)
    .fetch_optional(&db.pool)
    .await?;
    Ok(id.map(|id| Created {
        id,
        name: name.to_owned(),
        created_at: t,
        token,
    }))
}

/// `false` when no such token belongs to `user_id`.
pub async fn delete(db: &Db, user_id: i64, id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM api_tokens WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user_id)
        .execute(&db.pool)
        .await?;
    Ok(done.rows_affected() == 1)
}

pub async fn find(db: &Db, token: &str) -> Result<Option<Found>, sqlx::Error> {
    sqlx::query("SELECT id, user_id, last_used_at FROM api_tokens WHERE token_hash = $1")
        .bind(hash_token(token))
        .fetch_optional(&db.pool)
        .await?
        .map(|row| {
            Ok(Found {
                id: row.try_get("id")?,
                user_id: row.try_get("user_id")?,
                last_used_at: row.try_get("last_used_at")?,
            })
        })
        .transpose()
}

/// Whether `last_used_at` is due for a write at `now`.
pub fn due(last_used_at: Option<i64>, now: i64) -> bool {
    last_used_at.is_none_or(|t| t < now - TOUCH_INTERVAL_SECS)
}

/// Sets `last_used_at = now` unless it was written within the interval; `true` if it wrote.
/// The condition is in the statement, so concurrent requests write at most once.
pub async fn touch(db: &Db, id: i64, now: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE api_tokens SET last_used_at = $1 \
         WHERE id = $2 AND (last_used_at IS NULL OR last_used_at < $3)",
    )
    .bind(now)
    .bind(id)
    .bind(now - TOUCH_INTERVAL_SECS)
    .execute(&db.pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(v: &str) -> Option<String> {
        bearer(&HeaderValue::from_str(v).unwrap()).map(str::to_owned)
    }

    #[test]
    fn bearer_forms() {
        assert_eq!(parse("Bearer hl_abc").as_deref(), Some("hl_abc"));
        assert_eq!(parse("bearer hl_abc").as_deref(), Some("hl_abc"));
        assert_eq!(parse("BeArEr   hl_abc ").as_deref(), Some("hl_abc"));
        for bad in [
            "",
            "Bearer",
            "Bearer ",
            "Bearer hl_",
            "Bearer xx_abc",
            "Bearer abc",
            "Basic hl_abc",
            "hl_abc",
            "Bearerhl_abc",
        ] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
        // Not visible ASCII: to_str fails.
        assert_eq!(
            bearer(&HeaderValue::from_bytes(b"Bearer hl_\xff").unwrap()),
            None
        );
    }

    #[test]
    fn due_after_the_interval_only() {
        assert!(due(None, 100));
        assert!(!due(Some(100), 100));
        assert!(!due(Some(100), 160));
        assert!(due(Some(100), 161));
    }
}
