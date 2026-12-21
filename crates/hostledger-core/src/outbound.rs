//! Outbound HTTPS shared by the exchange-rate fetcher and the whois lookup (SPEC-extras lead
//! default 12): the client, the retry loop and the capped body read. Messages are fixed strings,
//! never the URL or the body.

use std::future::Future;
use std::time::Duration;

/// A client with `timeout` as total and connect timeout, no redirects. `Err` holds a fixed message
/// to record on every call when the client cannot be built (e.g. no CA certificates).
pub fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    // reqwest is built without a crypto provider (aws-lc does not cross-compile everywhere); ring
    // is installed process-wide. Err means one is installed already, which is just as good.
    // Deprecated for lacking post-quantum key exchange; acceptable for public rate and whois
    // data, and the only provider that builds for every image platform.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .user_agent(format!("hostledger-core/{}", crate::VERSION))
        .timeout(timeout)
        .connect_timeout(timeout)
        // A redirect could downgrade to http or leave the configured host; sources are fixed URLs.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| {
            tracing::warn!(error = ?e.without_url(), "outbound: HTTPS client setup failed");
            "HTTPS client setup failed".to_owned()
        })
}

/// A failed try: the message to record and whether another try may help.
#[derive(Debug, PartialEq, Eq)]
pub struct Failure {
    pub msg: String,
    pub retry: bool,
}

pub fn fail(msg: impl Into<String>, retry: bool) -> Failure {
    Failure {
        msg: msg.into(),
        retry,
    }
}

/// A transport error, always retryable.
pub fn transport(e: &reqwest::Error) -> Failure {
    let msg = if e.is_timeout() {
        "request timed out"
    } else if e.is_connect() {
        "connection failed"
    } else {
        "request failed"
    };
    fail(msg, true)
}

/// Runs `attempt` until it succeeds, fails with `retry: false`, or every wait in `waits` has
/// been slept (so at most `waits.len() + 1` tries). Returns the last failure's message.
pub async fn with_retries<T, F, Fut>(waits: &[Duration], mut attempt: F) -> Result<T, String>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    let mut waits = waits.iter();
    loop {
        match attempt().await {
            Ok(v) => return Ok(v),
            Err(f) => match waits.next() {
                Some(wait) if f.retry => tokio::time::sleep(*wait).await,
                _ => return Err(f.msg),
            },
        }
    }
}

/// The body, refused with the non-retryable `too_large` once it exceeds `cap` bytes: by
/// `content-length` before reading, then chunk by chunk.
pub async fn read_capped(
    mut res: reqwest::Response,
    cap: usize,
    too_large: &str,
) -> Result<Vec<u8>, Failure> {
    if res.content_length().is_some_and(|n| n > cap as u64) {
        return Err(fail(too_large, false));
    }
    let mut body = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| transport(&e))? {
        if body.len() + chunk.len() > cap {
            return Err(fail(too_large, false));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const NO_WAIT: [Duration; 2] = [Duration::ZERO, Duration::ZERO];

    async fn run(outcomes: &[Result<u8, Failure>]) -> (Result<u8, String>, usize) {
        let calls = Cell::new(0);
        let out = with_retries(&NO_WAIT, || {
            let i = calls.get();
            calls.set(i + 1);
            let r = match &outcomes[i] {
                Ok(v) => Ok(*v),
                Err(f) => Err(fail(f.msg.clone(), f.retry)),
            };
            async move { r }
        })
        .await;
        (out, calls.get())
    }

    #[tokio::test]
    async fn stops_on_success() {
        assert_eq!(run(&[Ok(7)]).await, (Ok(7), 1));
        assert_eq!(run(&[Err(fail("a", true)), Ok(8)]).await, (Ok(8), 2));
    }

    #[tokio::test]
    async fn retries_only_retryable_failures() {
        assert_eq!(
            run(&[Err(fail("4xx", false)), Ok(1)]).await,
            (Err("4xx".to_owned()), 1)
        );
        assert_eq!(
            run(&[Err(fail("5xx", true)), Err(fail("bad body", false)), Ok(1)]).await,
            (Err("bad body".to_owned()), 2)
        );
    }

    #[tokio::test]
    async fn gives_up_after_the_last_wait() {
        let all = [
            Err(fail("one", true)),
            Err(fail("two", true)),
            Err(fail("three", true)),
            Ok(1),
        ];
        assert_eq!(run(&all).await, (Err("three".to_owned()), 3));
        // No waits: a single try.
        let calls = Cell::new(0);
        let out: Result<(), String> = with_retries(&[], || {
            calls.set(calls.get() + 1);
            async { Err(fail("once", true)) }
        })
        .await;
        assert_eq!((out, calls.get()), (Err("once".to_owned()), 1));
    }

    /// Serves `head` then `body` raw on a loopback port, once, and returns a response for it.
    async fn respond(head: &'static str, body: Vec<u8>) -> reqwest::Response {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 1024];
            let _ = sock.read(&mut req).await;
            sock.write_all(head.as_bytes()).await.unwrap();
            sock.write_all(&body).await.unwrap();
        });
        client(Duration::from_secs(5))
            .unwrap()
            .get(format!("http://{addr}/"))
            .send()
            .await
            .unwrap()
    }

    fn chunked(parts: &[&[u8]]) -> Vec<u8> {
        let mut out = Vec::new();
        for p in parts {
            out.extend_from_slice(format!("{:x}\r\n", p.len()).as_bytes());
            out.extend_from_slice(p);
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(b"0\r\n\r\n");
        out
    }

    const CHUNKED: &str =
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";

    #[tokio::test]
    async fn reads_a_body_within_the_cap() {
        let res = respond(CHUNKED, chunked(&[b"hello ", b"world"])).await;
        assert_eq!(
            read_capped(res, 11, "big").await,
            Ok(b"hello world".to_vec())
        );
    }

    #[tokio::test]
    async fn refuses_by_content_length_before_reading() {
        // Announces 100 bytes and sends none: reading would fail as a transport error instead.
        let head = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n";
        let res = respond(head, Vec::new()).await;
        assert_eq!(read_capped(res, 10, "big").await, Err(fail("big", false)));
    }

    #[tokio::test]
    async fn refuses_by_streamed_size() {
        let res = respond(CHUNKED, chunked(&[b"hello ", b"world!"])).await;
        assert_eq!(read_capped(res, 11, "big").await, Err(fail("big", false)));
    }

    #[tokio::test]
    async fn transport_errors_are_retryable_fixed_messages() {
        // Nothing listens on a port just released.
        let addr = TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap()
            .local_addr()
            .unwrap();
        let e = client(Duration::from_secs(5))
            .unwrap()
            .get(format!("http://{addr}/secret?key=k"))
            .send()
            .await
            .unwrap_err();
        assert_eq!(transport(&e), fail("connection failed", true));
    }
}
