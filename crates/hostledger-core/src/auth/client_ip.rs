//! The client address used by the login limiters and log lines (SPEC-auth "Throttling").

use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use axum::http::HeaderMap;

/// The socket peer (set by `into_make_service_with_connect_info`). Behind the TLS proxy, the right-most
/// `X-Forwarded-For` entry instead, when it parses as an IP: that one was added by our proxy, anything left
/// of it by the client. IPv4-mapped IPv6 is reported as IPv4.
pub fn client_ip(headers: &HeaderMap, peer: Option<SocketAddr>, behind_tls_proxy: bool) -> IpAddr {
    // No peer only in-process (tests): every such caller shares one key, limited, never unlimited.
    let peer = peer.map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |p| p.ip());
    let forwarded = behind_tls_proxy
        .then(|| headers.get_all("x-forwarded-for").iter().next_back())
        .flatten()
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit(',').next())
        .and_then(|v| v.trim().parse::<IpAddr>().ok());
    forwarded.unwrap_or(peer).to_canonical()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(peer: Option<&str>, xff: &[&str], behind_tls_proxy: bool) -> IpAddr {
        let mut headers = HeaderMap::new();
        for v in xff {
            headers.append("x-forwarded-for", v.parse().unwrap());
        }
        let peer = peer.map(|p| p.parse::<SocketAddr>().unwrap());
        client_ip(&headers, peer, behind_tls_proxy)
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn peer_unless_behind_proxy() {
        let (peer, xff) = (Some("203.0.113.1:5000"), &["10.0.0.1"]);
        assert_eq!(at(peer, xff, false), ip("203.0.113.1"));
        assert_eq!(at(peer, xff, true), ip("10.0.0.1"));
    }

    #[test]
    fn right_most_entry_of_the_last_header() {
        let xff = &["1.1.1.1, 2.2.2.2", "3.3.3.3,  2001:db8::9 "];
        assert_eq!(at(Some("127.0.0.1:1"), xff, true), ip("2001:db8::9"));
    }

    #[test]
    fn unparsable_or_missing_entry_falls_back_to_the_peer() {
        for xff in [&["unknown"][..], &["1.2.3.4:80"], &["1.2.3.4, "], &[]] {
            assert_eq!(at(Some("[::1]:1"), xff, true), ip("::1"), "{xff:?}");
        }
    }

    #[test]
    fn mapped_ipv4_and_missing_peer() {
        assert_eq!(
            at(Some("[::ffff:192.0.2.7]:1"), &[], false),
            ip("192.0.2.7")
        );
        assert_eq!(at(None, &[], false), ip("0.0.0.0"));
    }
}
