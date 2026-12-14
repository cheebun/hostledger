//! Spike regression test: sqlx `Any` round-trips our portable schema types
//! on SQLite (always) and PostgreSQL (when `TEST_DATABASE_URL` is set).

use hostledger_core::db::DbBool;
use sqlx::any::{AnyPoolOptions, install_default_drivers};
use sqlx::migrate::Migrator;
use sqlx::{AnyPool, Row};

type TestResult = Result<(), Box<dyn std::error::Error>>;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Backend {
    Sqlite,
    Postgres,
}

static SQLITE_MIGRATIONS: Migrator = sqlx::migrate!("migrations/sqlite");
static POSTGRES_MIGRATIONS: Migrator = sqlx::migrate!("migrations/postgres");

const BIG: i64 = 5_000_000_000; // > 2^31
const NEG_CENTS: i64 = -12_345;

async fn connect(url: &str, backend: Backend) -> Result<AnyPool, sqlx::Error> {
    install_default_drivers();
    let mut opts = AnyPoolOptions::new().max_connections(2);
    if backend == Backend::Sqlite {
        // SQLite URLs can't carry journal_mode; foreign_keys=ON is already sqlx's default.
        opts = opts.after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("PRAGMA journal_mode = WAL")
                    .execute(&mut *conn)
                    .await?;
                sqlx::query("PRAGMA foreign_keys = ON")
                    .execute(&mut *conn)
                    .await?;
                Ok(())
            })
        });
    }
    opts.connect(url).await
}

async fn round_trip(pool: &AnyPool, backend: Backend) -> TestResult {
    let migrator = match backend {
        Backend::Sqlite => &SQLITE_MIGRATIONS,
        Backend::Postgres => &POSTGRES_MIGRATIONS,
    };
    migrator.run(pool).await?;
    migrator.run(pool).await?; // idempotent second start

    let applied: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(pool)
        .await?;
    assert_eq!(applied, migrator.iter().count() as i64);
    sqlx::query("INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind("schema")
        .bind("v1")
        .execute(pool)
        .await?;

    let ddl = match backend {
        Backend::Sqlite => {
            "CREATE TABLE spike (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                flag INTEGER NOT NULL,
                cents BIGINT NOT NULL,
                day TEXT NOT NULL,
                ts BIGINT NOT NULL,
                note TEXT
            )"
        }
        Backend::Postgres => {
            "CREATE TABLE spike (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                flag BOOLEAN NOT NULL,
                cents BIGINT NOT NULL,
                day TEXT NOT NULL,
                ts BIGINT NOT NULL,
                note TEXT
            )"
        }
    };
    sqlx::query("DROP TABLE IF EXISTS spike")
        .execute(pool)
        .await?;
    sqlx::query(ddl).execute(pool).await?;

    let insert = "INSERT INTO spike (name, flag, cents, day, ts, note)
                  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id";
    let id_a: i64 = sqlx::query_scalar(insert)
        .bind("a")
        .bind(true)
        .bind(NEG_CENTS)
        .bind("2026-12-08")
        .bind(BIG)
        .bind(None::<String>)
        .fetch_one(pool)
        .await?;
    let id_b: i64 = sqlx::query_scalar(insert)
        .bind("b")
        .bind(false)
        .bind(BIG)
        .bind("1999-01-31")
        .bind(0_i64)
        .bind(Some("hello"))
        .fetch_one(pool)
        .await?;
    assert!(id_a > 0 && id_b > id_a);

    // Upsert: flip "a" to false, set note; RETURNING id must be the existing row.
    let upserted: i64 = sqlx::query_scalar(
        "INSERT INTO spike (name, flag, cents, day, ts, note)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (name) DO UPDATE SET flag = excluded.flag, cents = excluded.cents, note = excluded.note
         RETURNING id",
    )
    .bind("a")
    .bind(false)
    .bind(-BIG)
    .bind("2026-12-08")
    .bind(BIG)
    .bind(Some("upd"))
    .fetch_one(pool)
    .await?;
    assert_eq!(upserted, id_a);

    let rows = sqlx::query("SELECT id, name, flag, cents, day, ts, note FROM spike ORDER BY id")
        .fetch_all(pool)
        .await?;
    assert_eq!(rows.len(), 2);

    let a = &rows[0];
    assert_eq!(a.try_get::<i64, _>("id")?, id_a);
    assert_eq!(a.try_get::<String, _>("name")?, "a");
    assert_eq!(a.try_get::<DbBool, _>("flag")?, DbBool(false));
    // Known gap: plain `bool` can't decode SQLite INTEGER via Any. If this starts passing, drop DbBool.
    assert_eq!(
        a.try_get::<bool, _>("flag").is_ok(),
        backend == Backend::Postgres
    );
    assert_eq!(a.try_get::<i64, _>("cents")?, -BIG);
    assert_eq!(a.try_get::<String, _>("day")?, "2026-12-08");
    assert_eq!(a.try_get::<i64, _>("ts")?, BIG);
    assert_eq!(
        a.try_get::<Option<String>, _>("note")?.as_deref(),
        Some("upd")
    );

    let b = &rows[1];
    assert_eq!(b.try_get::<i64, _>("id")?, id_b);
    assert_eq!(b.try_get::<DbBool, _>("flag")?, DbBool(false));
    assert_eq!(b.try_get::<i64, _>("cents")?, BIG);
    assert_eq!(b.try_get::<String, _>("day")?, "1999-01-31");
    assert_eq!(b.try_get::<i64, _>("ts")?, 0);
    assert_eq!(
        b.try_get::<Option<String>, _>("note")?.as_deref(),
        Some("hello")
    );

    // Fresh true + NULL + negative cents read back via a bound bool filter.
    let id_c: i64 = sqlx::query_scalar(insert)
        .bind("c")
        .bind(true)
        .bind(NEG_CENTS)
        .bind("2000-02-29")
        .bind(BIG)
        .bind(None::<String>)
        .fetch_one(pool)
        .await?;
    let c = sqlx::query("SELECT id, flag, cents, note FROM spike WHERE flag = $1")
        .bind(true)
        .fetch_one(pool)
        .await?;
    assert_eq!(c.try_get::<i64, _>("id")?, id_c);
    assert_eq!(c.try_get::<DbBool, _>("flag")?, DbBool(true));
    assert_eq!(c.try_get::<i64, _>("cents")?, NEG_CENTS);
    assert_eq!(c.try_get::<Option<String>, _>("note")?, None);

    sqlx::query("DROP TABLE spike").execute(pool).await?;
    Ok(())
}

#[tokio::test]
async fn any_round_trip_sqlite() -> TestResult {
    let dir = std::env::temp_dir().join(format!(
        "hostledger-any-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir)?;
    let url = format!("sqlite://{}?mode=rwc", dir.join("spike.db").display());

    let pool = connect(&url, Backend::Sqlite).await?;
    let journal: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(&pool)
        .await?;
    assert_eq!(journal, "wal");
    let fk: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(&pool)
        .await?;
    assert_eq!(fk, 1);

    let result = round_trip(&pool, Backend::Sqlite).await;
    pool.close().await;
    std::fs::remove_dir_all(&dir)?;
    result
}

#[tokio::test]
async fn any_round_trip_postgres() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping any_round_trip_postgres: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let pool = connect(&url, Backend::Postgres).await?;
    let result = round_trip(&pool, Backend::Postgres).await;
    pool.close().await;
    result
}
