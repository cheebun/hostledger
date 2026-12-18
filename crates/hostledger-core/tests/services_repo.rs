//! services Task 3: the domain and misc repositories and their catalog-usage and due-sweep
//! registrations, on SQLite (always) and PostgreSQL (when `TEST_DATABASE_URL` is set).

use std::path::PathBuf;
use std::time::Duration;

use hostledger_core::catalogs::repo::{self as catalogs, Deleted};
use hostledger_core::catalogs::{Kind, usage};
use hostledger_core::common::Status;
use hostledger_core::db::Db;
use hostledger_core::domains::model::{DomainInput, DomainRequest};
use hostledger_core::domains::repo::{self as domains, Domain};
use hostledger_core::http::AppError;
use hostledger_core::misc::model::{MiscInput, MiscRequest};
use hostledger_core::misc::repo::{self as misc, Misc};
use hostledger_core::pricing::{Price, due};
use hostledger_core::servers::model::{Mode, ServerRequest};
use hostledger_core::servers::repo as servers;
use serde_json::json;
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
            "hostledger-services-repo-{tag}-{}-{nanos}",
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
    /// "Gandi".
    provider: i64,
    /// "Porkbun".
    other_provider: i64,
    location: i64,
    os: i64,
    /// Named "alpha", "Bravo", "charlie", in that order.
    labels: [i64; 3],
}

async fn entry(db: &Db, kind: Kind, name: &str) -> R<i64> {
    let name = hostledger_core::catalogs::Name::parse(name).map_err(|e| e.to_owned())?;
    let (e, _) = catalogs::find_or_create(db, kind, usage::REFS, &name).await?;
    Ok(e.id)
}

/// Empties every service and catalog table (children go by cascade), so the PG suite can rerun.
async fn clear(db: &Db) -> TestResult {
    for table in [
        "domains",
        "misc_services",
        "servers",
        "providers",
        "locations",
        "os",
        "labels",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&db.pool)
            .await?;
    }
    Ok(())
}

async fn seed(db: &Db) -> R<Cats> {
    clear(db).await?;
    Ok(Cats {
        provider: entry(db, Kind::Providers, "Gandi").await?,
        other_provider: entry(db, Kind::Providers, "Porkbun").await?,
        location: entry(db, Kind::Locations, "Paris").await?,
        os: entry(db, Kind::Os, "Debian 13").await?,
        labels: [
            entry(db, Kind::Labels, "alpha").await?,
            entry(db, Kind::Labels, "Bravo").await?,
            entry(db, Kind::Labels, "charlie").await?,
        ],
    })
}

fn domain_input(c: &Cats, body: serde_json::Value) -> R<DomainInput> {
    let mut req: DomainRequest = serde_json::from_value(body)?;
    req.registrar_id.get_or_insert(c.provider);
    req.validate()
        .map_err(|e| format!("invalid domain: {e:?}").into())
}

fn misc_input(body: serde_json::Value) -> R<MiscInput> {
    let req: MiscRequest = serde_json::from_value(body)?;
    req.validate()
        .map_err(|e| format!("invalid misc: {e:?}").into())
}

fn minimal_domain(c: &Cats, name: &str) -> R<DomainInput> {
    domain_input(
        c,
        json!({"name": name, "price_cents": 1000, "currency": "USD", "term": "annual"}),
    )
}

fn full_domain(c: &Cats) -> R<DomainInput> {
    domain_input(
        c,
        json!({
            "name": "Example.COM.",
            "ns1": "ns1.example.net",
            "ns2": "NS2.example.net",
            "ns3": "ns3.example.net.",
            "price_cents": 1299,
            "currency": "EUR",
            "term": "annual",
            "next_due_date": "2027-03-31",
            "auto_renew": true,
            "original_price_cents": 1999,
            "original_currency": "USD",
            "original_term": "annual",
            "active": true,
            "owned_since": "2020-02-29",
            "labels": [c.labels[2], c.labels[0]],
            "ips": ["203.0.113.4", "2001:DB8:0::1"],
            "notes": "renew\nbefore March",
        }),
    )
}

