//! Integer money: amounts are `i64` cents, intermediates `i128`, one rounding at the end.

use super::convert::{Rates, factor};
use super::{Price, Term};

/// `n / d` rounded half away from zero, so negative amounts round like positive ones.
/// `None` when `d` is 0.
pub fn div_round(n: i128, d: i128) -> Option<i128> {
    if d == 0 {
        return None;
    }
    let (q, r) = (n / d, n % d);
    // |r| < |d| ≤ 2^127, so doubling fits in u128.
    Some(if r.unsigned_abs() * 2 >= d.unsigned_abs() {
        q + n.signum() * d.signum()
    } else {
        q
    })
}

/// Checked product; `None` on `i128` overflow (only reachable with unvalidated amounts).
pub(super) fn product(factors: &[i128]) -> Option<i128> {
    factors.iter().try_fold(1i128, |acc, f| acc.checked_mul(*f))
}

/// A rounded `i128` result back in `i64` cents; `None` if it doesn't fit.
pub(super) fn cents(v: Option<i128>) -> Option<i64> {
    v.and_then(|v| i64::try_from(v).ok())
}

/// `(monthly, yearly)` cents of a price paid every `term`; `None` for `one_time`.
pub fn annualize(price_cents: i64, term: Term) -> Option<(i64, i64)> {
    let months = i128::from(term.months()?);
    let price = i128::from(price_cents);
    Some((
        cents(div_round(price, months))?,
        cents(div_round(price * 12, months))?,
    ))
}

/// `(monthly, yearly)` cents of `price` in `to`, each converted and rounded once;
/// `None` for `one_time` or a missing rate.
pub fn annualize_in(price: &Price, to: &str, rates: &Rates) -> Option<(i64, i64)> {
    let months = i128::from(price.term.months()?);
    let (num, den) = factor(&price.currency, to, rates)?;
    let p = i128::from(price.price_cents);
    let div = product(&[months, den])?;
    Some((
        cents(div_round(product(&[p, num])?, div))?,
        cents(div_round(product(&[p, 12, num])?, div))?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_half_away_from_zero() {
        let cases = [
            (5, 10, 1),
            (4, 10, 0),
            (15, 10, 2),
            (14, 10, 1),
            (-5, 10, -1),
            (-4, 10, 0),
            (-15, 10, -2),
            (-14, 10, -1),
            (5, -10, -1),
            (-5, -10, 1),
            (1, 3, 0),
            (2, 3, 1),
            (-2, 3, -1),
            (0, 7, 0),
            (100, 4, 25),
        ];
        for (n, d, want) in cases {
            assert_eq!(div_round(n, d), Some(want), "{n}/{d}");
        }
        assert_eq!(div_round(1, 0), None);
        assert_eq!(div_round(i128::MAX, i128::MAX), Some(1));
        assert_eq!(div_round(i128::MIN + 1, 2), Some((i128::MIN + 1) / 2 - 1));
    }

    #[test]
    fn annualizes_every_term() {
        // 1000 cents per term → (monthly, yearly).
        let expected = [
            (Term::Monthly, Some((1000, 12000))),
            (Term::Quarterly, Some((333, 4000))),
            (Term::Semiannual, Some((167, 2000))),
            (Term::Annual, Some((83, 1000))),
            (Term::Biennial, Some((42, 500))),
            (Term::Triennial, Some((28, 333))),
            (Term::OneTime, None),
        ];
        for (term, want) in expected {
            assert_eq!(annualize(1000, term), want, "{term}");
        }
    }

    #[test]
    fn annualizes_into_another_currency_with_one_rounding() {
        use super::super::convert::tests::rates;
        let r = rates();
        let price = |cents, currency: &str, term| Price {
            price_cents: cents,
            currency: currency.to_owned(),
            term,
            next_due_date: None,
            due_day: None,
            auto_renew: false,
        };
        // 9.20 EUR a month = 10.00 USD a month.
        let eur = price(920, "EUR", Term::Monthly);
        assert_eq!(annualize_in(&eur, "USD", &r), Some((1000, 12_000)));
        // 10.00 EUR a year: 1000 / 0.92 = 1086.96 → 1087 a year, 90.58 → 91 a month
        // (annualizing first would give 83 EUR → 90.22 → 90).
        let yearly = price(1000, "EUR", Term::Annual);
        assert_eq!(annualize_in(&yearly, "USD", &r), Some((91, 1087)));
        // Same currency needs no rate and matches `annualize`.
        let chf = price(1000, "CHF", Term::Quarterly);
        assert_eq!(annualize_in(&chf, "CHF", &Rates::new()), Some((333, 4000)));
        assert_eq!(annualize_in(&chf, "USD", &r), None, "missing rate");
        let once = price(1000, "USD", Term::OneTime);
        assert_eq!(annualize_in(&once, "USD", &r), None, "one_time");
    }

    #[test]
    fn annualize_rounds_once_at_the_edges() {
        // Monthly 6 / 12 = 0.5 → 1 and 18 / 12 = 1.5 → 2; 30 / 36 = 0.83 → 1; yearly 12 / 24 = 0.5 → 1.
        assert_eq!(annualize(6, Term::Annual), Some((1, 6)));
        assert_eq!(annualize(18, Term::Annual), Some((2, 18)));
        assert_eq!(annualize(30, Term::Triennial), Some((1, 10)));
        assert_eq!(annualize(1, Term::Biennial), Some((0, 1)));
        assert_eq!(annualize(0, Term::Monthly), Some((0, 0)));
        assert_eq!(
            annualize(i64::MAX, Term::Monthly),
            None,
            "yearly overflows i64"
        );
    }
}
