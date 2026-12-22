//! Finding switchers and cameras, so nobody has to look up an address. Runs only when asked, and changes nothing.
//!
//! Ported from Churchfront Video's `DeviceFinder.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and
//! changed: rewritten in Rust, asking a limited number of addresses at once. The third pass of the original, what
//! announces itself on the network, is in the server, which already has the means.

use std::collections::BTreeSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::net::UdpSocket;

use crate::atem;
use crate::net::{http_get, is_private};

/// Camera pages asked for at once: each is an open connection, and a computer allows only so many.
const AT_ONCE: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Found {
    pub kind: Kind,
    pub host: String,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Switcher,
    CanonCamera,
    /// Often a PTZ camera, which then usually takes VISCA.
    NdiSource,
    BlackmagicDevice,
    /// A camera, converter or other device with a control page.
    WebPage,
}

/// Every address on the /24 networks this computer is on.
pub fn neighbours(own: impl IntoIterator<Item = Ipv4Addr>) -> Vec<Ipv4Addr> {
    let nets: BTreeSet<[u8; 3]> = own.into_iter().filter(|a| a.is_private()).map(|a| { let [x, y, z, _] = a.octets(); [x, y, z] }).collect();
    nets.into_iter().take(4).flat_map(|[a, b, c]| (1..=254).map(move |d| Ipv4Addr::new(a, b, c, d))).collect()
}

/// Asks each address whether it is a switcher or a Canon camera. `atem_port` and `canon_port` are the usual ones
/// except in tests.
pub async fn ask(hosts: &[Ipv4Addr], atem_port: u16, canon_port: u16, wait: Duration) -> Vec<Found> {
    let hosts: Vec<Ipv4Addr> = hosts.iter().copied().filter(|h| is_private(IpAddr::V4(*h))).collect();
    let (switchers, cameras) = tokio::join!(switchers(&hosts, atem_port, wait), cameras(&hosts, canon_port, wait));
    let mut found: Vec<Found> = switchers.into_iter().chain(cameras).collect();
    found.sort();
    found
}

/// The first packet of a session, to every address: every ATEM answers it, whatever its firmware.
async fn switchers(hosts: &[Ipv4Addr], port: u16, wait: Duration) -> Vec<Found> {
    let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await else { return Vec::new() };
    for h in hosts {
        let _ = socket.send_to(&atem::HELLO, SocketAddr::from((*h, port))).await;
    }
    let mut answered = BTreeSet::new();
    let mut buf = [0u8; 2048];
    let listen = async {
        loop {
            match socket.recv_from(&mut buf).await {
                Ok((n, from)) if n >= 12 && buf[0] & 0xF8 != 0 && from.port() == port => {
                    if let IpAddr::V4(ip) = from.ip() {
                        if hosts.contains(&ip) {
                            answered.insert(ip);
                        }
                    }
                }
                Ok(_) => {}
                Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    };
    let _ = tokio::time::timeout(wait, listen).await;
    answered.into_iter().map(|ip| Found { kind: Kind::Switcher, host: ip.to_string(), name: "ATEM switcher".into() }).collect()
}

async fn cameras(hosts: &[Ipv4Addr], port: u16, wait: Duration) -> Vec<Found> {
    let room = Arc::new(tokio::sync::Semaphore::new(AT_ONCE));
    let mut asks = tokio::task::JoinSet::new();
    for h in hosts {
        let (host, room) = (h.to_string(), room.clone());
        asks.spawn(async move {
            let _place = room.acquire_owned().await.ok()?;
            let (status, page) = http_get(&host, port, "/-wvhttp-01-/info.cgi", wait / 4).await?;
            let is_one = status == 200 && (page.contains("c.1.") || page.contains("s."));
            is_one.then(|| Found { kind: Kind::CanonCamera, name: canon_name(&page).unwrap_or_else(|| "Canon camera".into()), host })
        });
    }
    let mut found = Vec::new();
    while let Some(got) = asks.join_next().await {
        found.extend(got.ok().flatten());
    }
    found
}

fn canon_name(page: &str) -> Option<String> {
    ["c.1.name.utf8", "s.hardware", "s.product"].iter().find_map(|key| {
        let value = page.lines().find_map(|l| l.strip_prefix(key)?.trim_start_matches(':').strip_prefix('='))?.trim();
        (!value.is_empty()).then(|| value.chars().filter(|c| !c.is_control()).take(60).collect())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_networks_this_computer_is_on_are_searched() {
        let all = neighbours(["192.168.1.7", "192.168.1.9", "10.0.4.2", "8.8.8.8", "127.0.0.1", "169.254.3.3"].map(|a| a.parse().unwrap()));
        assert_eq!(all.len(), 2 * 254);
        assert!(all.iter().all(|a| a.is_private()));
    }

    #[test]
    fn a_camera_is_named_as_it_names_itself() {
        assert_eq!(canon_name("s.hardware:=Canon CR-N300\nc.1.name.utf8:=Pulpit cam\n").as_deref(), Some("Pulpit cam"));
        assert_eq!(canon_name("s.hardware=Canon CR-N300\nc.1.name.utf8:=\n").as_deref(), Some("Canon CR-N300"));
        assert_eq!(canon_name("nothing"), None);
    }
}
