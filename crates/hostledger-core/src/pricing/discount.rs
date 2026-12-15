//! Discount against the original price and change against the initial price.

use super::convert::{Rates, factor};
use super::money::{cents, div_round, product};
use super::{InitialPrice, OriginalPrice, Price, Term};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Discount {
    /// price / original in basis points (4200 = 0.42); above 10000 when the price went up.
    pub ratio_bp: i64,
    /// Yearly original − yearly price in the display currency; negative when the price went up.
    pub yearly_savings_cents: i64,
    /// Whole percent off (58 for a ratio of 0.42); negative when the price went up.
    pub off_percent: i64,
}

/// Yearly cost of `amount` per `term` in `from`, as cents of `to`, rounded once.
fn yearly_in(amount: i64, term: Term, from: &str, to: &str, rates: &Rates) -> Option<i64> {
    let months = i128::from(term.months()?);
    let (num, den) = factor(from, to, rates)?;
    cents(div_round(
        product(&[amount.into(), 12, num])?,
        product(&[months, den])?,
    ))
}

/// Both prices annualized and converted to `display`. `None` when either is `one_time`, a rate is
/// missing, or the original is 0.
pub fn discount(
    price: &Price,
    original: &OriginalPrice,
    display: &str,
    rates: &Rates,
) -> Option<Discount> {
    let price_yearly = yearly_in(
        price.price_cents,
        price.term,
        &price.currency,
        display,
        rates,
    )?;
    let original_yearly = yearly_in(
        original.price_cents,
        original.term,
        &original.currency,
        display,
        rates,
    )?;
    // The ratio from the exact amounts, both in the price's currency:
    // (p / mp) / (o × num / den / mo) = p × mo × den / (o × mp × num).
    let (num, den) = factor(&original.currency, &price.currency, rates)?;
    let (mp, mo) = (price.term.months()?, original.term.months()?);
    let a = product(&[price.price_cents.into(), mo.into(), den])?;
    let b = product(&[original.price_cents.into(), mp.into(), num])?;
    Some(Discount {
        ratio_bp: cents(div_round(a.checked_mul(10_000)?, b))?,
        yearly_savings_cents: original_yearly.checked_sub(price_yearly)?,
        off_percent: cents(div_round((b - a).checked_mul(100)?, b))?,
    })
}

/// Change of the current price against the initial (purchase) price in basis points:
/// +1200 = 12 % more than at purchase. The initial price has no term of its own; SPEC-pricing
/// treats it as billed on the current price's term, so annualizing would scale both sides by the
/// same factor and the raw amounts are compared (also for `one_time`). `None` when a rate is
/// missing or the initial price is 0.
pub fn initial_change(current: &Price, initial: &InitialPrice, rates: &Rates) -> Option<i64> {
    // In the current price's currency: (c − i × num / den) / (i × num / den).
    let (num, den) = factor(&initial.currency, &current.currency, rates)?;
    let c = product(&[current.price_cents.into(), den])?;
    let i = product(&[initial.price_cents.into(), num])?;
    cents(div_round((c - i).checked_mul(10_000)?, i))
}

#[cfg(test)]
mod tests {
    use super::super::convert::tests::rates;
    use super::*;

    fn price(cents: i64, currency: &str, term: Term) -> Price {
        Price {
            price_cents: cents,
            currency: currency.to_owned(),
            term,
            next_due_date: None,
            auto_renew: false,
        }
    }

    fn original(cents: i64, currency: &str, term: Term) -> OriginalPrice {
        OriginalPrice {
            price_cents: cents,
            currency: currency.to_owned(),
            term,
        }
    }

    fn usd(p: i64, pt: Term, o: i64, ot: Term) -> Option<Discount> {
        discount(
            &price(p, "USD", pt),
            &original(o, "USD", ot),
            "USD",
            &rates(),
        )
    }

    fn d(ratio_bp: i64, yearly_savings_cents: i64, off_percent: i64) -> Option<Discount> {
        Some(Discount {
            ratio_bp,
            yearly_savings_cents,
            off_percent,
        })
    }

