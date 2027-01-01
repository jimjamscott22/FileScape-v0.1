use filescape_core::{
    ipc::{
        ChangeKind, ChangePage, ChangeSort, FileTypePage, IndexedQuery, Page, QueryPage,
        RequestError, Root, ScanOptions, ScanPhase, Status,
    },
    scan_with_directory, ChildSort, Comparison, Node, Options, Progress, Scan, ScanError,
    SearchFilter,
};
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
pub struct Explorer(Arc<Mutex<Session>>);

#[derive(Default)]
struct Session {
    sequence: u64,
    pending: Option<(String, PathBuf)>,
    scan: Option<(String, Arc<Job>)>,
    published: Option<(String, Arc<Job>)>,
}

struct Job {
    root: PathBuf,
    options: ScanOptions,
    started: Instant,
    cancel: AtomicBool,
    update: Mutex<Update>,
}

struct Update {
    progress: Progress,
    last_directory: Option<String>,
    elapsed: Duration,
    result: Option<ScanOutcome>,
}

enum ScanOutcome {
    Indexed(Arc<Scan>, Option<Arc<Comparison>>),
    Canceled,
    Failed(ScanError),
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
    Ok(Some(stage_root(&mut lock(&explorer.0), path)))
}

fn stage_root(session: &mut Session, path: PathBuf) -> Root {
    session.sequence += 1;
    let token = session.sequence.to_string();
    let display = path.to_string_lossy().into_owned();
    session.pending = Some((token.clone(), path));
    Root {
        token,
        path: display,
    }
}

#[tauri::command]
pub fn prepare_rescan(
    explorer: State<'_, Explorer>,
    scan_id: String,
) -> Result<Root, RequestError> {
    let mut session = lock(&explorer.0);
    let path = session
        .published
        .as_ref()
        .filter(|(id, _)| id == &scan_id)
        .map(|(_, job)| job.root.clone())
        .ok_or(RequestError::UnknownScan)?;
    Ok(stage_root(&mut session, path))
}

#[tauri::command]
pub fn start_scan(
    explorer: State<'_, Explorer>,
    root_token: String,
    mut options: ScanOptions,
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

    options.excluded_names.sort_unstable();
    options.excluded_names.dedup();
    let baseline = session.published.as_ref().and_then(|(_, previous)| {
        if previous.root != path || previous.options != options {
            return None;
        }
        match &lock(&previous.update).result {
            Some(ScanOutcome::Indexed(index, _)) if !index.canceled => Some(Arc::clone(index)),
            _ => None,
        }
    });

    let job = Arc::new(Job {
        root: path,
        options,
        started: Instant::now(),
        cancel: AtomicBool::new(false),
        update: Mutex::new(Update {
            progress: Progress::default(),
            last_directory: None,
            elapsed: Duration::ZERO,
            result: None,
        }),
    });
    let worker = Arc::clone(&job);
    let sessions = Arc::clone(&explorer.0);
    let scan_id = root_token.clone();
    thread::Builder::new()
        .name("filescape-scan".into())
        .spawn(move || {
            let mut last = Instant::now();
            let mut ticks = 0usize;
            let mut last_errors = 0usize;
            let result = scan_with_directory(
                &worker.root,
                Options {
                    include_hidden: worker.options.include_hidden,
                    stay_on_filesystem: worker.options.stay_on_filesystem,
                    excluded_names: &worker.options.excluded_names,
                },
                &worker.cancel,
                |progress, directory| {
                    ticks += 1;
                    let error_changed = progress.errors != last_errors;
                    if ticks == 1
                        || (ticks <= 16 || ticks & 63 == 0 || error_changed)
                            && last.elapsed() >= Duration::from_millis(75)
                    {
                        let path = directory.display_path();
                        let mut update = lock(&worker.update);
                        update.progress = progress;
                        update.last_directory = Some(path);
                        last_errors = progress.errors;
                        last = Instant::now();
                    }
                },
            );
            let comparison = match (baseline, &result) {
                (Some(before), Ok(after)) => Comparison::between(&before, after, &worker.cancel),
                _ => None,
            };
            let mut session = lock(&sessions);
            let mut update = lock(&worker.update);
            update.last_directory = None;
            update.result = Some(match result {
                Err(error) => ScanOutcome::Failed(error),
                Ok(index) => {
                    update.progress = index.progress;
                    let replacing = session.published.is_some();
                    if replacing && (index.canceled || worker.cancel.load(Ordering::Relaxed)) {
                        ScanOutcome::Canceled
                    } else if replacing && index.len() == 1 && index.progress.errors > 0 {
                        ScanOutcome::Failed(index.progress.last_error.unwrap_or(ScanError::Io))
                    } else {
                        session.published = Some((scan_id, Arc::clone(&worker)));
                        ScanOutcome::Indexed(Arc::new(index), comparison.map(Arc::new))
                    }
                }
            });
            update.elapsed = worker.started.elapsed();
        })
        .map_err(|_| RequestError::WorkerUnavailable)?;
    session.pending = None;
    session.scan = Some((root_token.clone(), job));
    Ok(root_token)
}

