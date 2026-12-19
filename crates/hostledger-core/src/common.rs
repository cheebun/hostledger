//! What every service type (servers, domains, misc) shares (SPEC-services "Data", shared code):
//! validation of the common request fields, catalog checks and foreign-key mapping, row readers,
//! the price and computed-money JSON fields, and list / id parameters.

use std::collections::HashMap;
use std::net::IpAddr;

use serde_json::{Map, Value, json};
use sqlx::any::AnyRow;
use sqlx::{AnyConnection, AssertSqlSafe, Row};
use time::Date;

use crate::db::{Db, DbBool};
use crate::http::AppError;
use crate::pricing::dates::{format_date, parse_date};
use crate::pricing::{
    FieldErrors, OriginalPrice, Price, Rates, Savings, Term, annualize_in, discount,
};

// --- request validation -----------------------------------------------------------------------

pub const TEXT_MAX_CHARS: usize = 128;
pub const NOTES_MAX_CHARS: usize = 10_000;
pub const MAX_LABELS: usize = 64;
pub const MAX_IPS: usize = 256;

/// Records the error and yields `None`, so a match arm can fail in one expression.
pub fn fail_none<T>(fail: &mut impl FnMut(&str, &str), key: &str, msg: &str) -> Option<T> {
    fail(key, msg);
    None
}

/// Trimmed, ≤ [`TEXT_MAX_CHARS`]; empty → `None`.
pub fn short_text(
    fail: &mut impl FnMut(&str, &str),
    key: &str,
    v: Option<String>,
) -> Option<String> {
    let v = v.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
    if v.chars().count() > TEXT_MAX_CHARS {
        return fail_none(fail, key, "must be at most 128 characters");
    }
    Some(v.to_owned())
}

/// Kept as typed (not trimmed); missing → empty.
pub fn notes(fail: &mut impl FnMut(&str, &str), v: Option<String>) -> String {
    let notes = v.unwrap_or_default();
    if notes.chars().count() > NOTES_MAX_CHARS {
        fail("notes", "must be at most 10000 characters");
    }
    notes
}

/// Unique, in the order first sent; more than [`MAX_LABELS`] after deduplication is an error.
pub fn labels(fail: &mut impl FnMut(&str, &str), ids: Vec<i64>) -> Vec<i64> {
    let mut labels: Vec<i64> = Vec::with_capacity(ids.len().min(MAX_LABELS));
    for id in ids {
        if !labels.contains(&id) {
            labels.push(id);
        }
    }
    if labels.len() > MAX_LABELS {
        fail("labels", "at most 64 labels");
    }
    labels
}

/// Canonical form, unique, in the order sent; bad entries are reported as `ips.N` (zero-based).
pub fn ips(fail: &mut impl FnMut(&str, &str), raw: &[String]) -> Vec<String> {
    let mut ips: Vec<String> = Vec::with_capacity(raw.len().min(MAX_IPS));
    if raw.len() > MAX_IPS {
        fail("ips", "at most 256 addresses");
        return ips;
    }
    for (n, r) in raw.iter().enumerate() {
        match r.parse::<IpAddr>() {
            Err(_) => fail(&format!("ips.{n}"), "must be an IPv4 or IPv6 address"),
            Ok(ip) => {
                let ip = ip.to_string();
                if ips.contains(&ip) {
                    fail(&format!("ips.{n}"), "duplicate");
                } else {
                    ips.push(ip);
                }
            }
        }
    }
    ips
}

pub fn owned_since(fail: &mut impl FnMut(&str, &str), v: Option<&str>) -> Option<Date> {
    parse_date(v?).or_else(|| fail_none(fail, "owned_since", "must be a date written YYYY-MM-DD"))
}

