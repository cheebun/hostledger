//! Dashboard serving from `HOSTLEDGER_DASHBOARD_DIR` (SPEC-core-dashboard). Every test builds its own
//! dashboard fixture in a temp dir, so `dashboard/dist` is never needed.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::response::Response;
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState, BASE_CSP};
use http_body_util::BodyExt;
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const VAR: &str = "HOSTLEDGER_DASHBOARD_DIR";
const HASH: &str = "'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY='";
const SHELL: &str = "<!doctype html><html><head><title>hostledger</title><script>window.x=1</script></head><body></body></html>\n";
const APP_JS: &str = "console.log('app');\n";
const SECRET: &str = "TOP-SECRET-OUTSIDE-THE-DASHBOARD";

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "hostledger-spa-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `<root>/dashboard/{_shell.html, csp-script-hashes.txt, assets/app.js, sub/}` plus `<root>/secret`
/// outside the dashboard dir.
fn fixture(root: &Path) -> std::io::Result<PathBuf> {
    let dir = root.join("dashboard");
    std::fs::create_dir_all(dir.join("assets"))?;
    std::fs::create_dir_all(dir.join("sub"))?;
    std::fs::write(dir.join("_shell.html"), SHELL)?;
    std::fs::write(dir.join("csp-script-hashes.txt"), format!("{HASH}\n"))?;
    std::fs::write(dir.join("assets/app.js"), APP_JS)?;
    std::fs::write(root.join("secret"), SECRET)?;
    Ok(dir)
}

fn config(dashboard: Option<&Path>) -> Result<Config, Box<dyn std::error::Error>> {
    let dir = dashboard.map(|d| d.display().to_string());
    Ok(Config::from_lookup(|k| {
        if k == VAR { dir.clone() } else { None }
    })?)
}

/// App with the fixture dashboard (`with_dashboard`) or without one.
async fn app(
    tag: &str,
    with_dashboard: bool,
) -> Result<(Router, Db, TempDir), Box<dyn std::error::Error>> {
    let tmp = TempDir::new(tag)?;
    let dir = if with_dashboard {
        Some(fixture(&tmp.0)?)
    } else {
        None
    };
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let cfg = config(dir.as_deref())?;
    let app = http::router(AppState::new(db.clone(), Arc::new(cfg))?);
    Ok((app, db, tmp))
}

async fn call(
    app: &Router,
    method: Method,
    path: &str,
) -> Result<(Response, Vec<u8>), Box<dyn std::error::Error>> {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .body(Body::empty())?;
    let res = app.clone().oneshot(req).await?;
    let (parts, body) = res.into_parts();
    let bytes = body.collect().await?.to_bytes().to_vec();
    Ok((Response::from_parts(parts, Body::empty()), bytes))
}

fn header<'a>(res: &'a Response, name: &str) -> Option<&'a str> {
    res.headers().get(name).and_then(|v| v.to_str().ok())
}

