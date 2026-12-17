//! Money shared by servers, domains and misc services (SPEC-pricing): the price fields, their
//! validation and SQL fragment, annualizing, conversion, discount and the due-date sweep.
//! All integer: amounts are `i64` cents, rates fixed point, one rounding per result.

pub mod convert;
pub mod dates;
pub mod discount;
pub mod due;
pub mod handlers;
pub mod money;
pub mod rates;
pub mod scheduler;
pub mod term;

use std::collections::BTreeMap;

use sqlx::Any;
use sqlx::any::AnyArguments;
use sqlx::query::Query;
use time::Date;

pub use convert::{Rates, convert};
pub use dates::add_months_clamped;
pub use discount::{Discount, Savings, discount, initial_change};
pub use money::{annualize, annualize_in};
pub use term::Term;

/// 10 000 000 000.00: far above any real price, low enough that no conversion overflows.
pub const MAX_PRICE_CENTS: i64 = 1_000_000_000_000;

/// Field key → message, as `AppError::Validation` takes it (`422 fields`).
pub type FieldErrors = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Price {
    pub price_cents: i64,
    pub currency: String,
    pub term: Term,
    pub next_due_date: Option<Date>,
    /// Billing day (1–31): the day of `next_due_date` when it was last set. The sweep rolls to
    /// this day, clamped to each month's end, so Jan 31 → Feb 28 → Mar 31.
    pub due_day: Option<u8>,
    pub auto_renew: bool,
}

/// The price before the discount; all three parts or none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OriginalPrice {
    pub price_cents: i64,
    pub currency: String,
    pub term: Term,
}

/// First purchase price (servers only); both parts or none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InitialPrice {
    pub price_cents: i64,
    pub currency: String,
}

const PART_MISSING: &str = "required with the other parts of this price";

fn amount(v: i64) -> Result<i64, &'static str> {
    match v {
        ..0 => Err("must not be negative"),
        0..=MAX_PRICE_CENTS => Ok(v),
        _ => Err("is too large"),
    }
}

fn currency(v: &str) -> Result<String, &'static str> {
    if v.len() == 3 && v.bytes().all(|b| b.is_ascii_uppercase()) {
        Ok(v.to_owned())
    } else {
        Err("must be a 3-letter upper-case currency code")
    }
}

fn term(v: &str) -> Result<Term, &'static str> {
    Term::parse(v).ok_or("unknown term")
}

/// The value, or `None` with its message recorded under `key`.
fn field<T>(errs: &mut FieldErrors, key: &str, r: Result<T, &'static str>) -> Option<T> {
    r.map_err(|msg| errs.insert(key.to_owned(), msg.to_owned()))
        .ok()
}

/// One part of an all-or-none group: a missing part is an error under its own key.
fn part<T>(errs: &mut FieldErrors, key: &str, r: Option<Result<T, &'static str>>) -> Option<T> {
    field(errs, key, r.unwrap_or(Err(PART_MISSING)))
}

impl Price {
    /// Every invalid field is reported, under `price_cents`, `currency`, `term` and `next_due_date`.
    /// Call it on every create and edit: `due_day` is reset to the day of the date given here.
    pub fn new(
        price_cents: i64,
        currency_code: &str,
        term_name: &str,
        next_due_date: Option<&str>,
        auto_renew: bool,
    ) -> Result<Price, FieldErrors> {
        let mut errs = FieldErrors::new();
        let price_cents = field(&mut errs, "price_cents", amount(price_cents));
        let currency = field(&mut errs, "currency", currency(currency_code));
        let term = field(&mut errs, "term", term(term_name));
        let next_due_date = match next_due_date {
            None => Some(None),
            Some(s) => {
                let d = dates::parse_date(s).ok_or("must be a date written YYYY-MM-DD");
                field(&mut errs, "next_due_date", d).map(Some)
            }
        };
        match (price_cents, currency, term, next_due_date) {
            (Some(price_cents), Some(currency), Some(term), Some(next_due_date)) => Ok(Price {
                price_cents,
                currency,
                term,
                next_due_date,
                due_day: next_due_date.map(|d| d.day()),
                auto_renew,
            }),
            _ => Err(errs),
        }
    }
}

