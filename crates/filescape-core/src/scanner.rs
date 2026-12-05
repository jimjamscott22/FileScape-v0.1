use serde::{Serialize, Serializer};
use std::{
    fs::{self, Metadata},
    io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

fn decimal<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

fn optional_decimal<S: Serializer>(value: &Option<u64>, serializer: S) -> Result<S::Ok, S::Error> {
    value.map(|number| number.to_string()).serialize(serializer)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Directory,
    File,
    Symlink,
    Special,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanError {
    PermissionDenied,
    Missing,
    InvalidRoot,
    Io,
    Overflow,
}

impl From<io::ErrorKind> for ScanError {
    fn from(kind: io::ErrorKind) -> Self {
        match kind {
            io::ErrorKind::PermissionDenied => Self::PermissionDenied,
            io::ErrorKind::NotFound => Self::Missing,
            _ => Self::Io,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub entries: usize,
    #[serde(serialize_with = "decimal")]
    pub logical_bytes: u64,
    pub errors: usize,
    pub excluded: usize,
    pub last_error: Option<ScanError>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: usize,
    pub parent_id: Option<usize>,
    #[serde(skip)]
    pub native_path: PathBuf,
    pub path: String,
    pub name: String,
    pub kind: Kind,
    #[serde(serialize_with = "optional_decimal")]
    pub logical_bytes: Option<u64>,
    #[serde(serialize_with = "optional_decimal")]
    pub allocated_bytes: Option<u64>,
    #[serde(serialize_with = "optional_decimal")]
    pub descendant_bytes: Option<u64>,
    pub modified_seconds: Option<String>,
    pub created_seconds: Option<String>,
    pub accessed_seconds: Option<String>,
    pub permissions: String,
    pub file_identity: Option<String>,
    pub child_count: usize,
    pub partial: bool,
    pub error: Option<ScanError>,
    #[serde(skip)]
    children: Vec<usize>,
}

#[derive(Debug)]
pub struct Scan {
    nodes: Vec<Node>,
    pub progress: Progress,
    pub canceled: bool,
}

impl Scan {
    pub fn node(&self, id: usize) -> Option<&Node> {
        self.nodes.get(id)
    }

    pub fn children(
        &self,
        id: usize,
        offset: usize,
        limit: usize,
    ) -> Option<(&[usize], Option<usize>)> {
        let node = self.node(id)?;
        if node.kind != Kind::Directory || limit == 0 || limit > 200 {
            return None;
        }
        let end = offset.saturating_add(limit).min(node.children.len());
        let items = node.children.get(offset..end)?;
        Some((items, (end < node.children.len()).then_some(end)))
    }
}

fn kind(metadata: &Metadata) -> Kind {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Kind::Symlink;
        }
    }
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        Kind::Symlink
    } else if file_type.is_dir() {
        Kind::Directory
    } else if file_type.is_file() {
        Kind::File
    } else {
        Kind::Special
    }
}

fn timestamp(value: io::Result<SystemTime>) -> Option<String> {
    let time = value.ok()?;
    let seconds = match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i128::from(duration.as_secs()),
        Err(error) => {
            let duration = error.duration();
            -i128::from(duration.as_secs()) - i128::from(duration.subsec_nanos() != 0)
        }
    };
    Some(seconds.to_string())
}

fn permissions(metadata: &Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        format!("{:04o}", metadata.permissions().mode() & 0o7777)
    }
    #[cfg(not(unix))]
    {
        if metadata.permissions().readonly() {
            "Read-only attribute set"
        } else {
            "Read-only attribute clear"
        }
        .to_owned()
    }
}

fn allocated(metadata: &Metadata) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        metadata.blocks().checked_mul(512)
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

fn record_error(
    progress: &mut Progress,
    nodes: &mut [Node],
    parent: Option<usize>,
    error: ScanError,
) {
    progress.errors += 1;
    progress.last_error = Some(error);
    if let Some(parent) = parent.and_then(|id| nodes.get_mut(id)) {
        parent.partial = true;
        parent.error.get_or_insert(error);
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Options<'a> {
    pub include_hidden: bool,
    pub stay_on_filesystem: bool,
    pub excluded_names: &'a [String],
}

fn hidden(path: &Path, metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x2 != 0 {
            return true;
        }
    }
    let _ = metadata;
    path.file_name()
        .is_some_and(|name| name.as_encoded_bytes().starts_with(b"."))
}

