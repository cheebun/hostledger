//! A server request as sent by `POST` / `PUT /api/servers`, and its validation into a
//! [`ServerInput`] (SPEC-servers "Validation"). Pure: catalog and label ids are checked against
//! the database by the repository.

use std::net::IpAddr;

use serde::Deserialize;
use time::Date;

use crate::pricing::dates::parse_date;
use crate::pricing::{FieldErrors, InitialPrice, OriginalPrice, Price};

/// Stored and wire values; the dashboard shows them as KVM, OpenVZ, Dedicated, …
pub const VIRT: [&str; 7] = [
    "kvm",
    "openvz",
    "dedicated",
    "lxc",
    "semi_dedicated",
    "vmware",
    "nat",
];
pub const NETWORK_TYPES: [&str; 5] = ["ipv4", "ipv6", "dual", "ipv4_nat", "ipv4_nat_ipv6"];
pub const MEDIA: [&str; 3] = ["ssd", "hdd", "nvme"];

pub const HOSTNAME_MAX_CHARS: usize = 255;
pub const TEXT_MAX_CHARS: usize = 128;
pub const NOTES_MAX_CHARS: usize = 10_000;
pub const CPU_CORES_MAX: i64 = 4096;
/// 2⁴⁰ MB: the ceiling for RAM, disk and bandwidth sizes.
pub const SIZE_MB_MAX: i64 = 1 << 40;
pub const PORT_SPEED_MAX: i64 = 1_000_000;
pub const MAX_DISKS: usize = 32;
pub const MAX_LABELS: usize = 64;
pub const MAX_IPS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// `POST`: the initial price is copied from the price and may not be sent.
    Create,
    /// `PUT`: full replacement; the initial price is taken as sent.
    Update,
}

/// The request body. Every field may be missing; [`ServerRequest::validate`] decides.
/// Unknown fields (e.g. a response object sent back) are ignored.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct ServerRequest {
    pub hostname: Option<String>,
    pub plan: Option<String>,
    pub provider_id: Option<i64>,
    pub location_id: Option<i64>,
    pub os_id: Option<i64>,
    pub virt: Option<String>,
    pub cpu_cores: Option<i64>,
    pub cpu_model: Option<String>,
    pub ram_mb: Option<i64>,
    pub disks: Vec<DiskRequest>,
    pub bandwidth_mb: Option<i64>,
    pub port_speed_mbps: Option<i64>,
    pub network_type: Option<String>,
    pub price_cents: Option<i64>,
    pub currency: Option<String>,
    pub term: Option<String>,
    pub next_due_date: Option<String>,
    pub auto_renew: Option<bool>,
    pub original_price_cents: Option<i64>,
    pub original_currency: Option<String>,
    pub original_term: Option<String>,
    pub initial_price_cents: Option<i64>,
    pub initial_currency: Option<String>,
    pub promo: Option<bool>,
    pub flash: Option<bool>,
    pub keep: Option<bool>,
    pub active: Option<bool>,
    pub transferrable: Option<bool>,
    pub show_public: Option<bool>,
    pub owned_since: Option<String>,
    pub labels: Vec<i64>,
    pub ips: Vec<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(default)]
pub struct DiskRequest {
    pub size_mb: Option<i64>,
    pub media: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Disk {
    pub size_mb: i64,
    pub media: &'static str,
}

/// A validated server, ready for the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerInput {
    pub hostname: String,
    pub plan: Option<String>,
    pub provider_id: i64,
    pub location_id: i64,
    pub os_id: i64,
    pub virt: &'static str,
    pub cpu_cores: Option<i64>,
    pub cpu_model: Option<String>,
    pub ram_mb: Option<i64>,
    pub disks: Vec<Disk>,
    pub bandwidth_mb: Option<i64>,
    pub port_speed_mbps: Option<i64>,
    pub network_type: Option<&'static str>,
    pub price: Price,
    pub original: Option<OriginalPrice>,
    pub initial: Option<InitialPrice>,
    pub promo: bool,
    pub flash: bool,
    pub keep: bool,
    pub active: bool,
    pub transferrable: bool,
    pub show_public: bool,
    pub owned_since: Option<Date>,
    /// Unique, in the order first sent.
    pub labels: Vec<i64>,
    /// Canonical form, unique, in the order sent.
    pub ips: Vec<String>,
    pub notes: String,
}

