//! auth Task 1: users table, first-run admin, imported bcrypt hashes, `passwd`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use hostledger_core::auth::{ensure_admin, password, users};
use hostledger_core::config::Config;
use hostledger_core::db::Db;

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-auth-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn url(&self) -> String {
        format!("sqlite://{}", self.0.join("t.db").display())
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn sqlite(tmp: &TempDir) -> Result<Db, Box<dyn std::error::Error>> {
    let db = Db::connect(&tmp.url(), Duration::from_secs(2)).await?;
    db.migrate().await?;
    Ok(db)
}

fn config(vars: &[(&str, &str)]) -> Result<Config, Box<dyn std::error::Error>> {
    Ok(Config::from_lookup(|k| {
        vars.iter()
            .find(|(n, _)| *n == k)
            .map(|(_, v)| (*v).to_owned())
    })?)
}

async fn verifies(db: &Db, pw: &str) -> Result<bool, Box<dyn std::error::Error>> {
    let user = users::owner(db).await?.ok_or("no user")?;
    Ok(password::verify(pw.to_owned(), user.password_hash).await?)
}

async fn insert_session(db: &Db, user_id: i64, token_hash: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) \
         VALUES ($1, $2, 'csrf', 0, 9999999999)",
    )
    .bind(token_hash)
    .bind(user_id)
    .execute(&db.pool)
    .await?;
    Ok(())
}

async fn session_count(db: &Db) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM sessions")
        .fetch_one(&db.pool)
        .await
}

// --- scenarios, shared by the SQLite tests and the PG suite ---------------------------------

async fn admin_from_env(db: &Db) -> TestResult {
    let cfg = config(&[
        ("HOSTLEDGER_ADMIN_EMAIL", "  Owner@Example.COM "),
        ("HOSTLEDGER_ADMIN_PASSWORD", "env-password-1"),
    ])?;
    assert_eq!(ensure_admin(db, &cfg).await?, None, "nothing to print");
    assert_eq!(users::count(db).await?, 1);
    let user = users::find_by_email(db, "OWNER@example.com ")
        .await?
        .ok_or("lookup is trimmed and case-insensitive")?;
    assert_eq!(user.email, "owner@example.com");
    assert!(user.password_hash.starts_with("$2b$12$"));
    assert!(verifies(db, "env-password-1").await?);
    assert!(!verifies(db, "env-password-2").await?);
    Ok(())
}

async fn admin_generated(db: &Db) -> TestResult {
    let pw = ensure_admin(db, &config(&[])?)
        .await?
        .ok_or("password generated")?;
    assert_eq!(pw.len(), 20);
    assert!(users::find_by_email(db, "admin@localhost").await?.is_some());
    assert!(verifies(db, &pw).await?);
    // Printed once only: a second start has nothing to report.
    assert_eq!(ensure_admin(db, &config(&[])?).await?, None);
    Ok(())
}

async fn second_start_ignores_env(db: &Db) -> TestResult {
    ensure_admin(
        db,
        &config(&[("HOSTLEDGER_ADMIN_PASSWORD", "first-password")])?,
    )
    .await?;
    let changed = config(&[
        ("HOSTLEDGER_ADMIN_EMAIL", "other@example.com"),
        ("HOSTLEDGER_ADMIN_PASSWORD", "second-password"),
    ])?;
    assert_eq!(ensure_admin(db, &changed).await?, None);
    assert_eq!(users::count(db).await?, 1);
    assert!(
        users::find_by_email(db, "other@example.com")
            .await?
            .is_none()
    );
    assert!(verifies(db, "first-password").await?);
    assert!(
        !verifies(db, "second-password").await?,
        "env password must not work"
    );
    Ok(())
}

async fn concurrent_first_start(db: &Db) -> TestResult {
    let cfg = config(&[])?;
    let (a, b) = tokio::join!(ensure_admin(db, &cfg), ensure_admin(db, &cfg));
    let printed = [a?, b?].into_iter().flatten().collect::<Vec<_>>();
    assert_eq!(users::count(db).await?, 1);
    assert_eq!(printed.len(), 1, "exactly the winner prints its password");
    assert!(verifies(db, &printed[0]).await?);
    Ok(())
}

async fn set_password_drops_sessions(db: &Db) -> TestResult {
    ensure_admin(
        db,
        &config(&[("HOSTLEDGER_ADMIN_PASSWORD", "old-password")])?,
    )
    .await?;
    let user = users::owner(db).await?.ok_or("no user")?;
    insert_session(db, user.id, "a").await?;
    insert_session(db, user.id, "b").await?;
    let hash = password::hash("new-password".to_owned()).await?;
    users::set_password(db, user.id, &hash).await?;
    assert_eq!(session_count(db).await?, 0);
    assert!(verifies(db, "new-password").await?);
    assert!(!verifies(db, "old-password").await?);
    Ok(())
}

async fn reset(db: &Db) -> Result<(), sqlx::Error> {
    // Cascades to sessions and api_tokens.
    sqlx::query("DELETE FROM users").execute(&db.pool).await?;
    Ok(())
}

