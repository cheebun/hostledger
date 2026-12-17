//! servers Task 1: migration `0005_servers` — defaults and the Flash ⇒ Promo CHECK, on SQLite
//! (always) and PostgreSQL (when `TEST_DATABASE_URL` is set).

use std::path::PathBuf;
use std::time::Duration;

use hostledger_core::db::{Backend, Db, DbBool};
use sqlx::Row;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-servers-schema-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One entry in each required catalog; returns `(provider, location, os)` ids.
async fn seed_catalogs(db: &Db, tag: &str) -> R<(i64, i64, i64)> {
    let mut ids = Vec::new();
    for table in ["providers", "locations", "os"] {
        let name = format!("schema-{tag}");
        let id: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "INSERT INTO {table} (name, name_key, created_at) VALUES ($1, $2, 0) RETURNING id"
        )))
        .bind(name.clone())
        .bind(name)
        .fetch_one(&db.pool)
        .await?;
        ids.push(id);
    }
    Ok((ids[0], ids[1], ids[2]))
}

/// A server row with only the required columns plus the two flags under test.
async fn insert(
    db: &Db,
    cats: (i64, i64, i64),
    promo: bool,
    flash: bool,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO servers (hostname, provider_id, location_id, os_id, price_cents, currency, term, \
         promo, flash, created_at, updated_at) \
         VALUES ('h.example', $1, $2, $3, 100, 'USD', 'monthly', $4, $5, 0, 0) RETURNING id",
    )
    .bind(cats.0)
    .bind(cats.1)
    .bind(cats.2)
    .bind(promo)
    .bind(flash)
    .fetch_one(&db.pool)
    .await
}

async fn schema_rules(db: &Db, tag: &str) -> TestResult {
    db.migrate().await?;
    db.migrate().await?;
    let cats = seed_catalogs(db, tag).await?;

    let id = insert(db, cats, false, false).await?;
    let row = sqlx::query(
        "SELECT virt, notes, active, keep, auto_renew, promo, flash, transferrable, show_public \
         FROM servers WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&db.pool)
    .await?;
    assert_eq!(row.try_get::<String, _>("virt")?, "kvm");
    assert_eq!(row.try_get::<String, _>("notes")?, "");
    let flag = |c: &str| row.try_get::<DbBool, _>(c).map(|b| b.0);
    assert!(
        flag("active")? && flag("keep")?,
        "active and keep default on"
    );
    for off in [
        "auto_renew",
        "promo",
        "flash",
        "transferrable",
        "show_public",
    ] {
        assert!(!flag(off)?, "{off} defaults off");
    }

    assert!(insert(db, cats, true, true).await.is_ok());
    assert!(insert(db, cats, true, false).await.is_ok());
    assert!(
        insert(db, cats, false, true).await.is_err(),
        "flash without promo must fail the CHECK"
    );
    Ok(())
}

#[tokio::test]
async fn sqlite_schema_defaults_and_flash_check() -> TestResult {
    let tmp = TempDir::new("sqlite");
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let result = schema_rules(&db, "sqlite").await;
    db.close().await;
    result
}

#[tokio::test]
async fn pg_schema_defaults_and_flash_check() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    assert_eq!(db.backend, Backend::Postgres);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let result = schema_rules(&db, &format!("pg-{nanos}")).await;
    db.close().await;
    result
}
