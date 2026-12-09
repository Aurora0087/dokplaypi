use crate::store::{Build, Service};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{collections::HashMap, net::IpAddr, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

const LABEL: &str = "io.dokplaypi.managed=1";
const OUTPUT_LIMIT: usize = 64 * 1024;

#[derive(Serialize)]
pub struct App {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub image: &'static str,
    pub memory: u32,
    pub port: u16,
    pub container_port: u16,
}

pub const CATALOG: &[App] = &[
    App {
        id: "nginx",
        name: "NGINX",
        description: "Serve a static site from a small web server.",
        image: "nginx:stable-alpine",
        memory: 32,
        container_port: 80,
        port: 8081,
    },
    App {
        id: "whoami",
        name: "Whoami",
        description: "Inspect HTTP requests and headers with a tiny test service.",
        image: "traefik/whoami:v1.11.0",
        memory: 24,
        container_port: 80,
        port: 8082,
    },
    App {
        id: "pihole",
        name: "Pi-hole",
        description: "Network-wide DNS filtering. Requires the Pi's LAN listener. Find the generated admin password in the app logs.",
        image: "pihole/pihole:latest",
        memory: 128,
        container_port: 80,
        port: 8083,
    },
    App {
        id: "filebrowser",
        name: "File Browser",
        description: "Upload, download, and organize files in your browser. Find the initial admin password in the app logs.",
        image: "filebrowser/filebrowser:latest",
        memory: 48,
        container_port: 80,
        port: 8084,
    },
    App {
        id: "readymedia",
        name: "ReadyMedia",
        description: "Stream existing video, music, and photos to DLNA players on Wi-Fi. Requires a media folder configured on the Pi.",
        image: "vladgh/minidlna:latest",
        memory: 48,
        container_port: 0,
        port: 8200,
    },
    App {
        id: "postgres",
        name: "PostgreSQL",
        description: "A small PostgreSQL 17 database. A password is generated for you in Environment.",
        image: "postgres:17-alpine",
        memory: 64,
        port: 5432,
        container_port: 5432,
    },
    App {
        id: "libsql",
        name: "libSQL",
        description: "SQLite over HTTP from Turso's sqld server. Tiny and fast to start.",
        image: "ghcr.io/tursodatabase/libsql-server:latest",
        memory: 32,
        port: 8086,
        container_port: 8080,
    },
    App {
        id: "redis",
        name: "Redis",
        description: "In-memory key-value store with data saved to a volume.",
        image: "redis:7-alpine",
        memory: 32,
        port: 6379,
        container_port: 6379,
    },
    App {
        id: "actual",
        name: "Actual Budget",
        description: "Local-first personal budgeting. Set a server password on first visit.",
        image: "actualbudget/actual-server:latest",
        memory: 96,
        port: 8087,
        container_port: 5006,
    },
    App {
        id: "adguard",
        name: "AdGuard Home",
        description: "Network-wide ad and tracker blocking DNS. Requires the LAN listener, and cannot run alongside Pi-hole. Finish setup in its web page.",
        image: "adguard/adguardhome:latest",
        memory: 64,
        port: 8088,
        container_port: 3000,
    },
    App {
        id: "agentdvr",
        name: "Agent DVR",
        description: "Camera surveillance and recording. Keep to one or two low-resolution cameras on the Zero 2 W.",
        image: "mekayelanik/ispyagentdvr:latest",
        memory: 256,
        port: 8090,
        container_port: 8090,
    },
    App {
        id: "wallos",
        name: "Wallos",
        description: "Track subscriptions and recurring expenses.",
        image: "bellamy/wallos:latest",
        memory: 64,
        port: 8089,
        container_port: 80,
    },
    App {
        id: "pdftools",
        name: "Nyxiontech PDF Tools",
        description: "Browser-based PDF and image tools. Files never leave the browser.",
        image: "ghcr.io/jurecki007/nyxiontech-tools:edge",
        memory: 24,
        port: 8092,
        container_port: 80,
    },
    App {
        id: "kitchenowl",
        name: "KitchenOwl",
        description: "Shared grocery lists, recipes and meal planning. Create the first account on its web page.",
        image: "tombursch/kitchenowl:latest",
        memory: 160,
        port: 8093,
        container_port: 8080,
    },
    App {
        id: "qdrant",
        name: "Qdrant",
        description: "Vector database for search and AI apps, with a web dashboard at /dashboard.",
        image: "qdrant/qdrant:latest",
        memory: 128,
        port: 6333,
        container_port: 6333,
    },
];

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct Container {
    #[serde(rename = "ID")]
    pub id: String,
    names: String,
    pub state: String,
    #[serde(default)]
    ports: String,
}

impl Container {
    /// Host port published on `bind` for the container's TCP `target` port.
    pub fn published(&self, bind: IpAddr, target: u16) -> Option<u16> {
        let target = format!("{target}/tcp");
        self.ports.split(',').find_map(|entry| {
            let (address, inside) = entry.trim().split_once("->")?;
            if inside != target {
                return None;
            }
            let address: std::net::SocketAddr = address.parse().ok()?;
            (address.ip() == bind).then_some(address.port())
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeployCredentials {
    pub password: String,
    pub username: Option<String>,
    pub current_username: Option<String>,
}

impl DeployCredentials {
    pub fn validate(&self, template: Option<&str>) -> Result<(), &'static str> {
        if self.password.len() < 12
            || self.password.len() > 72
            || self.password.contains(['\n', '\r', '\0'])
        {
            return Err("password must be 12–72 bytes and fit on one line");
        }
        match template.unwrap_or_default() {
            "pihole" if self.username.is_none() && self.current_username.is_none() => Ok(()),
            "filebrowser" => {
                for name in [
                    self.username.as_deref(),
                    self.current_username.as_deref().or(Some("admin")),
                ] {
                    let Some(name) = name else {
                        return Err("enter a File Browser username");
                    };
                    if !name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                        || name.len() > 48
                        || !name
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
                    {
                        return Err(
                            "usernames must start with a letter and use at most 48 letters, digits, dots, underscores or hyphens",
                        );
                    }
                }
                Ok(())
            }
            _ => Err("this app does not support these credential fields"),
        }
    }
}

async fn drain(mut pipe: impl AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
    let mut tail = Vec::new();
    let mut buffer = [0; 8192];
    loop {
        let count = pipe.read(&mut buffer).await?;
        if count == 0 {
            return Ok(tail);
        }
        let excess = (tail.len() + count).saturating_sub(OUTPUT_LIMIT);
        tail.drain(..excess);
        tail.extend_from_slice(&buffer[..count]);
    }
}

async fn docker(seconds: u64, args: &[&str], include_stderr: bool) -> Result<String, String> {
    execute(seconds, args, include_stderr, None, false).await
}

async fn execute(
    seconds: u64,
    args: &[&str],
    include_stderr: bool,
    input: Option<&str>,
    sensitive: bool,
) -> Result<String, String> {
    let command = args[0];
    let error = |err: std::io::Error| format!("Docker {command}: {err}");
    let mut process = Command::new("docker");
    process
        .args(["--host", "unix:///var/run/docker.sock"])
        .args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = process.spawn().map_err(error)?;
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take().expect("stdout pipe");
    let stderr = child.stderr.take().expect("stderr pipe");
    let (status, mut output, errors) = timeout(Duration::from_secs(seconds), async {
        let write = async {
            if let Some((mut pipe, input)) = stdin.take().zip(input) {
                pipe.write_all(input.as_bytes()).await?;
            }
            Ok(())
        };
        let (status, output, errors, ()) =
            tokio::try_join!(child.wait(), drain(stdout), drain(stderr), write)?;
        Ok::<_, std::io::Error>((status, output, errors))
    })
    .await
    .map_err(|_| format!("Docker {command} timed out"))?
    .map_err(error)?;
    if !status.success() {
        if sensitive {
            return Err(format!(
                "Docker {command} failed while applying app credentials ({status})"
            ));
        }
        let detail = if errors.is_empty() { &output } else { &errors };
        return Err(format!(
            "Docker {command}: {status} {}",
            String::from_utf8_lossy(detail).trim()
        ));
    }
    if include_stderr {
        output.extend_from_slice(&errors);
        let excess = output.len().saturating_sub(OUTPUT_LIMIT);
        output.drain(..excess);
    }
    Ok(String::from_utf8_lossy(&output).into_owned())
}

/// Managed containers keyed by service id.
pub async fn managed() -> Result<HashMap<String, Container>, String> {
    let filter = format!("label={LABEL}");
    let args = [
        "ps",
        "-a",
        "--filter",
        &filter,
        "--no-trunc",
        "--format",
        "{{json .}}",
    ];
    let output = docker(20, &args, false).await?;
    let mut deployed = HashMap::new();
    for line in output.lines().filter(|line| !line.trim().is_empty()) {
        let container: Container = serde_json::from_str(line)
            .map_err(|err| format!("Invalid Docker container listing: {err}"))?;
        if let Some(id) = container.names.strip_prefix("dokplaypi-") {
            deployed.insert(id.to_owned(), container);
        }
    }
    Ok(deployed)
}

pub async fn memory_limits() -> Result<bool, String> {
    // `docker info` is slow on a busy Zero, and a working controller stays working.
    static ENABLED: AtomicBool = AtomicBool::new(false);
    if ENABLED.load(Ordering::Relaxed) {
        return Ok(true);
    }
    let args = ["info", "--format", "{{.MemoryLimit}} {{.SwapLimit}}"];
    let enabled = docker(20, &args, false).await?.trim() == "true true";
    ENABLED.store(enabled, Ordering::Relaxed);
    Ok(enabled)
}

/// Pulls or builds the service's image and returns Docker's output.
pub async fn prepare(service: &Service) -> Result<String, String> {
    let tag = service.image.as_str();
    #[rustfmt::skip]
    let build = ["build", "--progress", "plain", "--pull", "--label", LABEL, "--tag", tag];
    let mut args = build.to_vec();
    let generated;
    let input = match service.build {
        Build::Image => return pull(tag).await,
        Build::Nixpacks | Build::Railpack => return prepare_buildpack(service).await,
        Build::Static => {
            generated = format!(
                "FROM nginx:stable-alpine\nADD {} /usr/share/nginx/html/\n",
                service.repository
            );
            Some(generated.as_str())
        }
        Build::Dockerfile if service.repository.is_empty() => Some(service.dockerfile.as_str()),
        Build::Dockerfile => None,
    };
    args.push(if input.is_some() {
        "-"
    } else {
        &service.repository
    });
    execute(1800, &args, true, input, false).await
}

struct SourceDirectory(std::path::PathBuf);

impl Drop for SourceDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn run_build_tool(program: &str, args: &[&str], seconds: u64) -> Result<String, String> {
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|path| {
            path.parent()
                .map(|parent| parent.join("tools").join(program))
        })
        .filter(|path| path.is_file());
    let executable = bundled
        .as_deref()
        .unwrap_or_else(|| std::path::Path::new(program));
    let mut command = Command::new(executable);
    if program == "railpack" && std::env::var_os("BUILDKIT_HOST").is_none() {
        command.env("BUILDKIT_HOST", "docker-container://dokplaypi-buildkit");
    }
    let mut child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|err| format!("{program} could not start: {err}. Install {program} on the Pi."))?;
    let stdout = child.stdout.take().expect("stdout pipe");
    let stderr = child.stderr.take().expect("stderr pipe");
    let (status, output, errors) = timeout(Duration::from_secs(seconds), async {
        tokio::try_join!(child.wait(), drain(stdout), drain(stderr))
    })
    .await
    .map_err(|_| format!("{program} timed out"))?
    .map_err(|err| format!("{program}: {err}"))?;
    let mut combined = output;
    combined.extend_from_slice(&errors);
    let excess = combined.len().saturating_sub(OUTPUT_LIMIT);
    combined.drain(..excess);
    let text = String::from_utf8_lossy(&combined);
    if !status.success() {
        return Err(format!("{program} failed ({status}): {text}"));
    }
    Ok(text.into_owned())
}

async fn prepare_buildpack(service: &Service) -> Result<String, String> {
    let (repository, fragment) = service
        .repository
        .split_once('#')
        .unwrap_or((&service.repository, ""));
    let (branch, folder) = fragment.split_once(':').unwrap_or((fragment, ""));
    let directory = std::env::temp_dir().join(format!(
        "dokplaypi-build-{}",
        crate::auth::random::<12>().map_err(|_| "cannot allocate build directory")?
    ));
    std::fs::create_dir(&directory)
        .map_err(|err| format!("cannot create build directory: {err}"))?;
    let directory = SourceDirectory(directory);
    let path = directory.0.to_str().ok_or("invalid temporary directory")?;
    let mut git_args = vec!["clone", "--depth", "1", "--no-tags"];
    if !branch.is_empty() {
        git_args.extend(["--branch", branch]);
    }
    git_args.extend(["--", repository, path]);
    let mut output = run_build_tool("git", &git_args, 300).await?;
    let root = std::fs::canonicalize(&directory.0).map_err(|err| err.to_string())?;
    let source = std::fs::canonicalize(root.join(folder))
        .map_err(|err| format!("build folder is unavailable: {err}"))?;
    if !source.starts_with(&root) || !source.is_dir() {
        return Err("build folder must be inside the repository".into());
    }
    let source = source.to_str().ok_or("invalid build folder")?;
    let program = if service.build == Build::Nixpacks {
        "nixpacks"
    } else {
        "railpack"
    };
    let managed_builder =
        service.build == Build::Railpack && std::env::var_os("BUILDKIT_HOST").is_none();
    if managed_builder {
        docker(900, &["pull", "moby/buildkit:latest"], false).await?;
        docker(
            60,
            &[
                "run",
                "-d",
                "--rm",
                "--privileged",
                "--name",
                "dokplaypi-buildkit",
                "moby/buildkit:latest",
            ],
            false,
        )
        .await?;
    }
    let result = run_build_tool(program, &["build", source, "--name", &service.image], 1800).await;
    if managed_builder {
        docker(60, &["rm", "-f", "dokplaypi-buildkit"], false).await?;
    }
    output.push_str(&result?);
    Ok(output)
}

/// Container ids and names that are safe to place in a command or API path.
pub fn valid_container(id: &str) -> bool {
    id.starts_with(|first: char| first.is_ascii_alphanumeric())
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
}

pub async fn containers() -> Result<Vec<serde_json::Value>, String> {
    let args = ["ps", "-a", "--format", "{{json .}}"];
    let output = docker(20, &args, false).await?;
    output
        .lines()
        .map(|line| serde_json::from_str(line).map_err(|err| format!("Invalid listing: {err}")))
        .collect()
}

pub async fn config(id: &str) -> Result<String, String> {
    docker(20, &["inspect", id], false).await
}

pub struct Host {
    pub lan_ip: Option<IpAddr>,
    pub site: Option<String>,
    pub media: Option<String>,
    /// Port-80 name proxy is running, so apps have `<id>.<hostname>.local` names.
    pub names: bool,
}

async fn pull(image: &str) -> Result<String, String> {
    docker(900, &["pull", image], false).await
}

/// Value of an environment variable on an existing container.
async fn container_env(id: &str, key: &str) -> Option<String> {
    let format = "{{range .Config.Env}}{{println .}}{{end}}";
    let output = docker(10, &["inspect", "--format", format, id], false)
        .await
        .ok()?;
    output
        .lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix('=').map(str::to_owned))
}

/// Replaces the service's container. The previous one is restored if the new one cannot start.
pub async fn replace(
    service: &Service,
    host: &Host,
    credentials: Option<&DeployCredentials>,
    data: &Path,
) -> Result<(), String> {
    let name = format!("dokplaypi-{}", service.id);
    // No dokplaypi- prefix, so a leftover backup is never mistaken for a service.
    let backup = format!("previous-{name}");
    let existing = managed().await?.remove(&service.id);

    // Keep a Pi-hole password that was set on an earlier deployment.
    let password = match (service.template.as_deref(), credentials, &existing) {
        (Some("pihole"), Some(credentials), _) => Some(credentials.password.clone()),
        (Some("pihole"), None, Some(old)) => {
            container_env(&old.id, "FTLCONF_webserver_api_password").await
        }
        _ => None,
    };

    if let Some(old) = &existing {
        docker(40, &["stop", &old.id], false).await?;
        docker(10, &["rename", &old.id, &backup], false).await?;
    }

    let started = async {
        if service.template.as_deref() == Some("filebrowser")
            && let Some(credentials) = credentials
        {
            configure_filebrowser(&service.image, credentials).await?;
        }
        run(service, host, password.as_deref(), data).await
    }
    .await;

    if started.is_err() {
        let _ = docker(25, &["rm", "-f", &name], false).await;
    }
    if let Some(old) = &existing {
        if started.is_ok() {
            let _ = docker(25, &["rm", &old.id], false).await;
        } else {
            let _ = docker(10, &["rename", &old.id, &name], false).await;
            if old.state == "running" {
                let _ = docker(25, &["start", &old.id], false).await;
            }
        }
    }
    started
}

async fn run(
    service: &Service,
    host: &Host,
    password: Option<&str>,
    data: &Path,
) -> Result<(), String> {
    let name = format!("dokplaypi-{}", service.id);
    let limit = format!("{}m", service.memory);
    // Heavier apps start far faster with a full core.
    let cpus = match service.template.as_deref() {
        Some("agentdvr" | "kitchenowl") => "1.0",
        _ => "0.5",
    };
    #[rustfmt::skip]
    let mut args: Vec<String> = [
        "run", "-d", "--name", &name, "--label", LABEL,
        "--memory", &limit, "--memory-swap", &limit,
        "--cpus", cpus, "--pids-limit", "256",
        "--security-opt", "no-new-privileges",
        "--restart", "unless-stopped",
        "--log-driver", "local", "--log-opt", "max-size=1m", "--log-opt", "max-file=2",
    ]
    .map(String::from)
    .to_vec();
    let mut add = |option: &str, value: String| args.extend([option.to_owned(), value]);

    if service.port != 0 && service.container_port != 0 {
        let mapping = format!("{}:{}", service.port, service.container_port);
        add("-p", format!("127.0.0.1:{mapping}"));
        if service.lan_web {
            let ip = host.lan_ip.ok_or("the Pi needs a configured LAN address")?;
            add("-p", format!("{ip}:{mapping}"));
        }
    }
    for volume in &service.volumes {
        add(
            "--volume",
            format!("{name}-{}:{}", volume.name, volume.path),
        );
    }
    match service.template.as_deref() {
        Some("nginx") => {
            if let Some(site) = &host.site {
                add(
                    "--mount",
                    format!("type=bind,src={site},dst=/usr/share/nginx/html,readonly"),
                );
            }
        }
        Some("pihole") => {
            let ip = host
                .lan_ip
                .ok_or("Start Dokplaypi with --lan before deploying Pi-hole")?;
            add("-p", format!("{ip}:53:53/tcp"));
            add("-p", format!("{ip}:53:53/udp"));
            add("--env", "FTLCONF_dns_listeningMode=all".into());
            add("--env", "FTLCONF_webserver_port=80".into());
            add("--volume", "dokplaypi-pihole:/etc/pihole".into());
            if let Some(upstream) = service.upstream_dns {
                add("--env", format!("FTLCONF_dns_upstreams={upstream}"));
            }
        }
        Some("postgres") => {
            add("--volume", format!("{name}-data:/var/lib/postgresql/data"));
            add("--shm-size", "32m".into());
        }
        Some("libsql") => add("--volume", format!("{name}-data:/var/lib/sqld")),
        Some("redis") => add("--volume", format!("{name}-data:/data")),
        Some("actual") => add("--volume", format!("{name}-data:/data")),
        Some("adguard") => {
            let ip = host
                .lan_ip
                .ok_or("Start Dokplaypi with --lan before deploying AdGuard Home")?;
            add("-p", format!("{ip}:53:53/tcp"));
            add("-p", format!("{ip}:53:53/udp"));
            add("--volume", format!("{name}-work:/opt/adguardhome/work"));
            add("--volume", format!("{name}-conf:/opt/adguardhome/conf"));
        }
        Some("agentdvr") => {
            add("--volume", format!("{name}-config:/AgentDVR/Media/XML"));
            add(
                "--volume",
                format!("{name}-media:/AgentDVR/Media/WebServerRoot/Media"),
            );
            add("--volume", format!("{name}-commands:/AgentDVR/Commands"));
        }
        Some("wallos") => {
            add("--volume", format!("{name}-db:/var/www/html/db"));
            add(
                "--volume",
                format!("{name}-logos:/var/www/html/images/uploads/logos"),
            );
        }
        Some("kitchenowl") => add("--volume", format!("{name}-data:/data")),
        Some("qdrant") => add("--volume", format!("{name}-storage:/qdrant/storage")),
        Some("filebrowser") => {
            add("--volume", "dokplaypi-files:/srv".into());
            add("--volume", "dokplaypi-filebrowser-db:/database".into());
            add("--volume", "dokplaypi-filebrowser-config:/config".into());
        }
        Some("readymedia") => {
            let media = host
                .media
                .as_ref()
                .ok_or("Start Dokplaypi with --media /path/to/media before deploying ReadyMedia")?;
            if !Path::new("/sys/class/net/wlan0").exists() {
                return Err("ReadyMedia requires the Pi Wi-Fi interface wlan0".into());
            }
            add("--network", "host".into());
            add(
                "--mount",
                format!("type=bind,src={media},dst=/media,readonly"),
            );
            add("--env", "MINIDLNA_NETWORK_INTERFACE=wlan0".into());
            add("--env", "MINIDLNA_MEDIA_DIR=/media".into());
            add("--env", "MINIDLNA_FRIENDLY_NAME=Dokplaypi Media".into());
            add("--volume", "dokplaypi-readymedia:/minidlna/cache".into());
        }
        _ => {}
    }

    // An env file keeps values out of the process list.
    let mut variables: String = service
        .env
        .iter()
        .map(|variable| format!("{}={}\n", variable.key, variable.value))
        .collect();
    if let Some(password) = password {
        variables.push_str(&format!("FTLCONF_webserver_api_password={password}\n"));
    }
    let env_file = data.join(format!("{}.env", service.id));
    if !variables.is_empty() {
        crate::auth::private_write(&env_file, variables.as_bytes())
            .map_err(|_| "could not prepare environment variables".to_owned())?;
        add("--env-file", env_file.to_string_lossy().into_owned());
    }
    if service.internal && service.template.as_deref() != Some("readymedia") {
        let network = project_network(&service.project);
        if docker(20, &["network", "inspect", &network], false)
            .await
            .is_err()
        {
            docker(
                20,
                &[
                    "network",
                    "create",
                    "--label",
                    "io.dokplaypi.managed=1",
                    &network,
                ],
                true,
            )
            .await?;
        }
        add("--network", network);
        add("--network-alias", service.id.clone());
    }
    args.push(service.image.clone());
    if !service.command.trim().is_empty() {
        args.extend(split_command(&service.command)?);
    } else if service.template.as_deref() == Some("adguard") {
        #[rustfmt::skip]
        args.extend([
            "--no-check-update", "-c", "/opt/adguardhome/conf/AdGuardHome.yaml",
            "-w", "/opt/adguardhome/work", "--web-addr", "0.0.0.0:3000",
        ].map(String::from));
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = docker(60, &args, false).await;
    let _ = std::fs::remove_file(env_file);
    result.map(drop)
}

async fn configure_filebrowser(image: &str, credentials: &DeployCredentials) -> Result<(), String> {
    let input = format!(
        "{}\n{}\n{}\n",
        credentials.current_username.as_deref().unwrap_or("admin"),
        credentials.username.as_deref().unwrap_or("admin"),
        credentials.password,
    );
    let script = r#"
        set -eu
        IFS= read -r current
        IFS= read -r username
        IFS= read -r password
        db=/database/filebrowser.db
        if [ -f "$db" ]; then
            filebrowser -d "$db" users update "$current" --username "$username" --password "$password"
        else
            staged=/database/.dokplaypi-setup-$$.db
            trap 'rm -f "$staged"' EXIT
            filebrowser -d "$staged" config init
            filebrowser -d "$staged" users add --perm.admin --perm.execute=false -- "$username" "$password"
            mv "$staged" "$db"
        fi
    "#;
    execute(20, &[
        "run", "--rm", "-i", "--network", "none", "--memory", "48m",
        "--pids-limit", "32", "--security-opt", "no-new-privileges",
        "--volume", "dokplaypi-filebrowser-db:/database",
        "--entrypoint", "sh", image, "-c", script,
    ], false, Some(&input), true).await.map_err(|_| {
        "File Browser credential setup failed. For an existing database, check the current username and try again.".to_owned()
    })?;
    Ok(())
}

pub async fn lifecycle(operation: &str, id: &str) -> Result<String, String> {
    match operation {
        "logs" => docker(25, &["logs", "--tail", "200", "--timestamps", id], true).await,
        "remove" => docker(40, &["rm", "-f", id], false).await,
        _ => docker(40, &[operation, id], false).await,
    }
}

pub async fn stats(id: &str) -> Result<serde_json::Value, String> {
    let args = ["stats", "--no-stream", "--format", "{{json .}}", id];
    let output = docker(15, &args, false).await?;
    serde_json::from_str(output.trim()).map_err(|err| format!("Invalid Docker stats: {err}"))
}

pub async fn prune() -> Result<String, String> {
    docker(300, &["image", "prune", "--all", "--force"], false).await
}

pub async fn prune_builds() -> Result<String, String> {
    docker(300, &["builder", "prune", "--all", "--force"], false).await
}

pub async fn disk_usage() -> Result<String, String> {
    docker(60, &["system", "df"], false).await
}

#[cfg(test)]
mod tests {
    use super::Container;

    #[test]
    fn web_access_uses_actual_binding_and_ignores_dns() {
        let container: Container = serde_json::from_str(
            r#"{"ID":"test","Names":"dokplaypi-pihole","State":"running","Ports":"192.168.1.42:53->53/tcp, 192.168.1.42:53->53/udp, 127.0.0.1:9083->80/tcp, 192.168.1.42:9083->80/tcp"}"#,
        )
        .unwrap();
        let published = |ip: &str| container.published(ip.parse().unwrap(), 80);
        assert_eq!(published("192.168.1.42"), Some(9083));
        assert_eq!(published("127.0.0.1"), Some(9083));
        assert_eq!(published("192.168.1.43"), None);
    }
}

/// `docker system df` as one JSON object per resource type.
pub async fn usage() -> Result<Vec<serde_json::Value>, String> {
    let output = docker(60, &["system", "df", "--format", "{{json .}}"], false).await?;
    output
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).map_err(|err| format!("Invalid usage: {err}")))
        .collect()
}

