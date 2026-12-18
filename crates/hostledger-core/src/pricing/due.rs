//! What happens when a due date passes: with auto-renew on, the date moves forward by whole terms
//! to the first date ≥ today; with it off, the item becomes inactive. `one_time` items and empty
//! dates are never touched. Each later module (servers, services) registers its table in
//! [`TABLES`]; the sweep visits the registered tables only.

use sqlx::{AssertSqlSafe, Row};
use time::Date;

use super::Term;
use super::dates::{add_months_on_day, format_date, parse_date};
use crate::db::Db;

/// A service table with `id, active, auto_renew, term, next_due_date, due_day`. The name is spliced into
/// SQL, so it must be a compile-time constant, never request data.
#[derive(Debug, Clone, Copy)]
pub struct DueTable {
    pub table: &'static str,
}

pub static TABLES: &[DueTable] = &[
    DueTable { table: "servers" },
    DueTable { table: "domains" },
    DueTable {
        table: "misc_services",
    },
];

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SweepCounts {
    pub rolled: u64,
    pub deactivated: u64,
}

/// The first `stored + n × term` (n ≥ 1) on or after `today`, on the billing day `due_day`
/// clamped to the month's last day, so a clamped date (Feb 28 for the 31st) never shifts later
/// ones. Without a billing day the stored day is kept. `None` for `one_time` or past the year
/// range.
pub fn next_due(stored: Date, due_day: Option<u8>, term: Term, today: Date) -> Option<Date> {
    let day = due_day.unwrap_or(stored.day());
    let months = term.months()?;
    // Whole months from `stored` to `today`: no smaller n can reach today's month.
    let behind = (today.year() - stored.year()) * 12 + i32::from(u8::from(today.month()))
        - i32::from(u8::from(stored.month()));
    let mut n = (u32::try_from(behind.max(0)).ok()? / months).max(1);
    loop {
        let date = add_months_on_day(stored, n.checked_mul(months)?, day)?;
        if date >= today {
            return Some(date);
        }
        n += 1;
    }
}

/// Rolls and deactivates past-due items in every table of `tables`, one transaction per table.
/// `today` is decided by the caller (UTC). Idempotent: a second run on the same day changes
/// nothing.
pub async fn sweep(db: &Db, tables: &[DueTable], today: Date) -> Result<SweepCounts, sqlx::Error> {
    let mut total = SweepCounts::default();
    for t in tables {
        let counts = sweep_table(db, t.table, today).await?;
        tracing::info!(
            table = t.table,
            rolled = counts.rolled,
            deactivated = counts.deactivated,
            %today,
            "due-date sweep"
        );
        total.rolled += counts.rolled;
        total.deactivated += counts.deactivated;
    }
    Ok(total)
}

