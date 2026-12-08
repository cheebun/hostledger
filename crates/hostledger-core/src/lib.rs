//! hostledger-core library crate: everything except the CLI entry point,
//! so integration tests in `tests/` can reach the modules.

pub mod config;
pub mod db;
pub mod http;