impl OriginalPrice {
    /// All three `None` → `Ok(None)`. Errors under `original_price_cents`, `original_currency` and
    /// `original_term`; a part left out while another is set is an error under its own key.
    pub fn from_parts(
        price_cents: Option<i64>,
        currency_code: Option<&str>,
        term_name: Option<&str>,
    ) -> Result<Option<OriginalPrice>, FieldErrors> {
        if price_cents.is_none() && currency_code.is_none() && term_name.is_none() {
            return Ok(None);
        }
        let mut errs = FieldErrors::new();
        let price_cents = part(&mut errs, "original_price_cents", price_cents.map(amount));
        let currency = part(&mut errs, "original_currency", currency_code.map(currency));
        let term = part(&mut errs, "original_term", term_name.map(term));
        match (price_cents, currency, term) {
            (Some(price_cents), Some(currency), Some(term)) => Ok(Some(OriginalPrice {
                price_cents,
                currency,
                term,
            })),
            _ => Err(errs),
        }
    }
}

impl InitialPrice {
    /// Both `None` → `Ok(None)`. Errors under `initial_price_cents` and `initial_currency`.
    pub fn from_parts(
        price_cents: Option<i64>,
        currency_code: Option<&str>,
    ) -> Result<Option<InitialPrice>, FieldErrors> {
        if price_cents.is_none() && currency_code.is_none() {
            return Ok(None);
        }
        let mut errs = FieldErrors::new();
        let price_cents = part(&mut errs, "initial_price_cents", price_cents.map(amount));
        let currency = part(&mut errs, "initial_currency", currency_code.map(currency));
        match (price_cents, currency) {
            (Some(price_cents), Some(currency)) => Ok(Some(InitialPrice {
                price_cents,
                currency,
            })),
            _ => Err(errs),
        }
    }
}

// --- SQL fragment: every service repository stores prices through these ----------------------

/// Price columns of every service table, in the bind order of [`bind_price`].
pub const PRICE_COLUMNS: [&str; 9] = [
    "price_cents",
    "currency",
    "term",
    "next_due_date",
    "due_day",
    "auto_renew",
    "original_price_cents",
    "original_currency",
    "original_term",
];

/// Servers only, in the bind order of [`bind_initial`].
pub const INITIAL_PRICE_COLUMNS: [&str; 2] = ["initial_price_cents", "initial_currency"];

pub type AnyQuery<'q> = Query<'q, Any, AnyArguments>;

