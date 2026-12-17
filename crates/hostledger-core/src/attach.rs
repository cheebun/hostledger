//! Labels and IPs attached to a service row (SPEC-servers "Label / note / IP storage"): one table
//! pair per service type (`server_labels` / `server_ips`, later `domain_*`, `misc_*`), all with
//! the same shape, written and read here through a compile-time table descriptor.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::{AnyConnection, AssertSqlSafe, Row};

use crate::http::AppError;
use crate::http::error::field_error;

/// `(owner, label_id)` rows, primary key `(owner, label_id)`. Both names are spliced into SQL, so
/// they must be compile-time constants, never request data.
#[derive(Debug, Clone, Copy)]
pub struct LabelTable {
    pub table: &'static str,
    pub owner: &'static str,
}

/// `(id, owner, address)` rows, unique `(owner, address)`, kept in id order. Names as for
/// [`LabelTable`].
#[derive(Debug, Clone, Copy)]
pub struct IpTable {
    pub table: &'static str,
    pub owner: &'static str,
}

/// A catalog entry as shown on a service: `{"id", "name"}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Named {
    pub id: i64,
    pub name: String,
}

/// `$first, …, $(first + n - 1)`.
pub fn params(first: usize, n: usize) -> String {
    (first..first + n)
        .map(|i| format!("${i}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Replaces the owner's labels with `ids` (already deduplicated). Any id that is not a label →
/// `422 fields.labels`, before anything is written; the caller's transaction is then dropped.
pub async fn replace_labels(
    conn: &mut AnyConnection,
    t: LabelTable,
    owner: i64,
    ids: &[i64],
) -> Result<(), AppError> {
    if !ids.is_empty() {
        let sql = format!(
            "SELECT COUNT(*) FROM labels WHERE id IN ({})",
            params(1, ids.len())
        );
        let mut q = sqlx::query_scalar::<_, i64>(AssertSqlSafe(sql));
        for id in ids {
            q = q.bind(*id);
        }
        if usize::try_from(q.fetch_one(&mut *conn).await?).ok() != Some(ids.len()) {
            return Err(field_error("labels", "unknown label"));
        }
    }
    sqlx::query(AssertSqlSafe(format!(
        "DELETE FROM {} WHERE {} = $1",
        t.table, t.owner
    )))
    .bind(owner)
    .execute(&mut *conn)
    .await?;
    let insert = format!(
        "INSERT INTO {} ({}, label_id) VALUES ($1, $2)",
        t.table, t.owner
    );
    for id in ids {
        sqlx::query(AssertSqlSafe(insert.clone()))
            .bind(owner)
            .bind(*id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Replaces the owner's addresses with `ips` (canonical, unique), in this order.
pub async fn replace_ips(
    conn: &mut AnyConnection,
    t: IpTable,
    owner: i64,
    ips: &[String],
) -> Result<(), sqlx::Error> {
    sqlx::query(AssertSqlSafe(format!(
        "DELETE FROM {} WHERE {} = $1",
        t.table, t.owner
    )))
    .bind(owner)
    .execute(&mut *conn)
    .await?;
    let insert = format!(
        "INSERT INTO {} ({}, address) VALUES ($1, $2)",
        t.table, t.owner
    );
    for ip in ips {
        sqlx::query(AssertSqlSafe(insert.clone()))
            .bind(owner)
            .bind(ip.clone())
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Labels of every owner in `owners`, one query; each list ordered by name (case-insensitive),
/// then id. Owners without labels are absent.
pub async fn load_labels(
    conn: &mut AnyConnection,
    t: LabelTable,
    owners: &[i64],
) -> Result<HashMap<i64, Vec<Named>>, sqlx::Error> {
    let mut out: HashMap<i64, Vec<Named>> = HashMap::new();
    if owners.is_empty() {
        return Ok(out);
    }
    let sql = format!(
        "SELECT x.{owner} AS owner_id, l.id, l.name FROM {table} x JOIN labels l ON l.id = x.label_id \
         WHERE x.{owner} IN ({in_list}) ORDER BY l.name_key, l.id",
        owner = t.owner,
        table = t.table,
        in_list = params(1, owners.len())
    );
    let mut q = sqlx::query(AssertSqlSafe(sql));
    for id in owners {
        q = q.bind(*id);
    }
    for row in q.fetch_all(&mut *conn).await? {
        out.entry(row.try_get("owner_id")?)
            .or_default()
            .push(Named {
                id: row.try_get("id")?,
                name: row.try_get("name")?,
            });
    }
    Ok(out)
}

/// Addresses of every owner in `owners`, one query, each list in the order saved.
pub async fn load_ips(
    conn: &mut AnyConnection,
    t: IpTable,
    owners: &[i64],
) -> Result<HashMap<i64, Vec<String>>, sqlx::Error> {
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    if owners.is_empty() {
        return Ok(out);
    }
    let sql = format!(
        "SELECT {owner} AS owner_id, address FROM {table} WHERE {owner} IN ({in_list}) ORDER BY id",
        owner = t.owner,
        table = t.table,
        in_list = params(1, owners.len())
    );
    let mut q = sqlx::query(AssertSqlSafe(sql));
    for id in owners {
        q = q.bind(*id);
    }
    for row in q.fetch_all(&mut *conn).await? {
        out.entry(row.try_get("owner_id")?)
            .or_default()
            .push(row.try_get("address")?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn params_are_numbered_from_first() {
        assert_eq!(super::params(1, 3), "$1, $2, $3");
        assert_eq!(super::params(4, 1), "$4");
        assert_eq!(super::params(1, 0), "");
    }
}
