use crate::{ApiError, DashboardState, fail};
use argon2::{
    Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString,
};
use axum::{
    Json,
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const SESSION_TTL: Duration = Duration::from_secs(8 * 3600);

#[derive(Serialize, Deserialize)]
struct Account {
    email: String,
    hash: String,
}

struct Session {
    /// Public handle, so the cookie value never leaves the server.
    id: String,
    expires: Instant,
    created: u64,
    ip: String,
    device: String,
}

#[derive(Default)]
struct Runtime {
    account: Option<Account>,
    sessions: HashMap<String, Session>,
    next_attempt: Option<Instant>,
}

pub struct Auth {
    directory: PathBuf,
    /// HMAC-SHA256 key that signs session JWTs; lives in jwt.key (mode 600).
    key: ring::hmac::Key,
    runtime: Mutex<Runtime>,
}

impl Auth {
    pub fn open(directory: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&directory)?;
        if fs::metadata(&directory)?.permissions().mode() & 0o077 != 0 {
            return Err("data directory must be private (chmod 700)".into());
        }
        let account = match fs::read(directory.join("account.json")) {
            Ok(bytes) => Some(serde_json::from_slice(&bytes)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        let path = directory.join("jwt.key");
        let secret = match fs::read(&path) {
            Ok(bytes) if bytes.len() == 32 => bytes,
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {
                let mut bytes = vec![0u8; 32];
                getrandom::fill(&mut bytes).map_err(|_| "randomness unavailable")?;
                private_write(&path, &bytes)?;
                bytes
            }
        };
        Ok(Self {
            key: ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &secret),
            directory,
            runtime: Mutex::new(Runtime {
                account,
                ..Runtime::default()
            }),
        })
    }
}

pub fn private_write(path: &Path, data: &[u8]) -> io::Result<()> {
    let suffix = random::<12>().map_err(|_| io::Error::other("randomness unavailable"))?;
    let staged = path.with_extension(format!("{suffix}.tmp"));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staged)?;
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&staged, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(staged);
    }
    result
}

pub fn random<const N: usize>() -> Result<String, ApiError> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes)
        .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "randomness unavailable"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

const JWT_HEADER: &str = r#"{"alg":"HS256","typ":"JWT"}"#;

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    jti: String,
    iat: u64,
    exp: u64,
}

fn sign_jwt(key: &ring::hmac::Key, claims: &Claims) -> String {
    let body = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(JWT_HEADER),
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).unwrap_or_default())
    );
    let tag = ring::hmac::sign(key, body.as_bytes());
    format!("{body}.{}", URL_SAFE_NO_PAD.encode(tag.as_ref()))
}

/// Verifies signature (constant time), the fixed HS256 header and expiry.
fn verify_jwt(key: &ring::hmac::Key, jwt: &str) -> Option<Claims> {
    let (body, signature) = jwt.rsplit_once('.')?;
    let (head, payload) = body.split_once('.')?;
    // Only our exact header is accepted, so "alg":"none" or RS/HS confusion can't apply.
    if URL_SAFE_NO_PAD.decode(head).ok()? != JWT_HEADER.as_bytes() {
        return None;
    }
    ring::hmac::verify(
        key,
        body.as_bytes(),
        &URL_SAFE_NO_PAD.decode(signature).ok()?,
    )
    .ok()?;
    let claims: Claims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (claims.exp > crate::store::now()).then_some(claims)
}

fn cookie(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|cookie| cookie.trim().strip_prefix("dokplaypi_session="))
}

/// The session id (jti) of a correctly signed, unexpired token.
fn token_in(auth: &Auth, headers: &HeaderMap) -> Option<String> {
    verify_jwt(&auth.key, cookie(headers)?).map(|claims| claims.jti)
}

/// A JWT alone isn't enough: its jti must still be live, so sign-out,
/// revocation and password changes take effect immediately.
fn valid(auth: &Auth, runtime: &Runtime, headers: &HeaderMap) -> bool {
    token_in(auth, headers)
        .and_then(|jti| runtime.sessions.get(&jti))
        .is_some_and(|session| session.expires > Instant::now())
}

pub async fn require_session(
    State(state): State<DashboardState>,
    request: Request,
    next: Next,
) -> Response {
    let auth = &state.settings.auth;
    if !valid(auth, &*auth.runtime.lock().await, request.headers()) {
        return fail(StatusCode::UNAUTHORIZED, "sign in to continue").into_response();
    }
    next.run(request).await
}

pub async fn status(State(state): State<DashboardState>, headers: HeaderMap) -> Json<Value> {
    let runtime = state.settings.auth.runtime.lock().await;
    let authenticated = valid(&state.settings.auth, &runtime, &headers);
    Json(json!({
        "authenticated": authenticated,
        "needsSetup": runtime.account.is_none(),
        "canSetup": state.local,
        "email": runtime.account.as_ref().filter(|_| authenticated).map(|account| &account.email),
    }))
}

