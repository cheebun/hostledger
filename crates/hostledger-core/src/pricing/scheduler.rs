//! Background jobs started by `serve` after migrations: the exchange-rate fetch (at startup when
//! the stored rates are older than a day, then daily) and the due-date sweep (at startup, then
//! daily at 00:10 UTC). Neither blocks startup or `/healthz`; [`Scheduler::stop`] ends both.

use std::sync::Arc;
use std::time::Duration;

use time::OffsetDateTime;
use time::macros::time;
use tokio::task::JoinHandle;

use super::due::{self, DueTable};
use super::rates::{self, Fetcher};
use crate::db::Db;
use crate::http::AppState;

const DAY: Duration = Duration::from_secs(24 * 3600);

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

/// How long to wait before the first fetch: none when never fetched or older than a day.
pub fn first_fetch_in(fetched_at: Option<i64>, now: i64) -> Duration {
    let day = DAY.as_secs() as i64;
    let left = fetched_at.map_or(0, |t| t.saturating_add(day).saturating_sub(now));
    Duration::from_secs(left.clamp(0, day) as u64)
}

async fn rates_loop(db: Db, fetcher: Arc<Fetcher>) {
    let mut wait = match rates::meta(&db).await {
        Ok(m) => first_fetch_in(m.fetched_at, crate::auth::now()),
        Err(e) => {
            tracing::error!(error = %e, "exchange rates: reading the last fetch time");
            Duration::ZERO
        }
    };
    loop {
        tokio::time::sleep(wait).await;
        if let Err(e) = fetcher.fetch(&db).await {
            tracing::error!(error = %e, "exchange rates: database error");
        }
        wait = DAY;
    }
}

/// Time from `now` to the next 00:10 UTC (today's if still ahead, else tomorrow's).
pub fn until_next_sweep(now: OffsetDateTime) -> Duration {
    let now = now.to_offset(time::UtcOffset::UTC);
    let today = now.date().with_time(time!(0:10)).assume_utc();
    let next = if now < today {
        today
    } else {
        today + time::Duration::DAY
    };
    Duration::try_from(next - now).unwrap_or(DAY)
}

async fn due_loop(db: Db, tables: &'static [DueTable]) {
    loop {
        let today = OffsetDateTime::now_utc().date();
        if let Err(e) = due::sweep(&db, tables, today).await {
            tracing::error!(error = %e, "due-date sweep failed");
        }
        tokio::time::sleep(until_next_sweep(OffsetDateTime::now_utc())).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn fetches_at_once_when_never_fetched_or_stale() {
        let now = 1_800_000_000;
        assert_eq!(first_fetch_in(None, now), Duration::ZERO);
        assert_eq!(first_fetch_in(Some(now - 86_400), now), Duration::ZERO);
        assert_eq!(first_fetch_in(Some(now - 90_000), now), Duration::ZERO);
        assert_eq!(
            first_fetch_in(Some(now - 3600), now),
            Duration::from_secs(82_800)
        );
        // A fetch time in the future (clock skew between replicas) waits at most a day.
        assert_eq!(first_fetch_in(Some(now + 999_999), now), DAY);
    }

    #[test]
    fn sweeps_next_at_ten_past_midnight_utc() {
        let cases = [
            (datetime!(2027-03-01 00:00 UTC), 600),
            (datetime!(2027-03-01 00:09:59 UTC), 1),
            (datetime!(2027-03-01 00:10 UTC), 86_400),
            (datetime!(2027-03-01 12:00 UTC), 43_800),
            (datetime!(2027-12-31 23:59 UTC), 660),
            // Another offset is the same instant.
            (datetime!(2027-03-01 08:00 +8), 600),
            // 00:30 UTC on Mar 2: the next run is Mar 3, 00:10 UTC.
            (datetime!(2027-03-01 23:30 -1), 85_200),
        ];
        for (now, secs) in cases {
            assert_eq!(until_next_sweep(now), Duration::from_secs(secs), "{now}");
        }
    }
}
