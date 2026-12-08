//! Command line: `serve` (the default) and `version` / `--version`.

use clap::{Parser, Subcommand};

/// Set at build time via `HOSTLEDGER_VERSION`; `dev` otherwise.
pub const VERSION: &str = match option_env!("HOSTLEDGER_VERSION") {
    Some(v) => v,
    None => "dev",
};

#[derive(Parser)]
#[command(name = "hostledger-core", version = VERSION, about = "Self-hosted hosting and domain ledger")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Command>,
}

#[derive(Subcommand)]
pub enum Command {
    /// Run the HTTP server (default)
    Serve,
    /// Print the build version
    Version,
}
