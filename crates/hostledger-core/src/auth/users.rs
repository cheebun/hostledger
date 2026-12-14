//! The `users` table. Single-user app: at most one row, and nothing here offers a second.

use sqlx::Row;

use super::now;
use crate::db::Db;

pub struct User {
    pub id: i64,
    pub email: String,
    pub password_hash: String,
}

/// Emails are compared and stored trimmed and lower-cased.
pub fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

fn user(row: sqlx::any::AnyRow) -> Result<User, sqlx::Error> {
    Ok(User {
        id: row.try_get("id")?,
        email: row.try_get("email")?,
        password_hash: row.try_get("password_hash")?,
    })
}

pub async fn find_by_email(db: &Db, email: &str) -> Result<Option<User>, sqlx::Error> {
    sqlx::query("SELECT id, email, password_hash FROM users WHERE email = $1")
        .bind(normalize_email(email))
        .fetch_optional(&db.pool)
        .await?
        .map(user)
        .transpose()
}

pub async fn find_by_id(db: &Db, id: i64) -> Result<Option<User>, sqlx::Error> {
    sqlx::query("SELECT id, email, password_hash FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&db.pool)
        .await?
        .map(user)
        .transpose()
}

/// The owner account, if it exists yet.
pub async fn owner(db: &Db) -> Result<Option<User>, sqlx::Error> {
    sqlx::query("SELECT id, email, password_hash FROM users ORDER BY id LIMIT 1")
        .fetch_optional(&db.pool)
        .await?
        .map(user)
        .transpose()
}

pub async fn count(db: &Db) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&db.pool)
        .await
}

/// Returns `false` when the email already exists (nothing is changed then).
pub async fn create(db: &Db, email: &str, password_hash: &str) -> Result<bool, sqlx::Error> {
    let t = now();
    let done = sqlx::query(
        "INSERT INTO users (email, password_hash, created_at, updated_at) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (email) DO NOTHING",
    )
    .bind(normalize_email(email))
    .bind(password_hash)
    .bind(t)
    .bind(t)
    .execute(&db.pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

/// Stores the new hash and deletes every session of the user except `keep` (a session's
/// `token_hash`), in one transaction. Used by the password-change endpoint.
pub async fn change_password(
    db: &Db,
    user_id: i64,
    password_hash: &str,
    keep: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = db.pool.begin().await?;
    sqlx::query("UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3")
        .bind(password_hash)
        .bind(now())
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2")
        .bind(user_id)
        .bind(keep)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// Stores the new hash and signs the user out everywhere, in one transaction.
pub async fn set_password(db: &Db, user_id: i64, password_hash: &str) -> Result<(), sqlx::Error> {
    let mut tx = db.pool.begin().await?;
    sqlx::query("UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3")
        .bind(password_hash)
        .bind(now())
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}
