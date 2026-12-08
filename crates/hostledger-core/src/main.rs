mod cli;

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use clap::Parser;
use cli::{Cli, Command};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use tokio::signal::unix::{SignalKind, signal};
use tracing_subscriber::EnvFilter;

const DB_STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const DRAIN_TIMEOUT: Duration = Duration::from_secs(10);

#[tokio::main]
async fn main() -> ExitCode {
    // Usage errors exit 2 and `--version` exits 0 inside `parse`.
    match Cli::parse().command {
        Some(Command::Version) => {
            println!("hostledger-core {}", hostledger_core::VERSION);
            ExitCode::SUCCESS
        }
        Some(Command::Serve) | None => serve_cmd().await,
    }
}

async fn serve_cmd() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    // Config errors never echo secrets.
    let cfg = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(e) => {
            eprintln!("configuration error: {e}");
            return ExitCode::FAILURE;
        }
    };
    match run(cfg).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            tracing::error!("{e:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run(cfg: Config) -> anyhow::Result<()> {
    // DbError messages are password-redacted.
    let db = Db::connect(&cfg.database_url, DB_STARTUP_TIMEOUT)
        .await
        .context("connecting to database")?;
    tracing::info!(backend = ?db.backend, "database connected");
    let result = serve(db.clone(), cfg).await;
    db.close().await;
    result
}

async fn serve(db: Db, cfg: Config) -> anyhow::Result<()> {
    let addr = cfg.addr;
    // Before migrating: a bad HOSTLEDGER_DASHBOARD_DIR must not touch the DB.
    let state = AppState::new(db.clone(), Arc::new(cfg)).context("loading the dashboard")?;
    db.migrate().await.context("running migrations")?;
    let mut term = signal(SignalKind::terminate()).context("installing SIGTERM handler")?;
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    tracing::info!(addr = %listener.local_addr()?, "listening");

    let app = http::router(state);
    let shutdown = async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
        tracing::info!("shutdown signal received, draining");
    };
    http::serve(listener, app, shutdown, DRAIN_TIMEOUT).await?;
    tracing::info!("server stopped");
    Ok(())
}
