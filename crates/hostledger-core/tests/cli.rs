//! Task 7: CLI surface of the built binary. Never starts the server.

use std::process::{Command, Output};

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn run(args: &[&str]) -> std::io::Result<Output> {
    Command::new(env!("CARGO_BIN_EXE_hostledger-core"))
        .args(args)
        .output()
}

/// The expected line; tracks `HOSTLEDGER_VERSION` if the test build was given one.
fn want_version() -> String {
    format!(
        "hostledger-core {}\n",
        option_env!("HOSTLEDGER_VERSION").unwrap_or("dev")
    )
}

#[test]
fn version_subcommand_and_flag_print_version() -> TestResult {
    for args in [&["version"][..], &["--version"]] {
        let out = run(args)?;
        assert_eq!(out.status.code(), Some(0), "{args:?}");
        assert_eq!(String::from_utf8(out.stdout)?, want_version(), "{args:?}");
    }
    Ok(())
}

#[test]
fn unknown_subcommand_is_usage_error() -> TestResult {
    let out = run(&["bogus"])?;
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    let err = String::from_utf8(out.stderr)?;
    assert!(err.contains("bogus"), "{err}");
    assert!(err.contains("Usage:"), "{err}");
    Ok(())
}
