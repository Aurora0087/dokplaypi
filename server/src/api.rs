use crate::{
    ApiError, DashboardState,
    engine::{self, CATALOG},
    fail, stats,
    store::{Build, DEFAULT_PROJECT, Service, State as Saved},
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};
use tokio::sync::OwnedMutexGuard;

type Reply = Result<Json<Value>, ApiError>;

fn bad(message: impl Into<String>) -> ApiError {
    fail(StatusCode::BAD_REQUEST, message)
}

fn conflict(message: impl Into<String>) -> ApiError {
    fail(StatusCode::CONFLICT, message)
}

fn docker_failed(message: String) -> ApiError {
    fail(StatusCode::BAD_GATEWAY, message)
}

fn not_saved(_: std::io::Error) -> ApiError {
    fail(StatusCode::INTERNAL_SERVER_ERROR, "could not save to disk")
}

fn ok() -> Reply {
    Ok(Json(json!({ "ok": true })))
}

/// One change at a time keeps memory pressure and state races off a small board.
fn exclusive(state: &DashboardState) -> Result<OwnedMutexGuard<()>, ApiError> {
    state
        .settings
        .mutations
        .clone()
        .try_lock_owned()
        .map_err(|_| conflict("another deployment or change is in progress"))
}

async fn service(state: &DashboardState, id: &str) -> Result<Service, ApiError> {
    let store = state.settings.store.lock().await;
    store
        .state
        .services
        .get(id)
        .cloned()
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "service not found"))
}

pub async fn dashboard(State(state): State<DashboardState>) -> Json<Value> {
    let (containers, limits) = tokio::join!(engine::managed(), engine::memory_limits());
    let engine_error = containers
        .as_ref()
        .err()
        .or(limits.as_ref().err())
        .cloned()
        .unwrap_or_default();
    let lan_ip = state.settings.host.lan_ip;
    let mut store = state.settings.store.lock().await;

    // Adopt template containers deployed by earlier releases.
    if let Ok(containers) = &containers {
        let found: Vec<Service> = CATALOG
            .iter()
            .filter(|app| !store.state.services.contains_key(app.id))
            .filter_map(|app| {
                let container = containers.get(app.id)?;
                let mut service = Service::from_template(app, DEFAULT_PROJECT, lan_ip.is_some());
                if let Some(port) = container.published(Ipv4Addr::LOCALHOST.into(), 80) {
                    service.port = port;
                    service.lan_web =
                        lan_ip.is_some_and(|ip| container.published(ip, 80).is_some());
                }
                Some(service)
            })
            .collect();
        if !found.is_empty() {
            let saved = store.update(|saved| {
                for service in found {
                    saved.projects.insert(service.project.clone());
                    saved.services.insert(service.id.clone(), service);
                }
            });
            if let Err(error) = saved {
                eprintln!("could not adopt existing containers: {error}");
            }
        }
    }

    let services: Vec<Value> = store
        .state
        .services
        .values()
        .map(|service| {
            let container = containers
                .as_ref()
                .ok()
                .and_then(|all| all.get(&service.id));
            let published = |ip: IpAddr| container?.published(ip, service.container_port);
            let lan_port = lan_ip.and_then(|ip| {
                if service.template.as_deref() == Some("readymedia") {
                    container.map(|_| 8200)
                } else {
                    published(ip)
                }
            });
            let mut value = json!(service);
            // Variables can hold secrets, so only the service page requests them.
            value.as_object_mut().map(|object| object.remove("env"));
            value["state"] = json!(container.map(|container| &container.state));
            value["lanPort"] = json!(lan_port);
            value["loopbackPort"] = json!(published(Ipv4Addr::LOCALHOST.into()));
            value["lastDeploy"] = json!(
                store
                    .history
                    .get(&service.id)
                    .and_then(|list| list.first())
                    .map(|entry| &entry.status)
            );
            value
        })
        .collect();
    let mut recent: Vec<_> = store
        .history
        .iter()
        .flat_map(|(id, entries)| entries.iter().map(move |entry| (id, entry)))
        .collect();
    recent.sort_by_key(|(_, entry)| std::cmp::Reverse(entry.started));
    let recent: Vec<_> = recent
        .into_iter()
        .take(10)
        .map(|(id, entry)| {
            json!({
                "service": id,
                "started": entry.started,
                "finished": entry.finished,
                "status": entry.status,
            })
        })
        .collect();
    Json(json!({
        "host": stats::read(),
        "lanHost": lan_ip,
        "recentDeployments": recent,
        "https": state.settings.tls.is_some(),
        "domainSuffix": state.settings.host.names.then(crate::proxy::suffix),
        "engineError": engine_error,
        "memoryLimits": limits.unwrap_or(false),
        "templates": CATALOG,
        "dailyCleanup": store.state.daily_cleanup,
        "lastCleanup": store.state.last_cleanup,
        "time": crate::store::now(),
        "timezone": std::fs::read_to_string("/etc/timezone").unwrap_or_default().trim(),
        "version": env!("CARGO_PKG_VERSION"),
        "projects": store.state.projects,
        "services": services,
    }))
}