fn minimal_misc(name: &str) -> R<MiscInput> {
    misc_input(json!({"name": name, "price_cents": 500, "currency": "USD", "term": "monthly"}))
}

fn full_misc(c: &Cats) -> R<MiscInput> {
    misc_input(json!({
        "name": "Offsite backup",
        "provider_id": c.provider,
        "price_cents": 450,
        "currency": "GBP",
        "term": "quarterly",
        "next_due_date": "2027-01-31",
        "auto_renew": false,
        "original_price_cents": 900,
        "original_currency": "GBP",
        "original_term": "quarterly",
        "active": false,
        "owned_since": "2023-06-01",
        "labels": [c.labels[1], c.labels[0]],
        "ips": ["2001:db8::9", "198.51.100.7"],
        "notes": "tier 2",
    }))
}

fn label_names(labels: &[hostledger_core::attach::Named]) -> Vec<&str> {
    labels.iter().map(|l| l.name.as_str()).collect()
}

fn fields<T: std::fmt::Debug>(r: Result<T, AppError>) -> R<Vec<(String, String)>> {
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

async fn domain_round_trip(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let input = full_domain(&c)?;
    assert_eq!(input.name, "example.com");
    let created = domains::create(db, &input).await?;
    // Labels come back by name, case-insensitively; everything else as sent.
    let mut want = input.clone();
    want.labels = vec![c.labels[0], c.labels[2]];
    assert_eq!(created.input, want, "create returns what was stored");
    assert_eq!(created.input.ips, ["203.0.113.4", "2001:db8::1"]);
    assert_eq!(created.input.ns2.as_deref(), Some("ns2.example.net"));
    assert_eq!(created.registrar.name, "Gandi");
    assert_eq!(label_names(&created.labels), ["alpha", "charlie"]);
    assert!(created.created_at > 0 && created.updated_at == created.created_at);
    assert_eq!(domains::get(db, created.id).await?, Some(created.clone()));

    // Update replaces every field and both sets exactly, IPs in the order sent.
    let changed = domain_input(
        &c,
        json!({
            "name": "example.org",
            "registrar_id": c.other_provider,
            "ns1": "a.iana-servers.net",
            "price_cents": 899,
            "currency": "USD",
            "term": "biennial",
            "active": false,
            "labels": [c.labels[1]],
            "ips": ["2001:db8::2", "198.51.100.7", "203.0.113.4"],
        }),
    )?;
    let updated = domains::update(db, created.id, &changed).await?;
    assert_eq!(updated.input, changed);
    assert_eq!(
        updated.input.ips,
        ["2001:db8::2", "198.51.100.7", "203.0.113.4"]
    );
    assert_eq!(
        (updated.input.ns2.clone(), updated.input.ns3.clone()),
        (None, None)
    );
    assert_eq!(label_names(&updated.labels), ["Bravo"]);
    assert_eq!(updated.registrar.name, "Porkbun");
    assert_eq!(updated.created_at, created.created_at);
    assert_eq!(domains::get(db, created.id).await?, Some(updated));
    assert_eq!(count(db, "domain_ips").await?, 3);
    assert_eq!(count(db, "domain_labels").await?, 1);

    let bare = domains::create(db, &minimal_domain(&c, "bare.example")?).await?;
    assert!(bare.labels.is_empty() && bare.input.ips.is_empty() && bare.input.ns1.is_none());
    assert!(bare.input.active, "active by default");
    assert_eq!(domains::get(db, bare.id).await?, Some(bare));

    assert!(matches!(
        domains::update(db, 1_000_005, &minimal_domain(&c, "x.example")?).await,
        Err(AppError::NotFound)
    ));
    Ok(())
}

async fn misc_round_trip(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let input = full_misc(&c)?;
    let created = misc::create(db, &input).await?;
    let mut want = input.clone();
    want.labels = vec![c.labels[0], c.labels[1]];
    assert_eq!(created.input, want);
    assert_eq!(
        created.provider.as_ref().map(|p| p.name.as_str()),
        Some("Gandi")
    );
    assert_eq!(created.input.ips, ["2001:db8::9", "198.51.100.7"]);
    assert_eq!(label_names(&created.labels), ["alpha", "Bravo"]);
    assert_eq!(misc::get(db, created.id).await?, Some(created.clone()));

    // To no provider, other labels and IPs.
    let mut changed = minimal_misc("Offsite backup (cold)")?;
    changed.labels = vec![c.labels[2]];
    changed.ips = vec!["192.0.2.1".to_owned()];
    let updated = misc::update(db, created.id, &changed).await?;
    assert_eq!(updated.input, changed);
    assert_eq!(updated.provider, None);
    assert_eq!(label_names(&updated.labels), ["charlie"]);
    assert_eq!(misc::get(db, created.id).await?, Some(updated));
    assert_eq!(count(db, "misc_ips").await?, 1);
    assert_eq!(count(db, "misc_labels").await?, 1);

    assert!(matches!(
        misc::update(db, 1_000_005, &minimal_misc("x")?).await,
        Err(AppError::NotFound)
    ));
    Ok(())
}

async fn unknown_references(db: &Db) -> TestResult {
    let c = seed(db).await?;

    let mut d = minimal_domain(&c, "x.example")?;
    d.registrar_id = 1_000_001;
    assert_eq!(
        fields(domains::create(db, &d).await)?,
        pairs(&[("registrar_id", "unknown provider")])
    );
    let mut m = minimal_misc("x")?;
    m.provider_id = Some(1_000_001);
    assert_eq!(
        fields(misc::create(db, &m).await)?,
        pairs(&[("provider_id", "unknown provider")])
    );

    // A bad label fails after the row was written: all of it is rolled back.
    let mut d = full_domain(&c)?;
    d.labels.push(1_000_004);
    assert_eq!(
        fields(domains::create(db, &d).await)?,
        pairs(&[("labels", "unknown label")])
    );
    let mut m = full_misc(&c)?;
    m.labels.push(1_000_004);
    assert_eq!(
        fields(misc::create(db, &m).await)?,
        pairs(&[("labels", "unknown label")])
    );
    for table in [
        "domains",
        "domain_labels",
        "domain_ips",
        "misc_services",
        "misc_labels",
        "misc_ips",
    ] {
        assert_eq!(count(db, table).await?, 0, "{table} after a failed create");
    }

    // On update the old row and its labels are kept.
    let saved = domains::create(db, &full_domain(&c)?).await?;
    let mut d = minimal_domain(&c, "renamed.example")?;
    d.labels = vec![c.labels[1], 1_000_004];
    assert_eq!(
        fields(domains::update(db, saved.id, &d).await)?,
        pairs(&[("labels", "unknown label")])
    );
    assert_eq!(domains::get(db, saved.id).await?, Some(saved));

    let saved = misc::create(db, &full_misc(&c)?).await?;
    let mut m = minimal_misc("renamed")?;
    m.labels = vec![1_000_004];
    assert_eq!(
        fields(misc::update(db, saved.id, &m).await)?,
        pairs(&[("labels", "unknown label")])
    );
    assert_eq!(misc::get(db, saved.id).await?, Some(saved));
    Ok(())
}

async fn duplicate_domain_names(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let first = domains::create(db, &minimal_domain(&c, "example.com")?).await?;
    let other = domains::create(db, &minimal_domain(&c, "example.net")?).await?;

    let taken = pairs(&[("name", "already exists")]);
    assert_eq!(
        fields(domains::create(db, &minimal_domain(&c, "EXAMPLE.Com.")?).await)?,
        taken
    );
    assert_eq!(
        fields(domains::update(db, other.id, &minimal_domain(&c, "Example.com")?).await)?,
        taken
    );
    // Both pre-checks report together.
    let mut d = minimal_domain(&c, "example.com")?;
    d.registrar_id = 1_000_001;
    assert_eq!(
        fields(domains::create(db, &d).await)?,
        pairs(&[
            ("name", "already exists"),
            ("registrar_id", "unknown provider")
        ])
    );
    // Saving a domain under its own name is no conflict.
    let mut same = minimal_domain(&c, "example.com")?;
    same.notes = "kept".to_owned();
    assert_eq!(
        domains::update(db, first.id, &same).await?.input.notes,
        "kept"
    );
    assert_eq!(count(db, "domains").await?, 2);

    // Misc names are not unique.
    misc::create(db, &minimal_misc("Backup")?).await?;
    misc::create(db, &minimal_misc("Backup")?).await?;
    assert_eq!(count(db, "misc_services").await?, 2);
    Ok(())
}

/// SQLite only (trigger syntax): another request takes the name between the pre-check and the
/// write, forced by a trigger that inserts it inside the very statement, so the UNIQUE constraint
/// itself fails. It must map to the pre-check's message, never a 500.
async fn unique_name_race(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let insert_twin = "INSERT INTO domains (name, registrar_id, price_cents, currency, term, \
         created_at, updated_at) VALUES (NEW.name, NEW.registrar_id, 1, 'USD', 'annual', 0, 0)";
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "CREATE TRIGGER race_insert BEFORE INSERT ON domains WHEN NEW.name = 'race.example' \
         BEGIN {insert_twin}; END"
    )))
    .execute(&db.pool)
    .await?;
    assert_eq!(
        fields(domains::create(db, &minimal_domain(&c, "race.example")?).await)?,
        pairs(&[("name", "already exists")])
    );
    for table in ["domains", "domain_labels", "domain_ips"] {
        assert_eq!(count(db, table).await?, 0, "{table} after a failed create");
    }

    let saved = domains::create(db, &minimal_domain(&c, "calm.example")?).await?;
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "CREATE TRIGGER race_update BEFORE UPDATE ON domains WHEN NEW.name = 'race2.example' \
         BEGIN {insert_twin}; END"
    )))
    .execute(&db.pool)
    .await?;
    assert_eq!(
        fields(domains::update(db, saved.id, &minimal_domain(&c, "race2.example")?).await)?,
        pairs(&[("name", "already exists")])
    );
    assert_eq!(domains::get(db, saved.id).await?, Some(saved));
    assert_eq!(count(db, "domains").await?, 1);
    Ok(())
}

