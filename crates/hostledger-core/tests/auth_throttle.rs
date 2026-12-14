//! auth Task 3: login throttling and client IP.

#[path = "support/login.rs"]
mod support;

use axum::http::StatusCode;
use support::{EMAIL, PASSWORD, TestResult, app, assert_refused, login, with_db};

#[tokio::test]
async fn eleventh_attempt_from_one_ip_is_refused() -> TestResult {
    with_db("per-ip", |db| async move {
        let app = app(&db, false)?;
        for _ in 0..10 {
            let res = login(&app, "203.0.113.9", None, EMAIL, "wrong password").await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED, "{}", res.body);
        }
        // Even the right password: the refusal comes before the password check.
        assert_refused(&login(&app, "203.0.113.9", None, EMAIL, PASSWORD).await?);
        // Another IP is unaffected by the per-IP limit (the email limit is not full: 10 hits allowed).
        let res = login(
            &app,
            "203.0.113.10",
            None,
            "x@example.com",
            "wrong password",
        )
        .await?;
        assert_eq!(res.status, StatusCode::UNAUTHORIZED);
        Ok(())
    })
    .await
}

#[tokio::test]
async fn known_ip_signs_in_while_the_email_limit_is_full() -> TestResult {
    with_db("known-ip", |db| async move {
        let app = app(&db, false)?;
        let res = login(&app, "198.51.100.1", None, EMAIL, PASSWORD).await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        // That login was the email's first hit; a stranger adds 9 from 9 IPs, so no per-IP limit trips.
        for i in 0..9 {
            let res = login(&app, &format!("192.0.2.{i}"), None, EMAIL, "wrong").await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED, "attempt {i}");
        }
        // Email case and spacing do not make a new key.
        assert_refused(&login(&app, "192.0.2.100", None, "  OWNER@example.com ", PASSWORD).await?);
        // The owner's known IP is exempt from the email limit.
        let res = login(&app, "198.51.100.1", None, EMAIL, PASSWORD).await?;
        assert_eq!(res.status, StatusCode::OK, "{}", res.body);
        Ok(())
    })
    .await
}

#[tokio::test]
async fn forwarded_for_is_ignored_unless_behind_tls_proxy() -> TestResult {
    with_db("xff", |db| async move {
        // Direct: a forged X-Forwarded-For does not escape the peer's limit.
        let app_direct = app(&db, false)?;
        for i in 0..10 {
            let xff = format!("10.0.0.{i}");
            let email = format!("u{i}@example.com");
            let res = login(&app_direct, "203.0.113.5", Some(&xff), &email, "wrong").await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED);
        }
        let res = login(
            &app_direct,
            "203.0.113.5",
            Some("10.0.1.1"),
            "z@example.com",
            "x",
        )
        .await?;
        assert_refused(&res);

        // Behind the proxy: the right-most entry is the client; every client has its own limit.
        let app_proxied = app(&db, true)?;
        for i in 0..11 {
            let xff = format!("198.51.100.200, 10.0.0.{i}");
            let email = format!("p{i}@example.com");
            let res = login(&app_proxied, "127.0.0.1", Some(&xff), &email, "wrong").await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED, "client {i}");
        }
        // An unparsable entry falls back to the peer (the proxy), which is limited like any IP.
        for i in 0..10 {
            let email = format!("q{i}@example.com");
            let res = login(&app_proxied, "127.0.0.2", Some("unknown"), &email, "x").await?;
            assert_eq!(res.status, StatusCode::UNAUTHORIZED, "attempt {i}");
        }
        assert_refused(
            &login(
                &app_proxied,
                "127.0.0.2",
                Some("10.0.0.1:99"),
                "r@x.io",
                "x",
            )
            .await?,
        );
        Ok(())
    })
    .await
}
