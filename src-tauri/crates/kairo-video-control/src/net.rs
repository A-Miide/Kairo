//! Reaching a device: which addresses are allowed, and the small HTTP request a Canon camera takes.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// The largest answer read from a camera (its whole information page is about 30 KB).
const MAX_ANSWER: usize = 256 * 1024;

/// This computer and the local network: loopback, RFC 1918, link-local, and the IPv6 equivalents.
pub fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => a.is_loopback() || a.is_private() || a.is_link_local(),
        IpAddr::V6(a) => {
            if let Some(v4) = a.to_ipv4_mapped() {
                return is_private(IpAddr::V4(v4));
            }
            let first = a.segments()[0];
            a.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

/// An address on the local network, or a plain host name. Never a web address, a login or a port.
pub fn valid_host(host: &str) -> bool {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_private(ip);
    }
    let label = |l: &str| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    // A name whose last part is a number is an address written another way ("127.1", "0x7f.1").
    let numeric = |l: &str| l.bytes().next().is_some_and(|b| b.is_ascii_digit());
    let name = host.strip_suffix('.').unwrap_or(host);
    name.len() <= 253 && name.split('.').all(label) && !name.rsplit('.').next().is_some_and(numeric)
}

/// Where to connect. A name is looked up each time, and only an address on the local network is taken, so a
/// name that starts pointing somewhere else reaches nothing.
pub(crate) async fn resolve(host: &str, port: u16) -> Result<SocketAddr, String> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return if is_private(ip) { Ok(SocketAddr::new(ip, port)) } else { Err(format!("{host} isn't on this network")) };
    }
    let found = tokio::net::lookup_host((host, port)).await.map_err(|_| format!("No device called {host} was found"))?;
    let mut near: Vec<SocketAddr> = found.filter(|a| is_private(a.ip())).collect();
    near.sort_by_key(SocketAddr::is_ipv6);
    near.first().copied().ok_or_else(|| format!("{host} isn't on this network"))
}

/// One GET, on its own connection. The status and body, or None if the camera didn't answer in time.
/// Redirects are not followed: the answer is whatever this address said.
pub(crate) async fn http_get(host: &str, port: u16, path: &str, wait: Duration) -> Option<(u16, String)> {
    let request = async {
        let to = resolve(host, port).await.ok()?;
        let mut s = TcpStream::connect(to).await.ok()?;
        let _ = s.set_nodelay(true);
        let name = if to.is_ipv6() { format!("[{host}]") } else { host.to_string() };
        let name = if port == 80 { name } else { format!("{name}:{port}") };
        s.write_all(format!("GET {path} HTTP/1.1\r\nHost: {name}\r\nAccept: */*\r\nConnection: close\r\n\r\n").as_bytes()).await.ok()?;
        let (mut got, mut part) = (Vec::new(), [0u8; 8192]);
        loop {
            let n = s.read(&mut part).await.ok()?;
            got.extend_from_slice(&part[..n]);
            if let Some(answer) = answer(&got, n == 0) {
                return Some(answer);
            }
            if n == 0 || got.len() > MAX_ANSWER {
                return None;
            }
        }
    };
    tokio::time::timeout(wait, request).await.ok().flatten()
}

/// The status and body once the answer is all here; None while more is to come. `ended`: the camera closed.
fn answer(got: &[u8], ended: bool) -> Option<(u16, String)> {
    let head_end = got.windows(4).position(|w| w == b"\r\n\r\n")?;
    let (head, body) = (String::from_utf8_lossy(&got[..head_end]), &got[head_end + 4..]);
    let mut lines = head.split("\r\n");
    let status = lines.next()?.split(' ').nth(1)?.parse().ok()?;
    let header = |name: &str| head.split("\r\n").skip(1).filter_map(|l| l.split_once(':')).find(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim());
    let body = if header("transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case("chunked")) {
        unchunk(body)?
    } else {
        match header("content-length").and_then(|v| v.parse::<usize>().ok()) {
            Some(n) if body.len() >= n => body[..n].to_vec(),
            Some(_) => return None,
            None if ended => body.to_vec(),
            None => return None,
        }
    };
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

fn unchunk(mut b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let line = b.windows(2).position(|w| w == b"\r\n")?;
        let size = usize::from_str_radix(std::str::from_utf8(&b[..line]).ok()?.split(';').next()?.trim(), 16).ok()?;
        b = &b[line + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(b.get(..size)?);
        b = b.get(size.checked_add(2)?..)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_addresses_and_plain_names_are_hosts() {
        for ok in ["127.0.0.1", "192.168.1.40", "10.0.0.9", "172.16.4.4", "169.254.10.2", "fe80::1", "fd00::5", "::1", "cam-left", "cam_left.local", "switcher.church.lan", "localhost", "cam1.local."] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in ["", " ", "8.8.8.8", "172.32.0.1", "0.0.0.0", "255.255.255.255", "224.0.0.1", "2001:db8::1", "::ffff:8.8.8.8", "http://192.168.1.4", "192.168.1.4:80", "192.168.1.4/x", "admin:pw@192.168.1.4", "cam left", "cam\r\nX: y", "-cam", "cam-", "a..b", "127.1", "2130706433", "0x7f.1", "a?b", "a#b", &"a".repeat(64)] {
            assert!(!valid_host(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn an_address_off_the_network_is_never_connected_to() {
        assert!(resolve("8.8.8.8", 80).await.unwrap_err().contains("isn't on this network"));
        assert_eq!(resolve("127.0.0.1", 80).await.unwrap().to_string(), "127.0.0.1:80");
    }

    #[test]
    fn answers_are_read_whole_whichever_way_they_are_sent() {
        assert_eq!(answer(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nab", false), None);
        assert_eq!(answer(b"HTTP/1.1 200 OK\r\ncontent-length: 3\r\n\r\nabc", false), Some((200, "abc".into())));
        assert_eq!(answer(b"HTTP/1.0 406 No\r\n\r\nabc", false), None);
        assert_eq!(answer(b"HTTP/1.0 406 No\r\n\r\nabc", true), Some((406, "abc".into())));
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2;x=y\r\nde\r\n0\r\n\r\n";
        assert_eq!(answer(chunked, false), Some((200, "abcde".into())));
        assert_eq!(answer(&chunked[..chunked.len() - 8], false), None);
        assert_eq!(answer(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffffffffffff\r\nabc", false), None);
        assert_eq!(answer(b"nonsense\r\n\r\n", true), None);
    }
}
