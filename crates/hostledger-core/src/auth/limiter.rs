//! In-memory login limiters (SPEC-auth "Throttling"). A restart clears them (accepted: single process).
//! Callers pass `now`, so tests move time without sleeping.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use super::users::normalize_email;

const ATTEMPTS: usize = 10;
const PERIOD: Duration = Duration::from_secs(60);
const KEY_CAP: usize = 10_000;
const KNOWN_IPS: usize = 64;

/// Sliding window: at most `limit` hits per `period` for each key, and at most `cap` keys.
pub struct Window<K> {
    limit: usize,
    period: Duration,
    cap: usize,
    hits: HashMap<K, VecDeque<Instant>>,
}

impl<K: Eq + Hash> Window<K> {
    pub fn new(limit: usize, period: Duration, cap: usize) -> Self {
        Self {
            limit,
            period,
            cap,
            hits: HashMap::new(),
        }
    }

    /// Records a hit, or returns how long until one would be allowed. A refusal is not a hit.
    pub fn hit(&mut self, key: K, now: Instant) -> Result<(), Duration> {
        let period = self.period;
        let live = |t: &Instant| now.saturating_duration_since(*t) < period;
        let wait = |t: Instant| (t + period).saturating_duration_since(now);
        // The key's own old hits go first, so a key is never locked for longer than `period`.
        if let Some(q) = self.hits.get_mut(&key) {
            while q.front().is_some_and(|t| !live(t)) {
                q.pop_front();
            }
            if q.len() >= self.limit {
                return Err(q.front().map_or(period, |t| wait(*t)));
            }
            q.push_back(now);
            return Ok(());
        }
        if self.hits.len() >= self.cap {
            // Full: drop idle keys; if none is idle, refuse the new key (fail closed) until one becomes so.
            let mut next_idle: Option<Instant> = None;
            self.hits.retain(|_, q| match q.back() {
                Some(t) if live(t) => {
                    next_idle = Some(next_idle.map_or(*t, |n| n.min(*t)));
                    true
                }
                _ => false,
            });
            if self.hits.len() >= self.cap {
                return Err(next_idle.map_or(period, wait));
            }
        }
        self.hits.insert(key, VecDeque::from([now]));
        Ok(())
    }
}

/// Why a login attempt was refused.
pub struct Refused {
    pub retry_after: Duration,
    /// Whether to write the `rate-limited` line: at most once per period per IP.
    pub log: bool,
}

pub struct LoginThrottle {
    by_ip: Window<IpAddr>,
    by_email: Window<String>,
    logged: Window<IpAddr>,
    /// Signed in successfully before, most recent last; exempt from the email limit so a stranger
    /// hammering the owner's email cannot lock the owner out.
    known: VecDeque<IpAddr>,
}

impl Default for LoginThrottle {
    fn default() -> Self {
        Self {
            by_ip: Window::new(ATTEMPTS, PERIOD, KEY_CAP),
            by_email: Window::new(ATTEMPTS, PERIOD, KEY_CAP),
            logged: Window::new(1, PERIOD, KEY_CAP),
            known: VecDeque::with_capacity(KNOWN_IPS + 1),
        }
    }
}

impl LoginThrottle {
    /// Per-IP limit first, then per-email (skipped for known IPs).
    pub fn check(&mut self, ip: IpAddr, email: &str, now: Instant) -> Result<(), Refused> {
        let known = self.known.contains(&ip);
        let by_email = &mut self.by_email;
        self.by_ip
            .hit(ip, now)
            .and_then(|()| {
                if known {
                    Ok(())
                } else {
                    by_email.hit(normalize_email(email), now)
                }
            })
            .map_err(|retry_after| Refused {
                retry_after,
                log: self.logged.hit(ip, now).is_ok(),
            })
    }