/// `$first, $first+1, …`, one per column, for `INSERT … VALUES`.
pub fn placeholders(columns: &[&str], first: usize) -> String {
    (first..first + columns.len())
        .map(|n| format!("${n}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// `col = $first, …` for `UPDATE … SET`.
pub fn assignments(columns: &[&str], first: usize) -> String {
    columns
        .iter()
        .zip(first..)
        .map(|(c, n)| format!("{c} = ${n}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Binds [`PRICE_COLUMNS`] in order. `auto_renew` is bound as a bool, which SQLite stores as
/// INTEGER 0/1 and PostgreSQL as BOOLEAN; dates as `TEXT 'YYYY-MM-DD'`; `due_day` as an integer.
pub fn bind_price<'q>(
    q: AnyQuery<'q>,
    price: &Price,
    original: Option<&OriginalPrice>,
) -> AnyQuery<'q> {
    q.bind(price.price_cents)
        .bind(price.currency.clone())
        .bind(price.term.as_str())
        .bind(price.next_due_date.map(dates::format_date))
        .bind(price.due_day.map(i64::from))
        .bind(price.auto_renew)
        .bind(original.map(|o| o.price_cents))
        .bind(original.map(|o| o.currency.clone()))
        .bind(original.map(|o| o.term.as_str()))
}

/// Binds [`INITIAL_PRICE_COLUMNS`] in order.
pub fn bind_initial<'q>(q: AnyQuery<'q>, initial: Option<&InitialPrice>) -> AnyQuery<'q> {
    q.bind(initial.map(|i| i.price_cents))
        .bind(initial.map(|i| i.currency.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::date;

    fn errs(pairs: &[(&str, &str)]) -> FieldErrors {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn accepts_a_valid_price() {
        assert_eq!(
            Price::new(1999, "EUR", "quarterly", Some("2027-01-31"), true),
            Ok(Price {
                price_cents: 1999,
                currency: "EUR".to_owned(),
                term: Term::Quarterly,
                next_due_date: Some(date!(2027 - 01 - 31)),
                due_day: Some(31),
                auto_renew: true,
            })
        );
        let undated = Price::new(100, "USD", "monthly", None, true);
        assert_eq!(undated.map(|p| p.due_day), Ok(None));
        let dated = Price::new(100, "USD", "monthly", Some("2027-02-07"), true);
        assert_eq!(dated.map(|p| p.due_day), Ok(Some(7)));
        let edge = Price::new(MAX_PRICE_CENTS, "JPY", "one_time", None, false);
        assert_eq!(edge.map(|p| p.price_cents), Ok(MAX_PRICE_CENTS));
        assert!(Price::new(0, "USD", "monthly", None, false).is_ok());
    }

    #[test]
    fn rejects_a_negative_price() {
        assert_eq!(
            Price::new(-1, "USD", "monthly", None, false),
            Err(errs(&[("price_cents", "must not be negative")]))
        );
    }

    #[test]
    fn rejects_a_price_above_the_overflow_guard() {
        assert_eq!(
            Price::new(MAX_PRICE_CENTS + 1, "USD", "monthly", None, false),
            Err(errs(&[("price_cents", "is too large")]))
        );
    }

    #[test]
    fn rejects_a_currency_that_is_not_three_upper_case_letters() {
        for bad in ["", "usd", "Usd", "US", "USDT", "U5D", "ÜSD", " USD"] {
            assert_eq!(
                Price::new(100, bad, "monthly", None, false),
                Err(errs(&[(
                    "currency",
                    "must be a 3-letter upper-case currency code"
                )])),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn rejects_an_unknown_term() {
        assert_eq!(
            Price::new(100, "USD", "yearly", None, false),
            Err(errs(&[("term", "unknown term")]))
        );
    }

    #[test]
    fn rejects_a_malformed_date() {
        for bad in ["2027-02-29", "2027-1-01", "tomorrow", ""] {
            assert_eq!(
                Price::new(100, "USD", "monthly", Some(bad), false),
                Err(errs(&[(
                    "next_due_date",
                    "must be a date written YYYY-MM-DD"
                )])),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn reports_every_invalid_field_at_once() {
        let e = Price::new(-5, "eur", "weekly", Some("x"), true).unwrap_err();
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(keys, ["currency", "next_due_date", "price_cents", "term"]);
    }

    #[test]
    fn original_price_is_all_or_none() {
        assert_eq!(OriginalPrice::from_parts(None, None, None), Ok(None));
        assert_eq!(
            OriginalPrice::from_parts(Some(4800), Some("USD"), Some("annual")),
            Ok(Some(OriginalPrice {
                price_cents: 4800,
                currency: "USD".to_owned(),
                term: Term::Annual,
            }))
        );
        assert_eq!(
            OriginalPrice::from_parts(Some(4800), None, None),
            Err(errs(&[
                ("original_currency", PART_MISSING),
                ("original_term", PART_MISSING)
            ]))
        );
        assert_eq!(
            OriginalPrice::from_parts(None, Some("USD"), Some("annual")),
            Err(errs(&[("original_price_cents", PART_MISSING)]))
        );
    }

    #[test]
    fn rejects_invalid_original_parts() {
        assert_eq!(
            OriginalPrice::from_parts(Some(-1), Some("usd"), Some("weekly")),
            Err(errs(&[
                (
                    "original_currency",
                    "must be a 3-letter upper-case currency code"
                ),
                ("original_price_cents", "must not be negative"),
                ("original_term", "unknown term"),
            ]))
        );
    }

    #[test]
    fn initial_price_is_both_or_none() {
        assert_eq!(InitialPrice::from_parts(None, None), Ok(None));
        assert_eq!(
            InitialPrice::from_parts(Some(500), Some("CNY")),
            Ok(Some(InitialPrice {
                price_cents: 500,
                currency: "CNY".to_owned(),
            }))
        );
        assert_eq!(
            InitialPrice::from_parts(None, Some("CNY")),
            Err(errs(&[("initial_price_cents", PART_MISSING)]))
        );
        assert_eq!(
            InitialPrice::from_parts(Some(MAX_PRICE_CENTS + 1), Some("cny")),
            Err(errs(&[
                (
                    "initial_currency",
                    "must be a 3-letter upper-case currency code"
                ),
                ("initial_price_cents", "is too large"),
            ]))
        );
    }

    #[test]
    fn renders_placeholders_and_assignments() {
        assert_eq!(placeholders(&INITIAL_PRICE_COLUMNS, 3), "$3, $4");
        assert_eq!(
            assignments(&PRICE_COLUMNS[..2], 1),
            "price_cents = $1, currency = $2"
        );
        assert_eq!(placeholders(&[], 1), "");
    }
}
