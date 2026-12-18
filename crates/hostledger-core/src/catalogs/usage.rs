//! Who references catalog entries. Each later module (servers, services) adds its foreign-key
//! columns to [`REFS`]; `used` counts and the delete guard read the registry.

use super::Kind;

/// A column in `table` holding an id of a `kind` entry. Both names are spliced into SQL, so they
/// must be compile-time constants, never request data.
#[derive(Debug, Clone, Copy)]
pub struct Usage {
    pub kind: Kind,
    pub table: &'static str,
    pub column: &'static str,
}

pub static REFS: &[Usage] = &[
    Usage {
        kind: Kind::Providers,
        table: "servers",
        column: "provider_id",
    },
    Usage {
        kind: Kind::Locations,
        table: "servers",
        column: "location_id",
    },
    Usage {
        kind: Kind::Os,
        table: "servers",
        column: "os_id",
    },
    Usage {
        kind: Kind::Labels,
        table: "server_labels",
        column: "label_id",
    },
    Usage {
        kind: Kind::Providers,
        table: "domains",
        column: "registrar_id",
    },
    Usage {
        kind: Kind::Providers,
        table: "misc_services",
        column: "provider_id",
    },
    Usage {
        kind: Kind::Labels,
        table: "domain_labels",
        column: "label_id",
    },
    Usage {
        kind: Kind::Labels,
        table: "misc_labels",
        column: "label_id",
    },
];