fn add_bytes(total: &mut u64, bytes: u64) -> bool {
    if let Some(sum) = total.checked_add(bytes) {
        *total = sum;
        true
    } else {
        *total = u64::MAX;
        false
    }
}

fn crosses_filesystem(root: &Metadata, entry: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        root.dev() != entry.dev()
    }
    #[cfg(not(unix))]
    {
        // Windows mount points and junctions are excluded by the reparse check.
        let _ = (root, entry);
        false
    }
}

fn file_identity(metadata: &Metadata) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!("{}:{}", metadata.dev(), metadata.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

fn make_node(id: usize, parent_id: Option<usize>, path: PathBuf, metadata: &Metadata) -> Node {
    let kind = kind(metadata);
    let logical_bytes = (kind == Kind::File).then_some(metadata.len());
    Node {
        id,
        parent_id,
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned(),
        native_path: path,
        kind,
        logical_bytes,
        allocated_bytes: logical_bytes.and_then(|_| allocated(metadata)),
        descendant_bytes: (kind == Kind::Directory).then_some(0),
        modified_seconds: timestamp(metadata.modified()),
        created_seconds: timestamp(metadata.created()),
        accessed_seconds: timestamp(metadata.accessed()),
        permissions: permissions(metadata),
        file_identity: file_identity(metadata),
        child_count: 0,
        partial: false,
        error: None,
        children: Vec::new(),
    }
}

/// Walk one selected directory with at most one open directory iterator.
/// The node list doubles as the traversal queue and is published after aggregation.
pub fn scan(
    root: &Path,
    options: Options<'_>,
    cancel: &AtomicBool,
    mut report: impl FnMut(Progress),
) -> Result<Scan, ScanError> {
    let root_metadata =
        fs::symlink_metadata(root).map_err(|error| ScanError::from(error.kind()))?;
    if kind(&root_metadata) != Kind::Directory {
        return Err(ScanError::InvalidRoot);
    }

    let mut progress = Progress {
        entries: 1,
        ..Progress::default()
    };
    let mut nodes = vec![make_node(0, None, root.to_path_buf(), &root_metadata)];
    let mut cursor = 0;
    report(progress);

    while cursor < nodes.len() && !cancel.load(Ordering::Relaxed) {
        let id = cursor;
        cursor += 1;
        if nodes[id].kind != Kind::Directory || nodes[id].partial {
            continue;
        }
        let path = &nodes[id].native_path;
        let entries = fs::symlink_metadata(path).and_then(|metadata| {
            if kind(&metadata) != Kind::Directory {
                return Err(io::ErrorKind::NotFound.into());
            }
            if options.stay_on_filesystem && crosses_filesystem(&root_metadata, &metadata) {
                return Ok(None);
            }
            fs::read_dir(path).map(Some)
        });
        let mut entries = match entries {
            Ok(Some(entries)) => entries,
            Ok(None) => {
                nodes[id].partial = true;
                progress.excluded += 1;
                report(progress);
                continue;
            }
            Err(error) => {
                record_error(&mut progress, &mut nodes, Some(id), error.kind().into());
                report(progress);
                continue;
            }
        };

        loop {
            if cancel.load(Ordering::Relaxed) {
                nodes[id].partial = true;
                break;
            }
            let Some(entry) = entries.next() else { break };
            let metadata = entry.and_then(|entry| {
                let path = entry.path();
                let metadata = fs::symlink_metadata(&path)?;
                Ok((path, metadata))
            });
            let (path, metadata) = match metadata {
                Ok(metadata) => metadata,
                Err(error) => {
                    record_error(&mut progress, &mut nodes, Some(id), error.kind().into());
                    report(progress);
                    continue;
                }
            };
            let excluded_name = path.file_name().is_some_and(|name| {
                options
                    .excluded_names
                    .iter()
                    .any(|excluded| name == std::ffi::OsStr::new(excluded))
            });
            let pseudo_filesystem = cfg!(target_os = "linux")
                && root == Path::new("/")
                && matches!(path.to_str(), Some("/proc" | "/sys" | "/dev"));
            if excluded_name
                || pseudo_filesystem
                || (!options.include_hidden && hidden(&path, &metadata))
            {
                progress.excluded += 1;
                report(progress);
                continue;
            }

            let child_id = nodes.len();
            let mut child = make_node(child_id, Some(id), path, &metadata);
            if let Some(bytes) = child.logical_bytes {
                if !add_bytes(&mut progress.logical_bytes, bytes) {
                    child.partial = true;
                    child.error = Some(ScanError::Overflow);
                    record_error(&mut progress, &mut nodes, Some(id), ScanError::Overflow);
                }
            }
            nodes.push(child);
            nodes[id].children.push(child_id);
            nodes[id].child_count += 1;
            progress.entries += 1;
            report(progress);
        }
    }

    let canceled = cancel.load(Ordering::Relaxed);
    if canceled {
        for node in &mut nodes[cursor..] {
            if node.kind == Kind::Directory {
                node.partial = true;
            }
        }
    }
    for id in (1..nodes.len()).rev() {
        let child = &nodes[id];
        let parent_id = child.parent_id.expect("non-root node has a parent");
        let bytes = child.descendant_bytes.or(child.logical_bytes).unwrap_or(0);
        let child_partial = child.partial;
        let parent = &mut nodes[parent_id];
        parent.partial |= child_partial;
        if !add_bytes(
            parent
                .descendant_bytes
                .as_mut()
                .expect("parent is a directory"),
            bytes,
        ) {
            record_error(
                &mut progress,
                &mut nodes,
                Some(parent_id),
                ScanError::Overflow,
            );
        }
    }
    Ok(Scan {
        nodes,
        progress,
        canceled,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPTIONS: Options<'static> = Options {
        include_hidden: true,
        stay_on_filesystem: true,
        excluded_names: &[],
    };

    #[test]
    fn aggregates_nested_files_and_paginates_without_double_counting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/item"), b"12345").unwrap();
        fs::write(root.join("file"), b"123").unwrap();
        fs::write(root.join("empty"), []).unwrap();
        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();

        assert_eq!(scan.progress.entries, 5);
        assert_eq!(scan.progress.logical_bytes, 8);
        assert_eq!(scan.node(0).unwrap().descendant_bytes, Some(8));
        let (first, next) = scan.children(0, 0, 2).unwrap();
        let (last, end) = scan.children(0, next.unwrap(), 2).unwrap();
        assert_eq!(end, None);
        let nested = first
            .iter()
            .chain(last)
            .filter_map(|&id| scan.node(id))
            .find(|node| node.kind == Kind::Directory)
            .unwrap();
        assert_eq!(nested.descendant_bytes, Some(5));
        assert_eq!(nested.child_count, 1);
        assert!(scan.children(0, 8, 2).is_none());
        assert!(scan.children(0, 0, 201).is_none());
    }

    #[test]
    fn excludes_hidden_subtrees_and_cancels_with_partial_totals() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join(".hidden")).unwrap();
        fs::write(root.join(".hidden/data"), b"12345").unwrap();

        let options = Options {
            include_hidden: false,
            ..OPTIONS
        };
        let cancel = AtomicBool::new(false);
        let completed = scan(root, options, &cancel, |_| {}).unwrap();
        assert_eq!(completed.progress.entries, 1);
        assert_eq!(completed.progress.excluded, 1);
        assert!(!completed.node(0).unwrap().partial);

        let partial = scan(root, OPTIONS, &cancel, |progress| {
            if progress.entries == 2 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
        assert!(partial.canceled);
        assert!(partial.node(0).unwrap().partial);
        assert_eq!(partial.progress.logical_bytes, 0);
    }

    #[test]
    fn disappearing_directory_marks_affected_branch_partial_and_keeps_other_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let gone = root.join("gone");
        fs::create_dir(&gone).unwrap();
        fs::write(root.join("file"), b"123").unwrap();

        let mut removed = false;
        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |progress| {
            if progress.entries == 3 && !removed {
                fs::remove_dir(&gone).unwrap();
                removed = true;
            }
        })
        .unwrap();
        assert_eq!(scan.progress.last_error, Some(ScanError::Missing));
        assert!(scan.node(0).unwrap().partial);
        assert_eq!(scan.node(0).unwrap().descendant_bytes, Some(3));
    }

    #[cfg(unix)]
    #[test]
    fn preserves_non_utf8_names_and_ignores_symlink_cycles() {
        use std::{
            ffi::OsStr,
            os::unix::{ffi::OsStrExt, fs::symlink},
        };
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let path = root.join(OsStr::from_bytes(b"file-\xff"));
        fs::write(&path, b"123").unwrap();
        symlink(root, root.join("loop")).unwrap();

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        let entries = scan.children(0, 0, 10).unwrap().0;
        assert_eq!(entries.len(), 2);
        assert!(entries
            .iter()
            .any(|&id| scan.node(id).unwrap().native_path == path));
        assert!(entries
            .iter()
            .any(|&id| scan.node(id).unwrap().kind == Kind::Symlink));
        assert_eq!(scan.progress.logical_bytes, 3);
        assert!(matches!(
            super::scan(&root.join("loop"), OPTIONS, &AtomicBool::new(false), |_| {}),
            Err(ScanError::InvalidRoot)
        ));
    }

    #[test]
    fn rejects_missing_roots_and_saturates_overflow() {
        let temp = tempfile::tempdir().unwrap();
        assert!(matches!(
            scan(
                &temp.path().join("missing"),
                OPTIONS,
                &AtomicBool::new(false),
                |_| {}
            ),
            Err(ScanError::Missing)
        ));
        let mut total = u64::MAX;
        assert!(!add_bytes(&mut total, 1));
        assert_eq!(total, u64::MAX);
    }

    #[test]
    fn prunes_an_exact_name_and_reports_an_empty_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("skipped")).unwrap();
        fs::write(root.join("skipped/data"), b"12345").unwrap();
        let names = ["skipped".to_string()];
        let options = Options {
            excluded_names: &names,
            ..OPTIONS
        };
        let scan = scan(root, options, &AtomicBool::new(false), |_| {}).unwrap();

        assert_eq!(scan.progress.excluded, 1);
        assert_eq!(scan.node(0).unwrap().descendant_bytes, Some(0));
        assert_eq!(scan.children(0, 0, 1), Some((&[][..], None)));
    }

    #[cfg(unix)]
    #[test]
    fn reports_permission_denial_and_continues_when_permissions_are_enforced() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let restricted = root.join("restricted");
        fs::create_dir(&restricted).unwrap();
        fs::write(root.join("visible"), b"123").unwrap();
        fs::set_permissions(&restricted, fs::Permissions::from_mode(0o000)).unwrap();

        let access = fs::read_dir(&restricted);
        let result = scan(root, OPTIONS, &AtomicBool::new(false), |_| {});
        fs::set_permissions(&restricted, fs::Permissions::from_mode(0o700)).unwrap();
        if access.is_ok() {
            eprintln!("Skipping permission assertion: this process can read mode-000 directories");
            return;
        }
        assert_eq!(access.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        let scan = result.unwrap();
        assert_eq!(scan.progress.last_error, Some(ScanError::PermissionDenied));
        assert_eq!(scan.progress.logical_bytes, 3);
        assert!(scan.node(0).unwrap().partial);
    }

    #[cfg(unix)]
    #[test]
    fn counts_hard_links_per_path_and_reports_file_identity() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let file = root.join("file");
        fs::write(&file, b"123").unwrap();
        fs::hard_link(&file, root.join("link")).unwrap();

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(scan.progress.logical_bytes, 6);
        let original = scan.node(1).unwrap();
        let link = scan.node(2).unwrap();
        assert!(original.file_identity.is_some());
        assert_eq!(original.file_identity, link.file_identity);
        assert_eq!(original.allocated_bytes, link.allocated_bytes);
    }
}