// --- SQLite: one temp file per test ---------------------------------------------------------

macro_rules! sqlite_test {
    ($name:ident, $scenario:ident) => {
        #[tokio::test]
        async fn $name() -> TestResult {
            let tmp = TempDir::new(stringify!($name));
            let db = sqlite(&tmp).await?;
            let result = $scenario(&db).await;
            db.close().await;
            result
        }
    };
}

sqlite_test!(first_run_with_env_password, admin_from_env);
sqlite_test!(first_run_generates_password, admin_generated);
sqlite_test!(second_start_ignores_env_values, second_start_ignores_env);
sqlite_test!(
    concurrent_first_start_creates_one_user,
    concurrent_first_start
);
sqlite_test!(
    set_password_signs_out_everywhere,
    set_password_drops_sessions
);

/// The scenarios share one database, so they run in sequence here.
#[tokio::test]
async fn pg_users_suite() -> TestResult {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipping PG test: TEST_DATABASE_URL is unset");
        return Ok(());
    };
    let db = Db::connect(&url, Duration::from_secs(10)).await?;
    let result = async {
        db.migrate().await?;
        reset(&db).await?;
        admin_from_env(&db).await?;
        reset(&db).await?;
        admin_generated(&db).await?;
        reset(&db).await?;
        second_start_ignores_env(&db).await?;
        reset(&db).await?;
        concurrent_first_start(&db).await?;
        reset(&db).await?;
        set_password_drops_sessions(&db).await?;
        reset(&db).await?;
        TestResult::Ok(())
    }
    .await;
    db.close().await;
    result
}

// --- hashes from other bcrypt implementations -----------------------------------------------

#[tokio::test]
async fn imported_2y_and_2a_hashes_verify() -> TestResult {
    let cases = [
        // `$2y$`: Apache `htpasswd -bnBC 10 x 'correct horse 2y'` (APR util, 2.4 on macOS).
        (
            "correct horse 2y",
            "$2y$10$MuISPOAekz2fYEia6IqNzO10xB2wxa/STzdrLHa3xQHQ/TCwwsv4K",
        ),
        // `$2a$`: published test vector from Openwall's crypt_blowfish (wrapper.c, "U*U").
        (
            "U*U",
            "$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW",
        ),
    ];
    for (pw, hash) in cases {
        assert!(
            password::verify(pw.to_owned(), hash.to_owned()).await?,
            "{hash}"
        );
        assert!(
            !password::verify(format!("{pw}!"), hash.to_owned()).await?,
            "{hash}"
        );
    }
    Ok(())
}

// --- the binary: first-run output and `passwd` ----------------------------------------------

/// A command for the built binary, isolated from any `.env` and admin env of the caller.
fn bin(tmp: &TempDir, args: &[&str]) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_hostledger-core"));
    cmd.args(args)
        .current_dir(&tmp.0)
        .env("DATABASE_URL", tmp.url())
        .env_remove("HOSTLEDGER_ADMIN_EMAIL")
        .env_remove("HOSTLEDGER_ADMIN_PASSWORD")
        .env_remove("HOSTLEDGER_DASHBOARD_DIR")
        // Never reach the real rate source from a test.
        .env("HOSTLEDGER_RATES_URL", "")
        .env_remove("RUST_LOG");
    cmd
}

