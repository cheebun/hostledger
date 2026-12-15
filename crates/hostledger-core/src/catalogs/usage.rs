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

/// Empty until servers / services exist.
pub static REFS: &[Usage] = &[];
