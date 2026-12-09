//! The dashboard (SPEC-core-dashboard), served from `HOSTLEDGER_DASHBOARD_DIR` with tower-http `ServeDir`,
//! and its CSP script hashes.
//!
//! The shell and the hashes are read once at startup, so they always match each other; replacing the
//! dashboard needs a restart.

use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use axum::body::Bytes;
use axum::extract::Request;
use axum::handler::HandlerWithoutStateExt;
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tower_http::services::ServeDir;

use super::{AppError, BASE_CSP};

const VAR: &str = "HOSTLEDGER_DASHBOARD_DIR";
const SHELL: &str = "_shell.html";
/// Written by `dashboard/scripts/csp-hashes.mjs`; build metadata, never served.
const HASHES: &str = "csp-script-hashes.txt";
const IMMUTABLE: &str = "public, max-age=31536000, immutable";
const NOT_CONFIGURED: &str = "UI not configured: set HOSTLEDGER_DASHBOARD_DIR\n";

pub struct Dashboard {
    dir: PathBuf,
    shell: Bytes,
}

/// Reads the shell and the hashes file from `dir`; the CSP is `BASE_CSP` with the hashes appended to
/// `script-src`. Errors (so the server refuses to start) if either file is missing or a hash is invalid.
pub fn load(dir: &Path) -> anyhow::Result<(Dashboard, HeaderValue)> {
    let read = |name: &str| {
        let path = dir.join(name);
        std::fs::read(&path).with_context(|| format!("{VAR}: cannot read {}", path.display()))
    };
    let shell = read(SHELL)?;
    let hashes = read(HASHES)?;
    let csp = csp(&hashes).with_context(|| format!("{VAR}: {}", dir.join(HASHES).display()))?;
    let dashboard = Dashboard {
        dir: dir.to_owned(),
        shell: shell.into(),
    };
    Ok((dashboard, csp))
}

fn csp(hashes: &[u8]) -> anyhow::Result<HeaderValue> {
    let text = std::str::from_utf8(hashes).context("not UTF-8")?;
    let mut script_src = String::from("script-src 'self'");
    for token in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if !is_sha256_token(token) {
            bail!("invalid CSP token {token:?}, want 'sha256-<base64>'");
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

/// Non-`/api` fallback: a file from the dashboard dir if one matches, else the shell; a plain-text
/// hint when no dashboard is configured. Only GET/HEAD; any other method is `405` with
/// `Allow: GET, HEAD` (RFC 9110 section 15.5.6).
pub async fn serve(dashboard: Option<&Dashboard>, req: Request) -> Response {
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, "GET, HEAD")],
            "Method Not Allowed\n",
        )
            .into_response();
    }
    let Some(dashboard) = dashboard else {
        return (
            StatusCode::NOT_FOUND,
            [
                (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            NOT_CONFIGURED,
        )
            .into_response();
    };
    let shell = dashboard.shell.clone();
    if names_hashes_file(req.uri().path()) {
        return shell_response(shell);
    }
    let assets = req.uri().path().starts_with("/assets/");
    // ServeDir rejects `..` (also percent-encoded) and falls back to the shell for anything that is
    // not a file, directories included.
    let fallback_shell = shell.clone();
    let mut serve_dir = ServeDir::new(&dashboard.dir)
        .append_index_html_on_directories(false)
        .fallback((move || async move { shell_response(fallback_shell) }).into_service());
    let mut res = match serve_dir.try_call(req).await {
        Ok(res) => res.into_response(),
        // ServeDir only falls back on not-found; a name no file can have (ENAMETOOLONG) is an unknown route too.
        Err(e) if e.kind() == std::io::ErrorKind::InvalidFilename => shell_response(shell),
        Err(e) => {
            return AppError::Internal(anyhow::Error::new(e).context("reading dashboard file"))
                .into_response();
        }
    };
    // The shell sets its own no-store; ServeDir sets no Cache-Control on files.
    if !res.headers().contains_key(header::CACHE_CONTROL) {
        let ok = res.status().is_success() || res.status() == StatusCode::NOT_MODIFIED;
        let cache = if assets && ok { IMMUTABLE } else { "no-store" };
        res.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    }
    res
}

fn shell_response(shell: Bytes) -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        shell,
    )
        .into_response()
}

/// Whether `path`, percent-decoded the way ServeDir decodes it, ends in the hashes file. Compared
/// case-insensitively because the dashboard dir may sit on a case-insensitive filesystem.
fn names_hashes_file(path: &str) -> bool {
    Path::new(&percent_decode(path))
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case(HASHES))
}

/// `%XX` → byte; anything else (including a malformed `%`) stays as is.
fn percent_decode(s: &str) -> String {
    let mut out = Vec::with_capacity(s.len());
    let mut rest = s.as_bytes();
    while let Some((&c, tail)) = rest.split_first() {
        let byte = tail
            .get(..2)
            .filter(|h| c == b'%' && h.iter().all(u8::is_ascii_hexdigit))
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match byte {
            Some(b) => {
                out.push(b);
                rest = &tail[2..];
            }
            None => {
                out.push(c);
                rest = tail;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::{is_sha256_token, names_hashes_file, percent_decode};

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

    #[test]
    fn percent_decoding() {
        assert_eq!(percent_decode("/a%2Fb%2e%41"), "/a/b.A");
        assert_eq!(percent_decode("/50%"), "/50%");
        assert_eq!(percent_decode("/%zz%4"), "/%zz%4");
        assert_eq!(percent_decode("/%+f"), "/%+f");
        assert_eq!(percent_decode("/caf%C3%A9"), "/café");
    }

    #[test]
    fn hashes_file_detection() {
        for p in [
            "/csp-script-hashes.txt",
            "/CSP-Script-Hashes.TXT",
            "/%63sp-script-hashes.txt",
            "/./csp-script-hashes.txt",
            "/csp-script-hashes.txt/.",
            "/assets/csp-script-hashes.txt",
        ] {
            assert!(names_hashes_file(p), "{p}");
        }
        for p in ["/", "/csp-script-hashes.txt.bak", "/assets/app.js"] {
            assert!(!names_hashes_file(p), "{p}");
        }
    }
}
