//! Task 6: embedded SPA. Needs `pnpm --dir dashboard build` first (the crate won't compile without it).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::response::Response;
use hostledger_core::config::Config;
use hostledger_core::db::Db;
use hostledger_core::http::{self, AppState};
use http_body_util::BodyExt;
use tower::ServiceExt;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const IMMUTABLE: &str = "public, max-age=31536000, immutable";

fn web_dist() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dashboard/dist/client")
}

/// Unique temp dir, removed on drop.
struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn app(tag: &str) -> Result<(Router, Db, TempDir), Box<dyn std::error::Error>> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let tmp = TempDir(std::env::temp_dir().join(format!(
        "hostledger-spa-{tag}-{}-{nanos}",
        std::process::id()
    )));
    let url = format!("sqlite://{}", tmp.0.join("t.db").display());
    let db = Db::connect(&url, Duration::from_secs(2)).await?;
    let cfg = Config::from_lookup(|_| None)?;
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
async fn unknown_paths_get_the_shell() -> TestResult {
    let (app, db, _tmp) = app("shell").await?;
    let shell = std::fs::read(web_dist().join("_shell.html"))?;
    // The hashes file is build metadata: never served as a file, so it falls through to the shell.
    for path in [
        "/",
        "/servers/123",
        "/apix",
        "/csp-script-hashes.txt",
        "/assets/missing.js",
    ] {
        let (res, body) = call(&app, Method::GET, path).await?;
        assert_eq!(res.status(), StatusCode::OK, "{path}");
        assert_eq!(
            header(&res, "content-type"),
            Some("text/html; charset=utf-8"),
            "{path}"
        );
        assert_eq!(header(&res, "cache-control"), Some("no-store"), "{path}");
        assert!(body == shell, "{path}: body is not the shell");
    }
    let (res, body) = call(&app, Method::HEAD, "/servers/123").await?;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(body.is_empty());
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn hashed_asset_is_immutable() -> TestResult {
    let (app, db, _tmp) = app("asset").await?;
    let asset = std::fs::read_dir(web_dist().join("assets"))?
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .find(|n| n.ends_with(".js"))
        .ok_or("no .js asset in dashboard/dist/client/assets")?;
    let path = format!("/assets/{asset}");
    let (res, body) = call(&app, Method::GET, &path).await?;
    assert_eq!(res.status(), StatusCode::OK, "{path}");
    assert_eq!(header(&res, "cache-control"), Some(IMMUTABLE), "{path}");
    assert!(
        header(&res, "content-type").is_some_and(|t| t.contains("javascript")),
        "{:?}",
        header(&res, "content-type")
    );
    assert_eq!(body, std::fs::read(web_dist().join("assets").join(&asset))?);
    // Security headers still apply.
    assert_eq!(header(&res, "x-content-type-options"), Some("nosniff"));
    assert!(header(&res, "content-security-policy").is_some());
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn api_and_methods() -> TestResult {
    let (app, db, _tmp) = app("api").await?;
    let (res, body) = call(&app, Method::GET, "/api/nope").await?;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        header(&res, "content-type"),
        Some("application/json; charset=utf-8")
    );
    assert_eq!(body, br#"{"error":"not found"}"#);

    let (res, _) = call(&app, Method::POST, "/api/nope").await?;
    assert_eq!(res.status(), StatusCode::NOT_FOUND);

    let (res, _) = call(&app, Method::POST, "/servers/123").await?;
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(header(&res, "allow"), Some("GET, HEAD"));
    assert_eq!(header(&res, "cache-control"), Some("no-store"));
    db.close().await;
    Ok(())
}

#[tokio::test]
async fn csp_has_every_build_hash() -> TestResult {
    let (app, db, _tmp) = app("csp").await?;
    let tokens = std::fs::read_to_string(web_dist().join("csp-script-hashes.txt"))?;
    let tokens: Vec<&str> = tokens.lines().filter(|l| !l.is_empty()).collect();
    assert!(!tokens.is_empty(), "the shell has inline scripts");
    let (res, _) = call(&app, Method::GET, "/").await?;
    let csp = header(&res, "content-security-policy").ok_or("no CSP")?;
    let script_src = csp
        .split(';')
        .map(str::trim)
        .find(|d| d.starts_with("script-src "))
        .ok_or("no script-src")?;
    let sources: Vec<&str> = script_src.split(' ').skip(1).collect();
    assert!(sources.contains(&"'self'"), "{script_src}");
    for t in &tokens {
        assert!(sources.contains(t), "{t} missing from {script_src}");
    }
    assert_eq!(sources.len(), tokens.len() + 1, "{script_src}");
    assert!(!csp.contains("unsafe-inline"), "{csp}");
    assert!(csp.contains("style-src 'self';"), "{csp}");
    db.close().await;
    Ok(())
}