/// The current price: `price_cents`, `currency` and `term` are required, each under its own key.
pub fn price_input(
    errs: &mut FieldErrors,
    price_cents: Option<i64>,
    currency: Option<&str>,
    term: Option<&str>,
    next_due_date: Option<&str>,
    auto_renew: Option<bool>,
) -> Option<Price> {
    match (price_cents, currency, term) {
        (Some(cents), Some(currency), Some(term)) => merge(
            errs,
            Price::new(
                cents,
                currency,
                term,
                next_due_date,
                auto_renew.unwrap_or(false),
            ),
        ),
        (cents, currency, term) => {
            for (key, missing) in [
                ("price_cents", cents.is_none()),
                ("currency", currency.is_none()),
                ("term", term.is_none()),
            ] {
                if missing {
                    errs.insert(key.to_owned(), "required".to_owned());
                }
            }
            None
        }
    }
}

/// The optional original price (all three parts or none).
pub fn original_input(
    errs: &mut FieldErrors,
    price_cents: Option<i64>,
    currency: Option<&str>,
    term: Option<&str>,
) -> Option<OriginalPrice> {
    merge(errs, OriginalPrice::from_parts(price_cents, currency, term)).flatten()
}

/// `Ok` value, or `None` with the errors merged in.
pub fn merge<T>(errs: &mut FieldErrors, r: Result<T, FieldErrors>) -> Option<T> {
    r.map_err(|e| errs.extend(e)).ok()
}

// --- storage ----------------------------------------------------------------------------------

/// A reference checked before its write: the catalog table, the column, its request field and the
/// message. `table` and `column` are spliced into SQL, so they must be compile-time constants.
#[derive(Debug, Clone, Copy)]
pub struct Ref {
    pub table: &'static str,
    pub column: &'static str,
    pub key: &'static str,
    pub msg: &'static str,
}

/// The label rows' reference, as `attach::replace_labels` reports it.
pub const LABEL_REFS: [Ref; 1] = [Ref {
    table: "labels",
    column: "label_id",
    key: "labels",
    msg: "unknown label",
}];

