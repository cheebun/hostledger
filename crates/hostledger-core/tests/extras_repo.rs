//! extras Task 3: migration `0007_ip_whois` and `extras::repo` — one row per address shared by
//! every service, success / failure writes, the attachment check and the orphan prune, on SQLite
//! (always) and PostgreSQL (when `TEST_DATABASE_URL` is set). One test function in its own binary:
//! `load` is proven to be one statement by counting `sqlx::query` events with a process-wide
//! subscriber that no other test shares.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use hostledger_core::catalogs::{Kind, Name, repo as catalogs, usage};
use hostledger_core::db::Db;
use hostledger_core::domains::model::DomainRequest;
use hostledger_core::domains::repo as domains;
use hostledger_core::extras::repo::{self as whois, Data, Stored};
use hostledger_core::misc::model::MiscRequest;
use hostledger_core::misc::repo as misc;
use hostledger_core::servers::model::{Mode, ServerInput, ServerRequest};
use hostledger_core::servers::repo as servers;
use serde_json::json;
use sqlx::Row;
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

fn s(v: &str) -> Option<String> {
    Some(v.to_owned())
}

fn tokyo() -> Data {
    Data {
        country: s("Japan"),
        country_code: s("JP"),
        region: s("Tokyo"),
        city: s("Tokyo"),
        asn: Some(2516),
        org: s("KDDI"),
        isp: s("KDDI Corporation"),
    }
}

async fn entry(db: &Db, kind: Kind, name: &str) -> R<i64> {
    let name = Name::parse(name).map_err(|e| e.to_owned())?;
    Ok(catalogs::find_or_create(db, kind, usage::REFS, &name)
        .await?
        .0
        .id)
}

fn server_input(cats: &[i64; 3], ips: &[&str]) -> R<ServerInput> {
    let req: ServerRequest = serde_json::from_value(json!({
        "hostname": "web-1", "price_cents": 500, "currency": "USD", "term": "monthly",
        "provider_id": cats[0], "location_id": cats[1], "os_id": cats[2], "ips": ips,
    }))?;
    req.validate(Mode::Create)
        .map_err(|e| format!("invalid server: {e:?}").into())
}

async fn statements<T>(f: impl Future<Output = T>) -> (T, usize) {
    let before = STATEMENTS.load(Ordering::SeqCst);
    let out = f.await;
    (out, STATEMENTS.load(Ordering::SeqCst) - before)
}

