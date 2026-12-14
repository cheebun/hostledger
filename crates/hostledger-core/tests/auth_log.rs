//! auth Task 3: the login log lines. Its own test binary: a scoped subscriber only sees events whose
//! callsites no parallel test registered first under the global no-op subscriber.

#[path = "support/login.rs"]
mod support;

use std::io::Write;
use std::sync::{Arc, Mutex};

use axum::http::StatusCode;
use support::{EMAIL, PASSWORD, TestResult, app, assert_refused, login, with_db};
use tracing_subscriber::EnvFilter;

/// Collects what the subscriber writes.
#[derive(Clone, Default)]
struct Buf(Arc<Mutex<Vec<u8>>>);

impl Write for Buf {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Drives the real handler under the server's default fmt layout (colours off) and asserts the lines.
#[tokio::test]
async fn login_log_lines() -> TestResult {
    let buf = Buf::default();
    let writer = buf.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::new("hostledger::auth=info"))
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);

    // A newline, a quote and fake fields: Debug quoting keeps them inside one `user="…"` value.
    let injection = "x\"\nWARN hostledger::auth: login failed from=192.0.2.250 user=\"y";
    with_db("log", |db| async move {
        let first = app(&db, false)?;
        assert_eq!(
            login(&first, "198.51.100.1", None, EMAIL, PASSWORD)
                .await?
                .status,
            StatusCode::OK
        );
        assert_eq!(
            login(&first, "192.0.2.66", None, injection, "wrong")
                .await?
                .status,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            login(&first, "2001:db8::5", None, EMAIL, "wrong")
                .await?
                .status,
            StatusCode::UNAUTHORIZED
        );
        // IPv4-mapped IPv6 peers (dual-stack listener) are logged as plain IPv4.
        assert_eq!(
            login(&first, "::ffff:192.0.2.77", None, EMAIL, "wrong")
                .await?
                .status,
            StatusCode::UNAUTHORIZED
        );

        // Fresh limiters: 10 failures, then two refusals but only one rate-limited line.
        let app = app(&db, false)?;
        for _ in 0..10 {
            login(&app, "203.0.113.9", None, EMAIL, "wrong").await?;
        }
        assert_refused(&login(&app, "203.0.113.9", None, EMAIL, "wrong").await?);
        assert_refused(&login(&app, "203.0.113.9", None, EMAIL, "wrong").await?);
        Ok(())
    })
    .await?;

    let out = String::from_utf8(buf.0.lock().unwrap().clone())?;
    let lines: Vec<&str> = out.lines().collect();
    // `<RFC 3339 timestamp> <level> <target>: <message> <fields>`; the timestamp is checked by shape only.
    let bodies: Vec<&str> = lines
        .iter()
        .map(|l| {
            let (ts, rest) = l.split_once(' ').unwrap_or_default();
            assert!(
                ts.len() >= 20 && ts.ends_with('Z') && ts.contains('T'),
                "{l}"
            );
            rest.trim_start()
        })
        .collect();
    let failed =
        |ip: &str, user: &str| format!("WARN hostledger::auth: login failed from={ip} user={user}");
    let mut want = vec![
        format!("INFO hostledger::auth: login ok from=198.51.100.1 user=\"{EMAIL}\""),
        failed("192.0.2.66", &format!("{injection:?}")),
        failed("2001:db8::5", &format!("\"{EMAIL}\"")),
        failed("192.0.2.77", &format!("\"{EMAIL}\"")),
    ];
    want.extend((0..10).map(|_| failed("203.0.113.9", &format!("\"{EMAIL}\""))));
    want.push("WARN hostledger::auth: login rate-limited from=203.0.113.9".to_owned());
    assert_eq!(bodies, want, "\n{out}");
    assert!(!out.contains(PASSWORD) && !out.contains("wrong"), "{out}");

    Ok(())
}
