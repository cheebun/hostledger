//! Database pool, backend detection and migrations (Task 4).

mod sqlite;

use std::str::FromStr;
use std::sync::Once;
use std::time::Duration;

use sqlx::any::{
    AnyConnectOptions, AnyPoolOptions, AnyTypeInfo, AnyTypeInfoKind, AnyValueRef,
    install_default_drivers,
};
use sqlx::encode::IsNull;
use sqlx::error::BoxDynError;
use sqlx::migrate::{MigrateError, Migrator};
use sqlx::{Any, AnyConnection, AnyPool, Connection, Database, Decode, Encode, Type};
use tokio::time::{Instant, sleep, timeout};

static SQLITE_MIGRATIONS: Migrator = sqlx::migrate!("migrations/sqlite");
static POSTGRES_MIGRATIONS: Migrator = sqlx::migrate!("migrations/postgres");

const PG_MAX_CONNECTIONS: u32 = 10;
const PG_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
const PG_BACKOFF_START: Duration = Duration::from_millis(250);
const PG_BACKOFF_CAP: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Backend {
    Sqlite,
    Postgres,
}

#[derive(Clone)]
pub struct Db {
    pub pool: AnyPool,
    pub backend: Backend,
}

/// No variant ever carries a full database URL or password.
#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("invalid database URL: {0}")]
    InvalidUrl(String),
    #[error("unsupported database URL scheme {0:?} (expected sqlite or postgres)")]
    UnsupportedScheme(String),
    #[error("{context}: {source}")]
    Io {
        context: String,
        source: std::io::Error,
    },
    /// PostgreSQL connect failure; `message` is already password-redacted.
    #[error("could not connect to PostgreSQL at {target}: {message}")]
    Connect { target: String, message: String },
    #[error(transparent)]
    Sqlx(#[from] sqlx::Error),
    #[error(transparent)]
    Migrate(#[from] MigrateError),
}

impl Db {
    /// url: `sqlite://<path>`, `sqlite::memory:`, or `postgres://...` (already credential-resolved by config).
    pub async fn connect(url: &str, startup_timeout: Duration) -> Result<Db, DbError> {
        static DRIVERS: Once = Once::new();
        DRIVERS.call_once(install_default_drivers);

        // url::ParseError's Display never echoes the input, so this can't leak a password.
        let parsed = url::Url::parse(url).map_err(|e| DbError::InvalidUrl(e.to_string()))?;
        match parsed.scheme() {
            "sqlite" => connect_sqlite(&parsed).await,
            "postgres" | "postgresql" => connect_postgres(&parsed, startup_timeout).await,
            other => Err(DbError::UnsupportedScheme(other.to_owned())),
        }
    }

    /// Applies the migration set matching the backend; already-applied versions are skipped.
    pub async fn migrate(&self) -> Result<(), DbError> {
        let migrator = match self.backend {
            Backend::Sqlite => &SQLITE_MIGRATIONS,
            Backend::Postgres => &POSTGRES_MIGRATIONS,
        };
        migrator.run(&self.pool).await?;
        Ok(())
    }

    pub async fn ping(&self) -> Result<(), DbError> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }
}

async fn connect_sqlite(url: &url::Url) -> Result<Db, DbError> {
    let file = sqlite::db_file(url)?;
    if let Some(file) = &file {
        sqlite::prepare(file)?;
    }
    let pool = AnyPoolOptions::new()
        // One connection: SQLite has a single writer, and an in-memory DB lives only as long as
        // its connection.
        .max_connections(1)
        // Never recycle the only connection: an in-memory DB would vanish with it.
        .idle_timeout(None)
        .max_lifetime(None)
        .after_connect(|conn, _| {
            Box::pin(async move {
                for pragma in [
                    "PRAGMA journal_mode = WAL",
                    "PRAGMA foreign_keys = ON",
                    "PRAGMA busy_timeout = 5000",
                ] {
                    sqlx::query(pragma).execute(&mut *conn).await?;
                }
                Ok(())
            })
        })
        .connect_with(AnyConnectOptions::from_str(url.as_str())?)
        .await?;
    if let Some(file) = &file
        && let Err(e) = sqlite::tighten(file)
    {
        pool.close().await;
        return Err(e);
    }
    Ok(Db {
        pool,
        backend: Backend::Sqlite,
    })
}

