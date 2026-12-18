//! A domain request as sent by `POST` / `PUT /api/domains`, and its validation into a
//! [`DomainInput`] (SPEC-services "Validation"). Pure: the registrar and label ids are checked
//! against the database by the repository.

use serde::Deserialize;
use time::Date;

use crate::common::{fail_none, ips, labels, notes, original_input, owned_since, price_input};
use crate::pricing::{FieldErrors, OriginalPrice, Price};

pub const NAME_MAX_CHARS: usize = 253;
pub const LABEL_MAX_CHARS: usize = 63;
pub const INVALID_NAME: &str = "not a valid domain name";

/// The request body. Every field may be missing; [`DomainRequest::validate`] decides. Unknown
/// fields (`promo`, `flash`, `keep`, `initial_*`, a response object sent back) are ignored.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct DomainRequest {
    pub name: Option<String>,
    pub registrar_id: Option<i64>,
    pub ns1: Option<String>,
    pub ns2: Option<String>,
    pub ns3: Option<String>,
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

/// A validated domain, ready for the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DomainInput {
    /// Lower-case, no trailing dot.
    pub name: String,
    pub registrar_id: i64,
    pub ns1: Option<String>,
    pub ns2: Option<String>,
    pub ns3: Option<String>,
    /// `next_due_date` is the expiry date.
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

/// The stored form of a domain or host name, or `None` if it is not one. `shortcut: Unicode is
/// kept as typed and label lengths count characters, not punycode bytes; add IDNA (a new
/// dependency, ask first) if that ever matters.`
pub fn normalize_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let name = trimmed.strip_suffix('.').unwrap_or(trimmed).to_lowercase();
    let labels: Vec<&str> = name.split('.').collect();
    let label_ok = |l: &&str| {
        (1..=LABEL_MAX_CHARS).contains(&l.chars().count())
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.chars().all(|c| c.is_alphanumeric() || c == '-')
    };
    // The last label all digits would let an IPv4 literal through.
    let ok = name.chars().count() <= NAME_MAX_CHARS
        && labels.len() >= 2
        && labels.iter().all(label_ok)
        && !labels
            .last()
            .is_some_and(|l| l.chars().all(char::is_numeric));
    ok.then_some(name)
}

/// Everything after the first label: `example.co.uk` → `co.uk`.
pub fn suffix(name: &str) -> &str {
    name.split_once('.').map_or("", |(_, rest)| rest)
}

