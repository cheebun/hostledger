//! Domain storage (SPEC-services "Data"): the row, its labels and IPs. A save is one transaction;
//! an unknown registrar or label, or a name already taken, becomes a `422` field error before the
//! write, a race past those checks maps to the same errors, and any error drops the transaction.

use sqlx::any::AnyRow;
use sqlx::{AnyConnection, AssertSqlSafe, Row};

use super::model::DomainInput;
use crate::attach::{self, IpTable, LabelTable, Named, params};
use crate::common;
use crate::common::{
    LABEL_REFS, Ref, Status, check_refs, date_at, fk_violation, flag_at, original, price, text_at,
};
use crate::db::Db;
use crate::http::AppError;
use crate::http::error::field_error;
use crate::pricing::dates::format_date;
use crate::pricing::{AnyQuery, FieldErrors, PRICE_COLUMNS, assignments, bind_price};

pub const LABELS: LabelTable = LabelTable {
    table: "domain_labels",
    owner: "domain_id",
};
pub const IPS: IpTable = IpTable {
    table: "domain_ips",
    owner: "domain_id",
};

pub const NAME_TAKEN: &str = "already exists";

/// A stored domain. `input` holds every stored field, with `labels` and `ips` in their stored
/// order; the registrar name comes alongside.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Domain {
    pub id: i64,
    pub input: DomainInput,
    pub registrar: Named,
    /// Ordered by name (case-insensitive), then id; `input.labels` has the same order.
    pub labels: Vec<Named>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub items: Vec<Domain>,
    /// Domains matching the status filter, across all pages.
    pub total: i64,
}

/// Columns besides the price ones, in the bind order of [`bind_row`].
const COLUMNS: [&str; 8] = [
    "name",
    "registrar_id",
    "ns1",
    "ns2",
    "ns3",
    "active",
    "owned_since",
    "notes",
];

const SELECT: &str = "SELECT d.*, p.name AS registrar_name FROM domains d \
     JOIN providers p ON p.id = d.registrar_id";

/// The registrar reference, as [`check_refs`] and [`fk_violation`] report it.
const ROW_REFS: [Ref; 1] = [Ref {
    table: "providers",
    column: "registrar_id",
    key: "registrar_id",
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
fn bind_row<'q>(q: AnyQuery<'q>, d: &DomainInput) -> AnyQuery<'q> {
    let q = q
        .bind(d.name.clone())
        .bind(d.registrar_id)
        .bind(d.ns1.clone())
        .bind(d.ns2.clone())
        .bind(d.ns3.clone())
        .bind(d.active)
        .bind(d.owned_since.map(format_date))
        .bind(d.notes.clone());
    bind_price(q, &d.price, d.original.as_ref())
}

pub async fn create(db: &Db, input: &DomainInput) -> Result<Domain, AppError> {
    let mut tx = db.pool.begin().await?;
    check(&mut tx, input, None).await?;
    let cols = written_columns();
    let sql = format!(
        "INSERT INTO domains ({}, created_at) VALUES ({}) RETURNING id",
        cols.join(", "),
        params(1, cols.len() + 1)
    );
    let now = crate::auth::now();
    let id: i64 = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(now)
        .bind(now)
        .fetch_one(&mut *tx)
        .await
        .map_err(row_error)?
        .try_get("id")?;
    save_children(&mut tx, id, input).await?;
    let domain = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(domain)
}

/// Full replacement of the row and its labels and IPs; `created_at` is kept.
pub async fn update(db: &Db, id: i64, input: &DomainInput) -> Result<Domain, AppError> {
    let mut tx = db.pool.begin().await?;
    check(&mut tx, input, Some(id)).await?;
    let cols = written_columns();
    let sql = format!(
        "UPDATE domains SET {} WHERE id = ${}",
        assignments(&cols, 1),
        cols.len() + 1
    );
    let done = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(crate::auth::now())
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(row_error)?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    save_children(&mut tx, id, input).await?;
    let domain = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(domain)
}

pub async fn get(db: &Db, id: i64) -> Result<Option<Domain>, sqlx::Error> {
    let mut conn = db.pool.acquire().await?;
    fetch(&mut conn, id).await
}