/// Runs `serve` until it listens, then kills it. Returns (stdout = tracing log, stderr).
fn serve_once(
    tmp: &TempDir,
    admin_password: Option<&str>,
) -> Result<(String, String), Box<dyn std::error::Error>> {
    let out_path = tmp.0.join("stdout.log");
    let err_path = tmp.0.join("stderr.log");
    let mut cmd = bin(tmp, &["serve"]);
    cmd.env("HOSTLEDGER_ADDR", "127.0.0.1:0")
        .stdout(std::fs::File::create(&out_path)?)
        .stderr(std::fs::File::create(&err_path)?);
    if let Some(pw) = admin_password {
        cmd.env("HOSTLEDGER_ADMIN_PASSWORD", pw);
    }
    let mut child = cmd.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(60);
    let listening = loop {
        if std::fs::read_to_string(&out_path)?.contains("listening") {
            break true;
        }
        if child.try_wait()?.is_some() || Instant::now() > deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let _ = child.kill();
    child.wait()?;
    let (out, err) = (
        std::fs::read_to_string(&out_path)?,
        std::fs::read_to_string(&err_path)?,
    );
    assert!(
        listening,
        "server did not start\nstdout:\n{out}\nstderr:\n{err}"
    );
    Ok((out, err))
}

fn printed_password(stderr: &str) -> Option<&str> {
    stderr
        .lines()
        .find_map(|l| l.trim_start().strip_prefix("password: "))
}

#[tokio::test]
async fn serve_prints_generated_password_once_on_stderr() -> TestResult {
    let tmp = TempDir::new("serve-generated");
    let (log, err) = serve_once(&tmp, None)?;
    let pw = printed_password(&err).ok_or(format!("no password line in:\n{err}"))?;
    assert_eq!(pw.len(), 20);
    assert!(err.contains("admin@localhost"), "{err}");
    assert!(err.contains("hostledger-core passwd"), "{err}");
    assert!(!log.contains(pw), "password leaked into the log:\n{log}");

    let db = sqlite(&tmp).await?;
    let ok = verifies(&db, pw).await;
    db.close().await;
    assert!(ok?);

    let (log2, err2) = serve_once(&tmp, Some("ignored-env-password"))?;
    assert!(printed_password(&err2).is_none(), "printed twice:\n{err2}");
    assert!(!log2.contains("ignored-env-password") && !err2.contains("ignored-env-password"));
    Ok(())
}

#[tokio::test]
async fn serve_with_env_password_prints_and_logs_no_secret() -> TestResult {
    let tmp = TempDir::new("serve-env");
    let (log, err) = serve_once(&tmp, Some("env-secret-pw"))?;
    assert!(printed_password(&err).is_none(), "{err}");
    assert!(!log.contains("env-secret-pw") && !err.contains("env-secret-pw"));
    Ok(())
}

fn passwd(tmp: &TempDir, stdin: &[u8]) -> Result<Output, Box<dyn std::error::Error>> {
    let mut child = bin(tmp, &["passwd"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child.stdin.take().ok_or("stdin")?.write_all(stdin)?;
    Ok(child.wait_with_output()?)
}

/// A DB holding the owner (password `old-password`) and two sessions.
async fn seeded(tmp: &TempDir) -> TestResult {
    let db = sqlite(tmp).await?;
    let result = async {
        ensure_admin(
            &db,
            &config(&[("HOSTLEDGER_ADMIN_PASSWORD", "old-password")])?,
        )
        .await?;
        let user = users::owner(&db).await?.ok_or("no user")?;
        insert_session(&db, user.id, "s1").await?;
        insert_session(&db, user.id, "s2").await?;
        Ok(())
    }
    .await;
    db.close().await;
    result
}

async fn check_db(tmp: &TempDir, pw: &str, sessions: i64) -> TestResult {
    let db = sqlite(tmp).await?;
    let result = async {
        assert!(verifies(&db, pw).await?, "{pw:?} should verify");
        assert_eq!(session_count(&db).await?, sessions);
        Ok(())
    }
    .await;
    db.close().await;
    result
}

#[tokio::test]
async fn passwd_sets_password_and_drops_sessions() -> TestResult {
    for (tag, input, want) in [
        ("lf", &b"brand-new-pw\n"[..], "brand-new-pw"),
        ("crlf", b"brand-new-pw\r\n", "brand-new-pw"),
        ("eof", b"brand-new-pw", "brand-new-pw"),
        // Only one line ending is stripped; inner and leading spaces are kept.
        ("spaces", b" with space \n", " with space "),
    ] {
        let tmp = TempDir::new(&format!("passwd-{tag}"));
        seeded(&tmp).await?;
        let out = passwd(&tmp, input)?;
        let err = String::from_utf8(out.stderr)?;
        assert!(out.status.success(), "{tag}: {err}");
        assert!(!err.contains(want), "{tag}: password echoed: {err}");
        check_db(&tmp, want, 0).await?;
    }
    Ok(())
}

#[tokio::test]
async fn passwd_rejects_bad_length_and_keeps_state() -> TestResult {
    let tmp = TempDir::new("passwd-len");
    seeded(&tmp).await?;
    let seven = "1234567\n".to_owned();
    let long = format!("{}\n", "y".repeat(73));
    for input in [seven, long, "\n".to_owned()] {
        let out = passwd(&tmp, input.as_bytes())?;
        let err = String::from_utf8(out.stderr)?;
        assert!(!out.status.success(), "{input:?} accepted");
        assert!(err.contains("8 and 72 bytes"), "{err}");
        assert!(!err.contains(input.trim_end()) || input.trim_end().is_empty());
    }
    check_db(&tmp, "old-password", 2).await
}

#[tokio::test]
async fn passwd_without_user_fails() -> TestResult {
    let tmp = TempDir::new("passwd-nouser");
    let out = passwd(&tmp, b"valid-password\n")?;
    assert!(!out.status.success());
    let err = String::from_utf8(out.stderr)?;
    assert!(err.contains("no account"), "{err}");
    let db = sqlite(&tmp).await?;
    let n = users::count(&db).await;
    db.close().await;
    assert_eq!(n?, 0, "passwd must never create a user");
    Ok(())
}

#[test]
fn passwd_takes_no_argument() -> TestResult {
    let tmp = TempDir::new("passwd-arg");
    let out = bin(&tmp, &["passwd", "argv-password"]).output()?;
    assert_eq!(out.status.code(), Some(2));
    assert!(!Path::new(&tmp.0.join("t.db")).exists(), "no DB touched");
    Ok(())
}
