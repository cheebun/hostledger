//! Misc service storage (SPEC-services "Data"): the row, its labels and IPs. A save is one
//! transaction; an unknown provider or label becomes a `422` field error before the write, and
//! any error drops the transaction, so nothing is half-written.

use sqlx::any::AnyRow;
use sqlx::{AnyConnection, AssertSqlSafe, Row};

use super::model::MiscInput;
use crate::attach::{self, IpTable, LabelTable, Named, params};
use crate::common;
use crate::common::{
    LABEL_REFS, Ref, Status, check_refs, date_at, fk_violation, flag_at, original, price, text_at,
};
use crate::db::Db;
use crate::http::AppError;
use crate::pricing::dates::format_date;
use crate::pricing::{AnyQuery, PRICE_COLUMNS, assignments, bind_price};

pub const LABELS: LabelTable = LabelTable {
    table: "misc_labels",
    owner: "misc_id",
};
pub const IPS: IpTable = IpTable {
    table: "misc_ips",
    owner: "misc_id",
};

/// A stored misc service. `input` holds every stored field, with `labels` and `ips` in their
/// stored order; the provider name comes alongside.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Misc {
    pub id: i64,
    pub input: MiscInput,
    pub provider: Option<Named>,
    /// Ordered by name (case-insensitive), then id; `input.labels` has the same order.
    pub labels: Vec<Named>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub items: Vec<Misc>,
    /// Misc services matching the status filter, across all pages.
    pub total: i64,
}

/// Columns besides the price ones, in the bind order of [`bind_row`].
const COLUMNS: [&str; 5] = ["name", "provider_id", "active", "owned_since", "notes"];

const SELECT: &str = "SELECT m.*, p.name AS provider_name FROM misc_services m \
     LEFT JOIN providers p ON p.id = m.provider_id";

/// The provider reference, as [`check_refs`] and [`fk_violation`] report it.
const ROW_REFS: [Ref; 1] = [Ref {
    table: "providers",
    column: "provider_id",
    key: "provider_id",
    msg: "unknown provider",
}];

/// Every column a save writes, `updated_at` last.
fn written_columns() -> Vec<&'static str> {
    COLUMNS
        .iter()
        .chain(&PRICE_COLUMNS)
        .chain(&["updated_at"])
        .copied()
        .collect()
}

/// Binds [`COLUMNS`] and the price, in [`written_columns`] order (without `updated_at`).
fn bind_row<'q>(q: AnyQuery<'q>, m: &MiscInput) -> AnyQuery<'q> {
    let q = q
        .bind(m.name.clone())
        .bind(m.provider_id)
        .bind(m.active)
        .bind(m.owned_since.map(format_date))
        .bind(m.notes.clone());
    bind_price(q, &m.price, m.original.as_ref())
}

pub async fn create(db: &Db, input: &MiscInput) -> Result<Misc, AppError> {
    let mut tx = db.pool.begin().await?;
    check(&mut tx, input).await?;
    let cols = written_columns();
    let sql = format!(
        "INSERT INTO misc_services ({}, created_at) VALUES ({}) RETURNING id",
        cols.join(", "),
        params(1, cols.len() + 1)
    );
    let now = crate::auth::now();
    let id: i64 = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(now)
        .bind(now)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| fk_violation(e.into(), &ROW_REFS))?
        .try_get("id")?;
    save_children(&mut tx, id, input).await?;
    let misc = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(misc)
}

/// Full replacement of the row and its labels and IPs; `created_at` is kept.
pub async fn update(db: &Db, id: i64, input: &MiscInput) -> Result<Misc, AppError> {
    let mut tx = db.pool.begin().await?;
    check(&mut tx, input).await?;
    let cols = written_columns();
    let sql = format!(
        "UPDATE misc_services SET {} WHERE id = ${}",
        assignments(&cols, 1),
        cols.len() + 1
    );
    let done = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(crate::auth::now())
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| fk_violation(e.into(), &ROW_REFS))?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    save_children(&mut tx, id, input).await?;
    let misc = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(misc)
}

pub async fn get(db: &Db, id: i64) -> Result<Option<Misc>, sqlx::Error> {
    let mut conn = db.pool.acquire().await?;
    fetch(&mut conn, id).await
}