/// Private network shared by the internal services of one project.
pub fn project_network(project: &str) -> String {
    let slug: String = project
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .take(24)
        .collect();
    // FNV-1a keeps names distinct when two projects share a slug.
    let hash = project.bytes().fold(0xcbf29ce484222325u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x100000001b3)
    });
    format!(
        "dokplaypi-net-{}-{:08x}",
        slug.trim_matches('-'),
        hash as u32
    )
}

pub async fn remove_network(network: &str) {
    let _ = docker(20, &["network", "rm", network], false).await;
}

/// Splits a command line like a shell would for words and quotes only:
/// no variables, globbing or pipes, so nothing runs on the Pi itself.
pub fn split_command(line: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') => match chars.next() {
                Some(next @ ('"' | '\\')) => word.push(next),
                Some(next) => {
                    word.push('\\');
                    word.push(next);
                }
                None => return Err("command ends with a backslash".into()),
            },
            (Some(_), c) => word.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                in_word = true;
            }
            (None, '\\') => {
                word.push(chars.next().ok_or("command ends with a backslash")?);
                in_word = true;
            }
            (None, c) if c.is_whitespace() => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            (None, c) => {
                word.push(c);
                in_word = true;
            }
        }
    }
    if quote.is_some() {
        return Err("command has an unclosed quote".into());
    }
    if in_word {
        words.push(word);
    }
    Ok(words)
}

#[cfg(test)]
mod command_tests {
    use super::split_command;

    #[test]
    fn splits_words_and_quotes() {
        assert_eq!(
            split_command(r#"sh -c 'echo "hi there"' --flag="a b" x\ y"#).unwrap(),
            ["sh", "-c", "echo \"hi there\"", "--flag=a b", "x y"]
        );
        assert!(split_command("echo 'open").is_err());
        assert!(split_command("   ").unwrap().is_empty());
    }
}
