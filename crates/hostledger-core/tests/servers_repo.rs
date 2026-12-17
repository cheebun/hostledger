//! servers Task 2: the transactional server repository, the shared label / IP storage and the
//! catalog and due-sweep registrations, on SQLite (always) and PostgreSQL (when
//! `TEST_DATABASE_URL` is set).

use std::path::PathBuf;
use std::time::Duration;

use hostledger_core::catalogs::repo::{self as catalogs, Deleted};
use hostledger_core::catalogs::{Kind, usage};
use hostledger_core::db::{Db, DbBool};
use hostledger_core::http::AppError;
use hostledger_core::pricing::due;
use hostledger_core::servers::model::{DiskRequest, Mode, ServerInput, ServerRequest};
use hostledger_core::servers::repo::{self, Server, Status};
use serde_json::json;
use sqlx::Row;
use time::macros::date;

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
            "hostledger-servers-repo-{tag}-{}-{nanos}",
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

/// Catalog ids created for a scenario.
struct Cats {
    provider: i64,
    location: i64,
    os: i64,
    /// Named "alpha", "Bravo", "charlie", in that order.
    labels: [i64; 3],
    other_provider: i64,
}

async fn entry(db: &Db, kind: Kind, name: &str) -> R<i64> {
    let name = hostledger_core::catalogs::Name::parse(name).map_err(|e| e.to_owned())?;
    let (e, _) = catalogs::find_or_create(db, kind, usage::REFS, &name).await?;
    Ok(e.id)
}