#[tokio::test]
async fn unset_dir_gives_hint_and_base_csp() -> TestResult {
    let (app, db, _tmp) = app("unset", false).await?;
    for path in ["/", "/servers/123", "/apix", "/assets/app.js"] {
        let (res, body) = call(&app, Method::GET, path).await?;
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(
            header(&res, "content-type"),
            Some("text/plain; charset=utf-8"),
            "{path}"
        );
        assert_eq!(
            body, b"UI not configured: set HOSTLEDGER_DASHBOARD_DIR\n",
            "{path}"
        );
        assert_eq!(header(&res, "cache-control"), Some("no-store"), "{path}");
        assert_eq!(header(&res, "content-security-policy"), Some(BASE_CSP));
    }
    let (res, _) = call(&app, Method::HEAD, "/").await?;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);

    let (res, _) = call(&app, Method::POST, "/servers/123").await?;
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(header(&res, "allow"), Some("GET, HEAD"));

    // Signed out, unknown /api paths are 401 JSON, never the shell.
    let (res, body) = call(&app, Method::GET, "/api/nope").await?;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        header(&res, "content-type"),
        Some("application/json; charset=utf-8")
    );
    assert_eq!(body, br#"{"error":"unauthorized"}"#);
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn unknown_paths_get_the_shell() -> TestResult {
    let (app, db, _tmp) = app("shell", true).await?;
    // A segment longer than any filename (NAME_MAX is 255 bytes) is an unknown route, not an I/O error.
    let long = format!("/{}", "a".repeat(299));
    // The hashes file is build metadata: never served as a file, so it falls through to the shell,
    // also when percent-encoded. Directories never list or serve an index.
    for path in [
        long.as_str(),
        "/",
        "/servers/123",
        "/apix",
        "/csp-script-hashes.txt",
        "/%63sp-script-hashes.txt",
        "/./csp-script-hashes.txt",
        "/assets/missing.js",
        "/assets/",
        "/assets",
        "/sub",
        "/sub/",
    ] {
        let (res, body) = call(&app, Method::GET, path).await?;
        assert_eq!(res.status(), StatusCode::OK, "{path}");
        assert_eq!(
            header(&res, "content-type"),
            Some("text/html; charset=utf-8"),
            "{path}"
        );
        assert_eq!(header(&res, "cache-control"), Some("no-store"), "{path}");
        assert_eq!(body, SHELL.as_bytes(), "{path}: body is not the shell");
    }
    let (res, body) = call(&app, Method::HEAD, "/servers/123").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(body.is_empty());
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn hashed_asset_is_immutable() -> TestResult {
    let (app, db, _tmp) = app("asset", true).await?;
    let (res, body) = call(&app, Method::GET, "/assets/app.js").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(header(&res, "cache-control"), Some(IMMUTABLE));
    assert!(
        header(&res, "content-type").is_some_and(|t| t.contains("javascript")),
        "{:?}",
        header(&res, "content-type")
    );
    assert_eq!(body, APP_JS.as_bytes());
    // Security headers still apply.
    assert_eq!(header(&res, "x-content-type-options"), Some("nosniff"));
    assert!(header(&res, "content-security-policy").is_some());

    let (res, body) = call(&app, Method::HEAD, "/assets/app.js").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(header(&res, "cache-control"), Some(IMMUTABLE));
    assert!(body.is_empty());

    // A file outside /assets/ keeps its MIME type but is not cacheable.
    let (res, body) = call(&app, Method::GET, "/_shell.html").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(header(&res, "cache-control"), Some("no-store"));
    assert!(header(&res, "content-type").is_some_and(|t| t.starts_with("text/html")));
    assert_eq!(body, SHELL.as_bytes());
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn traversal_never_leaves_the_dir() -> TestResult {
    let (app, db, _tmp) = app("traversal", true).await?;
    for path in [
        "/../secret",
        "/%2e%2e/secret",
        "/assets/..%2f..%2fsecret",
        "/assets/%2e%2e/%2e%2e/secret",
        "/assets/../../secret",
        "/..%5c..%5csecret",
    ] {
        let (res, body) = call(&app, Method::GET, path).await?;
        let text = String::from_utf8_lossy(&body);
        assert!(!text.contains(SECRET), "{path}: leaked the secret");
        assert!(
            res.status() == StatusCode::OK && body == SHELL.as_bytes(),
            "{path}: {} {text}",
            res.status()
        );
    }
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn api_and_methods() -> TestResult {
    let (app, db, _tmp) = app("api", true).await?;
    // Signed out, unknown /api paths are 401 JSON, never the shell.
    let (res, body) = call(&app, Method::GET, "/api/nope").await?;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        header(&res, "content-type"),
        Some("application/json; charset=utf-8")
    );
    assert_eq!(body, br#"{"error":"unauthorized"}"#);

    let (res, _) = call(&app, Method::POST, "/api/nope").await?;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    for path in ["/servers/123", "/assets/app.js"] {
        let (res, _) = call(&app, Method::POST, path).await?;
        assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED, "{path}");
        assert_eq!(header(&res, "allow"), Some("GET, HEAD"), "{path}");
    }
    let (res, _) = call(&app, Method::POST, "/servers/123").await?;
    assert_eq!(header(&res, "cache-control"), Some("no-store"));
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn csp_has_the_build_hash() -> TestResult {
    let (app, db, _tmp) = app("csp", true).await?;
    let (res, _) = call(&app, Method::GET, "/").await?;
    let csp = header(&res, "content-security-policy").ok_or("no CSP")?;
    assert_eq!(
        csp,
        BASE_CSP.replace("script-src 'self'", &format!("script-src 'self' {HASH}"))
    );
    assert!(!csp.contains("unsafe-inline"), "{csp}");
    db.close().await;
    Ok(())
}

type Prepare = fn(&Path) -> std::io::Result<()>;

/// `AppState::new` error text (or `started`) for a dashboard dir modified by `prepare`.
async fn startup_error(tag: &str, prepare: Prepare) -> Result<String, Box<dyn std::error::Error>> {
    let tmp = TempDir::new(tag)?;
    let dir = fixture(&tmp.0)?;
    prepare(&dir)?;
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let out = match AppState::new(db.clone(), Arc::new(config(Some(&dir))?)) {
        Ok(_) => "started".to_owned(),
        Err(e) => format!("{e:#}"),
    };
    db.close().await;
    Ok(out)
}

#[tokio::test]
async fn startup_errors_name_the_variable_and_file() -> TestResult {
    let cases: [(&str, Prepare, &str); 5] = [
        (
            "noshell",
            |d| std::fs::remove_file(d.join("_shell.html")),
            "_shell.html",
        ),
        (
            "nohashes",
            |d| std::fs::remove_file(d.join("csp-script-hashes.txt")),
            "csp-script-hashes.txt",
        ),
        (
            "badtoken",
            |d| std::fs::write(d.join("csp-script-hashes.txt"), "'unsafe-inline'\n"),
            "csp-script-hashes.txt",
        ),
        ("nodir", |d| std::fs::remove_dir_all(d), "_shell.html"),
        ("ok", |_| Ok(()), ""),
    ];
    for (tag, prepare, file) in cases {
        let msg = startup_error(tag, prepare).await?;
        if tag == "ok" {
            assert_eq!(msg, "started");
            continue;
        }
        assert!(msg.contains(VAR), "{tag}: {msg}");
        assert!(msg.contains(file), "{tag}: {msg}");
    }
    Ok(())
}