fn current_job(explorer: &Explorer, scan_id: &str) -> Result<Arc<Job>, RequestError> {
    let session = lock(&explorer.0);
    session
        .scan
        .as_ref()
        .into_iter()
        .chain(session.published.as_ref())
        .find(|(id, _)| id == scan_id)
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
        None => (ScanPhase::Scanning, None, None, job.started.elapsed()),
        Some(ScanOutcome::Indexed(scan, _)) if scan.canceled => {
            (ScanPhase::Canceled, Some(0), None, update.elapsed)
        }
        Some(ScanOutcome::Indexed(_, _)) => (ScanPhase::Completed, Some(0), None, update.elapsed),
        Some(ScanOutcome::Canceled) => (ScanPhase::Canceled, None, None, update.elapsed),
        Some(ScanOutcome::Failed(error)) => (ScanPhase::Failed, None, Some(*error), update.elapsed),
    };
    Ok(Status {
        phase,
        root_id,
        error,
        progress: update.progress,
        last_directory: update.last_directory.clone(),
        elapsed_ms: elapsed.as_millis() as u64,
    })
}

#[tauri::command]
pub fn cancel_scan(explorer: State<'_, Explorer>, scan_id: String) -> Result<(), RequestError> {
    let job = current_job(&explorer, &scan_id)?;
    let update = lock(&job.update);
    if update.result.is_none() {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

fn current_index(explorer: &Explorer, id: &str) -> Result<Arc<Scan>, RequestError> {
    let job = current_job(explorer, id)?;
    let update = lock(&job.update);
    match &update.result {
        Some(ScanOutcome::Indexed(index, _)) => Ok(Arc::clone(index)),
        _ => Err(RequestError::NotReady),
    }
}

fn with_index<T>(
    explorer: &Explorer,
    id: &str,
    read: impl FnOnce(&Scan) -> Result<T, RequestError>,
) -> Result<T, RequestError> {
    let index = current_index(explorer, id)?;
    read(&index)
}

#[tauri::command]
pub async fn get_children(
    explorer: State<'_, Explorer>,
    scan_id: String,
    node_id: usize,
    offset: usize,
    limit: usize,
    sort: Option<ChildSort>,
    reveal_id: Option<usize>,
) -> Result<Page, RequestError> {
    let index = current_index(&explorer, &scan_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let sort = sort.unwrap_or_default();
        let offset = match reveal_id {
            Some(id) => index
                .child_page_offset(node_id, id, limit, sort)
                .ok_or(RequestError::InvalidNodeOrPage)?,
            None => offset,
        };
        let (ids, next_offset) = index
            .children(node_id, offset, limit, sort)
            .ok_or(RequestError::InvalidNodeOrPage)?;
        let items = ids
            .into_iter()
            .map(|id| index.node(id).expect("indexed child"))
            .collect();
        Ok(Page {
            items,
            offset,
            next_offset,
        })
    })
    .await
    .map_err(|_| RequestError::WorkerUnavailable)?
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
        Ok(Page {
            items,
            offset,
            next_offset,
        })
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

#[tauri::command]
pub async fn query_index(
    explorer: State<'_, Explorer>,
    scan_id: String,
    query: IndexedQuery,
    cursor: usize,
    limit: usize,
) -> Result<QueryPage, RequestError> {
    let index = current_index(&explorer, &scan_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let page = match query {
            IndexedQuery::Search {
                name,
                extension,
                kind,
                minimum_bytes,
            } => {
                let minimum_bytes = minimum_bytes
                    .map(|value| value.parse())
                    .transpose()
                    .map_err(|_| RequestError::InvalidMinimumBytes)?;
                index.search(
                    SearchFilter {
                        name: &name,
                        extension: &extension,
                        kind,
                        minimum_bytes,
                    },
                    cursor,
                    limit,
                )
            }
            IndexedQuery::Diagnostics => index.diagnostics(cursor, limit),
            IndexedQuery::FileType { file_type } => index.files_of_type(&file_type, cursor, limit),
        };
        let (ids, next_cursor) = page.ok_or(RequestError::InvalidNodeOrPage)?;
        let items = ids
            .into_iter()
            .map(|id| index.node(id).expect("indexed result"))
            .collect();
        Ok(QueryPage { items, next_cursor })
    })
    .await
    .map_err(|_| RequestError::WorkerUnavailable)?
}

#[tauri::command]
pub async fn get_file_types(
    explorer: State<'_, Explorer>,
    scan_id: String,
    cursor: usize,
    limit: usize,
) -> Result<FileTypePage, RequestError> {
    let index = current_index(&explorer, &scan_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        index
            .file_types(cursor, limit)
            .ok_or(RequestError::InvalidNodeOrPage)
    })
    .await
    .map_err(|_| RequestError::WorkerUnavailable)?
}

#[tauri::command]
pub async fn get_changes(
    explorer: State<'_, Explorer>,
    scan_id: String,
    filter: Option<ChangeKind>,
    sort: ChangeSort,
    cursor: usize,
    limit: usize,
) -> Result<Option<ChangePage>, RequestError> {
    let job = current_job(&explorer, &scan_id)?;
    let (index, comparison) = match &lock(&job.update).result {
        Some(ScanOutcome::Indexed(index, comparison)) => (Arc::clone(index), comparison.clone()),
        _ => return Err(RequestError::NotReady),
    };
    let Some(comparison) = comparison else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        comparison
            .page(&index, filter, sort, cursor, limit)
            .map(Some)
            .ok_or(RequestError::InvalidNodeOrPage)
    })
    .await
    .map_err(|_| RequestError::WorkerUnavailable)?
}

#[tauri::command]
pub fn get_directory_trail(
    explorer: State<'_, Explorer>,
    scan_id: String,
    node_id: usize,
) -> Result<Vec<Node>, RequestError> {
    with_index(&explorer, &scan_id, |index| {
        let ids = index
            .directory_trail(node_id)
            .ok_or(RequestError::InvalidNodeOrPage)?;
        Ok(ids
            .into_iter()
            .map(|id| index.node(id).expect("indexed ancestor"))
            .collect())
    })
}
