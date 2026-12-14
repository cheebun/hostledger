//! bcrypt hashing. Both calls are CPU-heavy, so they run on the blocking pool.

use std::ops::RangeInclusive;
use std::sync::LazyLock;

use super::AuthError;

/// bcrypt only looks at the first 72 bytes, so longer passwords are refused rather than truncated.
pub const LENGTH_BYTES: RangeInclusive<usize> = 8..=72;

const COST: u32 = 12;

/// A `$2b$` hash at cost 12.
pub async fn hash(password: String) -> Result<String, AuthError> {
    Ok(tokio::task::spawn_blocking(move || bcrypt::hash(password, COST)).await??)
}

/// Burns one cost-12 verify for an unknown email. The hash is made once, on first use, off the runtime.
pub async fn verify_dummy(password: String) -> Result<(), AuthError> {
    static DUMMY: LazyLock<String> =
        LazyLock::new(|| bcrypt::hash("hostledger-dummy", COST).unwrap_or_default());
    tokio::task::spawn_blocking(move || {
        let _ = bcrypt::verify(password, &DUMMY);
    })
    .await?;
    Ok(())
}

/// Accepts `$2a$`, `$2b$` and `$2y$` hashes, including ones imported from other implementations.
pub async fn verify(password: String, hash: String) -> Result<bool, AuthError> {
    Ok(tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash)).await??)
}
