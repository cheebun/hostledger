//! services Task 3: the domain and misc lists load labels and IPs in batches, so the number of
//! SQL statements does not grow with the page size. Its own test binary: sqlx logs every
//! statement as a `sqlx::query` event (on SQLite from its worker thread), counted here by a
//! process-wide subscriber that no other test shares.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use hostledger_core::catalogs::{Kind, Name, repo as catalogs, usage};
use hostledger_core::common::Status;
use hostledger_core::db::Db;
use hostledger_core::domains::model::DomainRequest;
use hostledger_core::domains::repo as domains;
use hostledger_core::misc::model::MiscRequest;
use hostledger_core::misc::repo as misc;
use serde_json::json;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::{Layer, Registry};

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

static STATEMENTS: AtomicUsize = AtomicUsize::new(0);

struct CountStatements;

impl<S: tracing::Subscriber> Layer<S> for CountStatements {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        if event.metadata().target() == "sqlx::query" {
            STATEMENTS.fetch_add(1, Ordering::SeqCst);
        }
    }
}

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Statements run by both lists for a page of `limit` items each.
async fn statements(db: &Db, limit: i64) -> R<(usize, usize)> {
    let before = STATEMENTS.load(Ordering::SeqCst);
    let page = domains::list(db, Status::All, limit, 0).await?;
    assert_eq!(page.items.len() as i64, limit);
    assert!(
        page.items
            .iter()
            .all(|d| d.labels.len() == 1 && d.input.ips.len() == 2)
    );
    let mid = STATEMENTS.load(Ordering::SeqCst);
    let page = misc::list(db, Status::All, limit, 0).await?;
    assert_eq!(page.items.len() as i64, limit);
    assert!(
        page.items
            .iter()
            .all(|m| m.labels.len() == 1 && m.input.ips.len() == 2)
    );
    Ok((mid - before, STATEMENTS.load(Ordering::SeqCst) - mid))
}

async fn scenario(db: &Db) -> TestResult {
    db.migrate().await?;
    for table in ["domains", "misc_services"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    let mut ids = Vec::new();
    for (kind, name) in [(Kind::Providers, "p"), (Kind::Labels, "x")] {
        let name = Name::parse(name).map_err(|e| e.to_owned())?;
        ids.push(
            catalogs::find_or_create(db, kind, usage::REFS, &name)
                .await?
                .0
                .id,
        );
    }
    for n in 0..20 {
        let common = json!({
            "price_cents": 100, "currency": "USD", "term": "annual",
            "labels": [ids[1]],
            "ips": ["192.0.2.1", "2001:db8::1"],
        });
        let mut d = common.clone();
        d["name"] = json!(format!("d{n:02}.example"));
        d["registrar_id"] = json!(ids[0]);
        let d: DomainRequest = serde_json::from_value(d)?;
        domains::create(db, &d.validate().map_err(|e| format!("{e:?}"))?).await?;
        let mut m = common;
        m["name"] = json!(format!("m{n:02}"));
        m["provider_id"] = json!(ids[0]);
        let m: MiscRequest = serde_json::from_value(m)?;
        misc::create(db, &m.validate().map_err(|e| format!("{e:?}"))?).await?;
    }
    // Count, page, labels, IPs.
    assert_eq!(statements(db, 1).await?, (4, 4));
    assert_eq!(statements(db, 20).await?, (4, 4));
    Ok(())
}

#[tokio::test]
async fn list_statement_count_is_independent_of_page_size() -> TestResult {
    tracing::subscriber::set_global_default(Registry::default().with(CountStatements))?;

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "hostledger-services-queries-{}-{nanos}",
        std::process::id()
    )));
    std::fs::create_dir_all(&tmp.0)?;
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let result = scenario(&db).await;
    db.close().await;
    result?;

    if let Ok(url) = std::env::var("TEST_DATABASE_URL") {
        let db = Db::connect(&url, Duration::from_secs(10)).await?;
        let result = scenario(&db).await;
        db.close().await;
        result?;
    } else {
        eprintln!("skipping PG variant: TEST_DATABASE_URL is unset");
    }
    Ok(())
}