async fn delete_and_catalog_usage(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let server: ServerRequest = serde_json::from_value(json!({
        "hostname": "web-1",
        "provider_id": c.provider, "location_id": c.location, "os_id": c.os,
        "price_cents": 500, "currency": "USD", "term": "monthly",
        "labels": [c.labels[0]],
    }))?;
    let server = servers::create(
        db,
        &server
            .validate(Mode::Create)
            .map_err(|e| format!("{e:?}"))?,
    )
    .await?;
    let domain = domains::create(db, &full_domain(&c)?).await?;
    let with_provider = misc::create(db, &full_misc(&c)?).await?;
    let without = misc::create(db, &minimal_misc("No provider")?).await?;

    let used = |entries: Vec<catalogs::Entry>| -> Vec<(String, i64)> {
        entries.into_iter().map(|e| (e.name, e.used)).collect()
    };
    // A misc service without a provider counts for none.
    assert_eq!(
        used(catalogs::list(db, Kind::Providers, usage::REFS).await?),
        [("Gandi".to_owned(), 3), ("Porkbun".to_owned(), 0)]
    );
    // alpha: server + domain + misc; Bravo: misc; charlie: domain.
    assert_eq!(
        used(catalogs::list(db, Kind::Labels, usage::REFS).await?),
        [
            ("alpha".to_owned(), 3),
            ("Bravo".to_owned(), 1),
            ("charlie".to_owned(), 1)
        ]
    );
    for (kind, id, n) in [
        (Kind::Providers, c.provider, 3),
        (Kind::Labels, c.labels[0], 3),
        (Kind::Labels, c.labels[1], 1),
        (Kind::Labels, c.labels[2], 1),
    ] {
        assert!(
            matches!(catalogs::delete(db, kind, usage::REFS, id).await?, Deleted::InUse(x) if x == n),
            "{kind:?} {id} in use must not be deleted"
        );
    }

    // Delete cascades labels and IPs.
    assert!(domains::delete(db, domain.id).await?);
    assert!(!domains::delete(db, domain.id).await?);
    assert_eq!(domains::get(db, domain.id).await?, None);
    assert!(misc::delete(db, with_provider.id).await?);
    assert!(!misc::delete(db, with_provider.id).await?);
    assert_eq!(misc::get(db, with_provider.id).await?, None);
    for table in ["domain_labels", "domain_ips", "misc_labels", "misc_ips"] {
        assert_eq!(count(db, table).await?, 0, "{table} after delete");
    }
    assert_eq!(
        misc::get(db, without.id).await?.map(|m| m.id),
        Some(without.id)
    );

    for id in [c.labels[1], c.labels[2]] {
        assert!(matches!(
            catalogs::delete(db, Kind::Labels, usage::REFS, id).await?,
            Deleted::Done
        ));
    }
    assert!(matches!(
        catalogs::delete(db, Kind::Providers, usage::REFS, c.provider).await?,
        Deleted::InUse(1)
    ));
    assert!(servers::delete(db, server.id).await?);
    assert!(matches!(
        catalogs::delete(db, Kind::Providers, usage::REFS, c.provider).await?,
        Deleted::Done
    ));
    Ok(())
}

