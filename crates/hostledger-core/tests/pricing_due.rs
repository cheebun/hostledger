//! pricing Task 2: the due-date sweep and the price SQL fragment on a test table, on SQLite
//! (always) and PostgreSQL (when `TEST_DATABASE_URL` is set).

use std::path::PathBuf;
use std::time::Duration;

use hostledger_core::db::{Backend, Db, DbBool};
use hostledger_core::http::AppError;
use hostledger_core::pricing::due::{self, DueTable, SweepCounts};
use hostledger_core::pricing::{
    INITIAL_PRICE_COLUMNS, InitialPrice, OriginalPrice, PRICE_COLUMNS, Price, bind_initial,
    bind_price, placeholders,
};
use sqlx::{AssertSqlSafe, Row};
use time::macros::date;

type TestResult = Result<(), Box<dyn std::error::Error>>;
type R<T> = Result<T, Box<dyn std::error::Error>>;

static TEST_TABLES: &[DueTable] = &[DueTable {
    table: "test_due_items",
}];

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-pricing-{tag}-{}-{nanos}",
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

/// A fresh `test_due_items` with the price columns a service table embeds, in each dialect.
async fn create_table(db: &Db) -> TestResult {
    let (id, boolean) = match db.backend {
        Backend::Sqlite => ("INTEGER PRIMARY KEY", "INTEGER"),
        Backend::Postgres => ("BIGSERIAL PRIMARY KEY", "BOOLEAN"),
    };
    sqlx::query("DROP TABLE IF EXISTS test_due_items")
        .execute(&db.pool)
        .await?;
    sqlx::query(AssertSqlSafe(format!(
        "CREATE TABLE test_due_items (
            id {id},
            active {boolean} NOT NULL,
            price_cents BIGINT NOT NULL,
            currency TEXT NOT NULL,
            term TEXT NOT NULL,
            next_due_date TEXT,
            due_day INTEGER,
            auto_renew {boolean} NOT NULL,
            original_price_cents BIGINT,
            original_currency TEXT,
            original_term TEXT,
            initial_price_cents BIGINT,
            initial_currency TEXT
        )"
    )))
    .execute(&db.pool)
    .await?;
    Ok(())
}

/// Inserts through the shared fragment; returns the id.
async fn insert(db: &Db, active: bool, term: &str, date: Option<&str>, auto_renew: bool) -> R<i64> {
    let price = Price::new(1000, "USD", term, date, auto_renew).map_err(AppError::Validation)?;
    let q = sqlx::query(insert_sql(&PRICE_COLUMNS)).bind(active);
    let row = bind_price(q, &price, None).fetch_one(&db.pool).await?;
    Ok(row.try_get("id")?)
}

/// `INSERT … (active, <columns>) VALUES ($1, $2…) RETURNING id`.
fn insert_sql(columns: &[&str]) -> AssertSqlSafe<String> {
    AssertSqlSafe(format!(
        "INSERT INTO test_due_items (active, {}) VALUES ($1, {}) RETURNING id",
        columns.join(", "),
        placeholders(columns, 2)
    ))
}

/// `(active, next_due_date)` of a row.
async fn state(db: &Db, id: i64) -> R<(bool, Option<String>)> {
    let row = sqlx::query("SELECT active, next_due_date FROM test_due_items WHERE id = $1")
        .bind(id)
        .fetch_one(&db.pool)
        .await?;
    Ok((
        row.try_get::<DbBool, _>("active")?.0,
        row.try_get("next_due_date")?,
    ))
}

fn active(date: &str) -> (bool, Option<String>) {
    (true, Some(date.to_owned()))
}

