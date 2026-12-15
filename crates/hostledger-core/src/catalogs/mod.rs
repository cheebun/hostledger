//! Providers, locations, OS and labels: four name lists that services pick from (SPEC-catalogs).

pub mod handlers;
pub mod repo;
pub mod usage;

/// Which catalog. The SQL table name comes only from here, never from the request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Providers,
    Locations,
    Os,
    Labels,
}

impl Kind {
    pub const ALL: [Kind; 4] = [Kind::Providers, Kind::Locations, Kind::Os, Kind::Labels];

    /// The table name, which is also the path segment and the key in `GET /api/catalogs`.
    pub fn table(self) -> &'static str {
        match self {
            Kind::Providers => "providers",
            Kind::Locations => "locations",
            Kind::Os => "os",
            Kind::Labels => "labels",
        }
    }

    pub fn parse(segment: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.table() == segment)
    }
}

pub const NAME_MAX_CHARS: usize = 64;

/// A validated entry name: trimmed as typed, plus the lower-cased key that makes it unique.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Name {
    pub name: String,
    pub key: String,
}

impl Name {
    /// `Err` holds the `fields.name` message.
    pub fn parse(raw: &str) -> Result<Name, &'static str> {
        let name = raw.trim();
        if name.is_empty() {
            return Err("required");
        }
        if name.chars().count() > NAME_MAX_CHARS {
            return Err("must be at most 64 characters");
        }
        if name.chars().any(char::is_control) {
            return Err("must not contain control characters");
        }
        Ok(Name {
            name: name.to_owned(),
            key: name.to_lowercase(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_round_trip() {
        for k in Kind::ALL {
            assert_eq!(Kind::parse(k.table()), Some(k));
        }
        for bad in ["", "Providers", "provider", "os ", "servers"] {
            assert_eq!(Kind::parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn names() {
        let n = Name::parse("  Ärzte Hetzner ").unwrap();
        assert_eq!(n.name, "Ärzte Hetzner");
        assert_eq!(n.key, "ärzte hetzner");
        assert!(Name::parse(&"é".repeat(64)).is_ok());
        assert_eq!(
            Name::parse(&"é".repeat(65)),
            Err("must be at most 64 characters")
        );
        assert_eq!(Name::parse(" \t\n"), Err("required"));
        assert_eq!(
            Name::parse("a\u{1b}b"),
            Err("must not contain control characters")
        );
    }
}
