//! A shell inside a container, bridged from a WebSocket to the Docker Engine exec API.
use crate::{ApiError, DashboardState, engine, fail};
use axum::{
    extract::{
        Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

const SOCKET: &str = "/var/run/docker.sock";

#[derive(Deserialize)]
pub struct Size {
    cols: u16,
    rows: u16,
}

pub async fn open(
    State(state): State<DashboardState>,
    Path(container): Path<String>,
    Query(size): Query<Size>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    // WebSockets skip CORS, so another site's page must be turned away here.
    let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
    let origin = text(header::ORIGIN).and_then(|origin| {
        origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"))
    });
    if origin.is_none() || origin != text(header::HOST) {
        return Err(fail(StatusCode::FORBIDDEN, "unrecognized terminal origin"));
    }
    if !engine::valid_container(&container) {
        return Err(fail(StatusCode::BAD_REQUEST, "invalid container"));
    }
    let permit = state
        .settings
        .terminals
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            fail(
                StatusCode::TOO_MANY_REQUESTS,
                "close another terminal first",
            )
        })?;
    Ok(upgrade
        .max_message_size(16 * 1024)
        .on_upgrade(async move |mut socket| {
            let _permit = permit;
            if let Err(error) = bridge(&mut socket, &container, size).await {
                let message = format!("\r\nTerminal error: {error}\r\n");
                let _ = socket
                    .send(Message::Binary(message.into_bytes().into()))
                    .await;
            }
        }))
}

async fn send_request(
    stream: &mut UnixStream,
    version: &str,
    path: &str,
    extra: &str,
    body: &str,
) -> io::Result<()> {
    let request = format!(
        "POST {path} HTTP/{version}\r\nHost: docker\r\nContent-Type: application/json\r\n\
         Content-Length: {}\r\n{extra}\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).await
}

/// A one-shot call. HTTP/1.0 makes the daemon close the connection after its reply.
async fn call(path: &str, body: &str) -> io::Result<String> {
    let mut stream = UnixStream::connect(SOCKET).await?;
    send_request(&mut stream, "1.0", path, "", body).await?;
    let mut reply = String::new();
    stream.take(64 * 1024).read_to_string(&mut reply).await?;
    let (head, body) = reply
        .split_once("\r\n\r\n")
        .ok_or_else(|| io::Error::other("invalid Docker reply"))?;
    if !head
        .split(' ')
        .nth(1)
        .is_some_and(|status| status.starts_with('2'))
    {
        return Err(io::Error::other(body.trim().to_owned()));
    }
    Ok(body.to_owned())
}

async fn resize(exec: &str, size: &Size) {
    let path = format!(
        "/exec/{exec}/resize?h={}&w={}",
        size.rows.clamp(2, 300),
        size.cols.clamp(2, 500)
    );
    let _ = call(&path, "").await;
}

async fn bridge(socket: &mut WebSocket, container: &str, size: Size) -> io::Result<()> {
    let create = json!({
        "AttachStdin": true, "AttachStdout": true, "AttachStderr": true, "Tty": true,
        "Env": ["TERM=xterm-256color"],
        "Cmd": ["/bin/sh", "-c", "command -v bash >/dev/null && exec bash || exec sh"],
    });
    let reply = call(
        &format!("/containers/{container}/exec"),
        &create.to_string(),
    )
    .await?;
    let exec = serde_json::from_str::<Value>(&reply)?["Id"]
        .as_str()
        .ok_or_else(|| io::Error::other("Docker did not create a shell"))?
        .to_owned();

    let mut docker = UnixStream::connect(SOCKET).await?;
    send_request(
        &mut docker,
        "1.1",
        &format!("/exec/{exec}/start"),
        "Connection: Upgrade\r\nUpgrade: tcp\r\n",
        r#"{"Detach":false,"Tty":true}"#,
    )
    .await?;
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 4096 {
            return Err(io::Error::other("invalid Docker reply"));
        }
        head.push(docker.read_u8().await?);
    }
    if !head.starts_with(b"HTTP/1.1 101") && !head.starts_with(b"HTTP/1.1 200") {
        return Err(io::Error::other("Docker could not start a shell"));
    }
    resize(&exec, &size).await;

    let (mut output, mut input) = docker.into_split();
    let mut buffer = [0; 4096];
    loop {
        tokio::select! {
            read = output.read(&mut buffer) => {
                let count = read?;
                if count == 0 {
                    break;
                }
                let data = buffer[..count].to_vec().into();
                if socket.send(Message::Binary(data)).await.is_err() {
                    break;
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Binary(data))) => input.write_all(&data).await?,
                Some(Ok(Message::Text(text))) => {
                    if let Ok(size) = serde_json::from_str::<Size>(&text) {
                        resize(&exec, &size).await;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
    // Docker keeps the shell running after a disconnect, so ask it to leave.
    let _ = input.write_all(b"\x03\nexit\n").await;
    Ok(())
}
