//! Catalog tables. Dynamic SQL (`AssertSqlSafe`) splices only `Kind::table()` and the static usage
//! registry; every value from a request is a bind parameter.
//! Every function takes the usage registry so `used` and the delete guard can be
//! exercised with a test table; production passes [`super::usage::REFS`].

use serde::Serialize;
use sqlx::any::AnyRow;
use sqlx::{AssertSqlSafe, Row};

use super::usage::Usage;
use super::{Kind, Name};
use crate::db::{Backend, Db};

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub id: i64,
    pub name: String,
    pub used: i64,
}

pub enum Renamed {
    Done(Entry),
    NotFound,
    /// Another entry already has this `name_key`.
    Taken,
}

pub enum Deleted {
    Done,
    NotFound,
    InUse(i64),
}

/// SQL expression: how many registered references point at `c.id`.
fn used_expr(kind: Kind, refs: &[Usage]) -> String {
    let parts: Vec<String> = refs
        .iter()
        .filter(|u| u.kind == kind)
        .map(|u| {
            format!(
                "(SELECT COUNT(*) FROM {} WHERE {} = c.id)",
                u.table, u.column
            )
        })
        .collect();
    if parts.is_empty() {
        "CAST(0 AS BIGINT)".to_owned()
    } else {
        parts.join(" + ")
    }
}

/// `SELECT c.id, c.name, <used> AS used FROM <table> c` + `tail`.
fn select(kind: Kind, refs: &[Usage], tail: &'static str) -> AssertSqlSafe<String> {
    AssertSqlSafe(format!(
        "SELECT c.id, c.name, {} AS used FROM {} c {tail}",
        used_expr(kind, refs),
        kind.table()
    ))
}

fn entry(row: AnyRow) -> Result<Entry, sqlx::Error> {
    Ok(Entry {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        used: row.try_get("used")?,
    })
}

pub async fn list(db: &Db, kind: Kind, refs: &[Usage]) -> Result<Vec<Entry>, sqlx::Error> {
    sqlx::query(select(kind, refs, "ORDER BY c.name_key, c.id"))
        .fetch_all(&db.pool)
        .await?
        .into_iter()
        .map(entry)
        .collect()
}

pub async fn find(
    db: &Db,
    kind: Kind,
    refs: &[Usage],
    id: i64,
) -> Result<Option<Entry>, sqlx::Error> {
    sqlx::query(select(kind, refs, "WHERE c.id = $1"))
        .bind(id)
        .fetch_optional(&db.pool)
        .await?
        .map(entry)
        .transpose()
}

/// The entry with this name's key, created if missing; `true` when this call created it.
/// `ON CONFLICT DO NOTHING` then a select, so concurrent creates end on one row.
pub async fn find_or_create(
    db: &Db,
    kind: Kind,
    refs: &[Usage],
    name: &Name,
) -> Result<(Entry, bool), sqlx::Error> {
    let created: Option<i64> = sqlx::query_scalar(AssertSqlSafe(format!(
        "INSERT INTO {} (name, name_key, created_at) VALUES ($1, $2, $3) \
         ON CONFLICT (name_key) DO NOTHING RETURNING id",
        kind.table()
    )))
    .bind(&name.name)
    .bind(&name.key)
    .bind(crate::auth::now())
    .fetch_optional(&db.pool)
    .await?;
    let row = sqlx::query(select(kind, refs, "WHERE c.name_key = $1"))
        .bind(&name.key)
        .fetch_one(&db.pool)
        .await?;
    Ok((entry(row)?, created.is_some()))
}

/// A change of case of the entry's own name is allowed; another entry's key is `Taken`.
pub async fn rename(
    db: &Db,
    kind: Kind,
    refs: &[Usage],
    id: i64,
    name: &Name,
) -> Result<Renamed, sqlx::Error> {
    let done = sqlx::query(AssertSqlSafe(format!(
        "UPDATE {} SET name = $1, name_key = $2 WHERE id = $3",
        kind.table()
    )))
    .bind(&name.name)
    .bind(&name.key)
    .bind(id)
    .execute(&db.pool)
    .await;
    match done {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => return Ok(Renamed::Taken),
        Err(e) => return Err(e),
        Ok(d) if d.rows_affected() == 0 => return Ok(Renamed::NotFound),
        Ok(_) => {}
    }
    Ok(match find(db, kind, refs, id).await? {
        Some(e) => Renamed::Done(e),
        None => Renamed::NotFound,
    })
}

/// Counts references and deletes in one transaction; refuses while anything uses the entry.
pub async fn delete(db: &Db, kind: Kind, refs: &[Usage], id: i64) -> Result<Deleted, sqlx::Error> {
    // PG: lock the row, so a concurrent insert referencing it (FK key-share lock) waits for us.
    let lock = match db.backend {
        Backend::Postgres => " FOR UPDATE",
        Backend::Sqlite => "",
    };
    let mut tx = db.pool.begin().await?;
    let used: Option<i64> = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT {} FROM {} c WHERE c.id = $1{lock}",
        used_expr(kind, refs),
        kind.table()
    )))
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    match used {
        None => return Ok(Deleted::NotFound),
        Some(n) if n > 0 => return Ok(Deleted::InUse(n)),
        Some(_) => {}
    }
    sqlx::query(AssertSqlSafe(format!(
        "DELETE FROM {} WHERE id = $1",
        kind.table()
    )))
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Deleted::Done)
}

/// Entry count per kind, in [`Kind::ALL`] order.
pub async fn counts(db: &Db) -> Result<Vec<(Kind, i64)>, sqlx::Error> {
    let cols: Vec<String> = Kind::ALL
        .iter()
        .map(|k| format!("(SELECT COUNT(*) FROM {0}) AS {0}", k.table()))
        .collect();
    let row = sqlx::query(AssertSqlSafe(format!("SELECT {}", cols.join(", "))))
        .fetch_one(&db.pool)
        .await?;
    Kind::ALL
        .into_iter()
        .map(|k| Ok((k, row.try_get(k.table())?)))
        .collect()
}
