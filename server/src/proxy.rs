//! Name-based HTTP proxy on LAN port 80 plus mDNS publishing, so apps open as
//! `http://<service>.<hostname>.local` instead of `http://IP:port`.

use std::{collections::BTreeMap, net::SocketAddr, sync::Arc, time::Duration};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    process::{Child, Command},
};

use crate::{Settings, stats};

const MAX_HEAD: usize = 16 * 1024;

/// The mDNS suffix every published name ends with, e.g. `-pizero.local`.
/// A single label before `.local` is what every mDNS client resolves; many
/// (Linux nss-mdns, Android, Chrome) refuse `app.pizero.local`.
pub fn suffix() -> String {
    format!("-{}.local", stats::hostname().to_ascii_lowercase())
}

/// Name a service answers to over the LAN.
pub fn domain(id: &str) -> String {
    format!("{id}{}", suffix())
}

/// The name a service is published under: its custom domain, or the generated one.
pub fn service_domain(service: &crate::store::Service) -> String {
    if service.domain.is_empty() {
        domain(&service.id)
    } else {
        service.domain.clone()
    }
}

pub async fn serve(listener: TcpListener, settings: Arc<Settings>, dashboard: SocketAddr) {
    loop {
        let Ok((client, peer)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let settings = Arc::clone(&settings);
        tokio::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_secs(4 * 3600),
                forward(client, peer, settings, dashboard, "http"),
            )
            .await;
        });
    }
}

/// HTTPS on port 443 with certificates from the local CA.
pub async fn serve_tls(
    listener: TcpListener,
    settings: Arc<Settings>,
    dashboard: SocketAddr,
    acceptor: tokio_rustls::TlsAcceptor,
) {
    loop {
        let Ok((client, peer)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let settings = Arc::clone(&settings);
        let acceptor = acceptor.clone();
        tokio::spawn(async move {
            let Ok(Ok(stream)) =
                tokio::time::timeout(Duration::from_secs(10), acceptor.accept(client)).await
            else {
                return;
            };
            let _ = tokio::time::timeout(
                Duration::from_secs(4 * 3600),
                forward(stream, peer, settings, dashboard, "https"),
            )
            .await;
        });
    }
}

async fn forward<S: AsyncRead + AsyncWrite + Unpin>(
    mut client: S,
    peer: SocketAddr,
    settings: Arc<Settings>,
    dashboard: SocketAddr,
    proto: &str,
) -> std::io::Result<()> {
    let mut head = Vec::with_capacity(2048);
    let mut buffer = [0u8; 2048];
    let end = loop {
        let read =
            tokio::time::timeout(Duration::from_secs(15), client.read(&mut buffer)).await??;
        if read == 0 {
            return Ok(());
        }
        head.extend_from_slice(&buffer[..read]);
        if let Some(end) = head.windows(4).position(|w| w == b"\r\n\r\n") {
            break end;
        }
        if head.len() > MAX_HEAD {
            return reply(&mut client, "431 Request Header Fields Too Large").await;
        }
    };
    let text = String::from_utf8_lossy(&head[..end]).into_owned();
    let host = text
        .lines()
        .skip(1)
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.trim()
                .eq_ignore_ascii_case("host")
                .then(|| value.trim().to_owned())
        })
        .unwrap_or_default()
        .to_ascii_lowercase();
    let host = host.split(':').next().unwrap_or_default().to_owned();
    let path = text
        .split_whitespace()
        .nth(1)
        .unwrap_or_default()
        .to_owned();
    if proto == "http" {
        if let Some(token) = path.strip_prefix("/.well-known/acme-challenge/")
            && let Some(authority) = &settings.tls
        {
            let answer = authority
                .challenges
                .lock()
                .ok()
                .and_then(|map| map.get(token).cloned());
            return match answer {
                Some(key) => {
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{key}",
                        key.len()
                    );
                    client.write_all(response.as_bytes()).await
                }
                None => reply(&mut client, "404 Not Found").await,
            };
        }
        // Public names with a certificate always use HTTPS.
        if crate::acme::is_public(&host)
            && settings.tls.as_ref().is_some_and(|authority| {
                authority
                    .acme
                    .read()
                    .is_ok_and(|map| map.contains_key(&host))
                    || authority.custom.read().is_ok_and(|list| {
                        list.iter().any(|(_, key)| crate::tls::covers(key, &host))
                    })
            })
        {
            let location = format!("https://{host}{path}");
            let response = format!(
                "HTTP/1.1 301 Moved Permanently\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            return client.write_all(response.as_bytes()).await;
        }
    }

    let target = match resolve(&host, &settings).await {
        Some(Target::Dashboard) => dashboard,
        Some(Target::Port(port)) => SocketAddr::from(([127, 0, 0, 1], port)),
        None => return reply(&mut client, "404 Not Found").await,
    };
    let Ok(mut upstream) = TcpStream::connect(target).await else {
        return reply(&mut client, "502 Bad Gateway").await;
    };
    // Re-emit the head with the real client address for the app's logs.
    let first = text.find("\r\n").unwrap_or(text.len());
    let mut out = Vec::with_capacity(head.len() + 64);
    out.extend_from_slice(text[..first].as_bytes());
    out.extend_from_slice(format!("\r\nX-Forwarded-For: {}", peer.ip()).as_bytes());
    out.extend_from_slice(format!("\r\nX-Forwarded-Proto: {proto}").as_bytes());
    for line in text[first..].split("\r\n").filter(|line| !line.is_empty()) {
        let name = line.split(':').next().unwrap_or_default().trim();
        if !name.eq_ignore_ascii_case("x-forwarded-for")
            && !name.eq_ignore_ascii_case("x-forwarded-proto")
        {
            out.extend_from_slice(b"\r\n");
            out.extend_from_slice(line.as_bytes());
        }
    }
    out.extend_from_slice(&head[end..]);
    upstream.write_all(&out).await?;
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

