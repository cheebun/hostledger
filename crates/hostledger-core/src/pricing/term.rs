//! Billing term of a price.

use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Term {
    Monthly,
    Quarterly,
    Semiannual,
    Annual,
    Biennial,
    Triennial,
    OneTime,
}

impl Term {
    pub const ALL: [Term; 7] = [
        Term::Monthly,
        Term::Quarterly,
        Term::Semiannual,
        Term::Annual,
        Term::Biennial,
        Term::Triennial,
        Term::OneTime,
    ];

    /// The stored and wire form; never changes once data exists.
    pub fn as_str(self) -> &'static str {
        match self {
            Term::Monthly => "monthly",
            Term::Quarterly => "quarterly",
            Term::Semiannual => "semiannual",
            Term::Annual => "annual",
            Term::Biennial => "biennial",
            Term::Triennial => "triennial",
            Term::OneTime => "one_time",
        }
    }

    pub fn parse(s: &str) -> Option<Term> {
        Term::ALL.into_iter().find(|t| t.as_str() == s)
    }

    /// Months per term; `None` for `one_time`, which never recurs.
    pub fn months(self) -> Option<u32> {
        match self {
            Term::Monthly => Some(1),
            Term::Quarterly => Some(3),
            Term::Semiannual => Some(6),
            Term::Annual => Some(12),
            Term::Biennial => Some(24),
            Term::Triennial => Some(36),
            Term::OneTime => None,
        }
    }
}

impl fmt::Display for Term {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_term_round_trips_with_its_months() {
        let expected = [
            ("monthly", Some(1)),
            ("quarterly", Some(3)),
            ("semiannual", Some(6)),
            ("annual", Some(12)),
            ("biennial", Some(24)),
            ("triennial", Some(36)),
            ("one_time", None),
        ];
        for (t, (s, months)) in Term::ALL.into_iter().zip(expected) {
            assert_eq!(t.to_string(), s);
            assert_eq!(Term::parse(s), Some(t));
            assert_eq!(t.months(), months, "{s}");
        }
        for bad in ["", "Monthly", "yearly", "one-time", "onetime", " annual"] {
            assert_eq!(Term::parse(bad), None, "{bad:?}");
        }
    }
}
