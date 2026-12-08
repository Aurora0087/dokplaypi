//! Name-based HTTP proxy on LAN port 80 plus mDNS publishing, so apps open as
//! `http://<service>.<hostname>.local` instead of `http://IP:port`.

use std::{collections::BTreeMap, net::SocketAddr, sync::Arc, time::Duration};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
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
                forward(client, peer, settings, dashboard),
            )
            .await;
        });
    }
}

async fn forward(
    mut client: TcpStream,
    peer: SocketAddr,
    settings: Arc<Settings>,
    dashboard: SocketAddr,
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
            name.trim().eq_ignore_ascii_case("host").then(|| value.trim().to_owned())
        })
        .unwrap_or_default()
        .to_ascii_lowercase();
    let host = host.split(':').next().unwrap_or_default().to_owned();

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
    out.extend_from_slice(b"\r\nX-Forwarded-Proto: http");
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
    let service = store
        .state
        .services
        .values()
        .find(|service| service_domain(service) == host)?;
    (service.lan_web && service.port != 0).then_some(Target::Port(service.port))
}

async fn reply(client: &mut TcpStream, status: &str) -> std::io::Result<()> {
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
        running.retain(|name, child| {
            wanted.contains(name) && matches!(child.try_wait(), Ok(None))
        });
        for name in wanted {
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
