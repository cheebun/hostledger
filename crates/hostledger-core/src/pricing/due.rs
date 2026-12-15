//! What happens when a due date passes: with auto-renew on, the date moves forward by whole terms
//! to the first date ≥ today; with it off, the item becomes inactive. `one_time` items and empty
//! dates are never touched. Each later module (servers, services) registers its table in
//! [`TABLES`]; the sweep visits the registered tables only.

use sqlx::{AssertSqlSafe, Row};
use time::Date;

use super::Term;
use super::dates::{add_months_clamped, format_date, parse_date};
use crate::db::Db;

/// A service table with `id, active, auto_renew, term, next_due_date`. The name is spliced into
/// SQL, so it must be a compile-time constant, never request data.
#[derive(Debug, Clone, Copy)]
pub struct DueTable {
    pub table: &'static str,
}

/// Empty until servers / services exist.
pub static TABLES: &[DueTable] = &[];

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SweepCounts {
    pub rolled: u64,
    pub deactivated: u64,
}

/// The first `stored + n × term` (n ≥ 1) on or after `today`, each step computed from `stored`
/// so a clamped month never shifts later ones. `None` for `one_time` or past the year range.
// shortcut: only within one roll; once a clamped date is stored (Jan 31 → Apr 30) the next roll
// starts from the 30th, so end-of-month items drift. Needs an anchor-day column to fix.
pub fn next_due(stored: Date, term: Term, today: Date) -> Option<Date> {
    let months = term.months()?;
    // Whole months from `stored` to `today`: no smaller n can reach today's month.
    let behind = (today.year() - stored.year()) * 12 + i32::from(u8::from(today.month()))
        - i32::from(u8::from(stored.month()));
    let mut n = (u32::try_from(behind.max(0)).ok()? / months).max(1);
    loop {
        let date = add_months_clamped(stored, n.checked_mul(months)?)?;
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
        "SELECT id, term, next_due_date FROM {table} \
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
        let next = Term::parse(&term)
            .zip(parse_date(&stored))
            .and_then(|(term, stored)| next_due(stored, term, today));
        let Some(next) = next else {
            tracing::warn!(
                table,
                id,
                "due-date sweep: unreadable term or date, row skipped"
            );
            continue;
        };
        // Guarded by the old date, so an edit made meanwhile wins.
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
                next_due(stored, term, today),
                Some(want),
                "{stored} {term} {today}"
            );
        }
        let any = date!(2027 - 01 - 01);
        assert_eq!(next_due(any, OneTime, any), None);
    }
}