async fn seed(db: &Db) -> R<Cats> {
    for table in [
        "servers",
        "providers",
        "locations",
        "os",
        "labels",
        "exchange_rates",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    Ok(Cats {
        provider: entry(db, Kind::Providers, "Hetzner").await?,
        location: entry(db, Kind::Locations, "Falkenstein").await?,
        os: entry(db, Kind::Os, "Debian 13").await?,
        labels: [
            entry(db, Kind::Labels, "alpha").await?,
            entry(db, Kind::Labels, "Bravo").await?,
            entry(db, Kind::Labels, "charlie").await?,
        ],
        other_provider: entry(db, Kind::Providers, "OVH").await?,
    })
}

fn request(c: &Cats, body: serde_json::Value) -> R<ServerRequest> {
    let mut req: ServerRequest = serde_json::from_value(body)?;
    req.provider_id.get_or_insert(c.provider);
    req.location_id.get_or_insert(c.location);
    req.os_id.get_or_insert(c.os);
    Ok(req)
}

fn valid(req: ServerRequest, mode: Mode) -> R<ServerInput> {
    req.validate(mode)
        .map_err(|e| format!("invalid request: {e:?}").into())
}

/// A request with only the required fields.
fn minimal(c: &Cats, hostname: &str) -> R<ServerInput> {
    valid(
        request(
            c,
            json!({"hostname": hostname, "price_cents": 500, "currency": "USD", "term": "monthly"}),
        )?,
        Mode::Create,
    )
}

/// Every field set.
fn full(c: &Cats) -> R<ServerInput> {
    valid(
        request(
            c,
            json!({
                "hostname": "web-1.example.com",
                "plan": "CX22",
                "virt": "lxc",
                "cpu_cores": 4,
                "cpu_model": "AMD EPYC 7763",
                "ram_mb": 8192,
                "disks": [{"size_mb": 81920, "media": "nvme"}, {"size_mb": 1_048_576, "media": "hdd"}],
                "bandwidth_mb": 20_971_520,
                "port_speed_mbps": 1000,
                "network_type": "dual",
                "price_cents": 1250,
                "currency": "EUR",
                "term": "annual",
                "next_due_date": "2027-01-31",
                "auto_renew": true,
                "original_price_cents": 2500,
                "original_currency": "USD",
                "original_term": "annual",
                "flash": true,
                "keep": false,
                "active": true,
                "transferrable": true,
                "show_public": true,
                "owned_since": "2024-02-29",
                "labels": [c.labels[2], c.labels[0]],
                "ips": ["203.0.113.4", "2001:DB8:0::1"],
                "notes": "line one\nline two",
            }),
        )?,
        Mode::Create,
    )
}

fn label_names(s: &Server) -> Vec<&str> {
    s.labels.iter().map(|l| l.name.as_str()).collect()
}

fn fields(r: Result<Server, AppError>) -> R<Vec<(String, String)>> {
    match r {
        Err(AppError::Validation(f)) => Ok(f.into_iter().collect()),
        other => Err(format!("expected a validation error, got {other:?}").into()),
    }
}

fn pairs(p: &[(&str, &str)]) -> Vec<(String, String)> {
    p.iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect()
}

async fn count(db: &Db, table: &str) -> R<i64> {
    Ok(
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
            .fetch_one(&db.pool)
            .await?,
    )
}

// --- scenarios ------------------------------------------------------------------------------

async fn round_trip(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let input = full(&c)?;
    let created = repo::create(db, &input).await?;
    // Labels come back by name, case-insensitively (no position column); everything else as sent.
    let mut want = input.clone();
    want.labels = vec![c.labels[0], c.labels[2]];
    assert_eq!(created.input, want, "create returns what was stored");
    assert!(created.input.promo, "flash implies promo");
    assert_eq!(
        created.input.initial.as_ref().map(|i| i.price_cents),
        Some(1250)
    );
    assert_eq!(created.input.ips, ["203.0.113.4", "2001:db8::1"]);
    assert_eq!(
        (
            created.provider.name.as_str(),
            created.location.name.as_str(),
            created.os.name.as_str()
        ),
        ("Hetzner", "Falkenstein", "Debian 13")
    );
    assert_eq!(label_names(&created), ["alpha", "charlie"]);
    assert!(created.created_at > 0 && created.updated_at == created.created_at);

    let got = repo::get(db, created.id)
        .await?
        .ok_or("created server not found")?;
    assert_eq!(got, created);

    // Update replaces every child set exactly, in the order sent.
    let mut req = request(
        &c,
        json!({
            "hostname": "web-1b.example.com",
            "provider_id": c.other_provider,
            "price_cents": 1300,
            "currency": "EUR",
            "term": "monthly",
            "initial_price_cents": 999,
            "initial_currency": "GBP",
            "disks": [{"size_mb": 512, "media": "ssd"}, {"size_mb": 256, "media": "hdd"}, {"size_mb": 1024, "media": "nvme"}],
            "labels": [c.labels[1]],
            "ips": ["2001:db8::2", "198.51.100.7", "203.0.113.4"],
        }),
    )?;
    req.disks.push(DiskRequest {
        size_mb: Some(128),
        media: Some("ssd".to_owned()),
    });
    let changed = valid(req, Mode::Update)?;
    let updated = repo::update(db, created.id, &changed).await?;
    assert_eq!(updated.input, changed);
    assert_eq!(
        updated
            .input
            .disks
            .iter()
            .map(|d| d.size_mb)
            .collect::<Vec<_>>(),
        [512, 256, 1024, 128]
    );
    assert_eq!(
        updated.input.ips,
        ["2001:db8::2", "198.51.100.7", "203.0.113.4"]
    );
    assert_eq!(label_names(&updated), ["Bravo"]);
    assert_eq!(updated.provider.name, "OVH");
    assert_eq!(updated.created_at, created.created_at);
    assert!(updated.updated_at >= created.updated_at);
    assert_eq!(repo::get(db, created.id).await?, Some(updated));
    assert_eq!(count(db, "server_disks").await?, 4);
    assert_eq!(count(db, "server_ips").await?, 3);
    assert_eq!(count(db, "server_labels").await?, 1);

    // A minimal server: no children, optional fields empty.
    let bare = repo::create(db, &minimal(&c, "bare")?).await?;
    assert!(bare.input.disks.is_empty() && bare.labels.is_empty() && bare.input.ips.is_empty());
    assert_eq!(bare.input.plan, None);
    assert_eq!(repo::get(db, bare.id).await?, Some(bare));
    Ok(())
}

async fn unknown_references(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let mut input = minimal(&c, "x")?;
    input.provider_id = 1_000_001;
    input.location_id = 1_000_002;
    input.os_id = 1_000_003;
    assert_eq!(
        fields(repo::create(db, &input).await)?,
        pairs(&[
            ("location_id", "unknown location"),
            ("os_id", "unknown OS"),
            ("provider_id", "unknown provider"),
        ])
    );
    assert_eq!(count(db, "servers").await?, 0);

    // A bad label fails after the row and its disks were written: all of it is rolled back.
    let mut input = full(&c)?;
    input.labels.push(1_000_004);
    assert_eq!(
        fields(repo::create(db, &input).await)?,
        pairs(&[("labels", "unknown label")])
    );
    for table in ["servers", "server_disks", "server_labels", "server_ips"] {
        assert_eq!(count(db, table).await?, 0, "{table} after a failed create");
    }

    // On update the old row and children are kept.
    let saved = repo::create(db, &full(&c)?).await?;
    let mut input = minimal(&c, "renamed")?;
    input.labels = vec![c.labels[1], 1_000_004];
    assert_eq!(
        fields(repo::update(db, saved.id, &input).await)?,
        pairs(&[("labels", "unknown label")])
    );
    input.labels.clear();
    input.os_id = 1_000_003;
    assert_eq!(
        fields(repo::update(db, saved.id, &input).await)?,
        pairs(&[("os_id", "unknown OS")])
    );
    assert_eq!(repo::get(db, saved.id).await?, Some(saved));

    // Unknown server id.
    assert!(matches!(
        repo::update(db, 1_000_005, &minimal(&c, "x")?).await,
        Err(AppError::NotFound)
    ));
    Ok(())
}

async fn delete_and_catalog_guard(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let a = repo::create(db, &full(&c)?).await?;
    repo::create(db, &minimal(&c, "b")?).await?;

    let providers = catalogs::list(db, Kind::Providers, usage::REFS).await?;
    let used: Vec<(&str, i64)> = providers
        .iter()
        .map(|e| (e.name.as_str(), e.used))
        .collect();
    assert_eq!(used, [("Hetzner", 2), ("OVH", 0)]);
    let labels = catalogs::list(db, Kind::Labels, usage::REFS).await?;
    let used: Vec<i64> = labels.iter().map(|e| e.used).collect();
    assert_eq!(used, [1, 0, 1]);
    for (kind, id) in [
        (Kind::Providers, c.provider),
        (Kind::Locations, c.location),
        (Kind::Os, c.os),
        (Kind::Labels, c.labels[0]),
    ] {
        assert!(
            matches!(
                catalogs::delete(db, kind, usage::REFS, id).await?,
                Deleted::InUse(_)
            ),
            "{kind:?} in use must not be deleted"
        );
    }
    assert!(matches!(
        catalogs::delete(db, Kind::Labels, usage::REFS, c.labels[1]).await?,
        Deleted::Done
    ));

    assert!(repo::delete(db, a.id).await?);
    assert!(!repo::delete(db, a.id).await?);
    assert_eq!(repo::get(db, a.id).await?, None);
    for table in ["server_disks", "server_labels", "server_ips"] {
        assert_eq!(count(db, table).await?, 0, "{table} after delete");
    }
    assert_eq!(count(db, "servers").await?, 1);
    assert!(matches!(
        catalogs::delete(db, Kind::Labels, usage::REFS, c.labels[0]).await?,
        Deleted::Done
    ));
    Ok(())
}

async fn due_sweep(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let mut renew = minimal(&c, "renew")?;
    renew.price =
        hostledger_core::pricing::Price::new(500, "USD", "monthly", Some("2027-01-15"), true)
            .map_err(AppError::Validation)?;
    let mut lapse = renew.clone();
    lapse.hostname = "lapse".to_owned();
    lapse.price.auto_renew = false;
    let renew = repo::create(db, &renew).await?;
    let lapse = repo::create(db, &lapse).await?;

    let counts = due::sweep(db, due::TABLES, date!(2027 - 04 - 02)).await?;
    assert_eq!((counts.rolled, counts.deactivated), (1, 1));
    let renew = repo::get(db, renew.id).await?.ok_or("renew")?;
    assert_eq!(renew.input.price.next_due_date, Some(date!(2027 - 04 - 15)));
    assert!(renew.input.active);
    let lapse = repo::get(db, lapse.id).await?.ok_or("lapse")?;
    assert!(!lapse.input.active);
    assert!(lapse.input.keep, "the sweep never changes keep");
    Ok(())
}

async fn list_pages(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let mut ids = Vec::new();
    for (name, active) in [
        ("delta", true),
        ("Bravo", false),
        ("alpha", true),
        ("charlie", true),
    ] {
        let mut input = full(&c)?;
        input.hostname = name.to_owned();
        input.active = active;
        ids.push(repo::create(db, &input).await?.id);
    }
    // Same hostname as an earlier one: ordered by id after the name.
    let dup = repo::create(db, &minimal(&c, "ALPHA")?).await?;

    let names = |p: &repo::Page| -> Vec<String> {
        p.items.iter().map(|s| s.input.hostname.clone()).collect()
    };
    let all = repo::list(db, Status::All, 100, 0).await?;
    assert_eq!(all.total, 5);
    assert_eq!(names(&all), ["alpha", "ALPHA", "Bravo", "charlie", "delta"]);
    // Children are loaded on list items too.
    let first = &all.items[0];
    assert_eq!(Some(first), repo::get(db, ids[2]).await?.as_ref());
    assert_eq!(all.items[1].id, dup.id);
    assert!(all.items[1].labels.is_empty() && all.items[1].input.ips.is_empty());
    assert_eq!(all.items[2].input.disks.len(), 2);

    let page = repo::list(db, Status::All, 2, 1).await?;
    assert_eq!(
        (page.total, names(&page)),
        (5, vec!["ALPHA".into(), "Bravo".into()])
    );
    let past = repo::list(db, Status::All, 2, 10).await?;
    assert_eq!((past.total, past.items.len()), (5, 0));

    let active = repo::list(db, Status::Active, 100, 0).await?;
    assert_eq!(active.total, 4);
    assert_eq!(names(&active), ["alpha", "ALPHA", "charlie", "delta"]);
    let inactive = repo::list(db, Status::Inactive, 1, 0).await?;
    assert_eq!(
        (inactive.total, names(&inactive)),
        (1, vec!["Bravo".into()])
    );

    // Stored booleans really are 0/1 (SQLite) or BOOLEAN (PG), read through DbBool.
    let row = sqlx::query("SELECT active FROM servers WHERE id = $1")
        .bind(ids[1])
        .fetch_one(&db.pool)
        .await?;
    assert!(!row.try_get::<DbBool, _>("active")?.0);
    Ok(())
}

/// SQLite only (trigger syntax): an entry deleted after the pre-check passed, forced by a trigger
/// that deletes it inside the very insert, so the foreign key itself fails. SQLite doesn't name
/// the constraint, so the row step reports all three references.
async fn foreign_key_race(db: &Db) -> TestResult {
    let c = seed(db).await?;
    sqlx::query(
        "CREATE TRIGGER drop_label BEFORE INSERT ON server_labels \
         BEGIN DELETE FROM labels WHERE id = NEW.label_id; END",
    )
    .execute(&db.pool)
    .await?;
    assert_eq!(
        fields(repo::create(db, &full(&c)?).await)?,
        pairs(&[("labels", "unknown label")])
    );
    for table in ["servers", "server_disks", "server_labels", "server_ips"] {
        assert_eq!(count(db, table).await?, 0, "{table} after a failed create");
    }
    sqlx::query("DROP TRIGGER drop_label")
        .execute(&db.pool)
        .await?;

    sqlx::query(
        "CREATE TRIGGER drop_provider BEFORE INSERT ON servers \
         BEGIN DELETE FROM providers WHERE id = NEW.provider_id; END",
    )
    .execute(&db.pool)
    .await?;
    assert_eq!(
        fields(repo::create(db, &minimal(&c, "x")?).await)?,
        pairs(&[
            ("location_id", "unknown location"),
            ("os_id", "unknown OS"),
            ("provider_id", "unknown provider"),
        ])
    );
    assert_eq!(count(db, "servers").await?, 0);
    assert_eq!(
        count(db, "providers").await?,
        2,
        "the trigger's delete rolled back"
    );
    Ok(())
}

// --- SQLite: one temp file per test ---------------------------------------------------------

macro_rules! sqlite_test {
    ($name:ident, $scenario:ident) => {
        #[tokio::test]
        async fn $name() -> TestResult {
            let tmp = TempDir::new(stringify!($name));
            let url = format!("sqlite://{}", tmp.0.join("t.db").display());
            let db = Db::connect(&url, Duration::from_secs(2)).await?;
            db.migrate().await?;
            let result = $scenario(&db).await;
            db.close().await;
            result
        }
    };
}

sqlite_test!(round_trip_and_exact_replacement, round_trip);
sqlite_test!(
    unknown_ids_are_field_errors_and_roll_back,
    unknown_references
);
sqlite_test!(
    delete_cascades_and_catalog_entries_in_use_are_kept,
    delete_and_catalog_guard
);
sqlite_test!(due_sweep_rolls_and_deactivates_servers, due_sweep);
sqlite_test!(list_paging_total_and_status, list_pages);
sqlite_test!(
    a_foreign_key_failing_after_the_check_is_a_field_error,
    foreign_key_race
);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_servers_repo_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        round_trip(&db).await?;
        unknown_references(&db).await?;
        delete_and_catalog_guard(&db).await?;
        due_sweep(&db).await?;
        list_pages(&db).await?;
        seed(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
