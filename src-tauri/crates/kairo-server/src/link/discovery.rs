//! Finding PCs on the network: a director advertises `_kairo._tcp` (mDNS, the same thing Bonjour
//! uses), and a PC that is not linked yet browses for it. The address typed by hand is the fallback
//! when a network blocks multicast. Only private addresses are ever taken from an advertisement.

use std::net::IpAddr;
use std::time::{Duration, Instant};

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};

use super::{Found, Link};
use crate::util::lock;
use crate::Shared;

const SERVICE: &str = "_kairo._tcp.local.";
const KEEP: Duration = Duration::from_secs(10 * 60);

fn daemon(link: &Link) -> Option<ServiceDaemon> {
    let mut d = lock(&link.inner.mdns);
    if d.is_none() {
        *d = ServiceDaemon::new().ok();
    }
    d.clone()
}

/// Tells the network a director is here, on `port`. Best effort: a network without multicast still works by address.
pub(crate) fn advertise(app: &Shared, port: u16) {
    let link = &app.link;
    let Some(d) = daemon(link) else { return };
    let (id, name) = (link.self_id(), link.name());
    let short = &id[..8.min(id.len())];
    let props = [("id", id.as_str()), ("name", name.as_str()), ("v", "1")];
    let host = format!("kairo-{short}.local.");
    match ServiceInfo::new(SERVICE, &format!("kairo-{short}"), &host, "", port, &props[..]) {
        Ok(info) => {
            if let Err(e) = d.register(info.enable_addr_auto()) {
                eprintln!("[Link] Not advertised on the network: {e}");
            }
        }
        Err(e) => eprintln!("[Link] Not advertised on the network: {e}"),
    }
}

/// The address a PC advertised, if it gave a private one.
pub(crate) fn pick_addr(addrs: impl IntoIterator<Item = IpAddr>, port: u16) -> Option<String> {
    let mut v: Vec<IpAddr> = addrs.into_iter().filter(|a| a.is_ipv4() && super::guard::is_private(*a)).collect();
    v.sort();
    v.first().map(|ip| format!("{ip}:{port}"))
}

/// Starts looking for directors (once; it keeps listening).
pub(crate) fn browse(app: &Shared) {
    let link = &app.link;
    if link.inner.browsing.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let Some(d) = daemon(link) else {
        link.inner.browsing.store(false, std::sync::atomic::Ordering::SeqCst);
        return;
    };
    let Ok(rx) = d.browse(SERVICE) else {
        link.inner.browsing.store(false, std::sync::atomic::Ordering::SeqCst);
        return;
    };
    let link = link.clone();
    tokio::spawn(async move {
        let me = link.self_id();
        while let Ok(ev) = rx.recv_async().await {
            match ev {
                ServiceEvent::ServiceResolved(info) => {
                    let Some(id) = info.get_property_val_str("id").map(str::to_string).filter(|i| *i != me) else { continue };
                    let name = super::store::clean_name(info.get_property_val_str("name").unwrap_or("Kairo PC"));
                    let Some(addr) = pick_addr(info.get_addresses().iter().copied(), info.get_port()) else { continue };
                    lock(&link.inner.found).insert(id.clone(), Found { full: info.get_fullname().to_string(), id, name, addr, seen: Instant::now() });
                }
                ServiceEvent::ServiceRemoved(_, full) => lock(&link.inner.found).retain(|_, f| f.full != full),
                _ => {}
            }
        }
    });
}

/// PCs seen lately.
pub(crate) fn found(link: &Link) -> Vec<Found> {
    let mut f = lock(&link.inner.found);
    f.retain(|_, x| x.seen.elapsed() < KEEP);
    let mut v: Vec<Found> = f.values().cloned().collect();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_ipv4_addresses_are_taken_from_an_advertisement() {
        let a = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(pick_addr([a("8.8.8.8"), a("192.168.1.20"), a("fe80::1")], 7788).as_deref(), Some("192.168.1.20:7788"));
        assert_eq!(pick_addr([a("8.8.8.8"), a("1.1.1.1")], 7788), None);
        assert_eq!(pick_addr([a("10.0.0.9"), a("192.168.1.2")], 1).as_deref(), Some("10.0.0.9:1"));
    }
}
