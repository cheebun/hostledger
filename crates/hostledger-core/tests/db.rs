//! Task 4: pool, SQLite file safety, PG startup retry, migrations, DbBool.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use hostledger_core::db::{Backend, Db, DbBool, DbError};
use sqlx::Row;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const STARTUP: Duration = Duration::from_secs(2);

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        Self(std::env::temp_dir().join(format!(
            "hostledger-db-{tag}-{}-{nanos}",
            std::process::id()
        )))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn mode(p: &Path) -> std::io::Result<u32> {
    Ok(std::fs::metadata(p)?.permissions().mode() & 0o777)
}

fn sqlite_url(file: &Path) -> String {
    format!("sqlite://{}", file.display())
}

#[tokio::test]
async fn new_dir_is_0700_and_file_0600() -> TestResult {
    let tmp = TempDir::new("newdir");
    let dir = tmp.0.join("nested").join("data");
    let file = dir.join("app.db");
    let db = Db::connect(&sqlite_url(&file), STARTUP).await?;
    assert_eq!(db.backend, Backend::Sqlite);
    db.migrate().await?; // forces WAL files to exist
    assert_eq!(mode(&dir)?, 0o700);
    assert_eq!(mode(&file)?, 0o600);
    for side in ["app.db-wal", "app.db-shm"] {
        let p = dir.join(side);
        if p.exists() {
            assert_eq!(mode(&p)?, 0o600, "{side}");
        }
    }
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn preexisting_parent_keeps_its_mode() -> TestResult {
    let tmp = TempDir::new("keepdir");
    std::fs::create_dir_all(&tmp.0)?;
    std::fs::set_permissions(&tmp.0, std::fs::Permissions::from_mode(0o750))?;
    let file = tmp.0.join("ledger.sqlite");
    let db = Db::connect(&sqlite_url(&file), STARTUP).await?;
    assert_eq!(
        mode(&tmp.0)?,
        0o750,
        "parent directory mode must not change"
    );
    assert_eq!(mode(&file)?, 0o600);
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn loose_db_and_wal_files_end_up_owner_only() -> TestResult {
    let tmp = TempDir::new("loosefiles");
    std::fs::create_dir_all(&tmp.0)?;
    let file = tmp.0.join("ledger.sqlite");
    let wal = tmp.0.join("ledger.sqlite-wal");
    std::fs::write(&file, b"")?;
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640))?;
    std::fs::write(&wal, b"")?;
    std::fs::set_permissions(&wal, std::fs::Permissions::from_mode(0o664))?;
    let db = Db::connect(&sqlite_url(&file), STARTUP).await?;
    assert_eq!(mode(&file)?, 0o600, "database file");
    assert_eq!(mode(&wal)?, 0o600, "wal file");
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn sqlite_pragmas_applied() -> TestResult {
    let tmp = TempDir::new("pragma");
    let db = Db::connect(&sqlite_url(&tmp.0.join("app.db")), STARTUP).await?;
    let journal: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(journal, "wal");
    let fk: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(fk, 1);
    let busy: i64 = sqlx::query_scalar("PRAGMA busy_timeout")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(busy, 5000);
    db.close().await;
    Ok(())
}

async fn migrate_twice(db: &Db) -> TestResult {
    db.migrate().await?;
    db.migrate().await?;
    let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&db.pool)
        .await?;
    // Both dirs hold the same versions, so either one gives the count.
    let files = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/sqlite"))?;
    assert_eq!(applied, files.count() as i64);
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM meta")
        .fetch_one(&db.pool)
        .await?;
    assert!(rows >= 0);
    Ok(())
}