    #[test]
    fn price_below_equal_and_above_the_original() {
        use Term::*;
        // 0.41666… → 4167 bp, 58.33 % → 58.
        assert_eq!(usd(500, Annual, 1200, Annual), d(4167, 700, 58));
        assert_eq!(usd(1000, Monthly, 1000, Monthly), d(10_000, 0, 0));
        assert_eq!(usd(1200, Monthly, 1000, Monthly), d(12_000, -2400, -20));
        assert_eq!(usd(0, Monthly, 1000, Monthly), d(0, 12_000, 100));
    }

    #[test]
    fn percent_rounds_half_away_from_zero() {
        use Term::*;
        assert_eq!(usd(1, Monthly, 8, Monthly), d(1250, 84, 88));
        assert_eq!(usd(7, Monthly, 8, Monthly), d(8750, 12, 13));
        assert_eq!(usd(9, Monthly, 8, Monthly), d(11_250, -12, -13));
        assert_eq!(usd(1, Monthly, 3, Monthly), d(3333, 24, 67));
        assert_eq!(usd(2, Monthly, 3, Monthly), d(6667, 12, 33));
    }

    #[test]
    fn different_terms_compare_yearly() {
        use Term::*;
        // 24.00 a year against 4.00 a month (48.00 a year).
        assert_eq!(usd(2400, Annual, 400, Monthly), d(5000, 2400, 50));
        // 30.00 per three years (10.00 a year) against 10.00 a year.
        assert_eq!(usd(3000, Triennial, 1000, Annual), d(10_000, 0, 0));
    }

    #[test]
    fn different_currencies_in_the_display_currency() {
        let p = price(920, "EUR", Term::Monthly); // 11040 EUR = 12000 USD a year
        let o = original(2000, "USD", Term::Monthly); // 24000 USD a year
        let r = rates();
        assert_eq!(discount(&p, &o, "USD", &r), d(5000, 12_000, 50));
        assert_eq!(discount(&p, &o, "EUR", &r), d(5000, 11_040, 50));
        // 24000 USD = 3752880 JPY; 11040 EUR = 1876440 JPY.
        assert_eq!(discount(&p, &o, "JPY", &r), d(5000, 1_876_440, 50));
    }

    #[test]
    fn no_discount_for_one_time_missing_rate_or_zero_original() {
        use Term::*;
        assert_eq!(usd(500, OneTime, 1200, Annual), None);
        assert_eq!(usd(500, Annual, 1200, OneTime), None);
        assert_eq!(usd(500, OneTime, 1200, OneTime), None);
        assert_eq!(usd(500, Monthly, 0, Monthly), None);
        let r = rates();
        let p = price(500, "USD", Monthly);
        assert_eq!(
            discount(&p, &original(900, "CHF", Monthly), "USD", &r),
            None
        );
        assert_eq!(
            discount(&p, &original(900, "USD", Monthly), "CHF", &r),
            None
        );
    }

    #[test]
    fn change_since_purchase() {
        let r = rates();
        let initial = |cents, cur: &str| InitialPrice {
            price_cents: cents,
            currency: cur.to_owned(),
        };
        let now = price(1120, "USD", Term::Monthly);
        assert_eq!(initial_change(&now, &initial(1000, "USD"), &r), Some(1200));
        assert_eq!(initial_change(&now, &initial(1120, "USD"), &r), Some(0));
        assert_eq!(initial_change(&now, &initial(1400, "USD"), &r), Some(-2000));
        // 1120 USD against 920 EUR (= 1000 USD): +12 %.
        assert_eq!(initial_change(&now, &initial(920, "EUR"), &r), Some(1200));
        // 1/3 → -6666.67 bp, rounded away from zero.
        assert_eq!(
            initial_change(&price(1, "USD", Term::OneTime), &initial(3, "USD"), &r),
            Some(-6667)
        );
        assert_eq!(initial_change(&now, &initial(0, "USD"), &r), None);
        assert_eq!(initial_change(&now, &initial(1000, "CHF"), &r), None);
    }
}
