//! Server storage (SPEC-servers "Data"): the row, its disks, labels and IPs. A save is one
//! transaction; unknown catalog or label ids become `422` field errors before their foreign key
//! could fail, and any error drops the transaction, so nothing is half-written.

use std::collections::HashMap;

use sqlx::any::AnyRow;
use sqlx::{AnyConnection, AssertSqlSafe, Row};

use super::model::{Disk, MEDIA, NETWORK_TYPES, ServerInput, VIRT};
use crate::attach::{self, IpTable, LabelTable, Named, params};
use crate::db::{Db, DbBool};
use crate::http::AppError;
use crate::pricing::dates::{format_date, parse_date};
use crate::pricing::{
    AnyQuery, FieldErrors, INITIAL_PRICE_COLUMNS, InitialPrice, OriginalPrice, PRICE_COLUMNS,
    Price, Term, assignments, bind_initial, bind_price,
};

pub const LABELS: LabelTable = LabelTable {
    table: "server_labels",
    owner: "server_id",
};
pub const IPS: IpTable = IpTable {
    table: "server_ips",
    owner: "server_id",
};

/// A stored server. `input` holds every stored field, with `labels`, `ips` and `disks` in their
/// stored order; the catalog names come alongside.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server {
    pub id: i64,
    pub input: ServerInput,
    pub provider: Named,
    pub location: Named,
    pub os: Named,
    /// Ordered by name (case-insensitive), then id; `input.labels` has the same order.
    pub labels: Vec<Named>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    All,
    Active,
    Inactive,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub items: Vec<Server>,
    /// Servers matching the status filter, across all pages.
    pub total: i64,
}

/// Columns besides the price ones, in the bind order of [`bind_row`].
const COLUMNS: [&str; 20] = [
    "hostname",
    "plan",
    "provider_id",
    "location_id",
    "os_id",
    "virt",
    "cpu_cores",
    "cpu_model",
    "ram_mb",
    "bandwidth_mb",
    "port_speed_mbps",
    "network_type",
    "promo",
    "flash",
    "keep",
    "active",
    "transferrable",
    "show_public",
    "owned_since",
    "notes",
];

const SELECT: &str = "SELECT s.*, p.name AS provider_name, l.name AS location_name, \
     o.name AS os_name FROM servers s JOIN providers p ON p.id = s.provider_id \
     JOIN locations l ON l.id = s.location_id JOIN os o ON o.id = s.os_id";

/// Every column a save writes, `updated_at` last.
fn written_columns() -> Vec<&'static str> {
    COLUMNS
        .iter()
        .chain(&PRICE_COLUMNS)
        .chain(&INITIAL_PRICE_COLUMNS)
        .chain(&["updated_at"])
        .copied()
        .collect()
}

/// Binds [`COLUMNS`], the price and the initial price, in [`written_columns`] order
/// (without `updated_at`).
fn bind_row<'q>(q: AnyQuery<'q>, s: &ServerInput) -> AnyQuery<'q> {
    let q = q
        .bind(s.hostname.clone())
        .bind(s.plan.clone())
        .bind(s.provider_id)
        .bind(s.location_id)
        .bind(s.os_id)
        .bind(s.virt)
        .bind(s.cpu_cores)
        .bind(s.cpu_model.clone())
        .bind(s.ram_mb)
        .bind(s.bandwidth_mb)
        .bind(s.port_speed_mbps)
        .bind(s.network_type)
        .bind(s.promo)
        .bind(s.flash)
        .bind(s.keep)
        .bind(s.active)
        .bind(s.transferrable)
        .bind(s.show_public)
        .bind(s.owned_since.map(format_date))
        .bind(s.notes.clone());
    bind_initial(
        bind_price(q, &s.price, s.original.as_ref()),
        s.initial.as_ref(),
    )
}

pub async fn create(db: &Db, input: &ServerInput) -> Result<Server, AppError> {
    let mut tx = db.pool.begin().await?;
    check_catalogs(&mut tx, input).await?;
    let cols = written_columns();
    let sql = format!(
        "INSERT INTO servers ({}, created_at) VALUES ({}) RETURNING id",
        cols.join(", "),
        params(1, cols.len() + 1)
    );
    let now = crate::auth::now();
    let id: i64 = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(now)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?
        .try_get("id")?;
    save_children(&mut tx, id, input).await?;
    let server = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(server)
}

