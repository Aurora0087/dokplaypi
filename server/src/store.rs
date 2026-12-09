use crate::engine::{self, CATALOG};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io,
    net::IpAddr,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

/// Templates that should stay off the LAN unless asked.
pub const NOT_WEB: &[&str] = &["readymedia", "postgres", "libsql", "redis", "qdrant"];

pub const DEFAULT_PROJECT: &str = "Home services";
const HISTORY: usize = 8;

#[derive(Clone, PartialEq, Deserialize, Serialize)]
pub struct EnvVar {
    pub key: String,
    pub value: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Volume {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Build {
    #[default]
    Image,
    Dockerfile,
    Static,
    Nixpacks,
    Railpack,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub id: String,
    pub name: String,
    pub project: String,
    pub template: Option<String>,
    pub image: String,
    pub memory: u32,
    /// Published host port. Zero publishes nothing.
    pub port: u16,
    pub container_port: u16,
    pub lan_web: bool,
    pub upstream_dns: Option<IpAddr>,
    #[serde(default)]
    pub env: Vec<EnvVar>,
    #[serde(default)]
    pub volumes: Vec<Volume>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub build: Build,
    /// Public Git repository for the Dockerfile and static build types.
    #[serde(default)]
    pub repository: String,
    /// Inline Dockerfile, used when no repository is set.
    #[serde(default)]
    pub dockerfile: String,
    /// Saved settings differ from the deployed container.
    #[serde(default)]
    pub pending: bool,
    /// Joins the project's private Docker network, reachable as `<id>`.
    #[serde(default)]
    pub internal: bool,
    /// Custom mDNS name such as `files.local`; empty uses `<id>-<hostname>.local`.
    #[serde(default)]
    pub domain: String,
    /// Replaces the image's default command (CMD) when not empty.
    #[serde(default)]
    pub command: String,
}

impl Service {
    pub fn from_template(app: &engine::App, project: &str, has_lan: bool) -> Self {
        Self {
            id: app.id.into(),
            name: app.name.into(),
            project: project.into(),
            template: Some(app.id.into()),
            image: app.image.into(),
            memory: app.memory,
            port: app.port,
            container_port: app.container_port,
            lan_web: has_lan && !NOT_WEB.contains(&app.id),
            upstream_dns: None,
            env: Vec::new(),
            volumes: Vec::new(),
            tags: Vec::new(),
            build: Build::Image,
            repository: String::new(),
            dockerfile: String::new(),
            pending: false,
            internal: false,
            domain: String::new(),
            command: String::new(),
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branding {
    pub name: String,
    pub tagline: String,
    pub color: String,
    /// A data: URL of an uploaded image.
    pub logo: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct State {
    pub projects: BTreeSet<String>,
    pub services: BTreeMap<String, Service>,
    #[serde(default)]
    pub daily_cleanup: bool,
    #[serde(default)]
    pub branding: Branding,
    #[serde(default)]
    pub tasks: BTreeMap<String, crate::tasks::Task>,
    #[serde(default)]
    pub last_cleanup: u64,
    /// Variables every service in the project receives unless it sets its own.
    #[serde(default)]
    pub project_env: BTreeMap<String, Vec<EnvVar>>,
    #[serde(default)]
    pub server_domain: ServerDomain,
    /// Uploaded certificates; PEM files live in data/tls/custom.
    #[serde(default)]
    pub certificates: BTreeMap<String, CertificateInfo>,
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerDomain {
    /// Public name for the dashboard, such as app.example.com. Empty = none.
    pub domain: String,
    pub email: String,
    pub https: bool,
    /// "letsencrypt", "custom" (uploaded certificates) or "local" (Pi CA).
    pub provider: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateInfo {
    pub id: String,
    pub name: String,
    pub created: u64,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Deployment {
    pub started: u64,
    pub finished: Option<u64>,
    /// running, done or error
    pub status: String,
    pub log: String,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

fn load<T: serde::de::DeserializeOwned>(
    path: &Path,
) -> Result<Option<T>, Box<dyn std::error::Error>> {
    match std::fs::read(path) {
        Ok(data) => Ok(Some(serde_json::from_slice(&data)?)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Settings written by the catalog-only releases.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyApp {
    project: String,
    memory: u32,
    port: u16,
    lan_web: bool,
    upstream_dns: Option<IpAddr>,
}

pub struct Store {
    pub directory: PathBuf,
    pub state: State,
    pub history: BTreeMap<String, Vec<Deployment>>,
}

impl Store {
    pub fn open(directory: PathBuf, has_lan: bool) -> Result<Self, Box<dyn std::error::Error>> {
        let state = match load::<State>(&directory.join("state.json"))? {
            Some(state) => state,
            None => {
                let mut state = State::default();
                state.projects.insert(DEFAULT_PROJECT.into());
                let legacy: BTreeMap<String, LegacyApp> =
                    load(&directory.join("apps.json"))?.unwrap_or_default();
                for (id, old) in legacy {
                    if let Some(app) = CATALOG.iter().find(|app| app.id == id) {
                        let mut service = Service::from_template(app, &old.project, has_lan);
                        service.memory = old.memory;
                        service.port = old.port;
                        service.lan_web = old.lan_web;
                        service.upstream_dns = old.upstream_dns;
                        state.projects.insert(old.project);
                        state.services.insert(id, service);
                    }
                }
                state
            }
        };
        let mut history: BTreeMap<String, Vec<Deployment>> =
            load(&directory.join("deployments.json"))?.unwrap_or_default();
        for entry in history.values_mut().flatten() {
            if entry.status == "running" {
                entry.status = "error".into();
                entry
                    .log
                    .push_str("Dokplaypi restarted during this deployment.\n");
            }
        }
        Ok(Self {
            directory,
            state,
            history,
        })
    }

    /// Applies a change and keeps it only if it reaches disk.
    pub fn update(&mut self, change: impl FnOnce(&mut State)) -> io::Result<()> {
        let mut next = self.state.clone();
        change(&mut next);
        crate::auth::private_write(
            &self.directory.join("state.json"),
            &serde_json::to_vec(&next)?,
        )?;
        self.state = next;
        Ok(())
    }

    pub fn begin(&mut self, id: &str) {
        let list = self.history.entry(id.into()).or_default();
        list.insert(
            0,
            Deployment {
                started: now(),
                finished: None,
                status: "running".into(),
                log: String::new(),
            },
        );
        list.truncate(HISTORY);
        self.persist_history();
    }

    pub fn log(&mut self, id: &str, line: &str) {
        if let Some(entry) = self.history.get_mut(id).and_then(|list| list.first_mut()) {
            entry.log.push_str(line);
            entry.log.push('\n');
        }
    }

    pub fn finish(&mut self, id: &str, ok: bool) {
        if let Some(entry) = self.history.get_mut(id).and_then(|list| list.first_mut()) {
            entry.status = if ok { "done" } else { "error" }.into();
            entry.finished = Some(now());
        }
        self.persist_history();
    }

    pub fn persist_history(&self) {
        let saved = serde_json::to_vec(&self.history)
            .map_err(io::Error::other)
            .and_then(|data| {
                crate::auth::private_write(&self.directory.join("deployments.json"), &data)
            });
        if let Err(error) = saved {
            eprintln!("could not save deployment history: {error}");
        }
    }
}