#[tokio::test]
async fn sqlite_migrate_is_idempotent() -> TestResult {
    let tmp = TempDir::new("migrate");
    let url = sqlite_url(&tmp.0.join("app.db"));
    let db = Db::connect(&url, STARTUP).await?;
    migrate_twice(&db).await?;
    db.close().await;
    // A second start on the same file is also a no-op.
    let db = Db::connect(&url, STARTUP).await?;
    migrate_twice(&db).await?;
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn ping_then_close() -> TestResult {
    let db = Db::connect("sqlite::memory:", STARTUP).await?;
    db.ping().await?;
    db.close().await;
    assert!(db.ping().await.is_err());
    Ok(())
}

#[tokio::test]
async fn unknown_scheme_rejected_without_leaking() {
    let err = match Db::connect("mysql://u:s3cr3t@127.0.0.1/x", STARTUP).await {
        Err(e) => e,
        Ok(_) => panic!("mysql URL must be rejected"),
    };
    assert!(matches!(err, DbError::UnsupportedScheme(_)));
    assert!(!err.to_string().contains("s3cr3t"));
}

#[tokio::test]
async fn pg_unreachable_retries_then_fails_without_password() {
    let started = Instant::now();
    let err = match Db::connect("postgres://u:s3cr3t@127.0.0.1:1/x", STARTUP).await {
        Err(e) => e,
        Ok(_) => panic!("nothing listens on port 1"),
    };
    let elapsed = started.elapsed();
    let msg = err.to_string();
    eprintln!("{msg}");
    assert!(
        elapsed >= Duration::from_millis(1900) && elapsed <= Duration::from_secs(4),
        "elapsed {elapsed:?}"
    );
    assert!(msg.contains("127.0.0.1:1"), "{msg}");
    assert!(!msg.contains("s3cr3t"), "{msg}");
    assert!(!format!("{err:?}").contains("s3cr3t"));
}

async fn db_bool_round_trip(db: &Db) -> TestResult {
    let ddl = match db.backend {
        Backend::Sqlite => "CREATE TABLE dbbool_test (id BIGINT PRIMARY KEY, flag INTEGER)",
        Backend::Postgres => "CREATE TABLE dbbool_test (id BIGINT PRIMARY KEY, flag BOOLEAN)",
    };
    sqlx::query("DROP TABLE IF EXISTS dbbool_test")
        .execute(&db.pool)
        .await?;
    sqlx::query(ddl).execute(&db.pool).await?;
    for (id, flag) in [
        (1_i64, Some(DbBool(false))),
        (2, Some(DbBool(true))),
        (3, None),
    ] {
        sqlx::query("INSERT INTO dbbool_test (id, flag) VALUES ($1, $2)")
            .bind(id)
            .bind(flag)
            .execute(&db.pool)
            .await?;
    }
    let rows = sqlx::query("SELECT flag FROM dbbool_test ORDER BY id")
        .fetch_all(&db.pool)
        .await?;
    let got: Vec<Option<DbBool>> = rows
        .iter()
        .map(|r| r.try_get("flag"))
        .collect::<Result<_, _>>()?;
    assert_eq!(got, [Some(DbBool(false)), Some(DbBool(true)), None]);
    sqlx::query("DROP TABLE dbbool_test")
        .execute(&db.pool)
        .await?;
    Ok(())
}

#[tokio::test]
async fn sqlite_db_bool() -> TestResult {
    let db = Db::connect("sqlite::memory:", STARTUP).await?;
    // Raw integers (not only 0/1) decode too.
    let (zero, two): (DbBool, DbBool) = sqlx::query_as("SELECT 0, 2").fetch_one(&db.pool).await?;
    assert_eq!((zero, two), (DbBool(false), DbBool(true)));
    let result = db_bool_round_trip(&db).await;
    db.close().await;
    result
}

async fn pg() -> Result<Option<Db>, DbError> {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(None);
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    assert_eq!(db.backend, Backend::Postgres);
    Ok(Some(db))
}

#[tokio::test]
async fn pg_migrate_ping_db_bool() -> TestResult {
    let Some(db) = pg().await? else {
        return Ok(());
    };
    db.ping().await?;
    let result = async {
        migrate_twice(&db).await?;
        db_bool_round_trip(&db).await
    }
    .await;
    db.close().await;
    result
}