fn project_name(name: &str) -> Result<String, ApiError> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 48
        || name.contains(['/', '\\'])
        || name.contains(char::is_control)
    {
        return Err(bad(
            "project names use 1–48 printable characters without slashes",
        ));
    }
    Ok(name.to_owned())
}

#[derive(Deserialize)]
pub struct NewProject {
    name: String,
}

pub async fn project(State(state): State<DashboardState>, Path(name): Path<String>) -> Reply {
    let store = state.settings.store.lock().await;
    if !store.state.projects.contains(&name) {
        return Err(fail(StatusCode::NOT_FOUND, "project not found"));
    }
    let env = store
        .state
        .project_env
        .get(&name)
        .cloned()
        .unwrap_or_default();
    Ok(Json(json!({ "name": name, "env": env })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectUpdate {
    name: String,
    env: Vec<crate::store::EnvVar>,
}

/// Renames a project and sets its shared variables. Services in it are
/// marked for redeploy when what they would run changes.
pub async fn update_project(
    State(state): State<DashboardState>,
    Path(current): Path<String>,
    Json(body): Json<ProjectUpdate>,
) -> Reply {
    let name = project_name(&body.name)?;
    let mut env = body.env;
    for variable in &mut env {
        variable.key = variable.key.trim().to_owned();
    }
    env.retain(|variable| !variable.key.is_empty());
    check_env(&env)?;
    let _change = exclusive(&state)?;
    let deployed = engine::managed().await.map_err(docker_failed)?;
    let mut store = state.settings.store.lock().await;
    if !store.state.projects.contains(&current) {
        return Err(fail(StatusCode::NOT_FOUND, "project not found"));
    }
    if name != current
        && store
            .state
            .projects
            .iter()
            .any(|project| project.eq_ignore_ascii_case(&name))
    {
        return Err(conflict("a project with this name already exists"));
    }
    let env_changed =
        store.state.project_env.get(&current).map_or(&[][..], |v| v) != env.as_slice();
    let renamed = name != current;
    store
        .update(|saved| {
            saved.projects.remove(&current);
            saved.projects.insert(name.clone());
            saved.project_env.remove(&current);
            if !env.is_empty() {
                saved.project_env.insert(name.clone(), env);
            }
            for service in saved.services.values_mut() {
                if service.project == current {
                    service.project = name.clone();
                    if deployed.contains_key(&service.id)
                        && (env_changed || (renamed && service.internal))
                    {
                        service.pending = true;
                    }
                }
            }
        })
        .map_err(not_saved)?;
    Ok(Json(json!({ "ok": true, "name": name })))
}

pub async fn create_project(
    State(state): State<DashboardState>,
    Json(body): Json<NewProject>,
) -> Reply {
    let name = project_name(&body.name)?;
    let _change = exclusive(&state)?;
    let mut store = state.settings.store.lock().await;
    if store.state.projects.contains(&name) {
        return Err(conflict("a project with this name already exists"));
    }
    store
        .update(|saved| {
            saved.projects.insert(name);
        })
        .map_err(not_saved)?;
    ok()
}

pub async fn delete_project(
    State(state): State<DashboardState>,
    Path(name): Path<String>,
) -> Reply {
    let _change = exclusive(&state)?;
    let mut store = state.settings.store.lock().await;
    if store
        .state
        .services
        .values()
        .any(|service| service.project == name)
    {
        return Err(conflict("delete or move this project's services first"));
    }
    store
        .update(|saved| {
            saved.projects.remove(&name);
        })
        .map_err(not_saved)?;
    engine::remove_network(&engine::project_network(&name)).await;
    ok()
}

fn slug(name: &str) -> String {
    let mut slug = String::new();
    for character in name.chars() {
        if character.is_ascii_alphanumeric() {
            slug.push(character.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(32);
    slug.trim_end_matches('-').to_owned()
}

fn built_image(id: &str) -> String {
    format!("dokplaypi/{id}:latest")
}

fn validate(state: &DashboardState, saved: &Saved, service: &Service) -> Result<(), ApiError> {
    if service.name.is_empty()
        || service.name.chars().count() > 48
        || service.name.contains(char::is_control)
    {
        return Err(bad("service names use 1–48 printable characters"));
    }
    if !saved.projects.contains(&service.project) {
        return Err(bad("choose an existing project"));
    }
    if !service.domain.is_empty() {
        if !valid_hostname(&service.domain) {
            return Err(bad(
                "use a domain like files.local or app.example.com (lowercase letters, digits, dashes and dots)",
            ));
        }
        if service.domain.ends_with(".local") && service.domain.matches('.').count() > 1 {
            return Err(bad(
                ".local names must be one word before .local, like files.local; many devices cannot resolve app.pi.local",
            ));
        }
        let host = format!("{}.local", crate::stats::hostname().to_ascii_lowercase());
        if service.domain == host || service.domain == crate::proxy::domain("dokplaypi") {
            return Err(bad("that domain belongs to the Pi or the dashboard"));
        }
        if saved.services.values().any(|other| {
            other.id != service.id && crate::proxy::service_domain(other) == service.domain
        }) {
            return Err(conflict("another service already uses this domain"));
        }
    }
    if service.tags.len() > 8
        || service
            .tags
            .iter()
            .any(|tag| tag.is_empty() || tag.chars().count() > 24 || tag.contains(char::is_control))
    {
        return Err(bad("use at most 8 tags of up to 24 characters"));
    }
    let repository = &service.repository;
    let valid_repository = repository.starts_with("https://")
        && repository.len() <= 300
        && repository.contains(".git")
        && repository
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-/:#~%".contains(c));
    if !repository.is_empty() && !valid_repository {
        return Err(bad(
            "use a public https repository URL ending in .git, optionally followed by #branch or #branch:folder",
        ));
    }
    if matches!(
        service.build,
        Build::Static | Build::Nixpacks | Build::Railpack
    ) && repository.is_empty()
    {
        return Err(bad("this build type needs a Git repository"));
    }
    if service.build == Build::Dockerfile
        && repository.is_empty()
        && !service
            .dockerfile
            .lines()
            .any(|line| line.trim_start().to_ascii_uppercase().starts_with("FROM "))
    {
        return Err(bad(
            "enter a Dockerfile with a FROM line, or a Git repository",
        ));
    }
    if service.dockerfile.len() > 16 * 1024 {
        return Err(bad("the Dockerfile must be under 16 KiB"));
    }
    let image = &service.image;
    if image.is_empty()
        || image.len() > 200
        || !image.starts_with(|first: char| first.is_ascii_alphanumeric())
        || !image
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-/:@".contains(c))
    {
        return Err(bad("enter a Docker image such as nginx:alpine"));
    }
    let template = service
        .template
        .as_deref()
        .and_then(|id| CATALOG.iter().find(|app| app.id == id));
    let minimum = template.map_or(16, |app| app.memory);
    if !(minimum..=384).contains(&service.memory) {
        return Err(bad(format!("use a RAM limit from {minimum} to 384 MiB")));
    }
    if service.template.as_deref() != Some("readymedia") && service.port != 0 {
        if service.port < 1024 || state.settings.reserved_ports.contains(&service.port) {
            return Err(bad(
                "choose a port above 1023 that the dashboard does not use",
            ));
        }
        if service.container_port == 0 {
            return Err(bad(
                "enter the port the app listens on inside the container",
            ));
        }
        if saved
            .services
            .values()
            .any(|other| other.id != service.id && other.port == service.port)
        {
            return Err(conflict(format!(
                "another service already uses port {}",
                service.port
            )));
        }
    }
    if service.lan_web && state.settings.host.lan_ip.is_none() {
        return Err(bad("the Pi needs a configured LAN address"));
    }
    if service.command.len() > 1000 || service.command.contains(['\n', '\r', '\0']) {
        return Err(bad(
            "the run command must be one line of up to 1000 characters",
        ));
    }
    engine::split_command(&service.command).map_err(bad)?;
    check_env(&service.env)?;
    check_volumes(service)
}

fn check_env(env: &[crate::store::EnvVar]) -> Result<(), ApiError> {
    if env.len() > 40 {
        return Err(bad("use at most 40 environment variables"));
    }
    for variable in env {
        let key = &variable.key;
        if key.is_empty()
            || key.starts_with(|c: char| c.is_ascii_digit())
            || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Err(bad(format!("invalid variable name: {key}")));
        }
        if variable.value.contains(['\n', '\r', '\0']) {
            return Err(bad(format!("{key} must fit on one line")));
        }
    }
    Ok(())
}

fn check_volumes(service: &Service) -> Result<(), ApiError> {
    if service.volumes.len() > 4 {
        return Err(bad("use at most 4 volumes"));
    }
    for volume in &service.volumes {
        if volume.name.is_empty() || slug(&volume.name) != volume.name {
            return Err(bad(
                "volume names use lowercase letters, digits and hyphens",
            ));
        }
        if !volume.path.starts_with('/')
            || volume.path.len() < 2
            || volume.path.contains([':', ',', '\n', '\r', '\0'])
        {
            return Err(bad("volume mount paths must be absolute, such as /data"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewService {
    project: String,
    template: Option<String>,
    name: Option<String>,
    image: Option<String>,
    #[serde(default)]
    build: Build,
    #[serde(default)]
    repository: String,
    #[serde(default)]
    dockerfile: String,
}

pub async fn create_service(
    State(state): State<DashboardState>,
    Json(body): Json<NewService>,
) -> Reply {
    let _change = exclusive(&state)?;
    let mut store = state.settings.store.lock().await;
    let has_lan = state.settings.host.lan_ip.is_some();
    let used: Vec<u16> = store
        .state
        .services
        .values()
        .map(|service| service.port)
        .collect();
    let service = if let Some(template) = &body.template {
        let app = CATALOG
            .iter()
            .find(|app| app.id == template)
            .ok_or_else(|| bad("unknown template"))?;
        if store.state.services.contains_key(app.id) {
            return Err(conflict(format!("{} has already been added", app.name)));
        }
        let mut service = Service::from_template(app, &body.project, has_lan);
        if app.id == "kitchenowl" {
            service.env.push(crate::store::EnvVar {
                key: "JWT_SECRET_KEY".into(),
                value: crate::auth::random::<24>()?,
            });
        }
        if app.id == "postgres" {
            service.env.push(crate::store::EnvVar {
                key: "POSTGRES_PASSWORD".into(),
                value: crate::auth::random::<18>()?,
            });
        }
        if app.id != "readymedia" {
            while used.contains(&service.port) {
                service.port += 1;
            }
        }
        service
    } else {
        let name = body.name.as_deref().unwrap_or_default().trim().to_owned();
        let id = slug(&name);
        if id.is_empty() {
            return Err(bad("enter a service name with letters or digits"));
        }
        if store.state.services.contains_key(&id) || CATALOG.iter().any(|app| app.id == id) {
            return Err(conflict("choose a different service name"));
        }
        let image = match body.build {
            Build::Image => body.image.as_deref().unwrap_or_default().trim().to_owned(),
            _ => built_image(&id),
        };
        Service {
            id,
            name,
            project: body.project.clone(),
            template: None,
            image,
            memory: 64,
            port: 0,
            container_port: 80,
            lan_web: has_lan,
            upstream_dns: None,
            env: Vec::new(),
            volumes: Vec::new(),
            tags: Vec::new(),
            build: body.build,
            repository: body.repository.trim().to_owned(),
            dockerfile: body.dockerfile.clone(),
            pending: false,
            internal: false,
            domain: String::new(),
            command: String::new(),
        }
    };
    validate(&state, &store.state, &service)?;
    let id = service.id.clone();
    // A removed service's history must not appear on its replacement.
    store.history.remove(&id);
    store
        .update(|saved| {
            saved.services.insert(service.id.clone(), service);
        })
        .map_err(not_saved)?;
    Ok(Json(json!({ "id": id })))
}

pub async fn read_service(State(state): State<DashboardState>, Path(id): Path<String>) -> Reply {
    Ok(Json(json!(service(&state, &id).await?)))
}

pub async fn update_service(
    State(state): State<DashboardState>,
    Path(id): Path<String>,
    Json(mut next): Json<Service>,
) -> Reply {
    let _change = exclusive(&state)?;
    let current = service(&state, &id).await?;
    let deployed = engine::managed()
        .await
        .map_err(docker_failed)?
        .contains_key(&id);
    next.id = current.id.clone();
    next.template = current.template.clone();
    next.name = next.name.trim().to_owned();
    next.image = next.image.trim().to_owned();
    if current.template.is_some() {
        next.image = current.image.clone();
        next.container_port = current.container_port;
        next.volumes.clear();
        next.build = Build::Image;
        next.repository.clear();
        next.dockerfile.clear();
    }
    next.repository = next.repository.trim().to_owned();
    next.command = next.command.trim().to_owned();
    next.domain = next
        .domain
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    next.tags = next
        .tags
        .iter()
        .map(|tag| tag.trim().to_owned())
        .filter(|tag| !tag.is_empty())
        .collect();
    next.tags.sort();
    next.tags.dedup();
    if next.build != Build::Image {
        next.image = built_image(&next.id);
    }
    let runtime = |s: &Service| {
        json!([
            s.image,
            s.memory,
            s.port,
            s.container_port,
            s.lan_web,
            s.upstream_dns,
            s.env,
            s.volumes,
            s.build,
            s.repository,
            s.dockerfile,
            s.internal.then(|| s.project.clone()),
            s.command
        ])
    };
    next.pending = deployed && (current.pending || runtime(&current) != runtime(&next));
    let mut store = state.settings.store.lock().await;
    validate(&state, &store.state, &next)?;
    store
        .update(|saved| {
            saved.services.insert(id, next);
        })
        .map_err(not_saved)?;
    ok()
}

pub async fn delete_service(State(state): State<DashboardState>, Path(id): Path<String>) -> Reply {
    let _change = exclusive(&state)?;
    service(&state, &id).await?;
    if let Some(container) = engine::managed().await.map_err(docker_failed)?.get(&id) {
        engine::lifecycle("remove", &container.id)
            .await
            .map_err(docker_failed)?;
    }
    let mut store = state.settings.store.lock().await;
    store
        .update(|saved| {
            saved.services.remove(&id);
        })
        .map_err(not_saved)?;
    store.history.remove(&id);
    store.persist_history();
    ok()
}

async fn start_deployment(state: DashboardState, id: String, body: Bytes) -> Reply {
    let guard = exclusive(&state)?;
    let mut service = service(&state, &id).await?;
    // Project variables first; the service's own value wins for the same key.
    if let Some(shared) = state
        .settings
        .store
        .lock()
        .await
        .state
        .project_env
        .get(&service.project)
    {
        let own = std::mem::take(&mut service.env);
        let mut merged: Vec<_> = shared
            .iter()
            .filter(|variable| !own.iter().any(|mine| mine.key == variable.key))
            .cloned()
            .collect();
        merged.extend(own);
        service.env = merged;
    }
    let credentials: Option<engine::DeployCredentials> = if body.is_empty() {
        None
    } else {
        Some(serde_json::from_slice(&body).map_err(|_| bad("invalid app credential fields"))?)
    };
    if let Some(credentials) = &credentials {
        credentials
            .validate(service.template.as_deref())
            .map_err(bad)?;
    }
    if !engine::memory_limits().await.map_err(docker_failed)? {
        return Err(fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Docker memory and swap limits are unavailable. Enable the memory cgroup before deploying",
        ));
    }
    state.settings.store.lock().await.begin(&id);
    tokio::spawn(async move {
        let _guard = guard;
        let settings = &state.settings;
        let log = async |line: &str| settings.store.lock().await.log(&id, line);
        let result = async {
            let step = if service.build == Build::Image {
                "Pulling"
            } else {
                "Building"
            };
            log(&format!("{step} {}…", service.image)).await;
            let output = engine::prepare(&service).await?;
            log(output.trim()).await;
            log("Starting container…").await;
            let data = settings.store.lock().await.directory.clone();
            engine::replace(&service, &settings.host, credentials.as_ref(), &data).await
        }
        .await;
        match &result {
            Ok(()) => log("Deployment finished.").await,
            Err(error) => log(error).await,
        }
        let mut store = settings.store.lock().await;
        if result.is_ok() {
            let saved = store.update(|saved| {
                if let Some(service) = saved.services.get_mut(&id) {
                    service.pending = false;
                }
            });
            if let Err(error) = saved {
                eprintln!("could not save deployment state: {error}");
            }
        }
        store.finish(&id, result.is_ok());
    });
    ok()
}

pub async fn operate(
    State(state): State<DashboardState>,
    Path((id, operation)): Path<(String, String)>,
    body: Bytes,
) -> Reply {
    match operation.as_str() {
        "deploy" => start_deployment(state, id, body).await,
        "start" | "stop" | "restart" => {
            let _change = exclusive(&state)?;
            service(&state, &id).await?;
            let containers = engine::managed().await.map_err(docker_failed)?;
            let container = containers
                .get(&id)
                .ok_or_else(|| fail(StatusCode::NOT_FOUND, "service is not deployed"))?;
            engine::lifecycle(&operation, &container.id)
                .await
                .map_err(docker_failed)?;
            ok()
        }
        _ => Err(fail(StatusCode::NOT_FOUND, "unknown service action")),
    }
}

pub async fn inspect(
    State(state): State<DashboardState>,
    Path((id, what)): Path<(String, String)>,
) -> Reply {
    service(&state, &id).await?;
    if what == "deployments" {
        let store = state.settings.store.lock().await;
        return Ok(Json(json!(
            store.history.get(&id).cloned().unwrap_or_default()
        )));
    }
    if what != "logs" && what != "stats" {
        return Err(fail(StatusCode::NOT_FOUND, "unknown service resource"));
    }
    let containers = engine::managed().await.map_err(docker_failed)?;
    let container = containers
        .get(&id)
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "service is not deployed"))?;
    if what == "logs" {
        let logs = engine::lifecycle("logs", &container.id)
            .await
            .map_err(docker_failed)?;
        Ok(Json(json!({ "logs": logs })))
    } else {
        Ok(Json(
            engine::stats(&container.id).await.map_err(docker_failed)?,
        ))
    }
}

pub async fn cleanup(State(state): State<DashboardState>) -> Reply {
    let _change = exclusive(&state)?;
    let output = engine::prune().await.map_err(docker_failed)?;
    Ok(Json(json!({ "output": output })))
}

pub async fn containers() -> Reply {
    Ok(Json(json!(
        engine::containers().await.map_err(docker_failed)?
    )))
}

fn container_id(id: &str) -> Result<(), ApiError> {
    if engine::valid_container(id) {
        Ok(())
    } else {
        Err(bad("invalid container"))
    }
}

pub async fn container_inspect(Path((id, what)): Path<(String, String)>) -> Reply {
    container_id(&id)?;
    let output = match what.as_str() {
        "logs" => engine::lifecycle("logs", &id).await,
        "config" => engine::config(&id).await,
        _ => return Err(fail(StatusCode::NOT_FOUND, "unknown container resource")),
    };
    Ok(Json(json!({ "output": output.map_err(docker_failed)? })))
}

pub async fn container_operate(
    State(state): State<DashboardState>,
    Path((id, operation)): Path<(String, String)>,
) -> Reply {
    container_id(&id)?;
    if !matches!(operation.as_str(), "start" | "stop" | "restart") {
        return Err(fail(StatusCode::NOT_FOUND, "unknown container action"));
    }
    let _change = exclusive(&state)?;
    engine::lifecycle(&operation, &id)
        .await
        .map_err(docker_failed)?;
    ok()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSettings {
    daily_cleanup: bool,
}

pub async fn server_settings(
    State(state): State<DashboardState>,
    Json(body): Json<ServerSettings>,
) -> Reply {
    let mut store = state.settings.store.lock().await;
    store
        .update(|saved| saved.daily_cleanup = body.daily_cleanup)
        .map_err(not_saved)?;
    ok()
}

pub async fn server_action(
    State(state): State<DashboardState>,
    Path(action): Path<String>,
) -> Reply {
    let output = match action.as_str() {
        "space" => engine::disk_usage().await,
        "images" | "builds" => {
            let _change = exclusive(&state)?;
            if action == "images" {
                engine::prune().await
            } else {
                engine::prune_builds().await
            }
        }
        _ => return Err(fail(StatusCode::NOT_FOUND, "unknown server action")),
    };
    Ok(Json(json!({ "output": output.map_err(docker_failed)? })))
}

/// Removes unused images and build cache once a day when enabled.
pub async fn daily_cleanup(settings: std::sync::Arc<crate::Settings>) {
    const DAY: u64 = 24 * 3600;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        let due = {
            let store = settings.store.lock().await;
            store.state.daily_cleanup
                && crate::store::now().saturating_sub(store.state.last_cleanup) >= DAY
        };
        // Skip while a deployment or other change holds the lock.
        let Some(_change) = due
            .then(|| settings.mutations.clone().try_lock_owned().ok())
            .flatten()
        else {
            continue;
        };
        let images = engine::prune().await;
        let builds = engine::prune_builds().await;
        if let Err(error) = images.and(builds) {
            eprintln!("daily cleanup failed: {error}");
        }
        let saved = settings
            .store
            .lock()
            .await
            .update(|saved| saved.last_cleanup = crate::store::now());
        if let Err(error) = saved {
            eprintln!("could not record cleanup: {error}");
        }
    }
}

pub async fn branding(State(state): State<DashboardState>) -> Json<Value> {
    Json(json!(state.settings.store.lock().await.state.branding))
}

pub async fn save_branding(
    State(state): State<DashboardState>,
    Json(mut next): Json<crate::store::Branding>,
) -> Reply {
    next.name = next.name.trim().to_owned();
    next.tagline = next.tagline.trim().to_owned();
    if next.name.chars().count() > 32 || next.tagline.chars().count() > 80 {
        return Err(bad(
            "use at most 32 characters for the name and 80 for the tagline",
        ));
    }
    if [&next.name, &next.tagline]
        .iter()
        .any(|text| text.contains(char::is_control))
    {
        return Err(bad("names cannot contain control characters"));
    }
    let hex = next.color.strip_prefix('#').unwrap_or("x");
    if !next.color.is_empty() && !(hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err(bad("use a color such as #4884fd"));
    }
    let allowed = ["png", "jpeg", "webp", "svg+xml"]
        .iter()
        .any(|kind| next.logo.starts_with(&format!("data:image/{kind};base64,")));
    if !next.logo.is_empty() && (!allowed || next.logo.len() > 300 * 1024) {
        return Err(bad("upload a PNG, JPEG, WebP or SVG logo under 200 KB"));
    }
    let mut store = state.settings.store.lock().await;
    store
        .update(|saved| saved.branding = next)
        .map_err(not_saved)?;
    ok()
}

pub async fn docker_usage() -> Reply {
    Ok(Json(json!(engine::usage().await.map_err(docker_failed)?)))
}

/// A DNS name of lowercase labels, at least two labels long.
pub fn valid_hostname(name: &str) -> bool {
    name.len() <= 253
        && name.contains('.')
        && name.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        })
        && !name
            .rsplit('.')
            .next()
            .is_some_and(|tld| tld.bytes().all(|b| b.is_ascii_digit()))
}

/// Lets the dashboard answer on the server domain.
pub async fn refresh_hosts(settings: &crate::Settings) {
    let domain = settings
        .store
        .lock()
        .await
        .state
        .server_domain
        .domain
        .clone();
    if let Ok(mut hosts) = crate::EXTRA_HOSTS.write() {
        *hosts = if domain.is_empty() {
            Vec::new()
        } else {
            vec![domain]
        };
    }
}

pub async fn https(State(state): State<DashboardState>) -> Reply {
    let server = state
        .settings
        .store
        .lock()
        .await
        .state
        .server_domain
        .clone();
    let status = state
        .settings
        .tls
        .as_ref()
        .and_then(|authority| authority.status.lock().ok().map(|s| s.clone()))
        .unwrap_or_default();
    Ok(Json(json!({
        "domain": server.domain,
        "email": server.email,
        "https": server.https,
        "provider": if server.provider.is_empty() { "letsencrypt" } else { server.provider.as_str() },
        "available": state.settings.tls.is_some(),
        "status": status,
    })))
}

pub async fn save_https(
    State(state): State<DashboardState>,
    Json(mut body): Json<crate::store::ServerDomain>,
) -> Reply {
    body.domain = body
        .domain
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    body.email = body.email.trim().to_owned();
    if !body.domain.is_empty() && !valid_hostname(&body.domain) {
        return Err(bad("enter a domain like app.example.com"));
    }
    if !["letsencrypt", "custom", "local"].contains(&body.provider.as_str()) {
        return Err(bad("choose a certificate provider"));
    }
    if body.https && state.settings.tls.is_none() {
        return Err(bad("HTTPS needs Dokplaypi started with --proxy"));
    }
    if body.https && body.provider == "letsencrypt" {
        if !crate::acme::is_public(&body.domain) {
            return Err(bad(
                "Let's Encrypt needs a public domain, not a .local name",
            ));
        }
        let at = body.email.find('@');
        if body.email.len() > 254
            || at.is_none_or(|at| at == 0 || !body.email[at + 1..].contains('.'))
            || body.email.contains(char::is_whitespace)
        {
            return Err(bad(
                "enter the email Let's Encrypt should send expiry notices to",
            ));
        }
    }
    {
        let _change = exclusive(&state)?;
        let mut store = state.settings.store.lock().await;
        if store
            .state
            .services
            .values()
            .any(|service| !body.domain.is_empty() && service.domain == body.domain)
        {
            return Err(conflict("a service already uses this domain"));
        }
        store
            .update(|saved| saved.server_domain = body)
            .map_err(not_saved)?;
    }
    refresh_hosts(&state.settings).await;
    if let Some(authority) = &state.settings.tls {
        authority.wake.notify_one();
    }
    ok()
}

pub async fn certificates(State(state): State<DashboardState>) -> Reply {
    let store = state.settings.store.lock().await;
    let list: Vec<_> = store.state.certificates.values().cloned().collect();
    Ok(Json(json!(list)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewCertificate {
    name: String,
    certificate: String,
    private_key: String,
}

pub async fn add_certificate(
    State(state): State<DashboardState>,
    Json(body): Json<NewCertificate>,
) -> Reply {
    let authority = state
        .settings
        .tls
        .as_ref()
        .ok_or_else(|| bad("certificates need Dokplaypi started with --proxy"))?;
    let name = body.name.trim().to_owned();
    if name.is_empty() || name.chars().count() > 48 || name.contains(char::is_control) {
        return Err(bad("certificate names use 1–48 printable characters"));
    }
    if body.certificate.len() > 64 * 1024 || body.private_key.len() > 16 * 1024 {
        return Err(bad("the certificate or key is too large"));
    }
    let certified = crate::tls::certified(&body.certificate, &body.private_key).map_err(bad)?;
    let id = crate::auth::random::<9>()?;
    let base = authority.directory.join("custom");
    crate::auth::private_write(&base.join(format!("{id}.key")), body.private_key.as_bytes())
        .map_err(not_saved)?;
    crate::auth::private_write(&base.join(format!("{id}.pem")), body.certificate.as_bytes())
        .map_err(not_saved)?;
    let info = crate::store::CertificateInfo {
        id: id.clone(),
        name,
        created: crate::store::now(),
    };
    let _change = exclusive(&state)?;
    state
        .settings
        .store
        .lock()
        .await
        .update(|saved| {
            saved.certificates.insert(id.clone(), info);
        })
        .map_err(not_saved)?;
    if let Ok(mut list) = authority.custom.write() {
        list.push((id.clone(), certified));
    }
    Ok(Json(json!({ "id": id })))
}

pub async fn delete_certificate(
    State(state): State<DashboardState>,
    Path(id): Path<String>,
) -> Reply {
    let authority = state
        .settings
        .tls
        .as_ref()
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "certificate not found"))?;
    let _change = exclusive(&state)?;
    let mut store = state.settings.store.lock().await;
    if !store.state.certificates.contains_key(&id) {
        return Err(fail(StatusCode::NOT_FOUND, "certificate not found"));
    }
    store
        .update(|saved| {
            saved.certificates.remove(&id);
        })
        .map_err(not_saved)?;
    let base = authority.directory.join("custom");
    let _ = std::fs::remove_file(base.join(format!("{id}.pem")));
    let _ = std::fs::remove_file(base.join(format!("{id}.key")));
    if let Ok(mut list) = authority.custom.write() {
        list.retain(|(existing, _)| existing != &id);
    }
    ok()
}
