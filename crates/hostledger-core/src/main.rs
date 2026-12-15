mod cli;

use std::io::IsTerminal;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, bail};
use clap::Parser;
use cli::{Cli, Command};
use hostledger_core::auth::{self, password, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use hostledger_core::pricing;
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
        Some(Command::Passwd) => passwd_cmd().await,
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
    let cfg = Arc::new(cfg);
    // Before migrating: a bad HOSTLEDGER_DASHBOARD_DIR must not touch the DB.
    let state = AppState::new(db.clone(), cfg.clone()).context("loading the dashboard")?;
    db.migrate().await.context("running migrations")?;
    if let Some(generated) = auth::ensure_admin(&db, &cfg)
        .await
        .context("creating the admin account")?
    {
        // stderr, not tracing: shown once on the console, kept out of the structured log.
        eprintln!(
            "hostledger: created the admin account\n  email:    {}\n  password: {generated}\n\
             Change it with `hostledger-core passwd` or in Settings.",
            users::normalize_email(&cfg.admin_email)
        );
    }
    let mut term = signal(SignalKind::terminate()).context("installing SIGTERM handler")?;
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    tracing::info!(addr = %listener.local_addr()?, "listening");

    // After migrations; neither job holds up the listener or /healthz.
    let jobs = pricing::scheduler::spawn(&state);
    let app = http::router(state);
    let shutdown = async move {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
        tracing::info!("shutdown signal received, draining");
    };
    let served = http::serve(listener, app, shutdown, DRAIN_TIMEOUT).await;
    jobs.stop().await;
    served?;
    tracing::info!("server stopped");
    Ok(())
}

async fn passwd_cmd() -> ExitCode {
    let cfg = match Config::from_env() {
        Ok(cfg) => cfg,
        Err(e) => {
            eprintln!("configuration error: {e}");
            return ExitCode::FAILURE;
        }
    };
    // DbError messages are password-redacted.
    let db = match Db::connect(&cfg.database_url, DB_STARTUP_TIMEOUT).await {
        Ok(db) => db,
        Err(e) => {
            eprintln!("passwd: connecting to database: {e}");
            return ExitCode::FAILURE;
        }
    };
    let result = passwd(&db).await;
    db.close().await;
    match result {
        Ok(()) => {
            eprintln!("password changed; every session has been signed out");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("passwd: {e:#}");
            ExitCode::FAILURE
        }
    }
}

/// Never takes the password from argv: it would show up in `ps` and shell history.
async fn passwd(db: &Db) -> anyhow::Result<()> {
    db.migrate().await.context("running migrations")?;
    let Some(user) = users::owner(db).await.context("reading the account")? else {
        bail!("no account exists yet; start the server once to create it");
    };
    let mut stdin = std::io::stdin().lock();
    if stdin.is_terminal() {
        eprint!("New password for {}: ", user.email);
    }
    // shortcut: input is echoed on a TTY; add no-echo prompting if a dependency is approved
    let mut line = String::new();
    std::io::BufRead::read_line(&mut stdin, &mut line).context("reading stdin")?;
    let new = line
        .strip_suffix('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .unwrap_or(&line);
    if !password::LENGTH_BYTES.contains(&new.len()) {
        bail!("the password must be between 8 and 72 bytes long");
    }
    let hash = password::hash(new.to_owned()).await?;
    users::set_password(db, user.id, &hash)
        .await
        .context("storing the password")?;
    Ok(())
}
