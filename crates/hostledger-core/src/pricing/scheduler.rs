//! Background jobs started by `serve` after migrations: the exchange-rate fetch (at startup when
//! the stored rates are older than a day, then daily; a failure is retried after an hour) and the
//! due-date sweep (at startup, then daily at 00:10 UTC). Both wake every [`TICK`] and decide from
//! the wall clock, because the monotonic clock behind tokio timers stops while the host sleeps or
//! is suspended. Neither blocks startup or `/healthz`; [`Scheduler::stop`] ends both.

use std::sync::Arc;
use std::time::Duration;

use time::macros::time;
use time::{Date, OffsetDateTime};
use tokio::task::JoinHandle;
use tokio::time::{Interval, MissedTickBehavior};

use super::due::{self, DueTable};
use super::rates::{self, Fetcher};
use crate::db::Db;
use crate::http::AppState;

/// How often the jobs check the wall clock; a host that slept catches up within this long.
const TICK: Duration = Duration::from_secs(5 * 60);
const DAY_SECS: i64 = 24 * 3600;
/// How long a failed fetch waits before the next try.
const RETRY_SECS: i64 = 3600;

pub struct Scheduler {
    tasks: Vec<JoinHandle<()>>,
}

/// Starts the jobs on the current runtime.
pub fn spawn(state: &AppState) -> Scheduler {
    let mut tasks = vec![tokio::spawn(due_loop(state.db.clone(), state.due_tables))];
    if state.rates.enabled() {
        tasks.push(tokio::spawn(rates_loop(
            state.db.clone(),
            state.rates.clone(),
        )));
    }
    Scheduler { tasks }
}

impl Scheduler {
    /// Cancels the jobs and waits for them to end. A job cut off mid-write rolls its transaction
    /// back; the next start repeats it.
    pub async fn stop(self) {
        for t in &self.tasks {
            t.abort();
        }
        for t in self.tasks {
            let _ = t.await;
        }
    }
}

/// The first tick fires at once.
fn ticker() -> Interval {
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    tick
}

/// Whether a fetch is due at `now` (unix seconds): the rates are stale (never fetched, or the last
/// success is at least a day old) and no attempt failed within the last hour.
pub fn rates_due(fetched_at: Option<i64>, last_error_at: Option<i64>, now: i64) -> bool {
    let stale = fetched_at.is_none_or(|t| now.saturating_sub(t) >= DAY_SECS);
    let backing_off = last_error_at
        .is_some_and(|e| fetched_at.is_none_or(|t| e >= t) && now.saturating_sub(e) < RETRY_SECS);
    stale && !backing_off
}

async fn rates_loop(db: Db, fetcher: Arc<Fetcher>) {
    let mut tick = ticker();
    // At startup only the last success counts, so a restart retries after a failure.
    let mut started = false;
    loop {
        tick.tick().await;
        let meta = match rates::meta(&db).await {
            Ok(m) => m,
            Err(e) => {
                tracing::error!(error = %e, "exchange rates: reading the last fetch time");
                continue;
            }
        };
        let last_error_at = if started { meta.last_error_at } else { None };
        started = true;
        if !rates_due(meta.fetched_at, last_error_at, crate::auth::now()) {
            continue;
        }
        if let Err(e) = fetcher.fetch(&db).await {
            tracing::error!(error = %e, "exchange rates: database error");
        }
    }
}

/// Whether the sweep is due at `now`: never run in this process, or the UTC date has changed
/// since `last` and it is 00:10 UTC or later.
pub fn sweep_due(last: Option<Date>, now: OffsetDateTime) -> bool {
    let now = now.to_offset(time::UtcOffset::UTC);
    last.is_none_or(|d| now.date() > d && now.time() >= time!(0:10))
}

async fn due_loop(db: Db, tables: &'static [DueTable]) {
    let mut tick = ticker();
    let mut last = None;
    loop {
        tick.tick().await;
        let now = OffsetDateTime::now_utc();
        if !sweep_due(last, now) {
            continue;
        }
        // A failed sweep waits for the next date too, like a successful one.
        last = Some(now.date());
        daily(&db, tables, now.date()).await;
    }
}

/// The daily job: the due-date sweep, then the prune of whois rows no service holds any more
/// (SPEC-extras lead default 7). Each logs its own failure; one failing does not skip the other.
pub async fn daily(db: &Db, tables: &[DueTable], today: Date) {
    if let Err(e) = due::sweep(db, tables, today).await {
        tracing::error!(error = %e, "due-date sweep failed");
    }
    match crate::extras::repo::prune(db).await {
        Ok(0) => {}
        Ok(n) => tracing::info!(rows = n, "whois prune: removed rows of detached addresses"),
        Err(e) => tracing::error!(error = %e, "whois prune failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::{date, datetime};

    const D: i64 = 86_400;

    #[test]
    fn rates_are_due_by_wall_clock() {
        let now = 1_800_000_000;
        assert!(rates_due(None, None, now));
        assert!(rates_due(Some(now - D), None, now), "exactly 24 h");
        assert!(!rates_due(Some(now - D + 1), None, now));
        assert!(
            rates_due(Some(now - 3 * D), None, now),
            "3-day gap (host slept)"
        );
        assert!(!rates_due(Some(now - 3600), None, now));
        // A failed attempt defers the retry an hour, not a day.
        assert!(!rates_due(Some(now - 3 * D), Some(now - 600), now));
        assert!(rates_due(Some(now - 3 * D), Some(now - D), now));
        // A time ahead of this clock (skew between replicas) is not due until a day after it.
        assert!(!rates_due(Some(now + 60), None, now));
    }

    #[test]
    fn failed_fetch_is_retried_after_an_hour() {
        let now = 1_800_000_000;
        let stale = Some(now - 2 * D);
        assert!(!rates_due(stale, Some(now - 59 * 60), now), "59 min ago");
        assert!(rates_due(stale, Some(now - 60 * 60), now), "60 min ago");
        // An error older than the last success no longer matters: the 24 h rule applies.
        assert!(!rates_due(Some(now - 600), Some(now - 2 * D), now));
        assert!(rates_due(Some(now - D), Some(now - D - 60), now));
        // Never fetched and a recent failure: wait out the hour.
        assert!(!rates_due(None, Some(now - 600), now));
        assert!(rates_due(None, Some(now - 3600), now));
    }

    #[test]
    fn sweeps_once_per_utc_date_from_ten_past_midnight() {
        let any = datetime!(2027-03-01 00:00 UTC);
        assert!(sweep_due(None, any), "startup");
        let d = Some(date!(2027 - 03 - 01));
        assert!(!sweep_due(d, datetime!(2027-03-01 23:59 UTC)), "same date");
        assert!(
            !sweep_due(d, datetime!(2027-03-02 00:09:59 UTC)),
            "just before 00:10"
        );
        assert!(
            sweep_due(d, datetime!(2027-03-02 00:10 UTC)),
            "date rollover"
        );
        assert!(sweep_due(d, datetime!(2027-03-04 09:00 UTC)), "3-day gap");
        assert!(!sweep_due(
            Some(date!(2027 - 12 - 31)),
            datetime!(2028-01-01 00:05 UTC)
        ));
        assert!(sweep_due(
            Some(date!(2027 - 12 - 31)),
            datetime!(2028-01-01 00:10 UTC)
        ));
        // Another offset is the same instant: 08:00 +8 is 00:00 UTC, before 00:10.
        assert!(!sweep_due(d, datetime!(2027-03-02 08:00 +8)));
        assert!(sweep_due(d, datetime!(2027-03-02 08:10 +8)));
    }
}
