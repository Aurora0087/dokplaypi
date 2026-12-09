mod acme;
mod api;
mod auth;
mod engine;
mod proxy;
mod stats;
mod store;
mod tasks;
mod terminal;
mod tls;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use serde_json::{Value, json};
use std::{
    env,
    error::Error,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::Arc,
};
use tokio::{
    net::TcpListener,
    sync::{Mutex, Semaphore},
};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct DashboardState {
    settings: Arc<Settings>,
    local: bool,
}

pub struct Settings {
    host: engine::Host,
    mutations: Arc<Mutex<()>>,
    auth: auth::Auth,
    store: Mutex<store::Store>,
    reserved_ports: Vec<u16>,
    terminals: Arc<Semaphore>,
    running_tasks: tasks::Running,
    tls: Option<Arc<tls::Authority>>,
}

type ApiError = (StatusCode, Json<Value>);

fn fail(status: StatusCode, message: impl Into<String>) -> ApiError {
    (status, Json(json!({ "error": message.into() })))
}

async fn unknown_api() -> ApiError {
    fail(StatusCode::NOT_FOUND, "unknown API endpoint")
}

async fn protect(
    State(allowed_hosts): State<Arc<Vec<String>>>,
    request: Request,
    next: Next,
) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<axum::http::uri::Authority>().ok());
    if request.uri().authority().is_some()
        || !host.is_some_and(|authority| {
            allowed_hosts
                .iter()
                .any(|host| authority.host().eq_ignore_ascii_case(host))
                || EXTRA_HOSTS.read().is_ok_and(|extra| {
                    extra
                        .iter()
                        .any(|h| authority.host().eq_ignore_ascii_case(h))
                })
        })
    {
        return fail(StatusCode::FORBIDDEN, "unrecognized dashboard host").into_response();
    }
    let api = request.uri().path().starts_with("/api/");
    if api
        && !matches!(*request.method(), Method::GET | Method::HEAD)
        && request
            .headers()
            .get("X-Dokplaypi")
            .and_then(|value| value.to_str().ok())
            != Some("1")
    {
        return fail(StatusCode::FORBIDDEN, "missing X-Dokplaypi header").into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
    if api {
        headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    }
    response
}

fn router(state: DashboardState, web: &PathBuf, hosts: Vec<String>) -> Router {
    let api = Router::new()
        .route("/dashboard", get(api::dashboard))
        .route("/projects", post(api::create_project))
        .route(
            "/projects/{name}",
            get(api::project)
                .put(api::update_project)
                .delete(api::delete_project),
        )
        .route("/services", post(api::create_service))
        .route(
            "/services/{id}",
            get(api::read_service)
                .put(api::update_service)
                .delete(api::delete_service),
        )
        .route(
            "/services/{id}/{operation}",
            get(api::inspect).post(api::operate),
        )
        .route("/cleanup", post(api::cleanup))
        .route("/https", get(api::https).put(api::save_https))
        .route(
            "/certificates",
            get(api::certificates).post(api::add_certificate),
        )
        .route("/certificates/{id}", delete(api::delete_certificate))
        .route("/containers", get(api::containers))
        .route("/docker-usage", get(api::docker_usage))
        .route(
            "/containers/{id}/{operation}",
            get(api::container_inspect).post(api::container_operate),
        )
        .route("/terminal/{id}", get(terminal::open))
        .route("/profile", put(auth::update_profile))
        .route("/tasks", get(tasks::list).post(tasks::save))
        .route("/tasks/{id}", put(tasks::save).delete(tasks::remove))
        .route("/tasks/{id}/run", post(tasks::run_now))
        .route("/sessions", get(auth::list_sessions))
        .route("/sessions/{id}", delete(auth::revoke_session))
        .route("/server", put(api::server_settings))
        .route("/branding", put(api::save_branding))
        .route("/server/{action}", post(api::server_action))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            auth::require_session,
        ))
        .route("/session", get(auth::status).post(auth::sign_in))
        .route("/branding", get(api::branding))
        .route("/ca.crt", get(ca_certificate))
        .route("/logout", post(auth::sign_out))
        .fallback(unknown_api)
        .layer(DefaultBodyLimit::max(400 * 1024));
    Router::new()
        .nest("/api", api)
        .fallback_service(ServeDir::new(web))
        .layer(middleware::from_fn(cache_headers))
        .with_state(state)
        .layer(middleware::from_fn_with_state(Arc::new(hosts), protect))
}