async fn sweep_rolls_and_deactivates(db: &Db) -> TestResult {
    create_table(db).await?;
    let today = date!(2027 - 04 - 02);
    let monthly = insert(db, true, "monthly", Some("2027-01-15"), true).await?;
    let jan31 = insert(db, true, "monthly", Some("2027-01-31"), true).await?;
    let annual = insert(db, true, "annual", Some("2024-06-10"), true).await?;
    let leap = insert(db, true, "annual", Some("2024-02-29"), true).await?;
    let lapsed = insert(db, true, "monthly", Some("2027-03-01"), false).await?;
    let once_renew = insert(db, true, "one_time", Some("2026-01-01"), true).await?;
    let once_plain = insert(db, true, "one_time", Some("2026-01-01"), false).await?;
    let no_date_renew = insert(db, true, "monthly", None, true).await?;
    let no_date_plain = insert(db, true, "monthly", None, false).await?;
    let inactive_renew = insert(db, false, "monthly", Some("2027-01-15"), true).await?;
    let inactive_plain = insert(db, false, "monthly", Some("2027-01-15"), false).await?;
    let due_today = insert(db, true, "monthly", Some("2027-04-02"), false).await?;
    let future = insert(db, true, "monthly", Some("2027-05-02"), true).await?;

    let counts = due::sweep(db, TEST_TABLES, today).await?;
    assert_eq!(
        counts,
        SweepCounts {
            rolled: 4,
            deactivated: 1
        }
    );

    assert_eq!(state(db, monthly).await?, active("2027-04-15"));
    // Each step from the stored Jan 31: Feb 28, Mar 31, Apr 30 (not a chained Apr 28).
    assert_eq!(state(db, jan31).await?, active("2027-04-30"));
    assert_eq!(state(db, annual).await?, active("2027-06-10"));
    assert_eq!(state(db, leap).await?, active("2028-02-29"));
    // Deactivated; the date stays.
    assert_eq!(
        state(db, lapsed).await?,
        (false, Some("2027-03-01".to_owned()))
    );
    assert_eq!(state(db, once_renew).await?, active("2026-01-01"));
    assert_eq!(state(db, once_plain).await?, active("2026-01-01"));
    assert_eq!(state(db, no_date_renew).await?, (true, None));
    assert_eq!(state(db, no_date_plain).await?, (true, None));
    assert_eq!(
        state(db, inactive_renew).await?,
        (false, Some("2027-01-15".to_owned()))
    );
    assert_eq!(
        state(db, inactive_plain).await?,
        (false, Some("2027-01-15".to_owned()))
    );
    assert_eq!(state(db, due_today).await?, active("2027-04-02"));
    assert_eq!(state(db, future).await?, active("2027-05-02"));

    let again = due::sweep(db, TEST_TABLES, today).await?;
    assert_eq!(again, SweepCounts::default());
    assert_eq!(state(db, jan31).await?, active("2027-04-30"));

    // A later day picks up where the dates now are: Apr 15 and Apr 30 roll, Apr 2 lapses.
    let may = due::sweep(db, TEST_TABLES, date!(2027 - 05 - 02)).await?;
    assert_eq!(
        may,
        SweepCounts {
            rolled: 2,
            deactivated: 1
        }
    );
    assert_eq!(state(db, monthly).await?, active("2027-05-15"));
    // The billing day (31) survives the stored Apr 30.
    assert_eq!(state(db, jan31).await?, active("2027-05-31"));
    assert_eq!(
        state(db, due_today).await?,
        (false, Some("2027-04-02".to_owned()))
    );
    assert_eq!(state(db, future).await?, active("2027-05-02"));
    Ok(())
}

/// One sweep a day after each due date, as the daily schedule runs them.
async fn billing_day_across_sweeps(db: &Db) -> TestResult {
    create_table(db).await?;
    let jan31 = insert(db, true, "monthly", Some("2027-01-31"), true).await?;
    let leap = insert(db, true, "monthly", Some("2028-01-31"), true).await?;
    let unanchored = insert(db, true, "monthly", Some("2027-01-31"), true).await?;
    // Rows written before the billing day existed.
    sqlx::query("UPDATE test_due_items SET due_day = NULL WHERE id = $1")
        .bind(unanchored)
        .execute(&db.pool)
        .await?;

    let mut seen = Vec::new();
    for today in [
        date!(2027 - 02 - 01),
        date!(2027 - 03 - 01),
        date!(2027 - 04 - 01),
        date!(2027 - 05 - 01),
    ] {
        due::sweep(db, TEST_TABLES, today).await?;
        seen.push((state(db, jan31).await?, state(db, unanchored).await?));
    }
    assert_eq!(
        seen,
        [
            (active("2027-02-28"), active("2027-02-28")),
            (active("2027-03-31"), active("2027-03-28")),
            (active("2027-04-30"), active("2027-04-28")),
            (active("2027-05-31"), active("2027-05-28")),
        ]
    );

    due::sweep(db, TEST_TABLES, date!(2028 - 02 - 01)).await?;
    assert_eq!(state(db, leap).await?, active("2028-02-29"));
    due::sweep(db, TEST_TABLES, date!(2028 - 03 - 01)).await?;
    assert_eq!(state(db, leap).await?, active("2028-03-31"));

    // The sweep never touches the billing day.
    let days: Vec<Option<i64>> =
        sqlx::query_scalar("SELECT due_day FROM test_due_items ORDER BY id")
            .fetch_all(&db.pool)
            .await?;
    assert_eq!(days, [Some(31), Some(31), None]);
    Ok(())
}

