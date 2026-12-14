//! Owner account, sessions and API tokens (SPEC-auth).

mod client_ip;
mod csrf;
pub mod handlers;
pub(crate) mod limiter;
pub mod password;
pub mod principal;
pub mod session;
pub mod tokens;
pub mod users;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use crate::config::Config;
use crate::db::Db;

/// No variant carries a password, hash or token.
#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error(transparent)]
    Db(#[from] sqlx::Error),
    #[error("password hashing: {0}")]
    Hash(#[from] bcrypt::BcryptError),
    #[error("random number generator: {0}")]
    Random(#[from] getrandom::Error),
    #[error("blocking task failed: {0}")]
    Join(#[from] tokio::task::JoinError),
}

impl From<AuthError> for crate::http::AppError {
    fn from(e: AuthError) -> Self {
        Self::Internal(e.into())
    }
}

/// Unix seconds UTC.
pub(crate) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// 20 URL-safe characters (15 random bytes, base64url).
fn generate_password() -> Result<String, AuthError> {
    let mut bytes = [0u8; 15];
    getrandom::fill(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// First run: creates the admin from the config when `users` is empty; otherwise does nothing
/// and the env values are ignored. Returns the password only when it was generated here and this
/// call created the account, so the caller prints it exactly once.
pub async fn ensure_admin(db: &Db, cfg: &Config) -> Result<Option<String>, AuthError> {
    if users::count(db).await? > 0 {
        return Ok(None);
    }
    let (password, generated) = match &cfg.admin_password {
        Some(p) => (p.clone(), false),
        None => (generate_password()?, true),
    };
    let hash = password::hash(password.clone()).await?;
    // Another replica may have created it meanwhile; then this insert is a no-op.
    let created = users::create(db, &cfg.admin_email, &hash).await?;
    Ok((created && generated).then_some(password))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_password_is_20_url_safe_chars() {
        let a = generate_password().unwrap();
        assert_eq!(a.len(), 20);
        assert!(
            a.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
            "{a}"
        );
        assert_ne!(a, generate_password().unwrap());
    }
}