#[derive(Deserialize)]
pub struct Credentials {
    email: String,
    password: String,
}

fn device(headers: &HeaderMap) -> String {
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let browser = [
        ("Edg/", "Edge"),
        ("Firefox/", "Firefox"),
        ("Chrome/", "Chrome"),
        ("Safari/", "Safari"),
        ("curl/", "curl"),
    ]
    .iter()
    .find(|(marker, _)| agent.contains(marker))
    .map_or("Unknown browser", |(_, name)| name);
    let system = [
        ("Android", "Android"),
        ("iPhone", "iOS"),
        ("iPad", "iPadOS"),
        ("Windows", "Windows"),
        ("Mac OS", "macOS"),
        ("Linux", "Linux"),
    ]
    .iter()
    .find(|(marker, _)| agent.contains(marker))
    .map(|(_, name)| *name);
    match system {
        Some(system) => format!("{browser} on {system}"),
        None => browser.to_owned(),
    }
}

pub async fn list_sessions(State(state): State<DashboardState>, headers: HeaderMap) -> Json<Value> {
    let mut runtime = state.settings.auth.runtime.lock().await;
    let now = Instant::now();
    runtime.sessions.retain(|_, session| session.expires > now);
    let own = token_in(&state.settings.auth, &headers);
    let wall = crate::store::now();
    let mut list: Vec<Value> = runtime
        .sessions
        .iter()
        .map(|(key, session)| {
            json!({
                "id": session.id, "ip": session.ip, "device": session.device,
                "created": session.created,
                "expires": wall + (session.expires - now).as_secs(),
                "current": Some(key) == own.as_ref(),
            })
        })
        .collect();
    list.sort_by_key(|session| std::cmp::Reverse(session["created"].as_u64()));
    Json(json!(list))
}

pub async fn revoke_session(
    State(state): State<DashboardState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Json<Value> {
    let mut runtime = state.settings.auth.runtime.lock().await;
    runtime.sessions.retain(|_, session| session.id != id);
    Json(json!({ "ok": true }))
}

pub async fn sign_in(
    State(state): State<DashboardState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(credentials): Json<Credentials>,
) -> Result<Response, ApiError> {
    let auth = &state.settings.auth;
    let mut runtime = auth
        .runtime
        .try_lock()
        .map_err(|_| fail(StatusCode::TOO_MANY_REQUESTS, "try again in a moment"))?;
    let now = Instant::now();
    if runtime.next_attempt.is_some_and(|next| next > now) {
        return Err(fail(
            StatusCode::TOO_MANY_REQUESTS,
            "wait two seconds before trying again",
        ));
    }
    runtime.next_attempt = Some(now + Duration::from_secs(2));
    let email = credentials.email.trim().to_ascii_lowercase();
    if credentials.password.len() > 256 || email.len() > 254 {
        return Err(fail(StatusCode::BAD_REQUEST, "credentials are too long"));
    }

    let stored_hash = runtime.account.as_ref().map(|account| account.hash.clone());
    if stored_hash.is_none() {
        if !state.local
            || headers.get(header::ORIGIN).is_some_and(|origin| {
                !origin.to_str().ok().is_some_and(|origin| {
                    ["http://localhost:", "http://127.0.0.1:", "http://[::1]:"]
                        .iter()
                        .any(|prefix| origin.starts_with(prefix))
                })
            })
        {
            return Err(fail(
                StatusCode::FORBIDDEN,
                "set up the account through the local SSH tunnel",
            ));
        }
        if credentials.password.len() < 12
            || !email.split_once('@').is_some_and(|(name, domain)| {
                !name.is_empty() && !domain.is_empty() && !email.contains(char::is_whitespace)
            })
        {
            return Err(fail(
                StatusCode::BAD_REQUEST,
                "enter an email and a password of at least 12 bytes",
            ));
        }
    }
    let creating = stored_hash.is_none();
    let password = credentials.password;
    let verified = tokio::task::spawn_blocking(move || {
        if let Some(hash) = stored_hash {
            let hash = PasswordHash::new(&hash).ok()?;
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .ok()?;
            Some(String::new())
        } else {
            hash_password(&password)
        }
    })
    .await
    .ok()
    .flatten();

    if creating {
        let hash = verified.ok_or_else(|| {
            fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not create account",
            )
        })?;
        let account = Account { email, hash };
        let encoded = serde_json::to_vec(&account).map_err(|_| {
            fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not encode account",
            )
        })?;
        private_write(&auth.directory.join("account.json"), &encoded)
            .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "could not save account"))?;
        runtime.account = Some(account);
    } else if verified.is_none()
        || !runtime
            .account
            .as_ref()
            .is_some_and(|account| account.email == email)
    {
        return Err(fail(
            StatusCode::UNAUTHORIZED,
            "email or password is incorrect",
        ));
    }

    runtime.sessions.retain(|_, session| session.expires > now);
    if runtime.sessions.len() >= 16
        && let Some(oldest) = runtime
            .sessions
            .iter()
            .min_by_key(|(_, session)| session.expires)
            .map(|(key, _)| key.clone())
    {
        runtime.sessions.remove(&oldest);
    }
    let token = random::<24>()?;
    let issued = crate::store::now();
    let jwt = sign_jwt(
        &auth.key,
        &Claims {
            sub: runtime
                .account
                .as_ref()
                .map(|a| a.email.clone())
                .unwrap_or_default(),
            jti: token.clone(),
            iat: issued,
            exp: issued + SESSION_TTL.as_secs(),
        },
    );
    let session = Session {
        id: random::<9>()?,
        expires: Instant::now() + SESSION_TTL,
        created: crate::store::now(),
        ip: client_ip(&state, peer, &headers),
        device: device(&headers),
    };
    runtime.sessions.insert(token.clone(), session);
    Ok((
        [(
            header::SET_COOKIE,
            format!(
                "dokplaypi_session={jwt}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}",
                SESSION_TTL.as_secs(),
                if secure(&headers) { "; Secure" } else { "" }
            ),
        )],
        Json(json!({"ok": true})),
    )
        .into_response())
}