/// Full replacement of the row and its disks, labels and IPs; `created_at` is kept.
pub async fn update(db: &Db, id: i64, input: &ServerInput) -> Result<Server, AppError> {
    let mut tx = db.pool.begin().await?;
    check_catalogs(&mut tx, input).await?;
    let cols = written_columns();
    let sql = format!(
        "UPDATE servers SET {} WHERE id = ${}",
        assignments(&cols, 1),
        cols.len() + 1
    );
    let done = bind_row(sqlx::query(AssertSqlSafe(sql)), input)
        .bind(crate::auth::now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    save_children(&mut tx, id, input).await?;
    let server = fetch(&mut tx, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(server)
}

pub async fn get(db: &Db, id: i64) -> Result<Option<Server>, sqlx::Error> {
    let mut conn = db.pool.acquire().await?;
    fetch(&mut conn, id).await
}

/// One page ordered by lower-case hostname, then id. A fixed number of statements whatever the
/// page size: count, page, then labels, IPs and disks for the whole page.
pub async fn list(db: &Db, status: Status, limit: i64, offset: i64) -> Result<Page, sqlx::Error> {
    let active = match status {
        Status::All => None,
        Status::Active => Some(true),
        Status::Inactive => Some(false),
    };
    let (filter, next) = match active {
        None => ("", 1),
        Some(_) => (" WHERE s.active = $1", 2),
    };
    let mut count = sqlx::query_scalar::<_, i64>(AssertSqlSafe(format!(
        "SELECT COUNT(*) FROM servers s{filter}"
    )));
    let mut page = sqlx::query(AssertSqlSafe(format!(
        "{SELECT}{filter} ORDER BY LOWER(s.hostname), s.id LIMIT ${next} OFFSET ${}",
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

/// `false` when there was no such server. Disks, labels and IPs go with it (`ON DELETE CASCADE`).
pub async fn delete(db: &Db, id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM servers WHERE id = $1")
        .bind(id)
        .execute(&db.pool)
        .await?;
    Ok(done.rows_affected() > 0)
}

// shortcut: a catalog entry deleted between this check and the insert gives a 500 on PostgreSQL
// (single-owner app); lock the rows `FOR KEY SHARE` if several people ever edit at once.
async fn check_catalogs(conn: &mut AnyConnection, s: &ServerInput) -> Result<(), AppError> {
    let row = sqlx::query(
        "SELECT (SELECT COUNT(*) FROM providers WHERE id = $1) AS provider_id, \
         (SELECT COUNT(*) FROM locations WHERE id = $2) AS location_id, \
         (SELECT COUNT(*) FROM os WHERE id = $3) AS os_id",
    )
    .bind(s.provider_id)
    .bind(s.location_id)
    .bind(s.os_id)
    .fetch_one(&mut *conn)
    .await?;
    let mut errs = FieldErrors::new();
    for (key, msg) in [
        ("provider_id", "unknown provider"),
        ("location_id", "unknown location"),
        ("os_id", "unknown OS"),
    ] {
        if row.try_get::<i64, _>(key)? == 0 {
            errs.insert(key.to_owned(), msg.to_owned());
        }
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(AppError::Validation(errs))
    }
}

/// Disks first, then labels (which may still fail on an unknown id), then IPs.
async fn save_children(conn: &mut AnyConnection, id: i64, s: &ServerInput) -> Result<(), AppError> {
    sqlx::query("DELETE FROM server_disks WHERE server_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    for d in &s.disks {
        sqlx::query("INSERT INTO server_disks (server_id, size_mb, media) VALUES ($1, $2, $3)")
            .bind(id)
            .bind(d.size_mb)
            .bind(d.media)
            .execute(&mut *conn)
            .await?;
    }
    attach::replace_labels(conn, LABELS, id, &s.labels).await?;
    attach::replace_ips(conn, IPS, id, &s.ips).await?;
    Ok(())
}

async fn fetch(conn: &mut AnyConnection, id: i64) -> Result<Option<Server>, sqlx::Error> {
    let q = sqlx::query(AssertSqlSafe(format!("{SELECT} WHERE s.id = $1"))).bind(id);
    Ok(load(conn, q).await?.into_iter().next())
}

/// Runs `q` (a [`SELECT`]) and fills in the children of every row it returns, one query each.
async fn load(conn: &mut AnyConnection, q: AnyQuery<'_>) -> Result<Vec<Server>, sqlx::Error> {
    let mut servers = q
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(server)
        .collect::<Result<Vec<_>, _>>()?;
    let ids: Vec<i64> = servers.iter().map(|s| s.id).collect();
    if ids.is_empty() {
        return Ok(servers);
    }
    let mut labels = attach::load_labels(conn, LABELS, &ids).await?;
    let mut ips = attach::load_ips(conn, IPS, &ids).await?;
    let mut disks = load_disks(conn, &ids).await?;
    for s in &mut servers {
        s.labels = labels.remove(&s.id).unwrap_or_default();
        s.input.labels = s.labels.iter().map(|l| l.id).collect();
        s.input.ips = ips.remove(&s.id).unwrap_or_default();
        s.input.disks = disks.remove(&s.id).unwrap_or_default();
    }
    Ok(servers)
}

async fn load_disks(
    conn: &mut AnyConnection,
    ids: &[i64],
) -> Result<HashMap<i64, Vec<Disk>>, sqlx::Error> {
    let mut q = sqlx::query(AssertSqlSafe(format!(
        "SELECT server_id, size_mb, media FROM server_disks WHERE server_id IN ({}) ORDER BY id",
        params(1, ids.len())
    )));
    for id in ids {
        q = q.bind(*id);
    }
    let mut out: HashMap<i64, Vec<Disk>> = HashMap::new();
    for row in q.fetch_all(&mut *conn).await? {
        let media: String = row.try_get("media")?;
        out.entry(row.try_get("server_id")?)
            .or_default()
            .push(Disk {
                size_mb: row.try_get("size_mb")?,
                media: known(&MEDIA, &media, "media")?,
            });
    }
    Ok(out)
}

/// A stored value the code no longer knows: only a hand-edited database gets here.
fn bad(column: &str) -> sqlx::Error {
    sqlx::Error::ColumnDecode {
        index: column.to_owned(),
        source: "unexpected stored value".into(),
    }
}

fn known(values: &[&'static str], v: &str, column: &str) -> Result<&'static str, sqlx::Error> {
    values
        .iter()
        .copied()
        .find(|x| *x == v)
        .ok_or_else(|| bad(column))
}

/// The row without its children (`labels`, `ips`, `disks` empty).
fn server(row: &AnyRow) -> Result<Server, sqlx::Error> {
    let text = |c: &str| row.try_get::<Option<String>, _>(c);
    let flag = |c: &str| row.try_get::<DbBool, _>(c).map(|b| b.0);
    let term = |c: &str| -> Result<Option<Term>, sqlx::Error> {
        text(c)?
            .map(|s| Term::parse(&s).ok_or_else(|| bad(c)))
            .transpose()
    };
    let date = |c: &str| -> Result<Option<time::Date>, sqlx::Error> {
        text(c)?
            .map(|s| parse_date(&s).ok_or_else(|| bad(c)))
            .transpose()
    };
    let named = |id: &str, name: &str| -> Result<Named, sqlx::Error> {
        Ok(Named {
            id: row.try_get(id)?,
            name: row.try_get(name)?,
        })
    };
    let virt: String = row.try_get("virt")?;
    let network_type = text("network_type")?
        .map(|v| known(&NETWORK_TYPES, &v, "network_type"))
        .transpose()?;

    let price = Price {
        price_cents: row.try_get("price_cents")?,
        currency: row.try_get("currency")?,
        term: term("term")?.ok_or_else(|| bad("term"))?,
        next_due_date: date("next_due_date")?,
        due_day: row
            .try_get::<Option<i64>, _>("due_day")?
            .and_then(|d| u8::try_from(d).ok()),
        auto_renew: flag("auto_renew")?,
    };
    let original = match (
        row.try_get::<Option<i64>, _>("original_price_cents")?,
        text("original_currency")?,
        term("original_term")?,
    ) {
        (Some(price_cents), Some(currency), Some(term)) => Some(OriginalPrice {
            price_cents,
            currency,
            term,
        }),
        _ => None,
    };
    let initial = match (
        row.try_get::<Option<i64>, _>("initial_price_cents")?,
        text("initial_currency")?,
    ) {
        (Some(price_cents), Some(currency)) => Some(InitialPrice {
            price_cents,
            currency,
        }),
        _ => None,
    };

    Ok(Server {
        id: row.try_get("id")?,
        input: ServerInput {
            hostname: row.try_get("hostname")?,
            plan: text("plan")?,
            provider_id: row.try_get("provider_id")?,
            location_id: row.try_get("location_id")?,
            os_id: row.try_get("os_id")?,
            virt: known(&VIRT, &virt, "virt")?,
            cpu_cores: row.try_get("cpu_cores")?,
            cpu_model: text("cpu_model")?,
            ram_mb: row.try_get("ram_mb")?,
            disks: Vec::new(),
            bandwidth_mb: row.try_get("bandwidth_mb")?,
            port_speed_mbps: row.try_get("port_speed_mbps")?,
            network_type,
            price,
            original,
            initial,
            promo: flag("promo")?,
            flash: flag("flash")?,
            keep: flag("keep")?,
            active: flag("active")?,
            transferrable: flag("transferrable")?,
            show_public: flag("show_public")?,
            owned_since: date("owned_since")?,
            labels: Vec::new(),
            ips: Vec::new(),
            notes: row.try_get("notes")?,
        },
        provider: named("provider_id", "provider_name")?,
        location: named("location_id", "location_name")?,
        os: named("os_id", "os_name")?,
        labels: Vec::new(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}