/// One page ordered by name (stored lower-case), then id. A fixed number of statements whatever
/// the page size: count, page, then labels and IPs for the whole page.
pub async fn list(db: &Db, status: Status, limit: i64, offset: i64) -> Result<Page, sqlx::Error> {
    let active = status.active();
    let (filter, next) = match active {
        None => ("", 1),
        Some(_) => (" WHERE d.active = $1", 2),
    };
    let mut count = sqlx::query_scalar::<_, i64>(AssertSqlSafe(format!(
        "SELECT COUNT(*) FROM domains d{filter}"
    )));
    let mut page = sqlx::query(AssertSqlSafe(format!(
        "{SELECT}{filter} ORDER BY d.name, d.id LIMIT ${next} OFFSET ${}",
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

/// `GET /api/domains/stats` before conversion ([`common::stats`]).
pub async fn stats(db: &Db) -> Result<common::Stats, sqlx::Error> {
    common::stats(db, "domains").await
}

/// `false` when there was no such domain. Labels and IPs go with it (`ON DELETE CASCADE`).
pub async fn delete(db: &Db, id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM domains WHERE id = $1")
        .bind(id)
        .execute(&db.pool)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// The registrar and the name, reported together. `id` is the domain being updated, whose own
/// name is no conflict.
async fn check(conn: &mut AnyConnection, d: &DomainInput, id: Option<i64>) -> Result<(), AppError> {
    let mut errs = match check_refs(conn, &[(&ROW_REFS[0], d.registrar_id)]).await {
        Ok(()) => FieldErrors::new(),
        Err(AppError::Validation(e)) => e,
        Err(e) => return Err(e),
    };
    // Ids start at 1, so 0 excludes nothing on create.
    let taken: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM domains WHERE name = $1 AND id <> $2")
            .bind(d.name.as_str())
            .bind(id.unwrap_or(0))
            .fetch_one(&mut *conn)
            .await?;
    if taken > 0 {
        errs.insert("name".to_owned(), NAME_TAKEN.to_owned());
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(AppError::Validation(errs))
    }
}

/// The row write's errors: the name taken by a concurrent request since [`check`] (the only
/// unique constraint the row has) or the registrar deleted meanwhile → the pre-check's `422`.
fn row_error(e: sqlx::Error) -> AppError {
    if e.as_database_error()
        .is_some_and(|db| db.is_unique_violation())
    {
        return field_error("name", NAME_TAKEN);
    }
    fk_violation(e.into(), &ROW_REFS)
}

/// Labels (which may still fail on an unknown id), then IPs.
async fn save_children(conn: &mut AnyConnection, id: i64, d: &DomainInput) -> Result<(), AppError> {
    attach::replace_labels(conn, LABELS, id, &d.labels)
        .await
        .map_err(|e| fk_violation(e, &LABEL_REFS))?;
    attach::replace_ips(conn, IPS, id, &d.ips).await?;
    Ok(())
}

async fn fetch(conn: &mut AnyConnection, id: i64) -> Result<Option<Domain>, sqlx::Error> {
    let q = sqlx::query(AssertSqlSafe(format!("{SELECT} WHERE d.id = $1"))).bind(id);
    Ok(load(conn, q).await?.into_iter().next())
}

/// Runs `q` (a [`SELECT`]) and fills in the labels and IPs of every row it returns, one query each.
async fn load(conn: &mut AnyConnection, q: AnyQuery<'_>) -> Result<Vec<Domain>, sqlx::Error> {
    let mut domains = q
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(domain)
        .collect::<Result<Vec<_>, _>>()?;
    let ids: Vec<i64> = domains.iter().map(|d| d.id).collect();
    if ids.is_empty() {
        return Ok(domains);
    }
    let mut labels = attach::load_labels(conn, LABELS, &ids).await?;
    let mut ips = attach::load_ips(conn, IPS, &ids).await?;
    for d in &mut domains {
        d.labels = labels.remove(&d.id).unwrap_or_default();
        d.input.labels = d.labels.iter().map(|l| l.id).collect();
        d.input.ips = ips.remove(&d.id).unwrap_or_default();
    }
    Ok(domains)
}

/// The row without its children (`labels`, `ips` empty).
fn domain(row: &AnyRow) -> Result<Domain, sqlx::Error> {
    let text = |c: &str| text_at(row, c);
    Ok(Domain {
        id: row.try_get("id")?,
        input: DomainInput {
            name: row.try_get("name")?,
            registrar_id: row.try_get("registrar_id")?,
            ns1: text("ns1")?,
            ns2: text("ns2")?,
            ns3: text("ns3")?,
            price: price(row)?,
            original: original(row)?,
            active: flag_at(row, "active")?,
            owned_since: date_at(row, "owned_since")?,
            labels: Vec::new(),
            ips: Vec::new(),
            notes: row.try_get("notes")?,
        },
        registrar: Named {
            id: row.try_get("registrar_id")?,
            name: row.try_get("registrar_name")?,
        },
        labels: Vec::new(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}