fn hash_password(password: &str) -> Option<String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).ok()?;
    let salt = SaltString::encode_b64(&salt).ok()?;
    let params = Params::new(12 * 1024, 3, 1, None).ok()?;
    let argon = Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    Some(
        argon
            .hash_password(password.as_bytes(), &salt)
            .ok()?
            .to_string(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    email: String,
    current_password: String,
    new_password: Option<String>,
}

pub async fn update_profile(
    State(state): State<DashboardState>,
    headers: HeaderMap,
    Json(profile): Json<Profile>,
) -> Result<Json<Value>, ApiError> {
    let auth = &state.settings.auth;
    let mut runtime = auth.runtime.lock().await;
    let now = Instant::now();
    if runtime.next_attempt.is_some_and(|next| next > now) {
        return Err(fail(
            StatusCode::TOO_MANY_REQUESTS,
            "wait two seconds before trying again",
        ));
    }
    runtime.next_attempt = Some(now + Duration::from_secs(2));
    let email = profile.email.trim().to_ascii_lowercase();
    let new = profile.new_password.filter(|password| !password.is_empty());
    if email.len() > 254
        || email.contains(char::is_whitespace)
        || !email
            .split_once('@')
            .is_some_and(|(name, domain)| !name.is_empty() && !domain.is_empty())
    {
        return Err(fail(StatusCode::BAD_REQUEST, "enter a valid email"));
    }
    if profile.current_password.len() > 256
        || new
            .as_ref()
            .is_some_and(|password| !(12..=256).contains(&password.len()))
    {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "new passwords need at least 12 characters",
        ));
    }
    let stored = runtime
        .account
        .as_ref()
        .map(|account| account.hash.clone())
        .ok_or_else(|| fail(StatusCode::CONFLICT, "no account exists"))?;
    let changed = new.is_some();
    let current = profile.current_password;
    let hash = tokio::task::spawn_blocking(move || {
        Argon2::default()
            .verify_password(current.as_bytes(), &PasswordHash::new(&stored).ok()?)
            .ok()?;
        match new {
            Some(password) => hash_password(&password),
            None => Some(stored),
        }
    })
    .await
    .ok()
    .flatten()
    // Not 401: the dashboard treats that as an expired session.
    .ok_or_else(|| fail(StatusCode::FORBIDDEN, "current password is incorrect"))?;
    let account = Account { email, hash };
    serde_json::to_vec(&account)
        .map_err(io::Error::other)
        .and_then(|data| private_write(&auth.directory.join("account.json"), &data))
        .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "could not save account"))?;
    runtime.account = Some(account);
    if changed {
        // Sign out every other browser.
        let own = token_in(&state.settings.auth, &headers);
        runtime.sessions.retain(|key, _| Some(key) == own.as_ref());
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn sign_out(State(state): State<DashboardState>, headers: HeaderMap) -> Response {
    if let Some(token) = token_in(&state.settings.auth, &headers) {
        state
            .settings
            .auth
            .runtime
            .lock()
            .await
            .sessions
            .remove(&token);
    }
    (
        [(
            header::SET_COOKIE,
            "dokplaypi_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
        )],
        Json(json!({"ok": true})),
    )
        .into_response()
}

/// Mark the cookie Secure when the browser reached us over HTTPS.
fn secure(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .is_some_and(|value| value.as_bytes() == b"https")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn jwt_round_trip_and_tamper() {
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &[7; 32]);
        let other = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &[8; 32]);
        let now = crate::store::now();
        let claims = Claims {
            sub: "a@b".into(),
            jti: "x".into(),
            iat: now,
            exp: now + 60,
        };
        let jwt = sign_jwt(&key, &claims);
        assert_eq!(verify_jwt(&key, &jwt).unwrap().jti, "x");
        assert!(verify_jwt(&other, &jwt).is_none());
        let expired = sign_jwt(
            &key,
            &Claims {
                exp: now - 1,
                ..claims
            },
        );
        assert!(verify_jwt(&key, &expired).is_none());
        let parts: Vec<&str> = jwt.split('.').collect();
        let none = format!(
            "{}.{}.",
            URL_SAFE_NO_PAD.encode(r#"{"alg":"none"}"#),
            parts[1]
        );
        assert!(verify_jwt(&key, &none).is_none());
    }
}