async fn due_sweep(db: &Db) -> TestResult {
    let c = seed(db).await?;
    let price = |term: &str, renew: bool| {
        Price::new(500, "USD", term, Some("2027-01-15"), renew).map_err(AppError::Validation)
    };
    let mut d = minimal_domain(&c, "renew.example")?;
    d.price = price("annual", true)?;
    let renewing_domain = domains::create(db, &d).await?;
    d.name = "lapse.example".to_owned();
    d.price = price("annual", false)?;
    let lapsing_domain = domains::create(db, &d).await?;
    let mut m = minimal_misc("renew")?;
    m.price = price("monthly", true)?;
    let renewing_misc = misc::create(db, &m).await?;
    m.price = price("monthly", false)?;
    let lapsing_misc = misc::create(db, &m).await?;

    let counts = due::sweep(db, due::TABLES, date!(2027 - 04 - 02)).await?;
    assert_eq!((counts.rolled, counts.deactivated), (2, 2));

    let d = domains::get(db, renewing_domain.id)
        .await?
        .ok_or("domain")?;
    assert_eq!(
        (d.input.price.next_due_date, d.input.active),
        (Some(date!(2028 - 01 - 15)), true)
    );
    let d = domains::get(db, lapsing_domain.id).await?.ok_or("domain")?;
    assert_eq!(
        (d.input.price.next_due_date, d.input.active),
        (Some(date!(2027 - 01 - 15)), false)
    );
    let m = misc::get(db, renewing_misc.id).await?.ok_or("misc")?;
    assert_eq!(
        (m.input.price.next_due_date, m.input.active),
        (Some(date!(2027 - 04 - 15)), true)
    );
    let m = misc::get(db, lapsing_misc.id).await?.ok_or("misc")?;
    assert_eq!(
        (m.input.price.next_due_date, m.input.active),
        (Some(date!(2027 - 01 - 15)), false)
    );
    Ok(())
}

