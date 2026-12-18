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

/// `GET /api/servers/stats` before conversion: the counts, and the price of every active
/// recurring server for the caller to convert.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stats {
    pub total: i64,
    pub active: i64,
    /// Active servers marked keep.
    pub keep: i64,
    pub recurring: Vec<Price>,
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
        .await
        .map_err(|e| fk_violation(e.into(), &ROW_REFS))?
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
        .await
        .map_err(|e| fk_violation(e.into(), &ROW_REFS))?;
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

/// Two statements whatever the server count: the counts, then the active recurring prices.
pub async fn stats(db: &Db) -> Result<Stats, sqlx::Error> {
    let mut conn = db.pool.acquire().await?;
    let counts = sqlx::query(
        "SELECT COUNT(*) AS total, \
         COALESCE(SUM(CASE WHEN active = $1 THEN 1 ELSE 0 END), 0) AS active, \
         COALESCE(SUM(CASE WHEN active = $1 AND keep = $1 THEN 1 ELSE 0 END), 0) AS keep \
         FROM servers",
    )
    .bind(true)
    .fetch_one(&mut *conn)
    .await?;
    let recurring = sqlx::query(
        "SELECT price_cents, currency, term, next_due_date, due_day, auto_renew \
         FROM servers WHERE active = $1 AND term <> $2",
    )
    .bind(true)
    .bind(Term::OneTime.as_str())
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(price)
    .collect::<Result<_, _>>()?;
    Ok(Stats {
        total: counts.try_get("total")?,
        active: counts.try_get("active")?,
        keep: counts.try_get("keep")?,
        recurring,
    })
}

/// `false` when there was no such server. Disks, labels and IPs go with it (`ON DELETE CASCADE`).
pub async fn delete(db: &Db, id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query("DELETE FROM servers WHERE id = $1")
        .bind(id)
        .execute(&db.pool)
        .await?;
    Ok(done.rows_affected() > 0)
}

/// A reference checked before its write: the column, its request field and the message.
struct Ref {
    column: &'static str,
    key: &'static str,
    msg: &'static str,
}

/// The server row's catalog references, as [`check_catalogs`] reports them.
const ROW_REFS: [Ref; 3] = [
    Ref {
        column: "provider_id",
        key: "provider_id",
        msg: "unknown provider",
    },
    Ref {
        column: "location_id",
        key: "location_id",
        msg: "unknown location",
    },
    Ref {
        column: "os_id",
        key: "os_id",
        msg: "unknown OS",
    },
];

/// The label rows' reference, as `attach::replace_labels` reports it.
const LABEL_REFS: [Ref; 1] = [Ref {
    column: "label_id",
    key: "labels",
    msg: "unknown label",
}];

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
    for r in &ROW_REFS {
        if row.try_get::<i64, _>(r.column)? == 0 {
            errs.insert(r.key.to_owned(), r.msg.to_owned());
        }
    }
    if errs.is_empty() {
        Ok(())
    } else {
        Err(AppError::Validation(errs))
    }
}

