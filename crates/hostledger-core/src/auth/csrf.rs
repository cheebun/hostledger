//! CSRF for cookie-authenticated writes (SPEC-auth "CSRF").

use axum::http::{HeaderMap, Method};

pub const HEADER: &str = "x-csrf-token";

pub(crate) fn is_safe(method: &Method) -> bool {
    matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
}

/// The `X-CSRF-Token` header equals the session's token.
pub(crate) fn valid(headers: &HeaderMap, expected: &str) -> bool {
    headers
        .get(HEADER)
        .is_some_and(|v| ct_eq(v.as_bytes(), expected.as_bytes()))
}

/// Constant time in the content; the length may leak, which is fixed for our tokens anyway.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_bytes() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(ct_eq(b"", b""));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"ab"));
        assert!(!ct_eq(b"", b"a"));
    }

    #[test]
    fn checks_header() {
        let mut h = HeaderMap::new();
        assert!(!valid(&h, "tok"));
        h.insert(HEADER, "tok".parse().unwrap());
        assert!(valid(&h, "tok"));
        assert!(!valid(&h, "toK"));
    }

    #[test]
    fn safe_methods() {
        assert!(is_safe(&Method::GET) && is_safe(&Method::HEAD) && is_safe(&Method::OPTIONS));
        assert!(!is_safe(&Method::POST) && !is_safe(&Method::PUT));
        assert!(!is_safe(&Method::PATCH) && !is_safe(&Method::DELETE));
    }
}
