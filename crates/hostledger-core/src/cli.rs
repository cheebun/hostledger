//! Command line: `serve` (the default), `passwd`, and `version` / `--version`.

use clap::{Parser, Subcommand};
use hostledger_core::VERSION;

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
    /// Set the owner's password from one line of stdin and sign out every session
    Passwd,
    /// Print the build version
    Version,
}