async fn sweep_table(db: &Db, table: &str, today: Date) -> Result<SweepCounts, sqlx::Error> {
    let today_s = format_date(today);
    let mut tx = db.pool.begin().await?;

    // Booleans are bound, so the same SQL works on SQLite INTEGER and PostgreSQL BOOLEAN.
    let due = sqlx::query(AssertSqlSafe(format!(
        "SELECT id, term, next_due_date, due_day FROM {table} \
         WHERE active = $1 AND auto_renew = $2 AND term <> 'one_time' \
         AND next_due_date IS NOT NULL AND next_due_date < $3"
    )))
    .bind(true)
    .bind(true)
    .bind(&today_s)
    .fetch_all(&mut *tx)
    .await?;

    let mut rolled = 0;
    for row in due {
        let id: i64 = row.try_get("id")?;
        let term: String = row.try_get("term")?;
        let stored: String = row.try_get("next_due_date")?;
        // Out of range counts as unset: the stored day is the next best anchor.
        let due_day = row
            .try_get::<Option<i64>, _>("due_day")?
            .and_then(|d| u8::try_from(d).ok())
            .filter(|d| (1..=31).contains(d));
        let next = Term::parse(&term)
            .zip(parse_date(&stored))
            .and_then(|(term, stored)| next_due(stored, due_day, term, today));
        let Some(next) = next else {
            tracing::warn!(
                table,
                id,
                "due-date sweep: unreadable term or date, row skipped"
            );
            continue;
        };
        // Guarded by the old date, so an edit made meanwhile wins; `due_day` never changes here.
        rolled += sqlx::query(AssertSqlSafe(format!(
            "UPDATE {table} SET next_due_date = $1 WHERE id = $2 AND next_due_date = $3"
        )))
        .bind(format_date(next))
        .bind(id)
        .bind(&stored)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    }

    let deactivated = sqlx::query(AssertSqlSafe(format!(
        "UPDATE {table} SET active = $1 \
         WHERE active = $2 AND auto_renew = $3 AND term <> 'one_time' \
         AND next_due_date IS NOT NULL AND next_due_date < $4"
    )))
    .bind(false)
    .bind(true)
    .bind(false)
    .bind(&today_s)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    tx.commit().await?;
    Ok(SweepCounts {
        rolled,
        deactivated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::date;

    #[test]
    fn rolls_to_the_first_date_on_or_after_today() {
        use Term::*;
        let cases = [
            // Three months behind, monthly.
            (
                date!(2027 - 01 - 15),
                Monthly,
                date!(2027 - 04 - 02),
                date!(2027 - 04 - 15),
            ),
            // Due yesterday → one term later.
            (
                date!(2027 - 04 - 01),
                Monthly,
                date!(2027 - 04 - 02),
                date!(2027 - 05 - 01),
            ),
            // Lands exactly on today.
            (
                date!(2027 - 01 - 02),
                Quarterly,
                date!(2027 - 04 - 02),
                date!(2027 - 04 - 02),
            ),
            // Jan 31 monthly: Apr 30, not the Apr 28 a chained Feb 28 would give.
            (
                date!(2027 - 01 - 31),
                Monthly,
                date!(2027 - 04 - 02),
                date!(2027 - 04 - 30),
            ),
            (
                date!(2027 - 01 - 31),
                Monthly,
                date!(2027 - 05 - 02),
                date!(2027 - 05 - 31),
            ),
            (
                date!(2027 - 08 - 31),
                Quarterly,
                date!(2027 - 09 - 01),
                date!(2027 - 11 - 30),
            ),
            (
                date!(2027 - 08 - 31),
                Quarterly,
                date!(2027 - 12 - 01),
                date!(2028 - 02 - 29),
            ),
            (
                date!(2024 - 06 - 10),
                Annual,
                date!(2027 - 04 - 02),
                date!(2027 - 06 - 10),
            ),
            (
                date!(2024 - 02 - 29),
                Annual,
                date!(2027 - 04 - 02),
                date!(2028 - 02 - 29),
            ),
            (
                date!(2026 - 12 - 15),
                Monthly,
                date!(2026 - 12 - 16),
                date!(2027 - 01 - 15),
            ),
            (
                date!(2020 - 05 - 20),
                Triennial,
                date!(2027 - 04 - 02),
                date!(2029 - 05 - 20),
            ),
            // The day within today's month is already past.
            (
                date!(2027 - 03 - 20),
                Semiannual,
                date!(2027 - 09 - 21),
                date!(2028 - 03 - 20),
            ),
        ];
        for (stored, term, today, want) in cases {
            assert_eq!(
                next_due(stored, Some(stored.day()), term, today),
                Some(want),
                "{stored} {term} {today}"
            );
        }
        let any = date!(2027 - 01 - 01);
        assert_eq!(next_due(any, Some(1), OneTime, any), None);
    }

    /// Rolls `stored` once a day after each due date, as daily sweeps would, storing each result.
    fn separate_rolls(stored: Date, due_day: Option<u8>, term: Term, rolls: usize) -> Vec<Date> {
        let mut dates = Vec::new();
        let mut current = stored;
        for _ in 0..rolls {
            let today = current.next_day().unwrap();
            current = next_due(current, due_day, term, today).unwrap();
            dates.push(current);
        }
        dates
    }

    #[test]
    fn keeps_the_billing_day_across_separate_rolls() {
        assert_eq!(
            separate_rolls(date!(2027 - 01 - 31), Some(31), Term::Monthly, 4),
            [
                date!(2027 - 02 - 28),
                date!(2027 - 03 - 31),
                date!(2027 - 04 - 30),
                date!(2027 - 05 - 31)
            ]
        );
        assert_eq!(
            separate_rolls(date!(2028 - 01 - 31), Some(31), Term::Monthly, 2),
            [date!(2028 - 02 - 29), date!(2028 - 03 - 31)]
        );
        assert_eq!(
            separate_rolls(date!(2028 - 02 - 29), Some(29), Term::Annual, 4),
            [
                date!(2029 - 02 - 28),
                date!(2030 - 02 - 28),
                date!(2031 - 02 - 28),
                date!(2032 - 02 - 29)
            ]
        );
        assert_eq!(
            separate_rolls(date!(2027 - 08 - 31), Some(31), Term::Quarterly, 2),
            [date!(2027 - 11 - 30), date!(2028 - 02 - 29)]
        );
    }

    #[test]
    fn the_billing_day_wins_over_the_stored_day() {
        // A stored Feb 28 with billing day 30 rolls to Mar 30, several terms at once too.
        let feb28 = date!(2027 - 02 - 28);
        assert_eq!(
            next_due(feb28, Some(30), Term::Monthly, date!(2027 - 03 - 01)),
            Some(date!(2027 - 03 - 30))
        );
        assert_eq!(
            next_due(feb28, Some(30), Term::Monthly, date!(2027 - 05 - 02)),
            Some(date!(2027 - 05 - 30))
        );
    }

    #[test]
    fn without_a_billing_day_the_stored_day_is_kept() {
        assert_eq!(
            separate_rolls(date!(2027 - 01 - 31), None, Term::Monthly, 3),
            [
                date!(2027 - 02 - 28),
                date!(2027 - 03 - 28),
                date!(2027 - 04 - 28)
            ]
        );
    }
}
