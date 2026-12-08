//! Scheduled tasks: shell scripts run on a cron schedule, on the Pi or inside a service.
use crate::{ApiError, DashboardState, Settings, fail};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, process::Stdio, sync::Arc, time::Duration};
use tokio::{process::Command, sync::Mutex, time::timeout};

const OUTPUT_LIMIT: usize = 16 * 1024;
const RUNS_KEPT: usize = 5;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub started: u64,
    pub finished: u64,
    pub ok: bool,
    pub output: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub cron: String,
    /// "UTC" or "local" (the Pi's timezone).
    pub timezone: String,
    pub script: String,
    /// "host", or a service id whose container runs the script.
    pub target: String,
    pub enabled: bool,
    #[serde(default)]
    pub runs: Vec<Run>,
}

/// A parsed five-field cron expression.
pub struct Cron {
    minute: Vec<bool>,
    hour: Vec<bool>,
    day: Vec<bool>,
    month: Vec<bool>,
    weekday: Vec<bool>,
    any_day: bool,
    any_weekday: bool,
}

fn field(text: &str, low: u32, high: u32) -> Result<(Vec<bool>, bool), String> {
    let mut set = vec![false; high as usize + 1];
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (
                range,
                step.parse::<u32>()
                    .ok()
                    .filter(|step| *step > 0)
                    .ok_or(format!("invalid step in {part}"))?,
            ),
            None => (part, 1),
        };
        let (start, end) = if range == "*" {
            (low, high)
        } else if let Some((a, b)) = range.split_once('-') {
            let a = a.parse().map_err(|_| format!("invalid range {range}"))?;
            let b = b.parse().map_err(|_| format!("invalid range {range}"))?;
            (a, b)
        } else {
            let value = range
                .parse()
                .map_err(|_| format!("invalid value {range}"))?;
            (value, if part.contains('/') { high } else { value })
        };
        if start < low || end > high || start > end {
            return Err(format!("{part} is outside {low}–{high}"));
        }
        for value in (start..=end).step_by(step as usize) {
            set[value as usize] = true;
        }
    }
    Ok((set, text == "*"))
}

impl Cron {
    pub fn parse(expression: &str) -> Result<Self, String> {
        let expression = match expression.trim() {
            "@hourly" => "0 * * * *",
            "@daily" | "@midnight" => "0 0 * * *",
            "@weekly" => "0 0 * * 0",
            "@monthly" => "0 0 1 * *",
            "@yearly" | "@annually" => "0 0 1 1 *",
            other => other,
        };
        let parts: Vec<&str> = expression.split_whitespace().collect();
        let [minute, hour, day, month, weekday] = parts[..] else {
            return Err("use five fields: minute hour day month weekday".into());
        };
        let (mut weekday, any_weekday) = field(weekday, 0, 7)?;
        // Both 0 and 7 mean Sunday.
        weekday[0] |= weekday[7];
        let (day, any_day) = field(day, 1, 31)?;
        Ok(Self {
            minute: field(minute, 0, 59)?.0,
            hour: field(hour, 0, 23)?.0,
            day,
            month: field(month, 1, 12)?.0,
            weekday,
            any_day,
            any_weekday,
        })
    }

    fn matches(&self, time: &libc::tm) -> bool {
        let day = self.day[time.tm_mday as usize];
        let weekday = self.weekday[time.tm_wday as usize];
        // Standard cron: when both day fields are restricted, either may match.
        let date = match (self.any_day, self.any_weekday) {
            (true, true) => true,
            (true, false) => weekday,
            (false, true) => day,
            (false, false) => day || weekday,
        };
        self.minute[time.tm_min as usize]
            && self.hour[time.tm_hour as usize]
            && self.month[time.tm_mon as usize + 1]
            && date
    }

    /// The next matching minute after `after`, within a year.
    pub fn next(&self, after: u64, local: bool) -> Option<u64> {
        let start = after / 60 * 60 + 60;
        (0..366 * 24 * 60)
            .map(|step| start + step * 60)
            .find(|&moment| self.matches(&broken_down(moment, local)))
    }
}

fn broken_down(moment: u64, local: bool) -> libc::tm {
    let seconds = moment as libc::time_t;
    // SAFETY: both calls only write the provided struct.
    unsafe {
        let mut time: libc::tm = std::mem::zeroed();
        if local {
            libc::localtime_r(&seconds, &mut time);
        } else {
            libc::gmtime_r(&seconds, &mut time);
        }
        time
    }
}

fn bad(message: impl Into<String>) -> ApiError {
    fail(StatusCode::BAD_REQUEST, message)
}

fn validate(
    task: &Task,
    services: &std::collections::BTreeMap<String, crate::store::Service>,
) -> Result<(), ApiError> {
    if task.name.trim().is_empty() || task.name.chars().count() > 64 {
        return Err(bad("task names use 1–64 characters"));
    }
    if task.description.chars().count() > 200 {
        return Err(bad("keep the description under 200 characters"));
    }
    Cron::parse(&task.cron).map_err(bad)?;
    if !["UTC", "local"].contains(&task.timezone.as_str()) {
        return Err(bad("choose UTC or the Pi's timezone"));
    }
    if task.script.trim().is_empty() || task.script.len() > 16 * 1024 {
        return Err(bad("scripts must be 1 byte to 16 KiB"));
    }
    if task.target != "host" && !services.contains_key(&task.target) {
        return Err(bad("choose the Pi or an existing service"));
    }
    Ok(())
}

fn view(task: &Task, running: bool) -> Value {
    let next = task
        .enabled
        .then(|| Cron::parse(&task.cron).ok())
        .flatten()
        .and_then(|cron| cron.next(crate::store::now(), task.timezone == "local"));
    let mut value = json!(task);
    value["next"] = json!(next);
    value["running"] = json!(running);
    value
}