struct Options {
    data: PathBuf,
    listen: SocketAddr,
    lan: Option<SocketAddr>,
    proxy: Option<SocketAddr>,
    https: Option<SocketAddr>,
    web: PathBuf,
    site: Option<String>,
    media: Option<String>,
}

impl Options {
    fn parse() -> Result<Self, Box<dyn Error>> {
        let mut options = Self {
            listen: "127.0.0.1:8787".parse()?,
            lan: None,
            proxy: None,
            https: None,
            web: env::current_exe()?.with_file_name("web"),
            data: env::current_exe()?.with_file_name("data"),
            site: None,
            media: None,
        };
        let mut args = env::args().skip(1).peekable();
        let reset = args.peek().is_some_and(|first| first == "reset-password");
        if reset {
            args.next();
        }
        while let Some(option) = args.next() {
            if option == "--help" || option == "-h" {
                println!(
                    "dokplaypi reset-password [--data DIR]\ndokplaypi [--listen 127.0.0.1:8787] [--lan PRIVATE_IP:8787] [--proxy PRIVATE_IP:80] [--https PRIVATE_IP:443] [--web DIR] [--data DIR] [--site DIR] [--media DIR]"
                );
                std::process::exit(0);
            }
            let value = args
                .next()
                .ok_or_else(|| format!("missing value for {option}"))?;
            match option.as_str() {
                "--listen" | "-listen" => options.listen = value.parse()?,
                "--lan" => options.lan = Some(value.parse()?),
                "--proxy" => options.proxy = Some(value.parse()?),
                "--https" => options.https = Some(value.parse()?),
                "--web" | "-web" => options.web = value.into(),
                "--data" => options.data = value.into(),
                "--site" | "-site" | "--media" => {
                    let path = std::fs::canonicalize(value)?;
                    if !path.is_dir() {
                        return Err("mount source must be an existing directory".into());
                    }
                    let path = path.to_str().ok_or("mount source path must be UTF-8")?;
                    if path.contains([',', '\n', '\r', '"']) {
                        return Err("mount source path contains unsupported characters".into());
                    }
                    if option == "--media" {
                        options.media = Some(path.to_owned());
                    } else {
                        options.site = Some(path.to_owned());
                    }
                }
                _ => return Err(format!("unknown option {option}").into()),
            }
        }
        if reset {
            if let Err(error) = auth::reset_password(&options.data) {
                eprintln!("error: {error}");
                std::process::exit(1);
            }
            std::process::exit(0);
        }
        if !options.listen.ip().is_loopback() {
            return Err("--listen must use a loopback IP. Use --lan for direct LAN viewing".into());
        }
        if options.proxy.is_some() && options.lan.is_none() {
            return Err("--proxy needs --lan".into());
        }
        if let Some(lan) = options.lan
            && !matches!(lan.ip(), IpAddr::V4(ip) if ip.is_private())
        {
            return Err("--lan must use a private IPv4 address assigned to the Pi".into());
        }
        if !options.web.join("index.html").is_file() {
            return Err(format!("built dashboard missing at {}", options.web.display()).into());
        }
        Ok(options)
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let options = Options::parse()?;
    let auth = auth::Auth::open(options.data.clone())?;
    let settings = Arc::new(Settings {
        host: engine::Host {
            lan_ip: options.lan.map(|address| address.ip()),
            site: options.site,
            media: options.media,
            names: options.proxy.is_some(),
        },
        mutations: Arc::new(Mutex::new(())),
        terminals: Arc::new(Semaphore::new(3)),
        running_tasks: Default::default(),
        tls: match options.proxy {
            Some(_) => {
                let authority = tls::Authority::open(&options.data)?;
                authority.load_saved();
                Some(Arc::new(authority))
            }
            None => None,
        },
        auth,
        store: Mutex::new(store::Store::open(options.data, options.lan.is_some())?),
        reserved_ports: [Some(options.listen), options.lan]
            .into_iter()
            .flatten()
            .map(|address| address.port())
            .collect(),
    });
    tokio::spawn(api::daily_cleanup(Arc::clone(&settings)));
    tokio::spawn(tasks::scheduler(Arc::clone(&settings)));
    tokio::spawn(acme::renew_loop(Arc::clone(&settings)));
    api::refresh_hosts(&settings).await;
    tokio::spawn(auth::watch_account(Arc::clone(&settings)));
    let local = TcpListener::bind(options.listen).await?;
    let local_dashboard = router(
        DashboardState {
            settings: Arc::clone(&settings),
            local: true,
        },
        &options.web,
        vec!["localhost".into(), "127.0.0.1".into(), "[::1]".into()],
    );
    eprintln!("Dokplaypi administration at http://{}", local.local_addr()?);

    if let Some(address) = options.lan {
        let lan = TcpListener::bind(address).await?;
        if let Some(proxy) = options.proxy {
            let listener = TcpListener::bind(proxy).await?;
            eprintln!("Dokplaypi app names at http://*{}", proxy::suffix());
            tokio::spawn(proxy::serve(listener, Arc::clone(&settings), address));
            if let Some(authority) = &settings.tls {
                let secure =
                    TcpListener::bind(options.https.unwrap_or((proxy.ip(), 443).into())).await?;
                eprintln!("Dokplaypi HTTPS at https://*{}", proxy::suffix());
                tokio::spawn(proxy::serve_tls(
                    secure,
                    Arc::clone(&settings),
                    address,
                    tls::acceptor(Arc::clone(authority)),
                ));
            }
            tokio::spawn(proxy::publish(Arc::clone(&settings), proxy.ip()));
        }
        let lan_dashboard = router(
            DashboardState {
                settings,
                local: false,
            },
            &options.web,
            vec![
                address.ip().to_string(),
                format!("{}.local", stats::hostname()),
                proxy::domain("dokplaypi"),
            ],
        );
        eprintln!("Dokplaypi LAN dashboard at http://{}", lan.local_addr()?);
        tokio::try_join!(
            async {
                axum::serve(
                    local,
                    local_dashboard.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
            },
            async {
                axum::serve(
                    lan,
                    lan_dashboard.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
            }
        )?;
    } else {
        axum::serve(
            local,
            local_dashboard.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await?;
    }
    Ok(())
}

/// Hashed assets never change; the HTML must be revalidated so a new
/// deployment shows up on the next reload instead of an old cached build.
async fn cache_headers(request: Request, next: Next) -> Response {
    let path = request.uri().path().to_owned();
    let mut response = next.run(request).await;
    if !path.starts_with("/api/") && !response.headers().contains_key(header::CACHE_CONTROL) {
        let value = if path.starts_with("/assets/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static(value),
        );
    }
    response
}

/// The local CA certificate, public so phones can install it before signing in.
async fn ca_certificate(State(state): State<DashboardState>) -> Response {
    match &state.settings.tls {
        Some(authority) => (
            [
                (header::CONTENT_TYPE, "application/x-x509-ca-cert"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"dokplaypi-ca.crt\"",
                ),
            ],
            authority.pem(),
        )
            .into_response(),
        None => fail(StatusCode::NOT_FOUND, "HTTPS is off; start with --proxy").into_response(),
    }
}

/// Dashboard names set at runtime (the server domain).
pub static EXTRA_HOSTS: std::sync::RwLock<Vec<String>> = std::sync::RwLock::new(Vec::new());