/// Every `(reference, id)` whose id is not in its table → a `422` under the reference's key, in
/// one statement (none for an empty list).
pub async fn check_refs(conn: &mut AnyConnection, refs: &[(&Ref, i64)]) -> Result<(), AppError> {
    if refs.is_empty() {
        return Ok(());
    }
    let counts: Vec<String> = refs
        .iter()
        .enumerate()
        .map(|(n, (r, _))| {
            format!(
                "(SELECT COUNT(*) FROM {} WHERE id = ${}) AS {}",
                r.table,
                n + 1,
                r.column
            )
        })
        .collect();
    let mut q = sqlx::query(AssertSqlSafe(format!("SELECT {}", counts.join(", "))));
    for (_, id) in refs {
        q = q.bind(*id);
    }
    let row = q.fetch_one(&mut *conn).await?;
    let mut errs = FieldErrors::new();
    for (r, _) in refs {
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
pub fn fk_violation(e: AppError, refs: &[Ref]) -> AppError {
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

/// Counts and the active recurring prices of a service table, for its `/stats`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stats {
    pub total: i64,
    pub active: i64,
    pub recurring: Vec<Price>,
}

/// [`Stats`] of `table` (spliced into SQL, so a compile-time constant): two statements whatever
/// the row count.
pub async fn stats(db: &Db, table: &'static str) -> Result<Stats, sqlx::Error> {
    let mut conn = db.pool.acquire().await?;
    let counts = sqlx::query(AssertSqlSafe(format!(
        "SELECT COUNT(*) AS total, \
         COALESCE(SUM(CASE WHEN active = $1 THEN 1 ELSE 0 END), 0) AS active FROM {table}"
    )))
    .bind(true)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Stats {
        total: counts.try_get("total")?,
        active: counts.try_get("active")?,
        recurring: recurring_prices(&mut conn, table).await?,
    })
}

/// The price of every active, not `one_time` row of `table` (a compile-time constant).
pub async fn recurring_prices(
    conn: &mut AnyConnection,
    table: &'static str,
) -> Result<Vec<Price>, sqlx::Error> {
    sqlx::query(AssertSqlSafe(format!(
        "SELECT price_cents, currency, term, next_due_date, due_day, auto_renew \
         FROM {table} WHERE active = $1 AND term <> $2"
    )))
    .bind(true)
    .bind(Term::OneTime.as_str())
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(price)
    .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    All,
    Active,
    Inactive,
}

impl Status {
    /// The `active` value to filter on; `None` for all.
    pub fn active(self) -> Option<bool> {
        match self {
            Status::All => None,
            Status::Active => Some(true),
            Status::Inactive => Some(false),
        }
    }
}

// --- row readers ------------------------------------------------------------------------------

/// A stored value the code no longer knows: only a hand-edited database gets here.
pub fn bad(column: &str) -> sqlx::Error {
    sqlx::Error::ColumnDecode {
        index: column.to_owned(),
        source: "unexpected stored value".into(),
    }
}

pub fn known(values: &[&'static str], v: &str, column: &str) -> Result<&'static str, sqlx::Error> {
    values
        .iter()
        .copied()
        .find(|x| *x == v)
        .ok_or_else(|| bad(column))
}

pub fn text_at(row: &AnyRow, c: &str) -> Result<Option<String>, sqlx::Error> {
    row.try_get(c)
}

pub fn flag_at(row: &AnyRow, c: &str) -> Result<bool, sqlx::Error> {
    row.try_get::<DbBool, _>(c).map(|b| b.0)
}

pub fn term_at(row: &AnyRow, c: &str) -> Result<Option<Term>, sqlx::Error> {
    text_at(row, c)?
        .map(|s| Term::parse(&s).ok_or_else(|| bad(c)))
        .transpose()
}

pub fn date_at(row: &AnyRow, c: &str) -> Result<Option<Date>, sqlx::Error> {
    text_at(row, c)?
        .map(|s| parse_date(&s).ok_or_else(|| bad(c)))
        .transpose()
}

/// The current price from a row holding its columns.
pub fn price(row: &AnyRow) -> Result<Price, sqlx::Error> {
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

/// The original price from a row holding its columns; `None` unless all three are set.
pub fn original(row: &AnyRow) -> Result<Option<OriginalPrice>, sqlx::Error> {
    Ok(
        match (
            row.try_get::<Option<i64>, _>("original_price_cents")?,
            text_at(row, "original_currency")?,
            term_at(row, "original_term")?,
        ) {
            (Some(price_cents), Some(currency), Some(term)) => Some(OriginalPrice {
                price_cents,
                currency,
                term,
            }),
            _ => None,
        },
    )
}

// --- HTTP -------------------------------------------------------------------------------------

/// Computed amounts are in this currency until `settings` adds the choice (SPEC-pricing).
pub const DISPLAY_CURRENCY: &str = "USD";
pub const DEFAULT_LIMIT: i64 = 100;
pub const MAX_LIMIT: i64 = 1000;

/// Non-numeric ids are just unknown: `404`, like a missing row.
pub fn id(segment: &str) -> Result<i64, AppError> {
    segment.parse().map_err(|_| AppError::NotFound)
}

/// `status`, `limit` and `offset`; every bad one is reported under its own key.
pub fn list_params(q: &HashMap<String, String>) -> Result<(Status, i64, i64), AppError> {
    let mut errs = FieldErrors::new();
    let status = match q.get("status").map(String::as_str) {
        None | Some("all") => Status::All,
        Some("active") => Status::Active,
        Some("inactive") => Status::Inactive,
        Some(_) => {
            errs.insert("status".into(), "must be all, active or inactive".into());
            Status::All
        }
    };
    let mut number =
        |key: &str, default: i64, range: std::ops::RangeInclusive<i64>, msg: &str| match q
            .get(key)
            .map(|v| v.parse::<i64>())
        {
            None => default,
            Some(Ok(n)) if range.contains(&n) => n,
            Some(_) => {
                errs.insert(key.to_owned(), msg.to_owned());
                default
            }
        };
    let limit = number(
        "limit",
        DEFAULT_LIMIT,
        1..=MAX_LIMIT,
        "must be a whole number from 1 to 1000",
    );
    let offset = number("offset", 0, 0..=i64::MAX, "must be a whole number from 0");
    if errs.is_empty() {
        Ok((status, limit, offset))
    } else {
        Err(AppError::Validation(errs))
    }
}

/// The stored price and original price fields, and the amounts computed in [`DISPLAY_CURRENCY`]
/// (null for `one_time` or a missing rate), for a service's JSON object.
pub fn price_json(
    price: &Price,
    original: Option<&OriginalPrice>,
    rates: &Rates,
) -> Map<String, Value> {
    let (monthly, yearly) = annualize_in(price, DISPLAY_CURRENCY, rates).unzip();
    let discount = original
        .and_then(|o| discount(price, o, DISPLAY_CURRENCY, rates))
        .map(|d| {
            let (cents, kind) = match d.savings {
                Savings::Yearly(c) => (c, "yearly"),
                Savings::OneTime(c) => (c, "one_time"),
            };
            json!({
                "ratio_bp": d.ratio_bp,
                "off_percent": d.off_percent,
                "savings_cents": cents,
                "savings": kind,
            })
        });
    let fields = json!({
        "price_cents": price.price_cents,
        "currency": price.currency,
        "term": price.term.as_str(),
        "next_due_date": price.next_due_date.map(format_date),
        "auto_renew": price.auto_renew,
        "original_price_cents": original.map(|o| o.price_cents),
        "original_currency": original.map(|o| &o.currency),
        "original_term": original.map(|o| o.term.as_str()),
        "display_currency": DISPLAY_CURRENCY,
        "monthly_cents": monthly,
        "yearly_cents": yearly,
        "discount": discount,
    });
    match fields {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// A `/stats` body without type-specific counts: `total`, `active`, and the recurring prices'
/// monthly / yearly sums in [`DISPLAY_CURRENCY`]; those a missing rate leaves out are counted in
/// `not_converted`. `one_time` prices are skipped. A sum past `i64` is an internal error.
pub fn stats_json(
    total: i64,
    active: i64,
    recurring: &[Price],
    rates: &Rates,
) -> Result<Map<String, Value>, AppError> {
    let (mut monthly, mut yearly, mut not_converted) = (0i128, 0i128, 0i64);
    for price in recurring.iter().filter(|p| p.term.months().is_some()) {
        match annualize_in(price, DISPLAY_CURRENCY, rates) {
            Some((m, y)) => {
                monthly += i128::from(m);
                yearly += i128::from(y);
            }
            None => not_converted += 1,
        }
    }
    let cents = |v: i128| i64::try_from(v).map_err(|e| AppError::Internal(e.into()));
    let mut m = Map::new();
    m.insert("total".into(), total.into());
    m.insert("active".into(), active.into());
    m.insert("monthly_cents".into(), cents(monthly)?.into());
    m.insert("yearly_cents".into(), cents(yearly)?.into());
    m.insert("currency".into(), DISPLAY_CURRENCY.into());
    m.insert("not_converted".into(), not_converted.into());
    Ok(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `f` with a recorder and returns its value and the errors it recorded.
    fn run<T>(f: impl FnOnce(&mut dyn FnMut(&str, &str)) -> T) -> (T, FieldErrors) {
        let mut errs = FieldErrors::new();
        let v = f(&mut |k: &str, m: &str| {
            errs.insert(k.to_owned(), m.to_owned());
        });
        (v, errs)
    }

    fn only(errs: &FieldErrors, key: &str, msg: &str) {
        assert_eq!(errs.get(key).map(String::as_str), Some(msg), "{errs:?}");
        assert_eq!(errs.len(), 1, "{errs:?}");
    }

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn short_text_is_trimmed_empty_is_none_and_capped() {
        let (v, e) = run(|mut f| short_text(&mut f, "plan", Some("  VPS L ".to_owned())));
        assert_eq!((v.as_deref(), e.len()), (Some("VPS L"), 0));
        let (v, e) = run(|mut f| short_text(&mut f, "plan", Some("   ".to_owned())));
        assert_eq!((v, e.len()), (None, 0));
        let at_max = format!(" {} ", "ä".repeat(TEXT_MAX_CHARS));
        assert!(
            run(|mut f| short_text(&mut f, "plan", Some(at_max)))
                .1
                .is_empty()
        );
        let (v, e) = run(|mut f| short_text(&mut f, "plan", Some("p".repeat(TEXT_MAX_CHARS + 1))));
        assert_eq!(v, None);
        only(&e, "plan", "must be at most 128 characters");
    }

    #[test]
    fn notes_are_kept_as_typed_and_capped() {
        assert_eq!(run(|mut f| notes(&mut f, None)).0, "");
        assert_eq!(
            run(|mut f| notes(&mut f, Some(" a\n".to_owned()))).0,
            " a\n"
        );
        assert!(
            run(|mut f| notes(&mut f, Some("n".repeat(NOTES_MAX_CHARS))))
                .1
                .is_empty()
        );
        let (_, e) = run(|mut f| notes(&mut f, Some("n".repeat(NOTES_MAX_CHARS + 1))));
        only(&e, "notes", "must be at most 10000 characters");
    }

    #[test]
    fn labels_are_deduplicated_in_order_and_capped_after_dedupe() {
        assert_eq!(
            run(|mut f| labels(&mut f, vec![4, 2, 4, 9, 2])).0,
            [4, 2, 9]
        );
        let mut many: Vec<i64> = (1..=MAX_LABELS as i64).collect();
        many.push(1);
        assert!(run(|mut f| labels(&mut f, many)).1.is_empty());
        let (_, e) = run(|mut f| labels(&mut f, (1..=MAX_LABELS as i64 + 1).collect()));
        only(&e, "labels", "at most 64 labels");
    }

    #[test]
    fn ips_are_canonical_unique_and_bare() {
        let raw = strings(&["2001:DB8:0::1", "198.51.100.7", "::ffff:192.0.2.1"]);
        let (v, e) = run(|mut f| ips(&mut f, &raw));
        assert_eq!(v, ["2001:db8::1", "198.51.100.7", "::ffff:192.0.2.1"]);
        assert!(e.is_empty());
        let (_, e) = run(|mut f| ips(&mut f, &strings(&["2001:db8::1", "2001:DB8:0::1"])));
        only(&e, "ips.1", "duplicate");
        for bad in [
            "",
            " 203.0.113.4",
            "203.0.113.4/32",
            "[::1]:22",
            "fe80::1%eth0",
            "010.0.0.1",
        ] {
            let (_, e) = run(|mut f| ips(&mut f, &strings(&["192.0.2.9", bad])));
            only(&e, "ips.1", "must be an IPv4 or IPv6 address");
        }
        let addrs = |n: usize| -> Vec<String> {
            (0..n)
                .map(|i| format!("10.0.{}.{}", i / 256, i % 256))
                .collect()
        };
        assert_eq!(run(|mut f| ips(&mut f, &addrs(MAX_IPS))).0.len(), MAX_IPS);
        let (_, e) = run(|mut f| ips(&mut f, &addrs(MAX_IPS + 1)));
        only(&e, "ips", "at most 256 addresses");
    }

    #[test]
    fn owned_since_is_a_date_or_none() {
        assert_eq!(
            run(|mut f| owned_since(&mut f, None)),
            (None, FieldErrors::new())
        );
        assert_eq!(
            run(|mut f| owned_since(&mut f, Some("2024-02-29"))).0,
            Some(time::macros::date!(2024 - 02 - 29))
        );
        let (_, e) = run(|mut f| owned_since(&mut f, Some("2024-13-01")));
        only(&e, "owned_since", "must be a date written YYYY-MM-DD");
    }

    #[test]
    fn price_parts_are_required_and_original_is_all_or_none() {
        let mut e = FieldErrors::new();
        let p = price_input(&mut e, Some(1250), Some("EUR"), Some("monthly"), None, None);
        assert_eq!(
            p.map(|p| (p.price_cents, p.auto_renew)),
            Some((1250, false))
        );
        assert!(e.is_empty());
        assert_eq!(price_input(&mut e, None, None, None, None, None), None);
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(keys, ["currency", "price_cents", "term"]);

        let mut e = FieldErrors::new();
        assert_eq!(original_input(&mut e, None, None, None), None);
        assert!(e.is_empty());
        assert_eq!(original_input(&mut e, Some(100), None, None), None);
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(keys, ["original_currency", "original_term"]);
    }

    #[test]
    fn status_filters() {
        assert_eq!(Status::All.active(), None);
        assert_eq!(Status::Active.active(), Some(true));
        assert_eq!(Status::Inactive.active(), Some(false));
    }

    #[test]
    fn ids_that_are_not_numbers_are_not_found() {
        assert_eq!(id("42").ok(), Some(42));
        for bad in ["", "abc", "1.5", "99999999999999999999"] {
            assert!(matches!(id(bad), Err(AppError::NotFound)), "{bad}");
        }
    }

    #[test]
    fn list_params_defaults_and_errors() {
        let q = |pairs: &[(&str, &str)]| -> HashMap<String, String> {
            pairs
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect()
        };
        assert_eq!(
            list_params(&q(&[])).ok(),
            Some((Status::All, DEFAULT_LIMIT, 0))
        );
        assert_eq!(
            list_params(&q(&[
                ("status", "inactive"),
                ("limit", "1000"),
                ("offset", "5")
            ]))
            .ok(),
            Some((Status::Inactive, MAX_LIMIT, 5))
        );
        match list_params(&q(&[("status", "x"), ("limit", "0"), ("offset", "-1")])) {
            Err(AppError::Validation(e)) => {
                let keys: Vec<&str> = e.keys().map(String::as_str).collect();
                assert_eq!(keys, ["limit", "offset", "status"]);
            }
            other => panic!("expected a validation error, got {other:?}"),
        }
    }

    fn monthly(cents: i64, currency: &str, term: Term) -> Price {
        Price {
            price_cents: cents,
            currency: currency.to_owned(),
            term,
            next_due_date: None,
            due_day: None,
            auto_renew: false,
        }
    }

    #[test]
    fn stats_of_no_prices_are_zero() -> Result<(), AppError> {
        let m = stats_json(0, 0, &[], &Rates::default())?;
        assert_eq!(
            Value::Object(m),
            json!({"total": 0, "active": 0, "monthly_cents": 0, "yearly_cents": 0,
                   "currency": DISPLAY_CURRENCY, "not_converted": 0})
        );
        Ok(())
    }

    #[test]
    fn stats_sum_converted_prices_and_count_missing_rates() -> Result<(), AppError> {
        let rates = Rates::from([("EUR".to_owned(), 9_200_000_000)]);
        let prices = [
            // 9.20 EUR a month = 10.00 USD.
            monthly(920, "EUR", Term::Monthly),
            monthly(3000, "USD", Term::Quarterly),
            monthly(1200, "USD", Term::Annual),
            // No CHF rate.
            monthly(1000, "CHF", Term::Monthly),
            // Never money and never "not converted", even if a caller passes one.
            monthly(4000, "USD", Term::OneTime),
        ];
        let m = stats_json(7, 5, &prices, &rates)?;
        assert_eq!(
            Value::Object(m),
            json!({"total": 7, "active": 5, "monthly_cents": 2100, "yearly_cents": 25_200,
                   "currency": DISPLAY_CURRENCY, "not_converted": 1})
        );
        Ok(())
    }

    #[test]
    fn stats_sums_past_i64_are_an_internal_error() {
        let big = monthly(i64::MAX / 12, "USD", Term::Monthly);
        let r = stats_json(2, 2, &[big.clone(), big], &Rates::default());
        assert!(matches!(r, Err(AppError::Internal(_))), "{r:?}");
    }

    #[test]
    fn price_json_without_rates_has_null_amounts() {
        let mut e = FieldErrors::new();
        let p = price_input(
            &mut e,
            Some(500),
            Some("EUR"),
            Some("annual"),
            Some("2027-01-31"),
            Some(true),
        )
        .expect("valid price");
        let m = price_json(&p, None, &Rates::default());
        assert_eq!(m["price_cents"], 500);
        assert_eq!(m["term"], "annual");
        assert_eq!(m["next_due_date"], "2027-01-31");
        assert_eq!(m["auto_renew"], true);
        assert_eq!(m["display_currency"], DISPLAY_CURRENCY);
        for key in [
            "original_price_cents",
            "monthly_cents",
            "yearly_cents",
            "discount",
        ] {
            assert!(m[key].is_null(), "{key}");
        }
    }
}