/// One page ordered by lower-case name, then id. A fixed number of statements whatever the page
/// size: count, page, then labels and IPs for the whole page.
pub async fn list(db: &Db, status: Status, limit: i64, offset: i64) -> Result<Page, sqlx::Error> {
    let active = status.active();
    let (filter, next) = match active {
        None => ("", 1),
        Some(_) => (" WHERE m.active = $1", 2),
    };
    let mut count = sqlx::query_scalar::<_, i64>(AssertSqlSafe(format!(
        "SELECT COUNT(*) FROM misc_services m{filter}"
    )));
    let mut page = sqlx::query(AssertSqlSafe(format!(
        "{SELECT}{filter} ORDER BY LOWER(m.name), m.id LIMIT ${next} OFFSET ${}",
        next + 1
    )));
    if let Some(a) = active {
        count = count.bind(a);
        page = page.bind(a);
    }
    let mut conn = db.pool.acquire().await?;
    let total = count.fetch_one(&mut *conn).await?;
    let items = load(&mut conn, page.bind(limit).bind(offset)).await?;
    Ok(Page { items, total })
}

/// `GET /api/misc/stats` before conversion ([`common::stats`]).
pub async fn stats(db: &Db) -> Result<common::Stats, sqlx::Error> {
    common::stats(db, "misc_services").await
}

/// `false` when there was no such service. Labels and IPs go with it (`ON DELETE CASCADE`).
pub async fn delete(db: &Db, id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM misc_services WHERE id = $1")
        .bind(id)
        .execute(&db.pool)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// The provider, when there is one.
async fn check(conn: &mut AnyConnection, m: &MiscInput) -> Result<(), AppError> {
    check_refs(conn, m.provider_id.map(|p| (&ROW_REFS[0], p)).as_slice()).await
}

/// Labels (which may still fail on an unknown id), then IPs.
async fn save_children(conn: &mut AnyConnection, id: i64, m: &MiscInput) -> Result<(), AppError> {
    attach::replace_labels(conn, LABELS, id, &m.labels)
        .await
        .map_err(|e| fk_violation(e, &LABEL_REFS))?;
    attach::replace_ips(conn, IPS, id, &m.ips).await?;
    Ok(())
}

async fn fetch(conn: &mut AnyConnection, id: i64) -> Result<Option<Misc>, sqlx::Error> {
    let q = sqlx::query(AssertSqlSafe(format!("{SELECT} WHERE m.id = $1"))).bind(id);
    Ok(load(conn, q).await?.into_iter().next())
}

/// Runs `q` (a [`SELECT`]) and fills in the labels and IPs of every row it returns, one query each.
async fn load(conn: &mut AnyConnection, q: AnyQuery<'_>) -> Result<Vec<Misc>, sqlx::Error> {
    let mut items = q
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(misc)
        .collect::<Result<Vec<_>, _>>()?;
    let ids: Vec<i64> = items.iter().map(|m| m.id).collect();
    if ids.is_empty() {
        return Ok(items);
    }
    let mut labels = attach::load_labels(conn, LABELS, &ids).await?;
    let mut ips = attach::load_ips(conn, IPS, &ids).await?;
    for m in &mut items {
        m.labels = labels.remove(&m.id).unwrap_or_default();
        m.input.labels = m.labels.iter().map(|l| l.id).collect();
        m.input.ips = ips.remove(&m.id).unwrap_or_default();
    }
    Ok(items)
}

/// The row without its children (`labels`, `ips` empty).
fn misc(row: &AnyRow) -> Result<Misc, sqlx::Error> {
    let provider_id: Option<i64> = row.try_get("provider_id")?;
    let provider = match (provider_id, text_at(row, "provider_name")?) {
        (Some(id), Some(name)) => Some(Named { id, name }),
        _ => None,
    };
    Ok(Misc {
        id: row.try_get("id")?,
        input: MiscInput {
            name: row.try_get("name")?,
            provider_id,
            price: price(row)?,
            original: original(row)?,
            active: flag_at(row, "active")?,
            owned_since: date_at(row, "owned_since")?,
            labels: Vec::new(),
            ips: Vec::new(),
            notes: row.try_get("notes")?,
        },
        provider,
        labels: Vec::new(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}
