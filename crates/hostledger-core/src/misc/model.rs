//! A misc service request as sent by `POST` / `PUT /api/misc`, and its validation into a
//! [`MiscInput`] (SPEC-services "Validation"). Pure: the provider and label ids are checked
//! against the database by the repository.

use serde::Deserialize;
use time::Date;

use crate::common::{fail_none, ips, labels, notes, original_input, owned_since, price_input};
use crate::pricing::{FieldErrors, OriginalPrice, Price};

pub const NAME_MAX_CHARS: usize = 255;

/// The request body. Every field may be missing; [`MiscRequest::validate`] decides. Unknown
/// fields (`promo`, `flash`, `keep`, `initial_*`, a response object sent back) are ignored.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct MiscRequest {
    pub name: Option<String>,
    /// Null or missing: no provider.
    pub provider_id: Option<i64>,
    pub price_cents: Option<i64>,
    pub currency: Option<String>,
    pub term: Option<String>,
    pub next_due_date: Option<String>,
    pub auto_renew: Option<bool>,
    pub original_price_cents: Option<i64>,
    pub original_currency: Option<String>,
    pub original_term: Option<String>,
    pub active: Option<bool>,
    pub owned_since: Option<String>,
    pub labels: Vec<i64>,
    pub ips: Vec<String>,
    pub notes: Option<String>,
}

/// A validated misc service, ready for the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MiscInput {
    pub name: String,
    pub provider_id: Option<i64>,
    pub price: Price,
    pub original: Option<OriginalPrice>,
    pub active: bool,
    pub owned_since: Option<Date>,
    /// Unique, in the order first sent.
    pub labels: Vec<i64>,
    /// Canonical form, unique, in the order sent.
    pub ips: Vec<String>,
    pub notes: String,
}

impl MiscRequest {
    /// Every invalid field is reported at once, keyed by its request name (`ips.N` zero-based).
    pub fn validate(self) -> Result<MiscInput, FieldErrors> {
        let mut errs = FieldErrors::new();
        let mut fail = |key: &str, msg: &str| {
            errs.insert(key.to_owned(), msg.to_owned());
        };

        let name = match self.name.as_deref().map(str::trim) {
            None | Some("") => fail_none(&mut fail, "name", "required"),
            Some(n) if n.chars().count() > NAME_MAX_CHARS => {
                fail_none(&mut fail, "name", "must be at most 255 characters")
            }
            Some(n) if n.chars().any(char::is_control) => {
                fail_none(&mut fail, "name", "must not contain control characters")
            }
            Some(n) => Some(n.to_owned()),
        };
        let labels = labels(&mut fail, self.labels);
        let ips = ips(&mut fail, &self.ips);
        let owned_since = owned_since(&mut fail, self.owned_since.as_deref());
        let notes = notes(&mut fail, self.notes);

        let price = price_input(
            &mut errs,
            self.price_cents,
            self.currency.as_deref(),
            self.term.as_deref(),
            self.next_due_date.as_deref(),
            self.auto_renew,
        );
        let original = original_input(
            &mut errs,
            self.original_price_cents,
            self.original_currency.as_deref(),
            self.original_term.as_deref(),
        );

        let (Some(name), Some(price), true) = (name, price, errs.is_empty()) else {
            return Err(errs);
        };
        Ok(MiscInput {
            name,
            provider_id: self.provider_id,
            price,
            original,
            active: self.active.unwrap_or(true),
            owned_since,
            labels,
            ips,
            notes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pricing::Term;

    fn base() -> MiscRequest {
        MiscRequest {
            name: Some("  Backup 1 TB ".to_owned()),
            price_cents: Some(500),
            currency: Some("EUR".to_owned()),
            term: Some("monthly".to_owned()),
            ..MiscRequest::default()
        }
    }

    fn ok(r: MiscRequest) -> MiscInput {
        r.validate().expect("valid request")
    }

    fn one(r: MiscRequest, key: &str, msg: &str) {
        let e = r.validate().expect_err("invalid request");
        assert_eq!(e.get(key).map(String::as_str), Some(msg), "{e:?}");
        assert_eq!(e.len(), 1, "{e:?}");
    }

    #[test]
    fn minimal_request_has_no_provider_and_the_defaults() {
        let m = ok(base());
        assert_eq!(m.name, "Backup 1 TB");
        assert_eq!(m.provider_id, None);
        assert_eq!(m.price.term, Term::Monthly);
        assert!(!m.price.auto_renew);
        assert!(m.active);
        assert_eq!((m.original, m.owned_since), (None, None));
        assert!(m.labels.is_empty() && m.ips.is_empty());
        assert_eq!(m.notes, "");
    }

    #[test]
    fn full_request_round_trips() {
        let r = MiscRequest {
            provider_id: Some(4),
            next_due_date: Some("2027-01-15".to_owned()),
            auto_renew: Some(true),
            original_price_cents: Some(800),
            original_currency: Some("EUR".to_owned()),
            original_term: Some("monthly".to_owned()),
            active: Some(false),
            owned_since: Some("2023-06-01".to_owned()),
            labels: vec![2, 2, 5],
            ips: vec!["::1".to_owned()],
            notes: Some("line 1\nline 2".to_owned()),
            ..base()
        };
        let m = ok(r);
        assert_eq!(m.provider_id, Some(4));
        assert_eq!(m.price.due_day, Some(15));
        assert!(m.price.auto_renew && !m.active);
        assert_eq!(m.original.map(|o| o.price_cents), Some(800));
        assert_eq!(m.owned_since, Some(time::macros::date!(2023 - 06 - 01)));
        assert_eq!(m.labels, [2, 5]);
        assert_eq!(m.ips, ["::1"]);
        assert_eq!(m.notes, "line 1\nline 2");
    }

    #[test]
    fn name_rules() {
        for missing in [None, Some(""), Some("  ")] {
            let r = MiscRequest {
                name: missing.map(str::to_owned),
                ..base()
            };
            one(r, "name", "required");
        }
        let max = "ä".repeat(NAME_MAX_CHARS);
        let r = MiscRequest {
            name: Some(max.clone()),
            ..base()
        };
        assert_eq!(ok(r).name, max);
        let r = MiscRequest {
            name: Some("n".repeat(NAME_MAX_CHARS + 1)),
            ..base()
        };
        one(r, "name", "must be at most 255 characters");
        let r = MiscRequest {
            name: Some("a\tb".to_owned()),
            ..base()
        };
        one(r, "name", "must not contain control characters");
    }

    #[test]
    fn shared_fields_use_the_shared_rules() {
        let r = MiscRequest {
            term: None,
            ips: vec!["1.2.3.4".to_owned(), "1.2.3.4".to_owned()],
            owned_since: Some("yesterday".to_owned()),
            ..base()
        };
        let e = r.validate().expect_err("invalid");
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(keys, ["ips.1", "owned_since", "term"]);
    }

    #[test]
    fn null_provider_and_unknown_fields_are_accepted() {
        let r: MiscRequest = serde_json::from_str(
            r#"{"name":"VPN","provider_id":null,"price_cents":300,"currency":"USD",
                "term":"monthly","promo":true,"flash":true,"keep":false,
                "initial_price_cents":1,"provider":null,"id":3}"#,
        )
        .expect("parses");
        let m = ok(r);
        assert_eq!((m.name.as_str(), m.provider_id), ("VPN", None));
    }
}