impl ServerRequest {
    /// Every invalid field is reported at once, keyed by its request name
    /// (`disks.N.size_mb`, `ips.N` for list entries, zero-based).
    pub fn validate(self, mode: Mode) -> Result<ServerInput, FieldErrors> {
        let mut errs = FieldErrors::new();
        let mut fail = |key: &str, msg: &str| {
            errs.insert(key.to_owned(), msg.to_owned());
        };

        let hostname = match self.hostname.as_deref().map(str::trim) {
            None | Some("") => fail_none(&mut fail, "hostname", "required"),
            Some(h) if h.chars().count() > HOSTNAME_MAX_CHARS => {
                fail_none(&mut fail, "hostname", "must be at most 255 characters")
            }
            Some(h) if h.chars().any(char::is_control) => {
                fail_none(&mut fail, "hostname", "must not contain control characters")
            }
            Some(h) => Some(h.to_owned()),
        };
        let plan = short_text(&mut fail, "plan", self.plan);
        let cpu_model = short_text(&mut fail, "cpu_model", self.cpu_model);
        let notes = self.notes.unwrap_or_default();
        if notes.chars().count() > NOTES_MAX_CHARS {
            fail("notes", "must be at most 10000 characters");
        }

        let mut required =
            |key: &str, v: Option<i64>| v.or_else(|| fail_none(&mut fail, key, "required"));
        let provider_id = required("provider_id", self.provider_id);
        let location_id = required("location_id", self.location_id);
        let os_id = required("os_id", self.os_id);

        let virt = match self.virt.as_deref() {
            None => "kvm",
            Some(v) => one_of(&mut fail, "virt", &VIRT, v, "unknown virtualization type"),
        };
        let network_type = self.network_type.as_deref().map(|v| {
            one_of(
                &mut fail,
                "network_type",
                &NETWORK_TYPES,
                v,
                "unknown network type",
            )
        });
        let cpu_cores = in_range(&mut fail, "cpu_cores", self.cpu_cores, CPU_CORES_MAX);
        let ram_mb = in_range(&mut fail, "ram_mb", self.ram_mb, SIZE_MB_MAX);
        let bandwidth_mb = in_range(&mut fail, "bandwidth_mb", self.bandwidth_mb, SIZE_MB_MAX);
        let port_speed_mbps = in_range(
            &mut fail,
            "port_speed_mbps",
            self.port_speed_mbps,
            PORT_SPEED_MAX,
        );

        let mut disks = Vec::with_capacity(self.disks.len().min(MAX_DISKS));
        if self.disks.len() > MAX_DISKS {
            fail("disks", "at most 32 disks");
        } else {
            for (n, d) in self.disks.iter().enumerate() {
                let size_key = format!("disks.{n}.size_mb");
                let media_key = format!("disks.{n}.media");
                let size_mb = match d.size_mb {
                    None => fail_none(&mut fail, &size_key, "required"),
                    s => in_range(&mut fail, &size_key, s, SIZE_MB_MAX),
                };
                let media = match d.media.as_deref() {
                    None => fail_none(&mut fail, &media_key, "required"),
                    Some(m) => Some(one_of(&mut fail, &media_key, &MEDIA, m, "unknown media")),
                };
                if let (Some(size_mb), Some(media)) = (size_mb, media) {
                    disks.push(Disk { size_mb, media });
                }
            }
        }

        let mut labels: Vec<i64> = Vec::with_capacity(self.labels.len().min(MAX_LABELS));
        for id in self.labels {
            if !labels.contains(&id) {
                labels.push(id);
            }
        }
        if labels.len() > MAX_LABELS {
            fail("labels", "at most 64 labels");
        }

        let mut ips: Vec<String> = Vec::with_capacity(self.ips.len().min(MAX_IPS));
        if self.ips.len() > MAX_IPS {
            fail("ips", "at most 256 addresses");
        } else {
            for (n, raw) in self.ips.iter().enumerate() {
                match raw.parse::<IpAddr>() {
                    Err(_) => fail(&format!("ips.{n}"), "must be an IPv4 or IPv6 address"),
                    Ok(ip) => {
                        let ip = ip.to_string();
                        if ips.contains(&ip) {
                            fail(&format!("ips.{n}"), "duplicate");
                        } else {
                            ips.push(ip);
                        }
                    }
                }
            }
        }

        let owned_since = match self.owned_since.as_deref() {
            None => None,
            Some(s) => parse_date(s).or_else(|| {
                fail_none(
                    &mut fail,
                    "owned_since",
                    "must be a date written YYYY-MM-DD",
                )
            }),
        };

        let price = match (
            self.price_cents,
            self.currency.as_deref(),
            self.term.as_deref(),
        ) {
            (Some(cents), Some(currency), Some(term)) => {
                let p = Price::new(
                    cents,
                    currency,
                    term,
                    self.next_due_date.as_deref(),
                    self.auto_renew.unwrap_or(false),
                );
                merge(&mut errs, p)
            }
            (cents, currency, term) => {
                for (key, missing) in [
                    ("price_cents", cents.is_none()),
                    ("currency", currency.is_none()),
                    ("term", term.is_none()),
                ] {
                    if missing {
                        errs.insert(key.to_owned(), "required".to_owned());
                    }
                }
                None
            }
        };
        let original = merge(
            &mut errs,
            OriginalPrice::from_parts(
                self.original_price_cents,
                self.original_currency.as_deref(),
                self.original_term.as_deref(),
            ),
        )
        .flatten();
        let initial = match mode {
            Mode::Create => {
                if self.initial_price_cents.is_some() || self.initial_currency.is_some() {
                    errs.insert(
                        "initial_price_cents".to_owned(),
                        "set from the price on create".to_owned(),
                    );
                }
                price.as_ref().map(|p| InitialPrice {
                    price_cents: p.price_cents,
                    currency: p.currency.clone(),
                })
            }
            Mode::Update => merge(
                &mut errs,
                InitialPrice::from_parts(
                    self.initial_price_cents,
                    self.initial_currency.as_deref(),
                ),
            )
            .flatten(),
        };

        let (Some(hostname), Some(provider_id), Some(location_id), Some(os_id), Some(price)) =
            (hostname, provider_id, location_id, os_id, price)
        else {
            return Err(errs);
        };
        if !errs.is_empty() {
            return Err(errs);
        }
        let flash = self.flash.unwrap_or(false);
        Ok(ServerInput {
            hostname,
            plan,
            provider_id,
            location_id,
            os_id,
            virt,
            cpu_cores,
            cpu_model,
            ram_mb,
            disks,
            bandwidth_mb,
            port_speed_mbps,
            network_type,
            price,
            original,
            initial,
            // Flash implies Promo (SPEC-servers decision 11): set, never rejected.
            promo: flash || self.promo.unwrap_or(false),
            flash,
            keep: self.keep.unwrap_or(true),
            active: self.active.unwrap_or(true),
            transferrable: self.transferrable.unwrap_or(false),
            show_public: self.show_public.unwrap_or(false),
            owned_since,
            labels,
            ips,
            notes,
        })
    }
}

