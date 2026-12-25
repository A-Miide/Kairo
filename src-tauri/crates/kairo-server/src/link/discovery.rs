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

/// The private addresses a PC advertised. It may give several (cable, Wi-Fi, a virtual network), and only
/// trying them says which one is reachable from here.
pub(crate) fn private_addrs(addrs: impl IntoIterator<Item = IpAddr>, port: u16) -> Vec<String> {
    let mut v: Vec<IpAddr> = addrs.into_iter().filter(|a| a.is_ipv4() && super::guard::is_private(*a)).collect();
    v.sort();
    v.iter().map(|ip| format!("{ip}:{port}")).collect()
}

/// Where to try the director `id`: the address that worked last, then those it advertises now (its address changes
/// when the router gives it another).
pub(crate) fn addresses(link: &Link, id: &str, last: Option<String>) -> Vec<String> {
    let mut v: Vec<String> = last.into_iter().collect();
    if let Some(f) = lock(&link.inner.found).get(id) {
        for a in &f.addrs {
            if !v.contains(a) {
                v.push(a.clone());
            }
        }
    }
    v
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
                    let addrs = private_addrs(info.get_addresses().iter().copied(), info.get_port());
                    let Some(addr) = addrs.first().cloned() else { continue };
                    lock(&link.inner.found).insert(id.clone(), Found { full: info.get_fullname().to_string(), id, name, addr, addrs, seen: Instant::now() });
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
        assert_eq!(private_addrs([a("8.8.8.8"), a("192.168.1.20"), a("fe80::1")], 7788), ["192.168.1.20:7788"]);
        assert!(private_addrs([a("8.8.8.8"), a("1.1.1.1")], 7788).is_empty());
        assert_eq!(private_addrs([a("192.168.1.2"), a("10.0.0.9")], 1), ["10.0.0.9:1", "192.168.1.2:1"]);
    }
}
