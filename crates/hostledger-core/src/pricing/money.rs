//! Integer money: amounts are `i64` cents, intermediates `i128`, one rounding at the end.

use super::Term;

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