async fn connect_postgres(url: &url::Url, startup_timeout: Duration) -> Result<Db, DbError> {
    let target = format!(
        "{}:{}",
        url.host_str().unwrap_or("localhost"),
        url.port().unwrap_or(5432)
    );
    let fail = |message: String| DbError::Connect {
        target: target.clone(),
        message,
    };
    let opts = AnyConnectOptions::from_str(url.as_str()).map_err(|e| fail(redact(url, &e)))?;

    // Probe with single connections: the pool's own connect retries refused connections
    // internally and then reports only `PoolTimedOut`, hiding the real cause.
    let deadline = Instant::now() + startup_timeout;
    let mut backoff = PG_BACKOFF_START;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let error = match timeout(remaining, AnyConnection::connect_with(&opts)).await {
            Ok(Ok(conn)) => {
                let _ = conn.close().await;
                break;
            }
            Ok(Err(e)) => redact(url, &e),
            Err(_) => "connect attempt timed out".to_owned(),
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(fail(format!(
                "gave up after {}s: {error}",
                startup_timeout.as_secs_f32()
            )));
        }
        let wait = backoff.min(remaining);
        tracing::warn!(%target, %error, retry_in_ms = wait.as_millis() as u64, "database not reachable, retrying");
        sleep(wait).await;
        backoff = (backoff * 2).min(PG_BACKOFF_CAP);
    }

    let pool = AnyPoolOptions::new()
        .max_connections(PG_MAX_CONNECTIONS)
        .acquire_timeout(PG_ACQUIRE_TIMEOUT)
        .connect_with(opts)
        .await
        .map_err(|e| fail(redact(url, &e)))?;
    Ok(Db {
        pool,
        backend: Backend::Postgres,
    })
}

/// Error text with the URL's password removed (sqlx errors may embed the URL),
/// in both its percent-encoded and decoded forms.
fn redact(url: &url::Url, e: &dyn std::fmt::Display) -> String {
    let mut msg = e.to_string();
    if let Some(pw) = url.password().filter(|p| !p.is_empty()) {
        msg = msg.replace(pw, "***");
        if let Ok(decoded) = percent_decode(pw)
            && !decoded.is_empty()
        {
            msg = msg.replace(&decoded, "***");
        }
    }
    msg
}

/// Minimal %XX decoder for the password component (avoids a new dependency).
fn percent_decode(s: &str) -> Result<String, std::string::FromUtf8Error> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            // Byte slice, not &str slice: a multibyte char after '%' must not panic.
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out)
}

#[cfg(test)]
mod redact_tests {
    use super::*;

    #[test]
    fn redacts_encoded_and_decoded_password() {
        let url = url::Url::parse("postgres://u:p%40ss%3A%2F%23word@h:5432/d").unwrap();
        let msg = redact(&url, &"x p%40ss%3A%2F%23word y p@ss:/#word z");
        assert_eq!(msg, "x *** y *** z");
    }

    #[test]
    fn percent_decode_handles_edges() {
        assert_eq!(percent_decode("a%40b").unwrap(), "a@b");
        assert_eq!(percent_decode("ab%4").unwrap(), "ab%4");
        assert_eq!(percent_decode("%zz").unwrap(), "%zz");
        assert_eq!(percent_decode("%41").unwrap(), "A");
        assert_eq!(percent_decode("%é1").unwrap(), "%é1");
    }
}

/// Portable boolean: `Any` decodes plain `bool` only from PG BOOLEAN; SQLite INTEGER 0/1
/// arrives as BigInt. Accepts Bool or any integer (`!= 0` is true); encodes as `bool`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DbBool(pub bool);

impl Type<Any> for DbBool {
    fn type_info() -> AnyTypeInfo {
        <bool as Type<Any>>::type_info()
    }

    fn compatible(ty: &AnyTypeInfo) -> bool {
        ty.kind() == AnyTypeInfoKind::Bool || ty.kind().is_integer()
    }
}

impl<'r> Decode<'r, Any> for DbBool {
    fn decode(value: AnyValueRef<'r>) -> Result<Self, BoxDynError> {
        match <bool as Decode<Any>>::decode(value.clone()) {
            Ok(b) => Ok(DbBool(b)),
            Err(_) => Ok(DbBool(<i64 as Decode<Any>>::decode(value)? != 0)),
        }
    }
}

impl Encode<'_, Any> for DbBool {
    fn encode_by_ref(
        &self,
        buf: &mut <Any as Database>::ArgumentBuffer,
    ) -> Result<IsNull, BoxDynError> {
        <bool as Encode<Any>>::encode_by_ref(&self.0, buf)
    }
}
