//! Embedded SPA (`dashboard/dist/client/`, built by `pnpm --dir dashboard build`) and its CSP script hashes.
//!
//! Release builds embed the files; debug builds read them from disk at request time, so in debug a
//! web rebuild while the server runs leaves the startup-computed CSP stale (restart to pick it up).

use anyhow::{Context, bail};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};

use super::{AppError, BASE_CSP};

#[derive(rust_embed::Embed)]
#[folder = "../../dashboard/dist/client/"]
struct Assets;

const SHELL: &str = "_shell.html";
/// Written by `dashboard/scripts/csp-hashes.mjs`; build metadata, never served.
const HASHES: &str = "csp-script-hashes.txt";
const IMMUTABLE: &str = "public, max-age=31536000, immutable";

/// `BASE_CSP` with the build's inline-script hashes appended to `script-src`.
/// Errors (so the server refuses to start) if the shell or a valid hashes file is missing.
pub fn csp() -> anyhow::Result<HeaderValue> {
    const HINT: &str = "run `pnpm --dir dashboard build` before building the server";
    if Assets::get(SHELL).is_none() {
        bail!("embedded web build has no {SHELL}; {HINT}");
    }
    let file = Assets::get(HASHES)
        .with_context(|| format!("embedded web build has no {HASHES}; {HINT}"))?;
    let text = std::str::from_utf8(&file.data).with_context(|| format!("{HASHES} is not UTF-8"))?;
    let mut script_src = String::from("script-src 'self'");
    for token in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if !is_sha256_token(token) {
            bail!("{HASHES}: invalid CSP token {token:?}, want 'sha256-<base64>'; {HINT}");
        }
        script_src.push(' ');
        script_src.push_str(token);
    }
    let csp = BASE_CSP.replacen("script-src 'self'", &script_src, 1);
    HeaderValue::from_str(&csp).context("building CSP header")
}

/// `'sha256-<44 chars of standard base64>'` — exactly what a 32-byte digest encodes to.
fn is_sha256_token(t: &str) -> bool {
    let Some(b64) = t
        .strip_prefix("'sha256-")
        .and_then(|r| r.strip_suffix('\''))
    else {
        return false;
    };
    b64.len() == 44
        && b64.ends_with('=')
        && b64[..43]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

/// Non-`/api` fallback: an embedded file if one matches, else the shell. Only GET/HEAD; any
/// other method is `405` with `Allow: GET, HEAD` (RFC 9110 section 15.5.6).
pub fn serve(method: &Method, path: &str) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, "GET, HEAD")],
            "Method Not Allowed\n",
        )
            .into_response();
    }
    let name = path.trim_start_matches('/');
    if !name.is_empty()
        && name != HASHES
        && let Some(file) = Assets::get(name)
    {
        let cache = if path.starts_with("/assets/") {
            IMMUTABLE
        } else {
            "no-store"
        };
        return (
            [
                (header::CONTENT_TYPE, file.metadata.mimetype().to_owned()),
                (header::CACHE_CONTROL, cache.to_owned()),
            ],
            file.data,
        )
            .into_response();
    }
    match Assets::get(SHELL) {
        Some(shell) => (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            shell.data,
        )
            .into_response(),
        // Only reachable in debug if dashboard/dist vanished after startup (csp() checked it).
        None => AppError::Internal(anyhow::anyhow!("embedded {SHELL} missing")).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::is_sha256_token;

    #[test]
    fn sha256_token_validation() {
        let ok = "'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY='";
        assert!(is_sha256_token(ok));
        for bad in [
            "",
            "'unsafe-inline'",
            "sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY=",
            "'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY='; script-src *",
            "'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8Jibly='",
            "'sha256-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY'",
            "'sha256-zFML+AEdb/HsbX66VlYzBOqJ NHs5/WNGYP8JiblyY='",
            "'sha384-zFML+AEdb/HsbX66VlYzBOqJKNNHs5/WNGYP8JiblyY='",
        ] {
            assert!(!is_sha256_token(bad), "{bad}");
        }
    }
}