async fn list_pages(db: &Db) -> TestResult {
    let c = seed(db).await?;
    for (name, active) in [
        ("delta.example", true),
        ("bravo.example", false),
        ("alpha.example", true),
        ("charlie.example", true),
    ] {
        let mut d = full_domain(&c)?;
        d.name = name.to_owned();
        d.active = active;
        domains::create(db, &d).await?;
    }
    let names = |p: &domains::Page| -> Vec<String> {
        p.items.iter().map(|d| d.input.name.clone()).collect()
    };
    let all = domains::list(db, Status::All, 100, 0).await?;
    assert_eq!(all.total, 4);
    assert_eq!(
        names(&all),
        [
            "alpha.example",
            "bravo.example",
            "charlie.example",
            "delta.example"
        ]
    );
    // Children are loaded on list items too.
    let first: &Domain = &all.items[0];
    assert_eq!(Some(first), domains::get(db, first.id).await?.as_ref());
    assert_eq!(first.labels.len(), 2);
    let page = domains::list(db, Status::All, 2, 1).await?;
    assert_eq!(
        (page.total, names(&page)),
        (4, vec!["bravo.example".into(), "charlie.example".into()])
    );
    let past = domains::list(db, Status::All, 2, 10).await?;
    assert_eq!((past.total, past.items.len()), (4, 0));
    let active = domains::list(db, Status::Active, 100, 0).await?;
    assert_eq!(active.total, 3);
    let inactive = domains::list(db, Status::Inactive, 100, 0).await?;
    assert_eq!(
        (inactive.total, names(&inactive)),
        (1, vec!["bravo.example".into()])
    );

    let mut ids = Vec::new();
    for (name, active) in [("delta", true), ("Bravo", false), ("alpha", true)] {
        let mut m = full_misc(&c)?;
        m.name = name.to_owned();
        m.active = active;
        ids.push(misc::create(db, &m).await?.id);
    }
    // Same name in another case: ordered by id after the lower-cased name.
    let dup = misc::create(db, &minimal_misc("ALPHA")?).await?;
    let names =
        |p: &misc::Page| -> Vec<String> { p.items.iter().map(|m| m.input.name.clone()).collect() };
    let all = misc::list(db, Status::All, 100, 0).await?;
    assert_eq!(all.total, 4);
    assert_eq!(names(&all), ["alpha", "ALPHA", "Bravo", "delta"]);
    let first: &Misc = &all.items[0];
    assert_eq!(Some(first), misc::get(db, ids[2]).await?.as_ref());
    assert_eq!(all.items[1].id, dup.id);
    assert!(all.items[1].labels.is_empty() && all.items[1].provider.is_none());
    let page = misc::list(db, Status::All, 2, 1).await?;
    assert_eq!(
        (page.total, names(&page)),
        (4, vec!["ALPHA".into(), "Bravo".into()])
    );
    let active = misc::list(db, Status::Active, 1, 0).await?;
    assert_eq!((active.total, names(&active)), (3, vec!["alpha".into()]));
    let inactive = misc::list(db, Status::Inactive, 100, 0).await?;
    assert_eq!(
        (inactive.total, names(&inactive)),
        (1, vec!["Bravo".into()])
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

sqlite_test!(domain_round_trip_and_exact_replacement, domain_round_trip);
sqlite_test!(misc_round_trip_and_no_provider, misc_round_trip);
sqlite_test!(
    unknown_ids_are_field_errors_and_roll_back,
    unknown_references
);
sqlite_test!(
    duplicate_domain_name_in_any_case_is_a_field_error,
    duplicate_domain_names
);
sqlite_test!(
    a_unique_violation_after_the_check_is_a_field_error,
    unique_name_race
);
sqlite_test!(
    delete_cascades_and_usage_counts_every_service_type,
    delete_and_catalog_usage
);
sqlite_test!(due_sweep_rolls_and_deactivates_domains_and_misc, due_sweep);
sqlite_test!(list_paging_total_and_status, list_pages);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_services_repo_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        domain_round_trip(&db).await?;
        misc_round_trip(&db).await?;
        unknown_references(&db).await?;
        duplicate_domain_names(&db).await?;
        delete_and_catalog_usage(&db).await?;
        due_sweep(&db).await?;
        list_pages(&db).await?;
        clear(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