/// Records the error and yields `None`, so a match arm can fail in one expression.
fn fail_none<T>(fail: &mut impl FnMut(&str, &str), key: &str, msg: &str) -> Option<T> {
    fail(key, msg);
    None
}

/// Trimmed, ≤ [`TEXT_MAX_CHARS`]; empty → `None`.
fn short_text(fail: &mut impl FnMut(&str, &str), key: &str, v: Option<String>) -> Option<String> {
    let v = v.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
    if v.chars().count() > TEXT_MAX_CHARS {
        return fail_none(fail, key, "must be at most 128 characters");
    }
    Some(v.to_owned())
}

/// The matching `&'static` value; on no match the error is recorded and the first value returned
/// as a placeholder (validation fails anyway).
fn one_of(
    fail: &mut impl FnMut(&str, &str),
    key: &str,
    values: &[&'static str],
    v: &str,
    msg: &str,
) -> &'static str {
    values.iter().copied().find(|x| *x == v).unwrap_or_else(|| {
        fail(key, msg);
        values[0]
    })
}

/// `None` stays `None` (not set); a value outside `1..=max` is an error.
fn in_range(fail: &mut impl FnMut(&str, &str), key: &str, v: Option<i64>, max: i64) -> Option<i64> {
    match v {
        Some(n) if !(1..=max).contains(&n) => {
            fail(key, &format!("must be between 1 and {max}"));
            None
        }
        v => v,
    }
}

