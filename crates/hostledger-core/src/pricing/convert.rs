//! Currency conversion through USD with fixed-point rates.

use std::collections::HashMap;

use super::money::{cents, div_round};

/// `per_usd_e10` of USD itself: 1 USD per USD × 10¹⁰.
pub const USD_E10: i64 = 10_000_000_000;

/// Currency code → units of that currency per 1 USD × 10¹⁰ (`exchange_rates.per_usd_e10`).
/// USD needs no entry; it is always [`USD_E10`].
pub type Rates = HashMap<String, i64>;

/// The rate of `code`; `None` when missing or not positive.
pub fn rate(rates: &Rates, code: &str) -> Option<i64> {
    if code == "USD" {
        return Some(USD_E10);
    }
    rates.get(code).copied().filter(|r| *r > 0)
}

/// `(to, from)` rate pair turning an amount in `from` into `to`: `amount × to / from`.
/// The same currency is `(1, 1)`, so it needs no rate.
pub(super) fn factor(from: &str, to: &str, rates: &Rates) -> Option<(i128, i128)> {
    if from == to {
        return Some((1, 1));
    }
    Some((rate(rates, to)?.into(), rate(rates, from)?.into()))
}

/// `amount_cents` in `from` as cents of `to`, rounded once; `None` when a rate is missing.
pub fn convert(amount_cents: i64, from: &str, to: &str, rates: &Rates) -> Option<i64> {
    let (num, den) = factor(from, to, rates)?;
    cents(div_round(i128::from(amount_cents) * num, den))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// EUR 0.92, JPY 156.37, GBP 0.7891 per USD.
    pub fn rates() -> Rates {
        Rates::from([
            ("EUR".to_owned(), 9_200_000_000),
            ("JPY".to_owned(), 1_563_700_000_000),
            ("GBP".to_owned(), 7_891_000_000),
            ("XXX".to_owned(), 0),
        ])
    }

    #[test]
    fn converts_through_usd() {
        let r = rates();
        assert_eq!(convert(1000, "USD", "EUR", &r), Some(920));
        assert_eq!(convert(920, "EUR", "USD", &r), Some(1000));
        // 10.00 USD = 1563.70 JPY (hundredths, like every currency).
        assert_eq!(convert(1000, "USD", "JPY", &r), Some(156_370));
        // 156370 / 1563.7 × 0.92 = 92.00 → EUR cents, rounded once.
        assert_eq!(convert(156_370, "JPY", "EUR", &r), Some(920));
        // 1 JPY cent = 0.0059 EUR cents → 0; 1000 JPY cents = 5.88 → 6.
        assert_eq!(convert(1, "JPY", "EUR", &r), Some(0));
        assert_eq!(convert(1000, "JPY", "EUR", &r), Some(6));
        // 100000 × 0.7891 / 156.37 = 504.6 → 505.
        assert_eq!(convert(100_000, "JPY", "GBP", &r), Some(505));
        assert_eq!(convert(-1000, "USD", "EUR", &r), Some(-920));
    }

    #[test]
    fn rounds_half_away_from_zero_once() {
        let r = Rates::from([("HLF".to_owned(), 5_000_000_000)]);
        // 0.5 HLF per USD: 3 cents → 1.5 → 2, and -3 → -2.
        assert_eq!(convert(3, "USD", "HLF", &r), Some(2));
        assert_eq!(convert(-3, "USD", "HLF", &r), Some(-2));
        assert_eq!(convert(1, "USD", "HLF", &r), Some(1));
    }

    #[test]
    fn same_currency_needs_no_rate() {
        let empty = Rates::new();
        assert_eq!(convert(1234, "CHF", "CHF", &empty), Some(1234));
        assert_eq!(convert(1234, "USD", "USD", &empty), Some(1234));
    }

    #[test]
    fn missing_or_zero_rate_is_none() {
        let r = rates();
        assert_eq!(convert(1000, "USD", "CHF", &r), None);
        assert_eq!(convert(1000, "CHF", "EUR", &r), None);
        assert_eq!(convert(1000, "XXX", "USD", &r), None);
        assert_eq!(convert(1000, "USD", "XXX", &r), None);
    }

    #[test]
    fn result_out_of_i64_is_none() {
        let r = Rates::from([("BIG".to_owned(), i64::MAX)]);
        assert_eq!(convert(i64::MAX, "USD", "BIG", &r), None);
    }
}
