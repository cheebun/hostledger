//! servers Task 2: the list loads children in batches, so the number of SQL statements does not
//! grow with the page size; Part 2 Task 1: `stats` runs two statements whatever the server count.
//! Its own test binary: sqlx logs every statement as a `sqlx::query` event (on SQLite from its
//! worker thread), counted here by a process-wide subscriber that no other test shares.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use hostledger_core::catalogs::{Kind, Name, repo as catalogs, usage};
use hostledger_core::db::Db;
use hostledger_core::servers::model::{Mode, ServerRequest};
use hostledger_core::servers::repo::{self, Status};
use serde_json::json;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::{Layer, Registry};

type TestResult = Result<(), Box<dyn std::error::Error>>;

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

/// Statements run by `list` for a page of `limit` servers.
async fn statements(db: &Db, limit: i64) -> Result<usize, Box<dyn std::error::Error>> {
    let before = STATEMENTS.load(Ordering::SeqCst);
    let page = repo::list(db, Status::All, limit, 0).await?;
    assert_eq!(page.items.len() as i64, limit);
    assert!(
        page.items
            .iter()
            .all(|s| s.labels.len() == 1 && s.input.ips.len() == 2 && s.input.disks.len() == 2)
    );
    Ok(STATEMENTS.load(Ordering::SeqCst) - before)
}

/// Statements run by `stats` over `servers` active monthly servers.
async fn stats_statements(db: &Db, servers: i64) -> Result<usize, Box<dyn std::error::Error>> {
    let before = STATEMENTS.load(Ordering::SeqCst);
    let stats = repo::stats(db).await?;
    assert_eq!(
        (stats.total, stats.recurring.len() as i64),
        (servers, servers)
    );
    Ok(STATEMENTS.load(Ordering::SeqCst) - before)
}

async fn scenario(db: &Db) -> TestResult {
    db.migrate().await?;
    sqlx::query("DELETE FROM servers").execute(&db.pool).await?;
    let mut ids = Vec::new();
    let mut stats_with_one = 0;
    for (kind, name) in [
        (Kind::Providers, "p"),
        (Kind::Locations, "l"),
        (Kind::Os, "o"),
        (Kind::Labels, "x"),
    ] {
        let name = Name::parse(name).map_err(|e| e.to_owned())?;
        ids.push(
            catalogs::find_or_create(db, kind, usage::REFS, &name)
                .await?
                .0
                .id,
        );
    }
    for n in 0..20 {
        let req: ServerRequest = serde_json::from_value(json!({
            "hostname": format!("s{n:02}"),
            "provider_id": ids[0], "location_id": ids[1], "os_id": ids[2],
            "price_cents": 100, "currency": "USD", "term": "monthly",
            "disks": [{"size_mb": 10, "media": "ssd"}, {"size_mb": 20, "media": "hdd"}],
            "labels": [ids[3]],
            "ips": ["192.0.2.1", "2001:db8::1"],
        }))?;
        let input = req.validate(Mode::Create).map_err(|e| format!("{e:?}"))?;
        repo::create(db, &input).await?;
        if n == 0 {
            stats_with_one = stats_statements(db, 1).await?;
        }
    }
    // Counts, then the active recurring prices.
    assert_eq!((stats_with_one, stats_statements(db, 20).await?), (2, 2));

    let one = statements(db, 1).await?;
    let twenty = statements(db, 20).await?;
    // Count, page, labels, IPs, disks.
    assert_eq!((one, twenty), (5, 5));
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
        "hostledger-servers-queries-{}-{nanos}",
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