pub async fn list(State(state): State<DashboardState>) -> Json<Value> {
    let running = state.settings.running_tasks.lock().await.clone();
    let store = state.settings.store.lock().await;
    Json(json!(
        store
            .state
            .tasks
            .values()
            .map(|task| view(task, running.contains(&task.id)))
            .collect::<Vec<_>>()
    ))
}

pub async fn save(
    State(state): State<DashboardState>,
    id: Option<Path<String>>,
    Json(mut task): Json<Task>,
) -> Result<Json<Value>, ApiError> {
    task.name = task.name.trim().to_owned();
    task.cron = task.cron.trim().to_owned();
    let mut store = state.settings.store.lock().await;
    validate(&task, &store.state.services)?;
    match id {
        Some(Path(id)) => {
            let current = store
                .state
                .tasks
                .get(&id)
                .ok_or_else(|| fail(StatusCode::NOT_FOUND, "task not found"))?;
            task.runs = current.runs.clone();
            task.id = id;
        }
        None => {
            if store.state.tasks.len() >= 20 {
                return Err(bad("use at most 20 scheduled tasks"));
            }
            task.runs.clear();
            task.id = crate::auth::random::<6>()?;
        }
    }
    let id = task.id.clone();
    store
        .update(|saved| {
            saved.tasks.insert(task.id.clone(), task);
        })
        .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "could not save the task"))?;
    Ok(Json(json!({ "id": id })))
}

pub async fn remove(
    State(state): State<DashboardState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut store = state.settings.store.lock().await;
    store
        .update(|saved| {
            saved.tasks.remove(&id);
        })
        .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "could not save"))?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn run_now(
    State(state): State<DashboardState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    if !state
        .settings
        .store
        .lock()
        .await
        .state
        .tasks
        .contains_key(&id)
    {
        return Err(fail(StatusCode::NOT_FOUND, "task not found"));
    }
    if !start(Arc::clone(&state.settings), id).await {
        return Err(fail(StatusCode::CONFLICT, "this task is already running"));
    }
    Ok(Json(json!({ "ok": true })))
}

/// Starts a task in the background unless it is already running.
async fn start(settings: Arc<Settings>, id: String) -> bool {
    if !settings.running_tasks.lock().await.insert(id.clone()) {
        return false;
    }
    tokio::spawn(async move {
        let task = settings.store.lock().await.state.tasks.get(&id).cloned();
        if let Some(task) = task {
            let started = crate::store::now();
            let (ok, output) = execute(&task).await;
            let run = Run {
                started,
                finished: crate::store::now(),
                ok,
                output,
            };
            let saved = settings.store.lock().await.update(|saved| {
                if let Some(task) = saved.tasks.get_mut(&id) {
                    task.runs.insert(0, run);
                    task.runs.truncate(RUNS_KEPT);
                }
            });
            if let Err(error) = saved {
                eprintln!("could not record task run: {error}");
            }
        }
        settings.running_tasks.lock().await.remove(&id);
    });
    true
}

async fn execute(task: &Task) -> (bool, String) {
    let mut command = if task.target == "host" {
        let mut command = Command::new("sh");
        command.arg("-c").arg(&task.script);
        command
    } else {
        let mut command = Command::new("docker");
        command
            .args(["exec", &format!("dokplaypi-{}", task.target), "sh", "-c"])
            .arg(&task.script);
        command
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let result = timeout(Duration::from_secs(600), command.output()).await;
    let (ok, mut text) = match result {
        Err(_) => (false, "Stopped after 10 minutes.".to_owned()),
        Ok(Err(error)) => (false, format!("Could not start: {error}")),
        Ok(Ok(output)) => {
            let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
            text.push_str(&String::from_utf8_lossy(&output.stderr));
            if !output.status.success() {
                text.push_str(&format!("\nExited with {}", output.status));
            }
            (output.status.success(), text)
        }
    };
    if text.len() > OUTPUT_LIMIT {
        let mut cut = text.len() - OUTPUT_LIMIT;
        while !text.is_char_boundary(cut) {
            cut += 1;
        }
        text = format!("…{}", &text[cut..]);
    }
    (ok, text)
}

/// Wakes at the start of each minute and starts the tasks due then.
pub async fn scheduler(settings: Arc<Settings>) {
    loop {
        let now = crate::store::now();
        tokio::time::sleep(Duration::from_secs(60 - now % 60)).await;
        let minute = crate::store::now() / 60 * 60;
        let due: Vec<String> = {
            let store = settings.store.lock().await;
            store
                .state
                .tasks
                .values()
                .filter(|task| task.enabled)
                .filter(|task| {
                    Cron::parse(&task.cron).is_ok_and(|cron| {
                        cron.matches(&broken_down(minute, task.timezone == "local"))
                    })
                })
                .map(|task| task.id.clone())
                .collect()
        };
        for id in due {
            start(Arc::clone(&settings), id).await;
        }
    }
}

pub type Running = Mutex<HashSet<String>>;

#[cfg(test)]
mod tests {
    use super::Cron;

    #[test]
    fn cron_fields() {
        assert!(Cron::parse("*/15 2-4 * * 1,3").is_ok());
        assert!(Cron::parse("60 * * * *").is_err());
        assert!(Cron::parse("* * *").is_err());
        // 2026-12-08 00:00 UTC is a Tuesday.
        let midnight = 1_796_688_000;
        let daily = Cron::parse("@daily").unwrap();
        assert_eq!(daily.next(midnight - 30, false), Some(midnight));
        let monday = Cron::parse("30 9 * * 1").unwrap();
        assert_eq!(
            monday.next(midnight, false),
            Some(midnight + 6 * 86400 + 9 * 3600 + 1800)
        );
    }
}
