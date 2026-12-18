//! services Task 2: migration `0006_services` — applies twice, defaults, the unique domain name,
//! the optional misc provider and the label / IP cascades, on SQLite (always) and PostgreSQL (when
//! `TEST_DATABASE_URL` is set).

use std::path::PathBuf;
use std::time::Duration;

use hostledger_core::db::{Backend, Db, DbBool};
use sqlx::Row;

type TestResult = Result<(), Box<dyn std::error::Error>>;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-services-schema-{tag}-{}-{nanos}",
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

async fn insert_named(db: &Db, table: &str, name: &str) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "INSERT INTO {table} (name, name_key, created_at) VALUES ($1, $1, 0) RETURNING id"
    )))
    .bind(name.to_owned())
    .fetch_one(&db.pool)
    .await
}

async fn insert_domain(db: &Db, name: &str, registrar: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO domains (name, registrar_id, price_cents, currency, term, created_at, updated_at) \
         VALUES ($1, $2, 1000, 'USD', 'annual', 0, 0) RETURNING id",
    )
    .bind(name.to_owned())
    .bind(registrar)
    .fetch_one(&db.pool)
    .await
}

async fn count(db: &Db, sql: &str, id: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .bind(id)
        .fetch_one(&db.pool)
        .await
}

async fn schema_rules(db: &Db, tag: &str) -> TestResult {
    db.migrate().await?;
    db.migrate().await?;
    let registrar = insert_named(db, "providers", &format!("reg-{tag}")).await?;
    let label = insert_named(db, "labels", &format!("lbl-{tag}")).await?;

    let name = format!("{tag}.example");
    let domain = insert_domain(db, &name, registrar).await?;
    let row = sqlx::query("SELECT notes, active, auto_renew, ns1 FROM domains WHERE id = $1")
        .bind(domain)
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(row.try_get::<String, _>("notes")?, "");
    assert!(row.try_get::<DbBool, _>("active")?.0, "active defaults on");
    assert!(
        !row.try_get::<DbBool, _>("auto_renew")?.0,
        "auto_renew defaults off"
    );
    assert_eq!(row.try_get::<Option<String>, _>("ns1")?, None);
    assert!(
        insert_domain(db, &name, registrar).await.is_err(),
        "a duplicate name must fail the UNIQUE"
    );

    let misc: i64 = sqlx::query_scalar(
        "INSERT INTO misc_services (name, price_cents, currency, term, created_at, updated_at) \
         VALUES ('Backup', 500, 'EUR', 'monthly', 0, 0) RETURNING id",
    )
    .fetch_one(&db.pool)
    .await?;
    let provider: Option<i64> =
        sqlx::query_scalar("SELECT provider_id FROM misc_services WHERE id = $1")
            .bind(misc)
            .fetch_one(&db.pool)
            .await?;
    assert_eq!(provider, None, "a misc service needs no provider");

    for (owner, id) in [("domain", domain), ("misc", misc)] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO {owner}_labels ({owner}_id, label_id) VALUES ($1, $2)"
        )))
        .bind(id)
        .bind(label)
        .execute(&db.pool)
        .await?;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO {owner}_ips ({owner}_id, address) VALUES ($1, '2001:db8::1')"
        )))
        .bind(id)
        .execute(&db.pool)
        .await?;
    }
    for (table, owner, id) in [
        ("domains", "domain", domain),
        ("misc_services", "misc", misc),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE id = $1"
        )))
        .bind(id)
        .execute(&db.pool)
        .await?;
        for child in ["labels", "ips"] {
            let sql = format!("SELECT COUNT(*) FROM {owner}_{child} WHERE {owner}_id = $1");
            assert_eq!(count(db, &sql, id).await?, 0, "{owner}_{child} cascade");
        }
    }
    Ok(())
}

#[tokio::test]
async fn sqlite_services_schema() -> TestResult {
    let tmp = TempDir::new("sqlite");
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let result = schema_rules(&db, "sqlite").await;
    db.close().await;
    result
}

#[tokio::test]
async fn pg_services_schema() -> TestResult {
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
