//! Calendar dates as stored (`TEXT 'YYYY-MM-DD'`) and month arithmetic.

use time::format_description::BorrowedFormatItem;
use time::macros::format_description;
use time::{Date, Month};

const FORMAT: &[BorrowedFormatItem<'_>] = format_description!("[year]-[month]-[day]");

/// A real calendar date written exactly as `YYYY-MM-DD`.
pub fn parse_date(s: &str) -> Option<Date> {
    // `[year]` alone would also take a sign; the stored form has exactly four digits.
    if s.len() != 10 || !s.as_bytes()[..4].iter().all(u8::is_ascii_digit) {
        return None;
    }
    Date::parse(s, FORMAT).ok()
}

/// The stored form, `YYYY-MM-DD`.
pub fn format_date(d: Date) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), u8::from(d.month()), d.day())
}

/// `date` plus `months` with the day kept, clamped to the target month's last day
/// (Jan 31 + 1 → Feb 28/29). `None` past the supported year range.
pub fn add_months_clamped(date: Date, months: u32) -> Option<Date> {
    add_months_on_day(date, months, date.day())
}

/// The month `months` after `date`'s, on `day` clamped to that month's last day
/// (Feb 28 + 1 on day 31 → Mar 31). `None` past the supported year range.
pub fn add_months_on_day(date: Date, months: u32, day: u8) -> Option<Date> {
    let index = i64::from(date.year()) * 12 + i64::from(u8::from(date.month())) - 1;
    let index = index + i64::from(months);
    let year = i32::try_from(index.div_euclid(12)).ok()?;
    let month = Month::try_from(u8::try_from(index.rem_euclid(12) + 1).ok()?).ok()?;
    Date::from_calendar_date(year, month, day.clamp(1, month.length(year))).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::date;

    #[test]
    fn clamps_to_the_month_end() {
        let cases = [
            (date!(2027 - 01 - 31), 1, date!(2027 - 02 - 28)),
            (date!(2028 - 01 - 31), 1, date!(2028 - 02 - 29)),
            (date!(2027 - 01 - 31), 2, date!(2027 - 03 - 31)),
            (date!(2027 - 01 - 31), 3, date!(2027 - 04 - 30)),
            (date!(2026 - 12 - 15), 1, date!(2027 - 01 - 15)),
            (date!(2026 - 12 - 31), 2, date!(2027 - 02 - 28)),
            (date!(2027 - 08 - 31), 3, date!(2027 - 11 - 30)),
            (date!(2027 - 08 - 31), 6, date!(2028 - 02 - 29)),
            (date!(2028 - 02 - 29), 12, date!(2029 - 02 - 28)),
            (date!(2028 - 02 - 29), 48, date!(2032 - 02 - 29)),
            (date!(2027 - 05 - 10), 0, date!(2027 - 05 - 10)),
        ];
        for (from, months, want) in cases {
            assert_eq!(
                add_months_clamped(from, months),
                Some(want),
                "{from} + {months}"
            );
        }
        assert_eq!(add_months_clamped(date!(9999 - 12 - 01), 1), None);
    }

    #[test]
    fn moves_to_the_given_day() {
        let cases = [
            (date!(2027 - 02 - 28), 1, 31, date!(2027 - 03 - 31)),
            (date!(2027 - 03 - 31), 1, 31, date!(2027 - 04 - 30)),
            (date!(2028 - 01 - 31), 1, 30, date!(2028 - 02 - 29)),
            (date!(2027 - 02 - 28), 0, 31, date!(2027 - 02 - 28)),
            (date!(2027 - 11 - 30), 3, 31, date!(2028 - 02 - 29)),
            (date!(2027 - 04 - 30), 1, 15, date!(2027 - 05 - 15)),
        ];
        for (from, months, day, want) in cases {
            assert_eq!(
                add_months_on_day(from, months, day),
                Some(want),
                "{from} + {months} on {day}"
            );
        }
    }

    #[test]
    fn steps_from_the_stored_date_never_shift_later_months() {
        // Jan 31 → Feb 28 → Mar 31: each step from the stored date, not from the clamped one.
        let stored = date!(2027 - 01 - 31);
        let steps: Vec<Date> = (1..=3)
            .filter_map(|n| add_months_clamped(stored, n))
            .collect();
        assert_eq!(
            steps,
            [
                date!(2027 - 02 - 28),
                date!(2027 - 03 - 31),
                date!(2027 - 04 - 30)
            ]
        );
    }

    #[test]
    fn parses_only_the_stored_form() {
        assert_eq!(parse_date("2028-02-29"), Some(date!(2028 - 02 - 29)));
        assert_eq!(parse_date("0001-01-01"), Some(date!(0001 - 01 - 01)));
        for bad in [
            "",
            "2027-02-29",
            "2027-13-01",
            "2027-00-10",
            "2027-04-31",
            "2027-4-01",
            "2027-04-1",
            "27-04-01",
            "+2027-04-01",
            "+027-04-01",
            "-027-04-01",
            " 2027-04-01",
            "2027-04-01 ",
            "2027/04/01",
            "2027-04-01T00:00",
            "２０２７-04-01",
        ] {
            assert_eq!(parse_date(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn formats_the_stored_form() {
        assert_eq!(format_date(date!(2027 - 03 - 05)), "2027-03-05");
        assert_eq!(format_date(date!(0042 - 12 - 31)), "0042-12-31");
    }
}
