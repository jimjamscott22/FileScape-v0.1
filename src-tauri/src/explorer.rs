use filescape_core::{scan, ChildSort, Node, Options, Progress, Scan, ScanError};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Explorer(Mutex<Session>);

#[derive(Default)]
struct Session {
    sequence: u64,
    pending: Option<(String, PathBuf)>,
    scan: Option<(String, Arc<Job>)>,
}

struct Job {
    started: Instant,
    cancel: AtomicBool,
    update: Mutex<Update>,
}

struct Update {
    progress: Progress,
    elapsed: Duration,
    result: Option<Result<Scan, ScanError>>,
}

impl Drop for Explorer {
    fn drop(&mut self) {
        if let Some((_, job)) = &lock(&self.0).scan {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RequestError {
    Busy,
    InvalidRootToken,
    UnknownScan,
    NotReady,
    InvalidNodeOrPage,
    PickerUnavailable,
    WorkerUnavailable,
    InvalidExclusions,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Root {
    token: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    include_hidden: bool,
    stay_on_filesystem: bool,
    excluded_names: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: &'static str,
    progress: Progress,
    elapsed_ms: u64,
    root_id: Option<usize>,
    error: Option<ScanError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    items: Vec<Node>,
    next_offset: Option<usize>,
}

#[tauri::command]
pub async fn choose_scan_root(
    app: AppHandle,
    explorer: State<'_, Explorer>,
) -> Result<Option<Root>, RequestError> {
    let selected =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
            .await
            .map_err(|_| RequestError::PickerUnavailable)?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|_| RequestError::PickerUnavailable)?;
    let mut session = lock(&explorer.0);
    session.sequence += 1;
    let token = session.sequence.to_string();
    let display = path.to_string_lossy().into_owned();
    session.pending = Some((token.clone(), path));
    Ok(Some(Root {
        token,
        path: display,
    }))
}

#[tauri::command]
pub fn start_scan(
    explorer: State<'_, Explorer>,
    root_token: String,
    options: ScanOptions,
) -> Result<String, RequestError> {
    if options.excluded_names.len() > 64
        || options
            .excluded_names
            .iter()
            .any(|name| name.is_empty() || name.len() > 1024 || name.contains(['/', '\\', '\0']))
    {
        return Err(RequestError::InvalidExclusions);
    }
    let mut session = lock(&explorer.0);
    if session
        .scan
        .as_ref()
        .is_some_and(|(_, job)| lock(&job.update).result.is_none())
    {
        return Err(RequestError::Busy);
    }
    let path = session
        .pending
        .as_ref()
        .filter(|(token, _)| token == &root_token)
        .map(|(_, path)| path.clone())
        .ok_or(RequestError::InvalidRootToken)?;

    let job = Arc::new(Job {
        started: Instant::now(),
        cancel: AtomicBool::new(false),
        update: Mutex::new(Update {
            progress: Progress::default(),
            elapsed: Duration::ZERO,
            result: None,
        }),
    });
    let worker = Arc::clone(&job);
    thread::Builder::new()
        .name("filescape-scan".into())
        .spawn(move || {
            let mut last = Instant::now();
            let mut ticks = 0usize;
            let mut last_errors = 0usize;
            let result = scan(
                &path,
                Options {
                    include_hidden: options.include_hidden,
                    stay_on_filesystem: options.stay_on_filesystem,
                    excluded_names: &options.excluded_names,
                },
                &worker.cancel,
                |progress| {
                    ticks += 1;
                    let error_changed = progress.errors != last_errors;
                    if (ticks <= 16 || ticks & 63 == 0 || error_changed)
                        && last.elapsed() >= Duration::from_millis(75)
                    {
                        lock(&worker.update).progress = progress;
                        last_errors = progress.errors;
                        last = Instant::now();
                    }
                },
            );
            let mut update = lock(&worker.update);
            if let Ok(result) = &result {
                update.progress = result.progress;
            }
            update.elapsed = worker.started.elapsed();
            update.result = Some(result);
        })
        .map_err(|_| RequestError::WorkerUnavailable)?;
    session.pending = None;
    session.scan = Some((root_token.clone(), job));
    Ok(root_token)
}

fn current_job(explorer: &Explorer, scan_id: &str) -> Result<Arc<Job>, RequestError> {
    lock(&explorer.0)
        .scan
        .as_ref()
        .filter(|(id, _)| id == scan_id)
        .map(|(_, job)| Arc::clone(job))
        .ok_or(RequestError::UnknownScan)
}

#[tauri::command]
pub fn get_scan_status(
    explorer: State<'_, Explorer>,
    scan_id: String,
) -> Result<Status, RequestError> {
    let job = current_job(&explorer, &scan_id)?;
    let update = lock(&job.update);
    let (phase, root_id, error, elapsed) = match &update.result {
        None => ("scanning", None, None, job.started.elapsed()),
        Some(Ok(scan)) if scan.canceled => ("canceled", Some(0), None, update.elapsed),
        Some(Ok(_)) => ("completed", Some(0), None, update.elapsed),
        Some(Err(error)) => ("failed", None, Some(*error), update.elapsed),
    };
    Ok(Status {
        phase,
        root_id,
        error,
        progress: update.progress,
        elapsed_ms: elapsed.as_millis() as u64,
    })
}

#[tauri::command]
pub fn cancel_scan(explorer: State<'_, Explorer>, scan_id: String) -> Result<(), RequestError> {
    current_job(&explorer, &scan_id)?
        .cancel
        .store(true, Ordering::Relaxed);
    Ok(())
}

fn with_index<T>(
    explorer: &Explorer,
    id: &str,
    read: impl FnOnce(&Scan) -> Result<T, RequestError>,
) -> Result<T, RequestError> {
    let job = current_job(explorer, id)?;
    let update = lock(&job.update);
    let index = update
        .result
        .as_ref()
        .and_then(|result| result.as_ref().ok())
        .ok_or(RequestError::NotReady)?;
    read(index)
}

#[tauri::command]
pub fn get_children(
    explorer: State<'_, Explorer>,
    scan_id: String,
    node_id: usize,
    offset: usize,
    limit: usize,
    sort: Option<ChildSort>,
) -> Result<Page, RequestError> {
    with_index(&explorer, &scan_id, |index| {
        let (ids, next_offset) = index
            .children(node_id, offset, limit, sort.unwrap_or_default())
            .ok_or(RequestError::InvalidNodeOrPage)?;
        let items = ids
            .into_iter()
            .map(|id| index.node(id).expect("indexed child"))
            .collect();
        Ok(Page { items, next_offset })
    })
}

#[tauri::command]
pub fn get_directories(
    explorer: State<'_, Explorer>,
    scan_id: String,
    node_id: usize,
    offset: usize,
    limit: usize,
    sort: Option<ChildSort>,
) -> Result<Page, RequestError> {
    with_index(&explorer, &scan_id, |index| {
        let (ids, next_offset) = index
            .directories(
                node_id,
                offset,
                limit,
                sort.unwrap_or_else(ChildSort::name_asc),
            )
            .ok_or(RequestError::InvalidNodeOrPage)?;
        let items = ids
            .into_iter()
            .map(|id| index.node(id).expect("indexed directory"))
            .collect();
        Ok(Page { items, next_offset })
    })
}

#[tauri::command]
pub fn get_node_details(
    explorer: State<'_, Explorer>,
    scan_id: String,
    node_id: usize,
) -> Result<Node, RequestError> {
    with_index(&explorer, &scan_id, |index| {
        index.node(node_id).ok_or(RequestError::InvalidNodeOrPage)
    })
}