/// A foreign key that fails although its pre-check passed (an entry deleted by a concurrent
/// request: the check takes no lock) becomes the pre-check's `422`, not a `500`. PostgreSQL names
/// the constraint (`servers_os_id_fkey`), so only that field is reported; SQLite doesn't, so every
/// reference of the step is. Any other error is returned unchanged.
fn fk_violation(e: AppError, refs: &[Ref]) -> AppError {
    let constraint = match &e {
        AppError::Internal(any) => match any
            .downcast_ref::<sqlx::Error>()
            .and_then(sqlx::Error::as_database_error)
        {
            Some(db) if db.is_foreign_key_violation() => db.constraint().map(str::to_owned),
            _ => return e,
        },
        _ => return e,
    };
    let named: Vec<&Ref> = refs
        .iter()
        .filter(|r| constraint.as_deref().is_some_and(|c| c.contains(r.column)))
        .collect();
    let hit = if named.is_empty() {
        refs.iter().collect()
    } else {
        named
    };
    AppError::Validation(
        hit.into_iter()
            .map(|r| (r.key.to_owned(), r.msg.to_owned()))
            .collect(),
    )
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
    attach::replace_labels(conn, LABELS, id, &s.labels)
        .await
        .map_err(|e| fk_violation(e, &LABEL_REFS))?;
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

fn text_at(row: &AnyRow, c: &str) -> Result<Option<String>, sqlx::Error> {
    row.try_get(c)
}

fn flag_at(row: &AnyRow, c: &str) -> Result<bool, sqlx::Error> {
    row.try_get::<DbBool, _>(c).map(|b| b.0)
}

fn term_at(row: &AnyRow, c: &str) -> Result<Option<Term>, sqlx::Error> {
    text_at(row, c)?
        .map(|s| Term::parse(&s).ok_or_else(|| bad(c)))
        .transpose()
}

fn date_at(row: &AnyRow, c: &str) -> Result<Option<time::Date>, sqlx::Error> {
    text_at(row, c)?
        .map(|s| parse_date(&s).ok_or_else(|| bad(c)))
        .transpose()
}

/// The current price from a row holding its columns.
fn price(row: &AnyRow) -> Result<Price, sqlx::Error> {
    Ok(Price {
        price_cents: row.try_get("price_cents")?,
        currency: row.try_get("currency")?,
        term: term_at(row, "term")?.ok_or_else(|| bad("term"))?,
        next_due_date: date_at(row, "next_due_date")?,
        due_day: row
            .try_get::<Option<i64>, _>("due_day")?
            .and_then(|d| u8::try_from(d).ok()),
        auto_renew: flag_at(row, "auto_renew")?,
    })
}

/// The row without its children (`labels`, `ips`, `disks` empty).
fn server(row: &AnyRow) -> Result<Server, sqlx::Error> {
    let text = |c: &str| text_at(row, c);
    let flag = |c: &str| flag_at(row, c);
    let term = |c: &str| term_at(row, c);
    let date = |c: &str| date_at(row, c);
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

    let price = price(row)?;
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

#[cfg(test)]
mod tests {
    use std::borrow::Cow;
    use std::error::Error as StdError;

    use sqlx::error::{DatabaseError, ErrorKind};

    use super::*;

    /// A database error as PostgreSQL (`constraint` set) or SQLite (`None`) reports it.
    #[derive(Debug)]
    struct DbErr {
        /// A foreign-key violation, else a unique one.
        fk: bool,
        constraint: Option<&'static str>,
    }

    impl std::fmt::Display for DbErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("constraint failed")
        }
    }

    impl StdError for DbErr {}

    impl DatabaseError for DbErr {
        fn message(&self) -> &str {
            "constraint failed"
        }
        fn code(&self) -> Option<Cow<'_, str>> {
            None
        }
        fn as_error(&self) -> &(dyn StdError + Send + Sync + 'static) {
            self
        }
        fn as_error_mut(&mut self) -> &mut (dyn StdError + Send + Sync + 'static) {
            self
        }
        fn into_error(self: Box<Self>) -> Box<dyn StdError + Send + Sync + 'static> {
            self
        }
        fn constraint(&self) -> Option<&str> {
            self.constraint
        }
        fn kind(&self) -> ErrorKind {
            if self.fk {
                ErrorKind::ForeignKeyViolation
            } else {
                ErrorKind::UniqueViolation
            }
        }
    }

    fn db_err(fk: bool, constraint: Option<&'static str>) -> AppError {
        sqlx::Error::Database(Box::new(DbErr { fk, constraint })).into()
    }

    fn keys(e: AppError) -> Vec<(String, String)> {
        match e {
            AppError::Validation(f) => f.into_iter().collect(),
            other => panic!("expected a validation error, got {other:?}"),
        }
    }

    fn pairs(p: &[(&str, &str)]) -> Vec<(String, String)> {
        p.iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn a_named_foreign_key_becomes_its_field_error() {
        let fk = true;
        for (constraint, key, msg) in [
            (
                "servers_provider_id_fkey",
                "provider_id",
                "unknown provider",
            ),
            (
                "servers_location_id_fkey",
                "location_id",
                "unknown location",
            ),
            ("servers_os_id_fkey", "os_id", "unknown OS"),
        ] {
            let e = fk_violation(db_err(fk, Some(constraint)), &ROW_REFS);
            assert_eq!(keys(e), pairs(&[(key, msg)]), "{constraint}");
        }
        let e = fk_violation(db_err(fk, Some("server_labels_label_id_fkey")), &LABEL_REFS);
        assert_eq!(keys(e), pairs(&[("labels", "unknown label")]));
    }

    #[test]
    fn an_unnamed_foreign_key_reports_every_reference_of_the_step() {
        let e = fk_violation(db_err(true, None), &ROW_REFS);
        assert_eq!(
            keys(e),
            pairs(&[
                ("location_id", "unknown location"),
                ("os_id", "unknown OS"),
                ("provider_id", "unknown provider"),
            ])
        );
    }

    #[test]
    fn other_errors_pass_through() {
        let unique = fk_violation(db_err(false, None), &ROW_REFS);
        assert!(matches!(unique, AppError::Internal(_)), "{unique:?}");
        assert!(matches!(
            fk_violation(AppError::NotFound, &ROW_REFS),
            AppError::NotFound
        ));
        let other = fk_violation(sqlx::Error::RowNotFound.into(), &LABEL_REFS);
        assert!(matches!(other, AppError::Internal(_)), "{other:?}");
    }
}