/// The proxy connects from the Pi's own LAN address; trust its forwarded header only then.
fn client_ip(state: &DashboardState, peer: std::net::SocketAddr, headers: &HeaderMap) -> String {
    if Some(peer.ip()) == state.settings.host.lan_ip
        && let Some(forwarded) = headers
            .get("x-forwarded-for")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<std::net::IpAddr>().ok())
    {
        return forwarded.to_string();
    }
    peer.ip().to_string()
}

/// Picks up a password reset made over SSH: when account.json no longer
/// matches memory, reload it and sign every session out.
pub async fn watch_account(auth: std::sync::Arc<crate::Settings>) {
    let path = auth.auth.directory.join("account.json");
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(account) = serde_json::from_slice::<Account>(&bytes) else {
            continue;
        };
        let mut runtime = auth.auth.runtime.lock().await;
        let changed = runtime
            .account
            .as_ref()
            .is_none_or(|current| current.hash != account.hash || current.email != account.email);
        if changed {
            eprintln!("account changed on disk; signing out all sessions");
            runtime.account = Some(account);
            runtime.sessions.clear();
        }
    }
}

fn read_line(prompt: &str) -> io::Result<String> {
    use std::io::BufRead;
    eprint!("{prompt}");
    io::stderr().flush()?;
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    Ok(line.trim_end_matches(['\r', '\n']).to_owned())
}

fn read_secret(prompt: &str) -> io::Result<String> {
    use std::io::BufRead;
    eprint!("{prompt}");
    io::stderr().flush()?;
    // Turn off terminal echo while the password is typed.
    let mut term: libc::termios = unsafe { std::mem::zeroed() };
    let tty = unsafe { libc::tcgetattr(0, &mut term) } == 0;
    if tty {
        let mut quiet = term;
        quiet.c_lflag &= !libc::ECHO;
        unsafe { libc::tcsetattr(0, libc::TCSANOW, &quiet) };
    }
    let mut line = String::new();
    let result = io::stdin().lock().read_line(&mut line);
    if tty {
        unsafe { libc::tcsetattr(0, libc::TCSANOW, &term) };
        eprintln!();
    }
    result?;
    Ok(line.trim_end_matches(['\r', '\n']).to_owned())
}

/// `dokplaypi reset-password [--data DIR]`, run over SSH on the Pi.
pub fn reset_password(directory: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let path = directory.join("account.json");
    let mut account: Account = match fs::read(&path) {
        Ok(bytes) => {
            let account: Account = serde_json::from_slice(&bytes)?;
            eprintln!("Resetting the password for {}", account.email);
            account
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            eprintln!("No administrator yet. Creating one.");
            let email = read_line("Email: ")?.trim().to_ascii_lowercase();
            if email.len() > 254
                || email.contains(char::is_whitespace)
                || !email
                    .split_once('@')
                    .is_some_and(|(name, domain)| !name.is_empty() && !domain.is_empty())
            {
                return Err("enter a valid email".into());
            }
            Account {
                email,
                hash: String::new(),
            }
        }
        Err(error) => return Err(format!("cannot read {}: {error}", path.display()).into()),
    };
    let password = read_secret("New password: ")?;
    if !(12..=256).contains(&password.len()) {
        return Err("password must be 12 to 256 characters".into());
    }
    if read_secret("Repeat password: ")? != password {
        return Err("passwords do not match".into());
    }
    account.hash = hash_password(&password).ok_or("could not hash password")?;
    private_write(&path, &serde_json::to_vec(&account)?)?;
    eprintln!("Saved. Every signed-in browser will be signed out within a few seconds.");
    Ok(())
}