    /// Remembers `ip` as known, evicting the least recently used beyond the list size.
    pub fn succeeded(&mut self, ip: IpAddr) {
        self.known.retain(|k| *k != ip);
        self.known.push_back(ip);
        if self.known.len() > KNOWN_IPS {
            self.known.pop_front();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: Duration = Duration::from_secs(1);

    fn ip(n: u32) -> IpAddr {
        IpAddr::V4(n.into())
    }

    #[test]
    fn sliding_window_refuses_until_the_oldest_hit_expires() {
        let t0 = Instant::now();
        let mut w = Window::new(2, 60 * S, 100);
        assert_eq!(w.hit("a", t0), Ok(()));
        assert_eq!(w.hit("a", t0 + 30 * S), Ok(()));
        assert_eq!(w.hit("a", t0 + 40 * S), Err(20 * S));
        // The refusal did not count: one slot frees at t0+60, the next at t0+90.
        assert_eq!(w.hit("a", t0 + 60 * S), Ok(()));
        assert_eq!(w.hit("a", t0 + 61 * S), Err(29 * S));
        assert_eq!(w.hit("b", t0 + 61 * S), Ok(()));
        // Long idle: never stays locked.
        assert_eq!(w.hit("a", t0 + 3600 * S), Ok(()));
    }

    #[test]
    fn key_cap_refuses_new_keys_until_one_is_idle() {
        let t0 = Instant::now();
        let mut w = Window::new(5, 60 * S, 2);
        assert_eq!(w.hit("a", t0), Ok(()));
        assert_eq!(w.hit("b", t0 + 10 * S), Ok(()));
        assert_eq!(w.hit("c", t0 + 20 * S), Err(40 * S));
        // Existing keys keep working; "a" is busy again, so "b" goes idle first.
        assert_eq!(w.hit("a", t0 + 30 * S), Ok(()));
        assert_eq!(w.hit("b", t0 + 30 * S), Ok(()));
        assert_eq!(w.hit("c", t0 + 50 * S), Err(40 * S));
        assert_eq!(w.hit("c", t0 + 90 * S), Ok(()));
        assert_eq!(w.hits.len(), 1, "idle keys are swept when full");
    }

    #[test]
    fn known_ip_skips_the_email_limit_and_ip_limit_comes_first() {
        let t0 = Instant::now();
        let mut t = LoginThrottle::default();
        t.succeeded(ip(1));
        for n in 0..10 {
            assert!(t.check(ip(100 + n), " Owner@X.io", t0).is_ok());
        }
        // Same email, any case: full for strangers, open for the known IP.
        let r = t.check(ip(200), "owner@x.io", t0 + 5 * S).err().unwrap();
        assert_eq!(r.retry_after, 55 * S);
        assert!(t.check(ip(1), "owner@x.io", t0 + 5 * S).is_ok());
        // Per-IP limit applies to known IPs too.
        for _ in 0..9 {
            assert!(t.check(ip(1), "a@x.io", t0 + 6 * S).is_ok());
        }
        assert!(t.check(ip(1), "a@x.io", t0 + 6 * S).is_err());
    }

    #[test]
    fn rate_limited_line_once_per_period_per_ip() {
        let t0 = Instant::now();
        let mut t = LoginThrottle::default();
        for _ in 0..10 {
            assert!(t.check(ip(9), "x", t0).is_ok());
        }
        assert!(t.check(ip(9), "x", t0).err().unwrap().log);
        assert!(!t.check(ip(9), "x", t0 + 30 * S).err().unwrap().log);
        assert!(t.check(ip(9), "x", t0 + 59 * S).is_err());
        assert!(t.check(ip(9), "x", t0 + 60 * S).is_ok());
    }

    #[test]
    fn known_ips_keep_the_64_most_recent() {
        let mut t = LoginThrottle::default();
        for n in 0..64 {
            t.succeeded(ip(n));
        }
        t.succeeded(ip(0)); // refreshed: ip(1) is now the oldest
        t.succeeded(ip(64));
        assert_eq!(t.known.len(), 64);
        assert!(t.known.contains(&ip(0)) && t.known.contains(&ip(64)));
        assert!(!t.known.contains(&ip(1)));
    }
}