/// `Ok` value, or `None` with the errors merged in.
fn merge<T>(errs: &mut FieldErrors, r: Result<T, FieldErrors>) -> Option<T> {
    r.map_err(|e| errs.extend(e)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pricing::Term;

    fn base() -> ServerRequest {
        ServerRequest {
            hostname: Some("  web-1.example.com ".to_owned()),
            provider_id: Some(1),
            location_id: Some(2),
            os_id: Some(3),
            price_cents: Some(1250),
            currency: Some("EUR".to_owned()),
            term: Some("monthly".to_owned()),
            ..ServerRequest::default()
        }
    }

    fn ok(r: ServerRequest, mode: Mode) -> ServerInput {
        r.validate(mode).expect("valid request")
    }

    fn err(r: ServerRequest, mode: Mode) -> FieldErrors {
        r.validate(mode).expect_err("invalid request")
    }

    fn one(r: ServerRequest, key: &str, msg: &str) {
        let e = err(r, Mode::Update);
        assert_eq!(e.get(key).map(String::as_str), Some(msg), "{e:?}");
        assert_eq!(e.len(), 1, "{e:?}");
    }

    #[test]
    fn minimal_request_gets_the_defaults() {
        let s = ok(base(), Mode::Update);
        assert_eq!(s.hostname, "web-1.example.com");
        assert_eq!((s.provider_id, s.location_id, s.os_id), (1, 2, 3));
        assert_eq!(s.virt, "kvm");
        assert_eq!(s.price.price_cents, 1250);
        assert_eq!(s.price.term, Term::Monthly);
        assert!(!s.price.auto_renew);
        assert_eq!((s.original.clone(), s.initial.clone()), (None, None));
        assert!(s.keep && s.active);
        assert!(!(s.promo || s.flash || s.transferrable || s.show_public));
        assert_eq!(s.notes, "");
        assert!(s.disks.is_empty() && s.labels.is_empty() && s.ips.is_empty());
        assert_eq!((s.plan, s.cpu_model, s.network_type), (None, None, None));
    }

    #[test]
    fn full_request_round_trips() {
        let r = ServerRequest {
            plan: Some(" VPS L ".to_owned()),
            virt: Some("semi_dedicated".to_owned()),
            cpu_cores: Some(8),
            cpu_model: Some("EPYC 9654".to_owned()),
            ram_mb: Some(16 * 1024),
            disks: vec![
                DiskRequest {
                    size_mb: Some(512 * 1024),
                    media: Some("nvme".to_owned()),
                },
                DiskRequest {
                    size_mb: Some(4 << 20),
                    media: Some("hdd".to_owned()),
                },
            ],
            bandwidth_mb: Some(10 << 20),
            port_speed_mbps: Some(10_000),
            network_type: Some("ipv4_nat_ipv6".to_owned()),
            next_due_date: Some("2027-03-31".to_owned()),
            auto_renew: Some(true),
            original_price_cents: Some(2500),
            original_currency: Some("EUR".to_owned()),
            original_term: Some("monthly".to_owned()),
            promo: Some(true),
            keep: Some(false),
            active: Some(false),
            transferrable: Some(true),
            show_public: Some(true),
            owned_since: Some("2024-02-29".to_owned()),
            labels: vec![7, 5],
            ips: vec!["203.0.113.4".to_owned(), "2001:db8::1".to_owned()],
            notes: Some("  line 1\nline 2  ".to_owned()),
            ..base()
        };
        let s = ok(r, Mode::Update);
        assert_eq!(s.plan.as_deref(), Some("VPS L"));
        assert_eq!(s.virt, "semi_dedicated");
        assert_eq!((s.cpu_cores, s.ram_mb), (Some(8), Some(16384)));
        assert_eq!(s.cpu_model.as_deref(), Some("EPYC 9654"));
        assert_eq!(
            s.disks,
            [
                Disk {
                    size_mb: 524_288,
                    media: "nvme"
                },
                Disk {
                    size_mb: 4_194_304,
                    media: "hdd"
                }
            ]
        );
        assert_eq!(
            (s.bandwidth_mb, s.port_speed_mbps),
            (Some(10_485_760), Some(10_000))
        );
        assert_eq!(s.network_type, Some("ipv4_nat_ipv6"));
        assert_eq!(s.price.due_day, Some(31));
        assert!(s.price.auto_renew);
        assert_eq!(s.original.map(|o| o.price_cents), Some(2500));
        assert!(s.promo && !s.flash && !s.keep && !s.active && s.transferrable && s.show_public);
        assert_eq!(s.owned_since, Some(time::macros::date!(2024 - 02 - 29)));
        assert_eq!(s.labels, [7, 5]);
        assert_eq!(s.ips, ["203.0.113.4", "2001:db8::1"]);
        assert_eq!(s.notes, "  line 1\nline 2  ", "notes are kept as typed");
    }

    #[test]
    fn hostname_rules() {
        for missing in [None, Some(""), Some("   ")] {
            let r = ServerRequest {
                hostname: missing.map(str::to_owned),
                ..base()
            };
            one(r, "hostname", "required");
        }
        let max = "a".repeat(HOSTNAME_MAX_CHARS);
        let r = ServerRequest {
            hostname: Some(max.clone()),
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).hostname, max);
        let r = ServerRequest {
            hostname: Some("ä".repeat(HOSTNAME_MAX_CHARS + 1)),
            ..base()
        };
        one(r, "hostname", "must be at most 255 characters");
        let r = ServerRequest {
            hostname: Some("web\u{0}1".to_owned()),
            ..base()
        };
        one(r, "hostname", "must not contain control characters");
    }

    #[test]
    fn plan_and_cpu_model_are_trimmed_and_empty_is_null() {
        let r = ServerRequest {
            plan: Some("   ".to_owned()),
            cpu_model: Some(String::new()),
            ..base()
        };
        let s = ok(r, Mode::Update);
        assert_eq!((s.plan, s.cpu_model), (None, None));
        let r = ServerRequest {
            plan: Some("p".repeat(TEXT_MAX_CHARS + 1)),
            cpu_model: Some(format!(" {} ", "c".repeat(TEXT_MAX_CHARS))),
            ..base()
        };
        one(r, "plan", "must be at most 128 characters");
    }

    #[test]
    fn notes_limit() {
        let r = ServerRequest {
            notes: Some("n".repeat(NOTES_MAX_CHARS)),
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).notes.len(), NOTES_MAX_CHARS);
        let r = ServerRequest {
            notes: Some("n".repeat(NOTES_MAX_CHARS + 1)),
            ..base()
        };
        one(r, "notes", "must be at most 10000 characters");
    }

    #[test]
    fn catalog_ids_are_required() {
        let r = ServerRequest {
            provider_id: None,
            location_id: None,
            os_id: None,
            ..base()
        };
        let e = err(r, Mode::Create);
        for key in ["provider_id", "location_id", "os_id"] {
            assert_eq!(e.get(key).map(String::as_str), Some("required"), "{key}");
        }
        assert_eq!(e.len(), 3);
    }

    #[test]
    fn enums() {
        for v in VIRT {
            let r = ServerRequest {
                virt: Some(v.to_owned()),
                ..base()
            };
            assert_eq!(ok(r, Mode::Update).virt, v);
        }
        for v in NETWORK_TYPES {
            let r = ServerRequest {
                network_type: Some(v.to_owned()),
                ..base()
            };
            assert_eq!(ok(r, Mode::Update).network_type, Some(v));
        }
        let r = ServerRequest {
            virt: Some("KVM".to_owned()),
            ..base()
        };
        one(r, "virt", "unknown virtualization type");
        let r = ServerRequest {
            network_type: Some("ipv5".to_owned()),
            ..base()
        };
        one(r, "network_type", "unknown network type");
    }

    #[test]
    fn number_ranges() {
        type Set = fn(&mut ServerRequest, i64);
        let cases: [(&str, i64, Set); 4] = [
            ("cpu_cores", CPU_CORES_MAX, |r, v| r.cpu_cores = Some(v)),
            ("ram_mb", SIZE_MB_MAX, |r, v| r.ram_mb = Some(v)),
            ("bandwidth_mb", SIZE_MB_MAX, |r, v| r.bandwidth_mb = Some(v)),
            ("port_speed_mbps", PORT_SPEED_MAX, |r, v| {
                r.port_speed_mbps = Some(v)
            }),
        ];
        for (key, max, set) in cases {
            for good in [1, max] {
                let mut r = base();
                set(&mut r, good);
                assert!(r.validate(Mode::Update).is_ok(), "{key} {good}");
            }
            for bad in [0, -1, max + 1] {
                let mut r = base();
                set(&mut r, bad);
                one(r, key, &format!("must be between 1 and {max}"));
            }
        }
    }

    #[test]
    fn disk_rules() {
        let disk = |size: Option<i64>, media: Option<&str>| DiskRequest {
            size_mb: size,
            media: media.map(str::to_owned),
        };
        for m in MEDIA {
            let r = ServerRequest {
                disks: vec![disk(Some(SIZE_MB_MAX), Some(m))],
                ..base()
            };
            assert_eq!(ok(r, Mode::Update).disks[0].media, m);
        }
        let r = ServerRequest {
            disks: vec![
                disk(Some(1), Some("ssd")),
                disk(None, Some("ssd")),
                disk(Some(SIZE_MB_MAX + 1), None),
                disk(Some(1), Some("tape")),
            ],
            ..base()
        };
        let e = err(r, Mode::Update);
        let get = |k: &str| e.get(k).map(String::as_str);
        assert_eq!(get("disks.1.size_mb"), Some("required"));
        assert_eq!(
            get("disks.2.size_mb"),
            Some("must be between 1 and 1099511627776")
        );
        assert_eq!(get("disks.2.media"), Some("required"));
        assert_eq!(get("disks.3.media"), Some("unknown media"));
        assert_eq!(e.len(), 4, "{e:?}");

        let r = ServerRequest {
            disks: vec![disk(Some(1), Some("ssd")); MAX_DISKS],
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).disks.len(), MAX_DISKS);
        let r = ServerRequest {
            disks: vec![disk(Some(1), Some("ssd")); MAX_DISKS + 1],
            ..base()
        };
        one(r, "disks", "at most 32 disks");
    }

    #[test]
    fn labels_are_deduplicated_in_order_and_capped() {
        let r = ServerRequest {
            labels: vec![4, 2, 4, 9, 2],
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).labels, [4, 2, 9]);
        let mut many: Vec<i64> = (1..=MAX_LABELS as i64).collect();
        many.push(1);
        let r = ServerRequest {
            labels: many,
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).labels.len(), MAX_LABELS);
        let r = ServerRequest {
            labels: (1..=MAX_LABELS as i64 + 1).collect(),
            ..base()
        };
        one(r, "labels", "at most 64 labels");
    }

    #[test]
    fn ips_are_canonical_and_unique() {
        let r = ServerRequest {
            ips: vec![
                "2001:DB8:0::1".to_owned(),
                "198.51.100.7".to_owned(),
                "::ffff:192.0.2.1".to_owned(),
            ],
            ..base()
        };
        assert_eq!(
            ok(r, Mode::Update).ips,
            ["2001:db8::1", "198.51.100.7", "::ffff:192.0.2.1"]
        );

        let r = ServerRequest {
            ips: vec![
                "2001:db8::1".to_owned(),
                "203.0.113.4".to_owned(),
                "10.0.0.1".to_owned(),
                "2001:DB8:0::1".to_owned(),
            ],
            ..base()
        };
        one(r, "ips.3", "duplicate");
    }

    #[test]
    fn ips_reject_anything_but_a_bare_address() {
        for bad in [
            "",
            " 203.0.113.4",
            "203.0.113.4/32",
            "203.0.113.4:22",
            "[2001:db8::1]:22",
            "fe80::1%eth0",
            "2001:db8::/64",
            "203.0.113",
            "example.com",
            "010.0.0.1",
        ] {
            let r = ServerRequest {
                ips: vec!["192.0.2.9".to_owned(), bad.to_owned()],
                ..base()
            };
            one(r, "ips.1", "must be an IPv4 or IPv6 address");
        }
        let r = ServerRequest {
            ips: (0..MAX_IPS)
                .map(|n| format!("10.0.{}.{}", n / 256, n % 256))
                .collect(),
            ..base()
        };
        assert_eq!(ok(r, Mode::Update).ips.len(), MAX_IPS);
        let r = ServerRequest {
            ips: (0..=MAX_IPS)
                .map(|n| format!("10.0.{}.{}", n / 256, n % 256))
                .collect(),
            ..base()
        };
        one(r, "ips", "at most 256 addresses");
    }

    #[test]
    fn owned_since_is_a_date_or_null() {
        let r = ServerRequest {
            owned_since: Some("2024-13-01".to_owned()),
            ..base()
        };
        one(r, "owned_since", "must be a date written YYYY-MM-DD");
    }

    #[test]
    fn flash_implies_promo_without_an_error() {
        let r = ServerRequest {
            flash: Some(true),
            promo: Some(false),
            ..base()
        };
        let s = ok(r, Mode::Create);
        assert!(s.flash && s.promo);
    }

    #[test]
    fn price_errors_use_the_api_names() {
        let r = ServerRequest {
            price_cents: Some(-1),
            currency: Some("eur".to_owned()),
            original_price_cents: Some(100),
            ..base()
        };
        let e = err(r, Mode::Update);
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "currency",
                "original_currency",
                "original_term",
                "price_cents"
            ]
        );

        let r = ServerRequest {
            price_cents: None,
            currency: None,
            term: None,
            ..base()
        };
        let e = err(r, Mode::Update);
        for key in ["price_cents", "currency", "term"] {
            assert_eq!(e.get(key).map(String::as_str), Some("required"), "{key}");
        }
        assert_eq!(e.len(), 3);
    }

    #[test]
    fn create_copies_the_price_into_the_initial_price() {
        let s = ok(base(), Mode::Create);
        assert_eq!(
            s.initial,
            Some(InitialPrice {
                price_cents: 1250,
                currency: "EUR".to_owned(),
            })
        );
    }

    #[test]
    fn create_refuses_an_initial_price() {
        for (cents, currency) in [
            (Some(900), Some("EUR")),
            (Some(900), None),
            (None, Some("EUR")),
        ] {
            let r = ServerRequest {
                initial_price_cents: cents,
                initial_currency: currency.map(str::to_owned),
                ..base()
            };
            let e = err(r, Mode::Create);
            assert_eq!(
                e.get("initial_price_cents").map(String::as_str),
                Some("set from the price on create")
            );
            assert_eq!(e.len(), 1, "{e:?}");
        }
    }

    #[test]
    fn update_takes_the_initial_price_as_sent() {
        let r = ServerRequest {
            initial_price_cents: Some(900),
            initial_currency: Some("USD".to_owned()),
            ..base()
        };
        assert_eq!(
            ok(r, Mode::Update).initial,
            Some(InitialPrice {
                price_cents: 900,
                currency: "USD".to_owned(),
            })
        );
        let r = ServerRequest {
            initial_price_cents: Some(900),
            ..base()
        };
        let e = err(r, Mode::Update);
        assert!(e.contains_key("initial_currency"), "{e:?}");
    }

    #[test]
    fn reports_every_invalid_field_at_once() {
        let r = ServerRequest {
            hostname: None,
            os_id: None,
            virt: Some("xen".to_owned()),
            cpu_cores: Some(0),
            ips: vec!["nope".to_owned()],
            term: Some("weekly".to_owned()),
            ..base()
        };
        let e = err(r, Mode::Create);
        let keys: Vec<&str> = e.keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            ["cpu_cores", "hostname", "ips.0", "os_id", "term", "virt"]
        );
    }

    #[test]
    fn deserializes_a_request_body_and_ignores_unknown_fields() {
        let r: ServerRequest = serde_json::from_str(
            r#"{"hostname":"h","provider_id":1,"location_id":2,"os_id":3,"price_cents":5,
                "currency":"USD","term":"annual","plan":null,"disks":[{"size_mb":10,"media":"ssd"}],
                "labels":[1],"ips":["::1"],"id":99,"provider":{"id":1,"name":"x"},"monthly_cents":1}"#,
        )
        .expect("parses");
        let s = ok(r, Mode::Create);
        assert_eq!(s.disks.len(), 1);
        assert_eq!(s.ips, ["::1"]);
    }
}
