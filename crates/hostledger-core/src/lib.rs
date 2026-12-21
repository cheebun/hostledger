//! hostledger-core library crate: everything except the CLI entry point,
//! so integration tests in `tests/` can reach the modules.

/// Set at build time via `HOSTLEDGER_VERSION`; `dev` otherwise. Printed by `version`, served by `/api/version`.
pub const VERSION: &str = match option_env!("HOSTLEDGER_VERSION") {
    Some(v) => v,
    None => "dev",
};

pub mod attach;
pub mod auth;
pub mod catalogs;
pub mod common;
pub mod config;
pub mod db;
pub mod domains;
pub mod extras;
pub mod http;
pub mod misc;
pub mod outbound;
pub mod pricing;
pub mod servers;