enum Target {
    Dashboard,
    Port(u16),
}

async fn resolve(host: &str, settings: &Settings) -> Option<Target> {
    let hostname = stats::hostname().to_ascii_lowercase();
    if host == format!("{hostname}.local") {
        return Some(Target::Dashboard);
    }
    if host == domain("dokplaypi") {
        return Some(Target::Dashboard);
    }
    let store = settings.store.lock().await;
    if !store.state.server_domain.domain.is_empty() && host == store.state.server_domain.domain {
        return Some(Target::Dashboard);
    }
    let service = store
        .state
        .services
        .values()
        .find(|service| service_domain(service) == host)?;
    (service.lan_web && service.port != 0).then_some(Target::Port(service.port))
}

async fn reply<S: AsyncWrite + Unpin>(client: &mut S, status: &str) -> std::io::Result<()> {
    let body = format!("{status}\n");
    client
        .write_all(
            format!(
                "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await
}

/// Keeps one `avahi-publish -a` per name alive, matching the current services.
pub async fn publish(settings: Arc<Settings>, ip: std::net::IpAddr) {
    let mut running: BTreeMap<String, Child> = BTreeMap::new();
    loop {
        let mut wanted = vec![domain("dokplaypi")];
        {
            let store = settings.store.lock().await;
            wanted.extend(
                store
                    .state
                    .services
                    .values()
                    .filter(|service| service.lan_web && service.port != 0)
                    .map(service_domain),
            );
        }
        if let Some(authority) = &settings.tls
            && let Ok(mut names) = authority.names.write()
        {
            names.clear();
            names.extend(wanted.iter().cloned());
            names.insert(format!("{}.local", stats::hostname().to_ascii_lowercase()));
        }
        running.retain(|name, child| wanted.contains(name) && matches!(child.try_wait(), Ok(None)));
        for name in wanted.into_iter().filter(|name| name.ends_with(".local")) {
            if running.contains_key(&name) {
                continue;
            }
            match Command::new("avahi-publish")
                .args(["-a", "-R", &name, &ip.to_string()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .spawn()
            {
                Ok(child) => {
                    running.insert(name, child);
                }
                Err(error) => {
                    eprintln!("mDNS publishing unavailable ({error}); install avahi-utils");
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(20)).await;
    }
}