impl DomainRequest {
    /// Every invalid field is reported at once, keyed by its request name (`ips.N` zero-based).
    pub fn validate(self) -> Result<DomainInput, FieldErrors> {
        let mut errs = FieldErrors::new();
        let mut fail = |key: &str, msg: &str| {
            errs.insert(key.to_owned(), msg.to_owned());
        };

        let name = match self.name.as_deref().map(str::trim) {
            None | Some("") => fail_none(&mut fail, "name", "required"),
            Some(n) => normalize_name(n).or_else(|| fail_none(&mut fail, "name", INVALID_NAME)),
        };
        let mut nameserver = |key: &str, v: Option<String>| {
            let v = v.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
            normalize_name(v).or_else(|| fail_none(&mut fail, key, INVALID_NAME))
        };
        let ns1 = nameserver("ns1", self.ns1);
        let ns2 = nameserver("ns2", self.ns2);
        let ns3 = nameserver("ns3", self.ns3);
        let registrar_id = self
            .registrar_id
            .or_else(|| fail_none(&mut fail, "registrar_id", "required"));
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

        let (Some(name), Some(registrar_id), Some(price), true) =
            (name, registrar_id, price, errs.is_empty())
        else {
            return Err(errs);
        };
        Ok(DomainInput {
            name,
            registrar_id,
            ns1,
            ns2,
            ns3,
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

    fn base() -> DomainRequest {
        DomainRequest {
            name: Some("example.com".to_owned()),
            registrar_id: Some(1),
            price_cents: Some(1099),
            currency: Some("USD".to_owned()),
            term: Some("annual".to_owned()),
            ..DomainRequest::default()
        }
    }

    fn ok(r: DomainRequest) -> DomainInput {
        r.validate().expect("valid request")
    }

    fn one(r: DomainRequest, key: &str, msg: &str) {
        let e = r.validate().expect_err("invalid request");
        assert_eq!(e.get(key).map(String::as_str), Some(msg), "{e:?}");
        assert_eq!(e.len(), 1, "{e:?}");
    }

    fn named(name: &str) -> DomainRequest {
        DomainRequest {
            name: Some(name.to_owned()),
            ..base()
        }
    }

    /// `n` labels of `len` characters each, joined by dots.
    fn labels_of(len: usize, n: usize) -> String {
        vec!["a".repeat(len); n].join(".")
    }

    /// The shared case table (the dashboard's `checkDomainName` tests mirror it one for one).
    #[test]
    fn name_case_table() {
        let l63 = "a".repeat(LABEL_MAX_CHARS);
        let l64 = "a".repeat(LABEL_MAX_CHARS + 1);
        // 3 × 63 + 61 + 3 dots = 253; one more character = 254.
        let n253 = format!("{}.{}", labels_of(63, 3), "b".repeat(61));
        let n254 = format!("{}.{}", labels_of(63, 3), "b".repeat(62));
        assert_eq!(n253.chars().count(), NAME_MAX_CHARS);
        let good: [(&str, &str); 12] = [
            ("example.com", "example.com"),
            ("  Example.COM  ", "example.com"),
            ("example.com.", "example.com"),
            ("Bücher.Example.", "bücher.example"),
            ("xn--bcher-kva.example", "xn--bcher-kva.example"),
            ("例子.测试", "例子.测试"),
            ("a-b.co.uk", "a-b.co.uk"),
            ("1.2.3.4a", "1.2.3.4a"),
            ("123.example", "123.example"),
            (&format!("{l63}.com"), &format!("{l63}.com")),
            (&n253, &n253),
            ("x.y", "x.y"),
        ];
        for (raw, stored) in good {
            assert_eq!(normalize_name(raw).as_deref(), Some(stored), "{raw}");
        }
        let bad = [
            "example",
            "example.",
            ".example.com",
            "example..com",
            "example.com..",
            "-example.com",
            "example-.com",
            "example.-com",
            "example.com-",
            "exa_mple.com",
            "exa mple.com",
            "example.com/",
            "*.example.com",
            "203.0.113.4",
            "example.123",
            &format!("{l64}.com"),
            &n254,
        ];
        for raw in bad {
            assert_eq!(normalize_name(raw), None, "{raw}");
        }
    }

    #[test]
    fn suffix_is_everything_after_the_first_label() {
        assert_eq!(suffix("example.com"), "com");
        assert_eq!(suffix("example.co.uk"), "co.uk");
        assert_eq!(suffix("bücher.example"), "example");
    }

    #[test]
    fn minimal_request_gets_the_defaults() {
        let d = ok(base());
        assert_eq!(d.name, "example.com");
        assert_eq!(d.registrar_id, 1);
        assert_eq!((d.ns1, d.ns2, d.ns3), (None, None, None));
        assert_eq!(d.price.price_cents, 1099);
        assert_eq!(d.price.term, Term::Annual);
        assert!(!d.price.auto_renew);
        assert_eq!(d.original, None);
        assert!(d.active);
        assert_eq!(d.owned_since, None);
        assert!(d.labels.is_empty() && d.ips.is_empty());
        assert_eq!(d.notes, "");
    }

    #[test]
    fn full_request_round_trips() {
        let r = DomainRequest {
            name: Some("Bücher.Example.".to_owned()),
            ns1: Some(" NS1.Example.NET. ".to_owned()),
            ns2: Some("ns2.example.net".to_owned()),
            ns3: Some("   ".to_owned()),
            next_due_date: Some("2027-03-31".to_owned()),
            auto_renew: Some(true),
            original_price_cents: Some(1599),
            original_currency: Some("USD".to_owned()),
            original_term: Some("annual".to_owned()),
            active: Some(false),
            owned_since: Some("2020-02-29".to_owned()),
            labels: vec![3, 1, 3],
            ips: vec!["2001:DB8::1".to_owned(), "198.51.100.7".to_owned()],
            notes: Some(" kept\n".to_owned()),
            ..base()
        };
        let d = ok(r);
        assert_eq!(d.name, "bücher.example");
        assert_eq!(d.ns1.as_deref(), Some("ns1.example.net"));
        assert_eq!(d.ns2.as_deref(), Some("ns2.example.net"));
        assert_eq!(d.ns3, None, "blank NS is null");
        assert_eq!(d.price.due_day, Some(31));
        assert!(d.price.auto_renew);
        assert_eq!(d.original.map(|o| o.price_cents), Some(1599));
        assert!(!d.active);
        assert_eq!(d.owned_since, Some(time::macros::date!(2020 - 02 - 29)));
        assert_eq!(d.labels, [3, 1]);
        assert_eq!(d.ips, ["2001:db8::1", "198.51.100.7"]);
        assert_eq!(d.notes, " kept\n");
    }

    #[test]
    fn name_is_required_and_must_be_a_domain_name() {
        for missing in [None, Some(""), Some("   ")] {
            let r = DomainRequest {
                name: missing.map(str::to_owned),
                ..base()
            };
            one(r, "name", "required");
        }
        for bad in ["203.0.113.4", "-a.com", "localhost", &labels_of(64, 2)] {
            one(named(bad), "name", INVALID_NAME);
        }
    }

    #[test]
    fn each_nameserver_is_checked_on_its_own() {
        let r = DomainRequest {
            ns1: Some("ns1.example.net".to_owned()),
            ns2: Some("203.0.113.4".to_owned()),
            ns3: Some("ns3".to_owned()),
            ..base()
        };
        let e = r.validate().expect_err("invalid");
        assert_eq!(e.get("ns2").map(String::as_str), Some(INVALID_NAME));
        assert_eq!(e.get("ns3").map(String::as_str), Some(INVALID_NAME));
        assert_eq!(e.len(), 2, "{e:?}");
        let r = DomainRequest {
            ns1: Some("example.com".to_owned()),
            ns2: Some("example.com".to_owned()),
            ..base()
        };
        let d = ok(r);
        assert_eq!(
            (d.ns1, d.ns2),
            (Some("example.com".into()), Some("example.com".into()))
        );
    }

    #[test]
    fn registrar_is_required() {
        let r = DomainRequest {
            registrar_id: None,
            ..base()
        };
        one(r, "registrar_id", "required");
    }

    #[test]
    fn shared_fields_use_the_shared_rules() {
        let r = DomainRequest {
            price_cents: Some(-1),
            ips: vec!["nope".to_owned()],
            labels: (1..=65).collect(),
            owned_since: Some("2024-13-01".to_owned()),
            notes: Some("n".repeat(10_001)),
            original_price_cents: Some(100),
            ..base()
        };
        let e = r.validate().expect_err("invalid");
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "ips.0",
                "labels",
                "notes",
                "original_currency",
                "original_term",
                "owned_since",
                "price_cents"
            ]
        );
    }

    #[test]
    fn promo_flash_keep_and_initial_price_are_ignored() {
        let r: DomainRequest = serde_json::from_str(
            r#"{"name":"example.com","registrar_id":1,"price_cents":5,"currency":"USD",
                "term":"annual","promo":true,"flash":true,"keep":false,
                "initial_price_cents":1,"initial_currency":"EUR","id":9,"suffix":"com",
                "registrar":{"id":1,"name":"x"},"ns1":null}"#,
        )
        .expect("parses");
        let d = ok(r);
        assert_eq!(d.name, "example.com");
        assert_eq!(d.ns1, None);
    }
}
