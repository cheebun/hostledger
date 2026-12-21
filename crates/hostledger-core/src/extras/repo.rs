//! `ip_whois` storage (SPEC-extras "Data"): one row per canonical address, the attachment check
//! over the three service IP tables and the orphan prune.

use std::collections::HashMap;

use sqlx::any::AnyRow;
use sqlx::{AssertSqlSafe, Row};

use crate::attach::{IpTable, params};
use crate::db::{Db, DbBool};
use crate::{domains, misc, servers};

/// Every table an address can be attached through.
const IP_TABLES: [IpTable; 3] = [servers::repo::IPS, domains::repo::IPS, misc::repo::IPS];

const COLUMNS: &str = "address, country, country_code, region, city, asn, org, isp, fetched_at, \
     last_error_at, last_error";

/// What a successful lookup found; every field optional.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Data {
    pub country: Option<String>,
    /// Two upper-case ASCII letters.
    pub country_code: Option<String>,
    pub region: Option<String>,
    pub city: Option<String>,
    /// 1 ..= 2³² − 1.
    pub asn: Option<i64>,
    pub org: Option<String>,
    pub isp: Option<String>,
}

/// One `ip_whois` row.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stored {
    pub address: String,
    pub data: Data,
    /// Last success, unix seconds.
    pub fetched_at: Option<i64>,
    pub last_error_at: Option<i64>,
    pub last_error: Option<String>,
}

fn stored(row: &AnyRow) -> Result<Stored, sqlx::Error> {
    Ok(Stored {
        address: row.try_get("address")?,
        data: Data {
            country: row.try_get("country")?,
            country_code: row.try_get("country_code")?,
            region: row.try_get("region")?,
            city: row.try_get("city")?,
            asn: row.try_get("asn")?,
            org: row.try_get("org")?,
            isp: row.try_get("isp")?,
        },
        fetched_at: row.try_get("fetched_at")?,
        last_error_at: row.try_get("last_error_at")?,
        last_error: row.try_get("last_error")?,
    })
}

/// The stored rows among `addresses` (canonical), keyed by address, in one statement; addresses
/// never looked up are absent. No statement for an empty list.
pub async fn load(db: &Db, addresses: &[String]) -> Result<HashMap<String, Stored>, sqlx::Error> {
    if addresses.is_empty() {
        return Ok(HashMap::new());
    }
    let sql = format!(
        "SELECT {COLUMNS} FROM ip_whois WHERE address IN ({})",
        params(1, addresses.len())
    );
    let mut q = sqlx::query(AssertSqlSafe(sql));
    for a in addresses {
        q = q.bind(a.clone());
    }
    q.fetch_all(&db.pool)
        .await?
        .iter()
        .map(|r| stored(r).map(|s| (s.address.clone(), s)))
        .collect()
}

/// Whether `address` (canonical) is stored on any server, domain or misc service: one `EXISTS`.
pub async fn is_attached(db: &Db, address: &str) -> Result<bool, sqlx::Error> {
    let union = IP_TABLES
        .iter()
        .enumerate()
        .map(|(i, t)| format!("SELECT 1 FROM {} WHERE address = ${}", t.table, i + 1))
        .collect::<Vec<_>>()
        .join(" UNION ALL ");
    let mut q = sqlx::query_scalar::<_, DbBool>(AssertSqlSafe(format!("SELECT EXISTS ({union})")));
    for _ in IP_TABLES {
        q = q.bind(address.to_owned());
    }
    Ok(q.fetch_one(&db.pool).await?.0)
}

/// Sets every data column and `fetched_at = now`, clears the error; returns the row.
pub async fn store_success(
    db: &Db,
    address: &str,
    data: &Data,
    now: i64,
) -> Result<Stored, sqlx::Error> {
    let row = sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO ip_whois (address, country, country_code, region, city, asn, org, isp, \
         fetched_at, last_error_at, last_error) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL) \
         ON CONFLICT (address) DO UPDATE SET country = excluded.country, \
         country_code = excluded.country_code, region = excluded.region, city = excluded.city, \
         asn = excluded.asn, org = excluded.org, isp = excluded.isp, \
         fetched_at = excluded.fetched_at, last_error_at = NULL, last_error = NULL \
         RETURNING {COLUMNS}"
    )))
    .bind(address.to_owned())
    .bind(data.country.clone())
    .bind(data.country_code.clone())
    .bind(data.region.clone())
    .bind(data.city.clone())
    .bind(data.asn)
    .bind(data.org.clone())
    .bind(data.isp.clone())
    .bind(now)
    .fetch_one(&db.pool)
    .await?;
    stored(&row)
}

/// Records `msg` at `now`, keeping any stored data (a new row has none); returns the row.
pub async fn store_failure(
    db: &Db,
    address: &str,
    msg: &str,
    now: i64,
) -> Result<Stored, sqlx::Error> {
    let row = sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO ip_whois (address, last_error_at, last_error) VALUES ($1, $2, $3) \
         ON CONFLICT (address) DO UPDATE SET last_error_at = excluded.last_error_at, \
         last_error = excluded.last_error RETURNING {COLUMNS}"
    )))
    .bind(address.to_owned())
    .bind(now)
    .bind(msg.to_owned())
    .fetch_one(&db.pool)
    .await?;
    stored(&row)
}

/// Deletes the rows whose address is attached nowhere; returns how many.
pub async fn prune(db: &Db) -> Result<u64, sqlx::Error> {
    let orphan = IP_TABLES
        .iter()
        .map(|t| {
            format!(
                "NOT EXISTS (SELECT 1 FROM {} x WHERE x.address = ip_whois.address)",
                t.table
            )
        })
        .collect::<Vec<_>>()
        .join(" AND ");
    let done = sqlx::query(AssertSqlSafe(format!(
        "DELETE FROM ip_whois WHERE {orphan}"
    )))
    .execute(&db.pool)
    .await?;
    Ok(done.rows_affected())
}