async fn schema(db: &Db) -> TestResult {
    db.migrate().await?;
    db.migrate().await?;
    for table in [
        "ip_whois",
        "servers",
        "domains",
        "misc_services",
        "providers",
        "locations",
        "os",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    // Every column, and an ASN above 2³¹ survives (BIGINT).
    sqlx::query("INSERT INTO ip_whois (address, asn) VALUES ('192.0.2.1', 4294967295)")
        .execute(&db.pool)
        .await?;
    let row = sqlx::query(
        "SELECT address, country, country_code, region, city, asn, org, isp, fetched_at, \
         last_error_at, last_error FROM ip_whois",
    )
    .fetch_one(&db.pool)
    .await?;
    assert_eq!(row.try_get::<Option<i64>, _>("asn")?, Some(4_294_967_295));
    assert_eq!(row.try_get::<Option<String>, _>("country")?, None);
    assert_eq!(row.try_get::<Option<i64>, _>("fetched_at")?, None);
    let dup = sqlx::query("INSERT INTO ip_whois (address) VALUES ('192.0.2.1')")
        .execute(&db.pool)
        .await;
    assert!(dup.is_err(), "address is the primary key");
    sqlx::query("DELETE FROM ip_whois")
        .execute(&db.pool)
        .await?;
    Ok(())
}

async fn writes(db: &Db) -> TestResult {
    let a = "1.1.1.1";
    let ok = whois::store_success(db, a, &tokyo(), 100).await?;
    let want = Stored {
        address: a.to_owned(),
        data: tokyo(),
        fetched_at: Some(100),
        last_error_at: None,
        last_error: None,
    };
    assert_eq!(ok, want);

    // A failure keeps the data and the success time, and records the error.
    let failed = whois::store_failure(db, a, "HTTP 500", 200).await?;
    let want = Stored {
        last_error_at: Some(200),
        last_error: s("HTTP 500"),
        ..want
    };
    assert_eq!(failed, want);

    // A success replaces every data column (absent ones become null) and clears the error.
    let partial = Data {
        country: s("Australia"),
        asn: Some(13335),
        ..Data::default()
    };
    let ok = whois::store_success(db, a, &partial, 300).await?;
    assert_eq!(
        ok,
        Stored {
            address: a.to_owned(),
            data: partial.clone(),
            fetched_at: Some(300),
            last_error_at: None,
            last_error: None,
        }
    );

    // A failure on an address never looked up creates a row with null data.
    let b = "2606:4700::1111";
    let fresh = whois::store_failure(db, b, "request timed out", 400).await?;
    assert_eq!(
        fresh,
        Stored {
            address: b.to_owned(),
            data: Data::default(),
            fetched_at: None,
            last_error_at: Some(400),
            last_error: s("request timed out"),
        }
    );

    // `load`: only stored rows, one statement whatever the number of addresses.
    let asked: Vec<String> = [a, b, "8.8.8.8"].map(str::to_owned).into();
    let (map, n) = statements(whois::load(db, &asked)).await;
    let map = map?;
    assert_eq!(n, 1, "load is one statement");
    assert_eq!(map.len(), 2);
    assert_eq!(map.get(a).map(|r| &r.data), Some(&partial));
    assert_eq!(map.get(b), Some(&fresh));
    let many: Vec<String> = (0..256)
        .map(|i| format!("10.0.{}.{}", i / 250, i % 250))
        .collect();
    let mut many = many;
    many[255] = a.to_owned();
    let (map, n) = statements(whois::load(db, &many)).await;
    assert_eq!((map?.len(), n), (1, 1), "256 addresses, one statement");
    let (map, n) = statements(whois::load(db, &[])).await;
    assert_eq!((map?.len(), n), (0, 0), "nothing asked, nothing run");
    Ok(())
}

async fn attachment_and_prune(db: &Db) -> TestResult {
    sqlx::query("DELETE FROM ip_whois")
        .execute(&db.pool)
        .await?;
    let cats = [
        entry(db, Kind::Providers, "Hetzner").await?,
        entry(db, Kind::Locations, "Falkenstein").await?,
        entry(db, Kind::Os, "Debian 13").await?,
    ];
    let server =
        servers::create(db, &server_input(&cats, &["1.1.1.1", "2606:4700::1111"])?).await?;
    let d: DomainRequest = serde_json::from_value(json!({
        "name": "example.com", "registrar_id": cats[0], "price_cents": 1000,
        "currency": "USD", "term": "annual", "ips": ["1.1.1.1", "8.8.8.8"],
    }))?;
    let domain = domains::create(db, &d.validate().map_err(|e| format!("{e:?}"))?).await?;
    let m: MiscRequest = serde_json::from_value(json!({
        "name": "Backup", "price_cents": 500, "currency": "USD", "term": "monthly",
        "ips": ["9.9.9.9"],
    }))?;
    let misc_row = misc::create(db, &m.validate().map_err(|e| format!("{e:?}"))?).await?;

    for (addr, on) in [
        ("2606:4700::1111", "a server"),
        ("8.8.8.8", "a domain"),
        ("9.9.9.9", "a misc service"),
        ("1.1.1.1", "a server and a domain"),
    ] {
        assert!(whois::is_attached(db, addr).await?, "{addr} on {on}");
    }
    for addr in ["4.4.4.4", "2606:4700::1112", "1.1.1"] {
        assert!(
            !whois::is_attached(db, addr).await?,
            "{addr} attached nowhere"
        );
    }

    // One row per address, shared by the server and the domain.
    for addr in [
        "1.1.1.1",
        "2606:4700::1111",
        "8.8.8.8",
        "9.9.9.9",
        "4.4.4.4",
    ] {
        whois::store_success(db, addr, &tokyo(), 10).await?;
    }
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ip_whois")
        .fetch_one(&db.pool)
        .await?;
    assert_eq!(rows, 5);

    // Nothing orphaned but 4.4.4.4.
    assert_eq!(whois::prune(db).await?, 1);

    // An edit that keeps 1.1.1.1 and drops the IPv6 address; a delete of the misc service.
    servers::update(db, server.id, &server_input(&cats, &["1.1.1.1"])?).await?;
    assert!(misc::delete(db, misc_row.id).await?);
    assert_eq!(
        whois::prune(db).await?,
        2,
        "the dropped and the deleted address"
    );
    let all: Vec<String> = [
        "1.1.1.1",
        "2606:4700::1111",
        "8.8.8.8",
        "9.9.9.9",
        "4.4.4.4",
    ]
    .map(str::to_owned)
    .into();
    let left = whois::load(db, &all).await?;
    let mut keys: Vec<&str> = left.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["1.1.1.1", "8.8.8.8"]);
    assert_eq!(
        left["1.1.1.1"].data,
        tokyo(),
        "the edit kept the row's data"
    );

    // Deleting the domain orphans 8.8.8.8 only: 1.1.1.1 is still on the server.
    assert!(domains::delete(db, domain.id).await?);
    assert_eq!(whois::prune(db).await?, 1);
    assert_eq!(whois::prune(db).await?, 0);
    assert_eq!(whois::load(db, &all).await?.len(), 1);
    Ok(())
}

async fn scenario(db: &Db) -> TestResult {
    schema(db).await?;
    writes(db).await?;
    attachment_and_prune(db).await
}

#[tokio::test]
async fn ip_whois_storage() -> TestResult {
    tracing::subscriber::set_global_default(Registry::default().with(CountStatements))?;

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "hostledger-extras-repo-{}-{nanos}",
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