async fn empty_registry_touches_nothing(db: &Db) -> TestResult {
    create_table(db).await?;
    let id = insert(db, true, "monthly", Some("2020-01-01"), false).await?;
    let counts = due::sweep(db, due::TABLES, date!(2027 - 04 - 02)).await?;
    assert_eq!(counts, SweepCounts::default());
    assert_eq!(state(db, id).await?, active("2020-01-01"));
    Ok(())
}

async fn fragment_round_trips(db: &Db) -> TestResult {
    create_table(db).await?;
    let price = Price::new(1999, "EUR", "quarterly", Some("2027-08-31"), true)
        .map_err(AppError::Validation)?;
    let original = OriginalPrice::from_parts(Some(4800), Some("USD"), Some("annual"))
        .map_err(AppError::Validation)?;
    let initial =
        InitialPrice::from_parts(Some(1500), Some("JPY")).map_err(AppError::Validation)?;
    let cols: Vec<&str> = PRICE_COLUMNS
        .iter()
        .chain(&INITIAL_PRICE_COLUMNS)
        .copied()
        .collect();
    let q = bind_price(
        sqlx::query(insert_sql(&cols)).bind(true),
        &price,
        original.as_ref(),
    );
    let id: i64 = bind_initial(q, initial.as_ref())
        .fetch_one(&db.pool)
        .await?
        .try_get("id")?;

    let row = sqlx::query(AssertSqlSafe(format!(
        "SELECT {} FROM test_due_items WHERE id = $1",
        cols.join(", ")
    )))
    .bind(id)
    .fetch_one(&db.pool)
    .await?;
    assert_eq!(row.try_get::<i64, _>("price_cents")?, 1999);
    assert_eq!(row.try_get::<String, _>("currency")?, "EUR");
    assert_eq!(row.try_get::<String, _>("term")?, "quarterly");
    assert_eq!(
        row.try_get::<Option<String>, _>("next_due_date")?
            .as_deref(),
        Some("2027-08-31")
    );
    assert_eq!(row.try_get::<Option<i64>, _>("due_day")?, Some(31));
    assert!(row.try_get::<DbBool, _>("auto_renew")?.0);
    assert_eq!(
        row.try_get::<Option<i64>, _>("original_price_cents")?,
        Some(4800)
    );
    assert_eq!(
        row.try_get::<Option<String>, _>("original_currency")?
            .as_deref(),
        Some("USD")
    );
    assert_eq!(
        row.try_get::<Option<String>, _>("original_term")?
            .as_deref(),
        Some("annual")
    );
    assert_eq!(
        row.try_get::<Option<i64>, _>("initial_price_cents")?,
        Some(1500)
    );
    assert_eq!(
        row.try_get::<Option<String>, _>("initial_currency")?
            .as_deref(),
        Some("JPY")
    );

    // Without the optional groups every nullable column is NULL.
    let plain = Price::new(0, "USD", "one_time", None, false).map_err(AppError::Validation)?;
    let q = bind_price(sqlx::query(insert_sql(&cols)).bind(true), &plain, None);
    let id: i64 = bind_initial(q, None)
        .fetch_one(&db.pool)
        .await?
        .try_get("id")?;
    let row = sqlx::query(
        "SELECT next_due_date, due_day, auto_renew, original_price_cents, original_currency, \
         original_term, initial_price_cents, initial_currency FROM test_due_items WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&db.pool)
    .await?;
    assert_eq!(row.try_get::<Option<String>, _>("next_due_date")?, None);
    assert_eq!(row.try_get::<Option<i64>, _>("due_day")?, None);
    assert!(!row.try_get::<DbBool, _>("auto_renew")?.0);
    assert_eq!(row.try_get::<Option<i64>, _>("original_price_cents")?, None);
    assert_eq!(row.try_get::<Option<String>, _>("original_currency")?, None);
    assert_eq!(row.try_get::<Option<String>, _>("original_term")?, None);
    assert_eq!(row.try_get::<Option<i64>, _>("initial_price_cents")?, None);
    assert_eq!(row.try_get::<Option<String>, _>("initial_currency")?, None);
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

sqlite_test!(
    sweep_rolls_renewing_and_deactivates_lapsed,
    sweep_rolls_and_deactivates
);
sqlite_test!(
    separate_sweeps_keep_the_billing_day,
    billing_day_across_sweeps
);
sqlite_test!(
    sweep_with_empty_registry_is_a_no_op,
    empty_registry_touches_nothing
);
sqlite_test!(price_fragment_round_trips, fragment_round_trips);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_pricing_due_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        sweep_rolls_and_deactivates(&db).await?;
        billing_day_across_sweeps(&db).await?;
        empty_registry_touches_nothing(&db).await?;
        fragment_round_trips(&db).await?;
        sqlx::query("DROP TABLE IF EXISTS test_due_items")
            .execute(&db.pool)
            .await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}
