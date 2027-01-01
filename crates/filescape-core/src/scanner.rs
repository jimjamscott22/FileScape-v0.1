use serde::{Deserialize, Serialize, Serializer};
use std::{
    borrow::Cow,
    cmp::Ordering as CmpOrdering,
    collections::{HashMap, HashSet},
    ffi::{OsStr, OsString},
    fs::{self, Metadata},
    io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        OnceLock,
    },
    thread,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{
    ipc::FileTypeRow,
    storage::{self, StorageMetadata},
};

mod comparison;
mod file_types;
pub use comparison::Comparison;

const FLAG_PARTIAL: u16 = 1 << 0;
const FLAG_HAS_ALLOCATED: u16 = 1 << 1;
const FLAG_HAS_MODIFIED: u16 = 1 << 2;
const FLAG_HAS_CREATED: u16 = 1 << 3;
const FLAG_HAS_ACCESSED: u16 = 1 << 4;
const FLAG_HAS_IDENTITY: u16 = 1 << 5;
const FLAG_HAS_SUBDIRS: u16 = 1 << 6;
const FLAG_MAY_SHARE_ALLOCATION: u16 = 1 << 7;
const FLAG_ALLOCATED_PARTIAL: u16 = 1 << 8;
// Unlike FLAG_PARTIAL, this flag does not propagate from descendants.
const FLAG_INCOMPLETE_LISTING: u16 = 1 << 9;

type FileKey = (u16, u128);

fn decimal<S: Serializer>(value: &u64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

fn optional_decimal<S: Serializer>(value: &Option<u64>, serializer: S) -> Result<S::Ok, S::Error> {
    value.map(|number| number.to_string()).serialize(serializer)
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Directory,
    File,
    Symlink,
    Special,
}

fn kind_rank(kind: Kind) -> u8 {
    match kind {
        Kind::Directory => 0,
        Kind::File => 1,
        Kind::Symlink => 2,
        Kind::Special => 3,
    }
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortField {
    ScanOrder,
    Name,
    #[default]
    Size,
    Kind,
    Modified,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    Asc,
    #[default]
    Desc,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildSort {
    pub field: SortField,
    pub direction: SortDirection,
    #[serde(default)]
    pub directories_first: bool,
}

impl Default for ChildSort {
    fn default() -> Self {
        Self {
            field: SortField::Size,
            direction: SortDirection::Desc,
            directories_first: false,
        }
    }
}

impl ChildSort {
    pub const fn scan_order() -> Self {
        Self {
            field: SortField::ScanOrder,
            direction: SortDirection::Asc,
            directories_first: false,
        }
    }

    pub const fn name_asc() -> Self {
        Self {
            field: SortField::Name,
            direction: SortDirection::Asc,
            directories_first: false,
        }
    }
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub entries: usize,
    #[cfg_attr(feature = "bindings", ts(as = "String"))]
    #[serde(serialize_with = "decimal")]
    pub logical_bytes: u64,
    pub errors: usize,
    pub excluded: usize,
    pub last_error: Option<ScanError>,
}

/// Materialized view of an indexed filesystem entry for IPC and inspection.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: usize,
    pub parent_id: Option<usize>,
    pub path: String,
    pub name: String,
    pub kind: Kind,
    #[cfg_attr(feature = "bindings", ts(as = "Option<String>"))]
    #[serde(serialize_with = "optional_decimal")]
    pub logical_bytes: Option<u64>,
    #[cfg_attr(feature = "bindings", ts(as = "Option<String>"))]
    #[serde(serialize_with = "optional_decimal")]
    pub allocated_bytes: Option<u64>,
    pub allocated_partial: bool,
    #[cfg_attr(feature = "bindings", ts(as = "Option<String>"))]
    #[serde(serialize_with = "optional_decimal")]
    pub descendant_bytes: Option<u64>,
    pub modified_seconds: Option<String>,
    pub created_seconds: Option<String>,
    pub accessed_seconds: Option<String>,
    pub permissions: String,
    pub file_identity: Option<String>,
    pub child_count: usize,
    pub has_subdirectories: bool,
    pub partial: bool,
    pub error: Option<ScanError>,
}

/// Compact internal representation stored contiguously per scan.
/// Full paths are reconstructed on demand from `Scan::root_path` and `parent_id` links.
#[derive(Debug)]
struct NodeRecord {
    primary_bytes: u64,
    allocated_bytes: u64,
    modified_seconds: i64,
    created_seconds: i64,
    accessed_seconds: i64,
    inode: u64,
    #[cfg(windows)]
    inode_high: u64,
    name_start: usize,
    parent_id: u32,
    first_child: u32,
    child_count: u32,
    name_len: u32,
    permissions: u16,
    device_index: u16,
    kind: Kind,
    error: Option<ScanError>,
    flags: u16,
}

impl NodeRecord {
    fn is_partial(&self) -> bool {
        self.flags & FLAG_PARTIAL != 0
    }

    fn set_partial(&mut self) {
        self.flags |= FLAG_PARTIAL;
    }

    fn has_subdirectories(&self) -> bool {
        self.flags & FLAG_HAS_SUBDIRS != 0
    }

    fn set_has_subdirectories(&mut self) {
        self.flags |= FLAG_HAS_SUBDIRS;
    }

    fn link_to_index(
        &mut self,
        parent_id: u32,
        (name_start, name_len): (usize, u32),
        device: Option<u64>,
        devices: &mut Vec<u64>,
    ) {
        self.parent_id = parent_id;
        self.name_start = name_start;
        self.name_len = name_len;
        if let Some(index) = device.and_then(|device| intern_device(devices, device)) {
            self.device_index = index;
            self.flags |= FLAG_HAS_IDENTITY;
        }
    }

    fn name_span(&self) -> (usize, u32) {
        (self.name_start, self.name_len)
    }

    fn logical_bytes(&self) -> Option<u64> {
        (self.kind == Kind::File).then_some(self.primary_bytes)
    }

    fn allocated_bytes(&self) -> Option<u64> {
        (self.flags & FLAG_HAS_ALLOCATED != 0).then_some(self.allocated_bytes)
    }

    fn allocated_partial(&self) -> bool {
        self.flags & FLAG_ALLOCATED_PARTIAL != 0
    }

    fn inode_id(&self) -> u128 {
        let inode = u128::from(self.inode);
        #[cfg(windows)]
        let inode = inode | (u128::from(self.inode_high) << 64);
        inode
    }

    fn allocation_key(&self) -> Option<FileKey> {
        (self.flags & FLAG_HAS_IDENTITY != 0).then(|| (self.device_index, self.inode_id()))
    }

    fn descendant_bytes(&self) -> Option<u64> {
        (self.kind == Kind::Directory).then_some(self.primary_bytes)
    }

    fn sortable_bytes(&self) -> Option<u64> {
        matches!(self.kind, Kind::Directory | Kind::File).then_some(self.primary_bytes)
    }

    fn modified_seconds(&self) -> Option<i64> {
        (self.flags & FLAG_HAS_MODIFIED != 0).then_some(self.modified_seconds)
    }

    fn created_seconds(&self) -> Option<i64> {
        (self.flags & FLAG_HAS_CREATED != 0).then_some(self.created_seconds)
    }

    fn accessed_seconds(&self) -> Option<i64> {
        (self.flags & FLAG_HAS_ACCESSED != 0).then_some(self.accessed_seconds)
    }

    fn file_identity(&self, devices: &[u64]) -> Option<String> {
        if self.flags & FLAG_HAS_IDENTITY == 0 {
            return None;
        }
        let dev = devices.get(self.device_index as usize)?;
        Some(format!("{dev}:{}", self.inode_id()))
    }

    fn format_permissions(&self) -> String {
        #[cfg(unix)]
        {
            format!("{:04o}", self.permissions)
        }
        #[cfg(not(unix))]
        {
            if self.permissions != 0 {
                "Read-only attribute set"
            } else {
                "Read-only attribute clear"
            }
            .to_owned()
        }
    }
}

#[cfg(unix)]
#[derive(Debug, Default)]
struct NameArena {
    bytes: Vec<u8>,
}

#[cfg(unix)]
impl NameArena {
    fn push(&mut self, name: &OsStr) -> Result<(usize, u32), ScanError> {
        use std::os::unix::ffi::OsStrExt;
        let raw = name.as_bytes();
        let start = self.bytes.len();
        let len = u32::try_from(raw.len()).map_err(|_| ScanError::Overflow)?;
        self.bytes.extend_from_slice(raw);
        Ok((start, len))
    }

    fn get(&self, (start, len): (usize, u32)) -> Cow<'_, OsStr> {
        use std::os::unix::ffi::OsStrExt;
        Cow::Borrowed(OsStr::from_bytes(&self.bytes[start..start + len as usize]))
    }

    fn cmp_ascii_case_insensitive(&self, a: (usize, u32), b: (usize, u32)) -> CmpOrdering {
        let a = &self.bytes[a.0..a.0 + a.1 as usize];
        let b = &self.bytes[b.0..b.0 + b.1 as usize];
        a.iter()
            .map(u8::to_ascii_lowercase)
            .cmp(b.iter().map(u8::to_ascii_lowercase))
            .then_with(|| a.cmp(b))
    }
}

#[cfg(windows)]
#[derive(Debug, Default)]
struct NameArena {
    units: Vec<u16>,
}

#[cfg(windows)]
impl NameArena {
    fn push(&mut self, name: &OsStr) -> Result<(usize, u32), ScanError> {
        use std::os::windows::ffi::OsStrExt;
        let start = self.units.len();
        self.units.extend(name.encode_wide());
        let len = u32::try_from(self.units.len() - start).map_err(|_| ScanError::Overflow)?;
        Ok((start, len))
    }

    fn get(&self, (start, len): (usize, u32)) -> Cow<'_, OsStr> {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;
        Cow::Owned(OsString::from_wide(
            &self.units[start..start + len as usize],
        ))
    }

    fn cmp_ascii_case_insensitive(&self, a: (usize, u32), b: (usize, u32)) -> CmpOrdering {
        let a = &self.units[a.0..a.0 + a.1 as usize];
        let b = &self.units[b.0..b.0 + b.1 as usize];
        let lower = |unit: &u16| {
            if *unit >= u16::from(b'A') && *unit <= u16::from(b'Z') {
                *unit + 32
            } else {
                *unit
            }
        };
        a.iter()
            .map(lower)
            .cmp(b.iter().map(lower))
            .then_with(|| a.cmp(b))
    }
}

#[cfg(not(any(unix, windows)))]
#[derive(Debug, Default)]
struct NameArena {
    entries: Vec<Box<OsStr>>,
}

#[cfg(not(any(unix, windows)))]
impl NameArena {
    fn push(&mut self, name: &OsStr) -> Result<(usize, u32), ScanError> {
        let index = self.entries.len();
        self.entries.push(name.into());
        Ok((index, 0))
    }

    fn get(&self, (index, _): (usize, u32)) -> Cow<'_, OsStr> {
        Cow::Borrowed(&self.entries[index])
    }

    fn cmp_ascii_case_insensitive(&self, a: (usize, u32), b: (usize, u32)) -> CmpOrdering {
        let a = self.entries[a.0].as_encoded_bytes();
        let b = self.entries[b.0].as_encoded_bytes();
        a.iter()
            .map(u8::to_ascii_lowercase)
            .cmp(b.iter().map(u8::to_ascii_lowercase))
            .then_with(|| a.cmp(b))
    }
}

#[derive(Debug)]
pub struct Scan {
    root_path: PathBuf,
    nodes: Vec<NodeRecord>,
    names: NameArena,
    devices: Vec<u64>,
    file_types: OnceLock<Vec<FileTypeRow>>,
    pub progress: Progress,
    pub canceled: bool,
}

#[derive(Default)]
pub struct SearchFilter<'a> {
    pub name: &'a str,
    /// Filename extension without a leading dot.
    pub extension: &'a str,
    pub kind: Option<Kind>,
    /// Minimum logical size in bytes. Only regular files have a logical size.
    pub minimum_bytes: Option<u64>,
}

impl Scan {
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Reconstruct the lossless native path for an indexed node.
    pub fn native_path(&self, id: usize) -> Option<PathBuf> {
        if id >= self.nodes.len() {
            return None;
        }
        Some(reconstruct_path(
            &self.root_path,
            &self.nodes,
            &self.names,
            id,
        ))
    }

    pub fn node(&self, id: usize) -> Option<Node> {
        let record = self.nodes.get(id)?;
        let native_path = reconstruct_path(&self.root_path, &self.nodes, &self.names, id);
        let name = self
            .names
            .get(record.name_span())
            .to_string_lossy()
            .into_owned();
        Some(Node {
            id,
            parent_id: (id != 0).then_some(record.parent_id as usize),
            path: native_path.to_string_lossy().into_owned(),
            name,
            kind: record.kind,
            logical_bytes: record.logical_bytes(),
            allocated_bytes: record.allocated_bytes(),
            allocated_partial: record.allocated_partial(),
            descendant_bytes: record.descendant_bytes(),
            modified_seconds: record.modified_seconds().map(|seconds| seconds.to_string()),
            created_seconds: record.created_seconds().map(|seconds| seconds.to_string()),
            accessed_seconds: record.accessed_seconds().map(|seconds| seconds.to_string()),
            permissions: record.format_permissions(),
            file_identity: record.file_identity(&self.devices),
            child_count: record.child_count as usize,
            has_subdirectories: record.has_subdirectories(),
            partial: record.is_partial(),
            error: record.error,
        })
    }

    /// Return directory IDs from the scan root to the requested directory.
    pub fn directory_trail(&self, mut id: usize) -> Option<Vec<usize>> {
        if self.nodes.get(id)?.kind != Kind::Directory {
            return None;
        }
        let mut ids = vec![id];
        while id != 0 {
            id = self.nodes[id].parent_id as usize;
            ids.push(id);
        }
        ids.reverse();
        Some(ids)
    }

    /// Search descendants in scan order, matching names and extensions with ASCII case folding.
    pub fn search(
        &self,
        filter: SearchFilter<'_>,
        cursor: usize,
        limit: usize,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        self.query_index(cursor.max(1), limit, |record| {
            if filter.kind.is_some_and(|kind| record.kind != kind)
                || filter.minimum_bytes.is_some_and(|minimum| {
                    record.logical_bytes().is_none_or(|bytes| bytes < minimum)
                })
            {
                return false;
            }
            if filter.name.is_empty() && filter.extension.is_empty() {
                return true;
            }
            let name = self.names.get(record.name_span());
            let needle = filter.name.as_bytes();
            (needle.is_empty()
                || name
                    .as_encoded_bytes()
                    .windows(needle.len())
                    .any(|part| part.eq_ignore_ascii_case(needle)))
                && (filter.extension.is_empty()
                    || Path::new(&name).extension().is_some_and(|extension| {
                        extension
                            .as_encoded_bytes()
                            .eq_ignore_ascii_case(filter.extension.as_bytes())
                    }))
        })
    }

    /// List entries with errors and partial directories, including the root if affected.
    pub fn diagnostics(&self, cursor: usize, limit: usize) -> Option<(Vec<usize>, Option<usize>)> {
        self.query_index(cursor, limit, |record| {
            record.error.is_some() || (record.kind == Kind::Directory && record.is_partial())
        })
    }

    fn query_index(
        &self,
        cursor: usize,
        limit: usize,
        matches: impl Fn(&NodeRecord) -> bool,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        if limit == 0 || limit > 200 || cursor > self.nodes.len() {
            return None;
        }
        let mut ids = Vec::with_capacity(limit);
        for (id, record) in self.nodes.iter().enumerate().skip(cursor) {
            if matches(record) {
                if ids.len() == limit {
                    return Some((ids, Some(id)));
                }
                ids.push(id);
            }
        }
        Some((ids, None))
    }

    pub fn children(
        &self,
        id: usize,
        offset: usize,
        limit: usize,
        sort: ChildSort,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        self.query_children(id, offset, limit, sort, false)
    }

    /// Return the offset of the sorted page containing a direct child.
    pub fn child_page_offset(
        &self,
        id: usize,
        child_id: usize,
        limit: usize,
        sort: ChildSort,
    ) -> Option<usize> {
        let folder = self.nodes.get(id)?;
        let start = folder.first_child as usize;
        let children = start..start + folder.child_count as usize;
        if folder.kind != Kind::Directory
            || !(1..=200).contains(&limit)
            || !children.contains(&child_id)
        {
            return None;
        }
        let rank = children
            .filter(|&other| self.compare_nodes(other, child_id, sort).is_lt())
            .count();
        Some(rank / limit * limit)
    }

    pub fn directories(
        &self,
        id: usize,
        offset: usize,
        limit: usize,
        sort: ChildSort,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        self.query_children(id, offset, limit, sort, true)
    }

    fn query_children(
        &self,
        id: usize,
        offset: usize,
        limit: usize,
        sort: ChildSort,
        directories_only: bool,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        let node = self.nodes.get(id)?;
        if node.kind != Kind::Directory || limit == 0 || limit > 200 {
            return None;
        }
        let start = node.first_child as usize;
        let total = node.child_count as usize;

        if !directories_only {
            if offset > total {
                return None;
            }
            let end = offset.saturating_add(limit).min(total);
            let next_offset = (end < total).then_some(end);
            if offset == end {
                return Some((Vec::new(), next_offset));
            }
            if !sort.directories_first && sort.field == SortField::ScanOrder {
                let items = match sort.direction {
                    SortDirection::Asc => (start + offset..start + end).collect(),
                    SortDirection::Desc => {
                        let rev_start = start + total - end;
                        let rev_end = start + total - offset;
                        (rev_start..rev_end).rev().collect()
                    }
                };
                return Some((items, next_offset));
            }
            let mut ids: Vec<usize> = (start..start + total).collect();
            return Some((self.select_page(&mut ids, offset, end, sort), next_offset));
        }

        let mut ids: Vec<usize> = (start..start + total)
            .filter(|&child_id| self.nodes[child_id].kind == Kind::Directory)
            .collect();
        let count = ids.len();
        if offset > count {
            return None;
        }
        let end = offset.saturating_add(limit).min(count);
        let next_offset = (end < count).then_some(end);
        if offset == end {
            return Some((Vec::new(), next_offset));
        }
        if sort.field == SortField::ScanOrder {
            if sort.direction == SortDirection::Desc {
                ids.reverse();
            }
            return Some((ids[offset..end].to_vec(), next_offset));
        }
        Some((self.select_page(&mut ids, offset, end, sort), next_offset))
    }

    fn select_page(
        &self,
        ids: &mut [usize],
        offset: usize,
        end: usize,
        sort: ChildSort,
    ) -> Vec<usize> {
        let cmp = |&a: &usize, &b: &usize| self.compare_nodes(a, b, sort);
        if end < ids.len() {
            ids.select_nth_unstable_by(end - 1, cmp);
        }
        if offset > 0 {
            ids[..end].select_nth_unstable_by(offset, cmp);
        }
        ids[offset..end].sort_unstable_by(cmp);
        ids[offset..end].to_vec()
    }

    fn compare_nodes(&self, a_id: usize, b_id: usize, sort: ChildSort) -> CmpOrdering {
        let a = &self.nodes[a_id];
        let b = &self.nodes[b_id];
        if sort.directories_first {
            let a_is_dir = a.kind == Kind::Directory;
            let b_is_dir = b.kind == Kind::Directory;
            if a_is_dir != b_is_dir {
                return b_is_dir.cmp(&a_is_dir);
            }
        }
        let primary = match sort.field {
            SortField::ScanOrder => match sort.direction {
                SortDirection::Asc => a_id.cmp(&b_id),
                SortDirection::Desc => b_id.cmp(&a_id),
            },
            SortField::Name => {
                let ord = self
                    .names
                    .cmp_ascii_case_insensitive(a.name_span(), b.name_span());
                match sort.direction {
                    SortDirection::Asc => ord,
                    SortDirection::Desc => ord.reverse(),
                }
            }
            SortField::Size => cmp_optional(a.sortable_bytes(), b.sortable_bytes(), sort.direction),
            SortField::Kind => {
                let ord = kind_rank(a.kind).cmp(&kind_rank(b.kind));
                match sort.direction {
                    SortDirection::Asc => ord,
                    SortDirection::Desc => ord.reverse(),
                }
            }
            SortField::Modified => {
                cmp_optional(a.modified_seconds(), b.modified_seconds(), sort.direction)
            }
        };
        primary
            .then_with(|| {
                self.names
                    .cmp_ascii_case_insensitive(a.name_span(), b.name_span())
            })
            .then_with(|| a_id.cmp(&b_id))
    }
}

fn cmp_optional<T: Ord>(a: Option<T>, b: Option<T>, direction: SortDirection) -> CmpOrdering {
    match (a, b) {
        (Some(a), Some(b)) => match direction {
            SortDirection::Asc => a.cmp(&b),
            SortDirection::Desc => b.cmp(&a),
        },
        (Some(_), None) => CmpOrdering::Less,
        (None, Some(_)) => CmpOrdering::Greater,
        (None, None) => CmpOrdering::Equal,
    }
}

fn reconstruct_path(root: &Path, nodes: &[NodeRecord], names: &NameArena, id: usize) -> PathBuf {
    if id == 0 {
        return root.to_path_buf();
    }
    let mut chain = Vec::new();
    let mut current = id;
    while current != 0 {
        chain.push(current);
        current = nodes[current].parent_id as usize;
    }
    let mut path = root.to_path_buf();
    for ancestor in chain.into_iter().rev() {
        let name = names.get(nodes[ancestor].name_span());
        path.push(&*name);
    }
    path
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

fn timestamp(value: io::Result<SystemTime>) -> Option<i64> {
    let time = value.ok()?;
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_secs()).ok(),
        Err(error) => {
            let duration = error.duration();
            let seconds = i128::from(duration.as_secs()) + i128::from(duration.subsec_nanos() != 0);
            i64::try_from(-seconds).ok()
        }
    }
}

fn permissions(metadata: &Metadata) -> u16 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        (metadata.permissions().mode() & 0o7777) as u16
    }
    #[cfg(not(unix))]
    {
        u16::from(metadata.permissions().readonly())
    }
}

fn record_error(
    progress: &mut Progress,
    nodes: &mut [NodeRecord],
    parent: Option<usize>,
    error: ScanError,
) {
    progress.errors += 1;
    progress.last_error = Some(error);
    if let Some(parent) = parent.and_then(|id| nodes.get_mut(id)) {
        parent.set_partial();
        parent.error.get_or_insert(error);
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Options<'a> {
    pub include_hidden: bool,
    pub stay_on_filesystem: bool,
    pub excluded_names: &'a [String],
}

fn hidden(name: &OsStr, metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x2 != 0 {
            return true;
        }
    }
    let _ = metadata;
    name.as_encoded_bytes().starts_with(b".")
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

fn intern_device(devices: &mut Vec<u64>, device: u64) -> Option<u16> {
    if let Some(index) = devices.iter().position(|&existing| existing == device) {
        return u16::try_from(index).ok();
    }
    let index = u16::try_from(devices.len()).ok()?;
    devices.push(device);
    Some(index)
}

fn make_record(metadata: &Metadata, storage: &StorageMetadata) -> NodeRecord {
    let kind = kind(metadata);
    let primary_bytes = if kind == Kind::File {
        metadata.len()
    } else {
        0
    };
    let mut flags = 0;
    if storage.allocated.is_some() || (kind == Kind::Directory && cfg!(any(unix, windows))) {
        flags |= FLAG_HAS_ALLOCATED;
    }
    if storage.may_share_allocation {
        flags |= FLAG_MAY_SHARE_ALLOCATION;
    }
    let modified_seconds = match timestamp(metadata.modified()) {
        Some(seconds) => {
            flags |= FLAG_HAS_MODIFIED;
            seconds
        }
        None => 0,
    };
    let created_seconds = match timestamp(metadata.created()) {
        Some(seconds) => {
            flags |= FLAG_HAS_CREATED;
            seconds
        }
        None => 0,
    };
    let accessed_seconds = match timestamp(metadata.accessed()) {
        Some(seconds) => {
            flags |= FLAG_HAS_ACCESSED;
            seconds
        }
        None => 0,
    };
    let inode = storage.identity.map_or(0, |(_, inode)| inode);
    NodeRecord {
        primary_bytes,
        allocated_bytes: storage.allocated.unwrap_or(0),
        modified_seconds,
        created_seconds,
        accessed_seconds,
        inode: inode as u64,
        #[cfg(windows)]
        inode_high: (inode >> 64) as u64,
        name_start: 0,
        parent_id: u32::MAX,
        first_child: 0,
        child_count: 0,
        name_len: 0,
        permissions: permissions(metadata),
        device_index: 0,
        kind,
        error: None,
        flags,
    }
}

#[derive(Default)]
struct SharedAllocations {
    sizes: HashMap<FileKey, u64>,
    total: u128,
}

impl SharedAllocations {
    fn add(&mut self, key: FileKey, bytes: u64) {
        let previous = self.sizes.entry(key).or_default();
        if bytes > *previous {
            self.total += u128::from(bytes - *previous);
            *previous = bytes;
        }
    }

    fn merge(&mut self, mut other: Self) {
        // Merge the smaller map into the larger one to limit work on wide trees.
        if self.sizes.len() < other.sizes.len() {
            std::mem::swap(self, &mut other);
        }
        for (key, bytes) in other.sizes {
            self.add(key, bytes);
        }
    }
}

fn aggregate_allocated(nodes: &mut [NodeRecord]) {
    // Include every observation of a file if any observation reports multiple links.
    let shared_keys: HashSet<_> = nodes
        .iter()
        .filter(|node| node.flags & FLAG_MAY_SHARE_ALLOCATION != 0)
        .filter_map(NodeRecord::allocation_key)
        .collect();
    let mut pending = HashMap::<usize, SharedAllocations>::new();

    // Parents precede their descendants in the index. Each directory gets its own union of
    // file IDs before passing the union up. The same file may be present in both siblings.
    for id in (0..nodes.len()).rev() {
        let node = &mut nodes[id];
        let parent_id = node.parent_id as usize;
        let (bytes, partial) = match node.kind {
            Kind::File => match node.allocated_bytes() {
                Some(bytes) => {
                    if let Some(key) = node
                        .allocation_key()
                        .filter(|key| shared_keys.contains(key))
                    {
                        pending.entry(parent_id).or_default().add(key, bytes);
                        continue;
                    }
                    if node.flags & FLAG_MAY_SHARE_ALLOCATION != 0 {
                        // Allocation is known, but it might already have been counted via another path.
                        (0, true)
                    } else {
                        (bytes, false)
                    }
                }
                None => (0, true),
            },
            Kind::Directory => {
                let regular_bytes = node.allocated_bytes;
                let mut partial = node.is_partial() || node.allocated_partial();
                if let Some(shared) = pending.remove(&id) {
                    let total = u128::from(regular_bytes) + shared.total;
                    partial |= total > u128::from(u64::MAX);
                    node.allocated_bytes = u64::try_from(total).unwrap_or(u64::MAX);
                    if id != 0 {
                        pending.entry(parent_id).or_default().merge(shared);
                    }
                }
                if partial {
                    node.flags |= FLAG_ALLOCATED_PARTIAL;
                }
                (regular_bytes, partial)
            }
            _ => continue,
        };
        if id != 0 {
            let parent = &mut nodes[parent_id];
            if !add_bytes(&mut parent.allocated_bytes, bytes) || partial {
                parent.flags |= FLAG_ALLOCATED_PARTIAL;
            }
        }
    }
}

const MAX_DIRECTORY_WORKERS: usize = 4;
const ENTRY_BATCH_SIZE: usize = 128;

enum DirectoryEvent {
    Entry(OsString, NodeRecord, Option<u64>),
    Excluded { partial: bool },
    Error(ScanError),
}

struct DirectoryReader<'a> {
    root: &'a Path,
    root_metadata: &'a Metadata,
    options: Options<'a>,
    cancel: &'a AtomicBool,
}

impl DirectoryReader<'_> {
    fn entries<'a>(
        &'a self,
        path: &'a Path,
        id: usize,
    ) -> impl Iterator<Item = DirectoryEvent> + 'a {
        let result = fs::symlink_metadata(path).and_then(|metadata| {
            if kind(&metadata) != Kind::Directory {
                return Err(io::ErrorKind::NotFound.into());
            }
            if self.options.stay_on_filesystem && crosses_filesystem(self.root_metadata, &metadata)
            {
                return Ok(None);
            }
            fs::read_dir(path).map(Some)
        });
        let (mut entries, initial) = match result {
            Ok(Some(entries)) => (Some(entries), None),
            Ok(None) => (None, Some(DirectoryEvent::Excluded { partial: true })),
            Err(error) => (None, Some(DirectoryEvent::Error(error.kind().into()))),
        };
        let children = std::iter::from_fn(move || {
            if self.cancel.load(Ordering::Relaxed) {
                return None;
            }
            let entry = entries.as_mut()?.next()?;
            Some(
                match entry.and_then(|entry| Ok((entry.file_name(), entry.metadata()?))) {
                    Ok((name, metadata)) => {
                        let excluded_name = self
                            .options
                            .excluded_names
                            .iter()
                            .any(|excluded| name.as_os_str() == OsStr::new(excluded));
                        let pseudo_filesystem = cfg!(target_os = "linux")
                            && id == 0
                            && self.root == Path::new("/")
                            && matches!(name.to_str(), Some("proc" | "sys" | "dev"));
                        if excluded_name
                            || pseudo_filesystem
                            || (!self.options.include_hidden && hidden(&name, &metadata))
                        {
                            DirectoryEvent::Excluded { partial: false }
                        } else {
                            let storage =
                                storage::read(path, Some(&name), &metadata, kind(&metadata));
                            DirectoryEvent::Entry(
                                name,
                                make_record(&metadata, &storage),
                                storage.identity.map(|(device, _)| device),
                            )
                        }
                    }
                    Err(error) => DirectoryEvent::Error(error.kind().into()),
                },
            )
        });
        initial.into_iter().chain(children)
    }
}

struct DirectoryJob {
    id: usize,
    path: PathBuf,
    events: SyncSender<Vec<DirectoryEvent>>,
}

impl Scan {
    fn index_directory(
        &mut self,
        id: usize,
        events: impl IntoIterator<Item = DirectoryEvent>,
        cancel: &AtomicBool,
        report: &mut impl FnMut(Progress, DirectoryContext<'_>),
    ) {
        let Ok(first_child) = u32::try_from(self.nodes.len()) else {
            self.nodes[id].flags |= FLAG_INCOMPLETE_LISTING;
            record_error(
                &mut self.progress,
                &mut self.nodes,
                Some(id),
                ScanError::Overflow,
            );
            report(self.progress, DirectoryContext { scan: self, id });
            return;
        };
        self.nodes[id].first_child = first_child;

        let mut events = events.into_iter();
        while !cancel.load(Ordering::Relaxed) {
            let Some(event) = events.next() else { break };
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            match event {
                DirectoryEvent::Error(error) => {
                    self.nodes[id].flags |= FLAG_INCOMPLETE_LISTING;
                    record_error(&mut self.progress, &mut self.nodes, Some(id), error);
                }
                DirectoryEvent::Excluded { partial } => {
                    if partial {
                        self.nodes[id].flags |= FLAG_INCOMPLETE_LISTING;
                        self.nodes[id].set_partial();
                    }
                    self.progress.excluded += 1;
                }
                DirectoryEvent::Entry(name, mut child, device) => {
                    if self.nodes.len() >= u32::MAX as usize {
                        self.nodes[id].flags |= FLAG_INCOMPLETE_LISTING;
                        record_error(
                            &mut self.progress,
                            &mut self.nodes,
                            Some(id),
                            ScanError::Overflow,
                        );
                        report(self.progress, DirectoryContext { scan: self, id });
                        break;
                    }
                    let name_span = match self.names.push(&name) {
                        Ok(span) => span,
                        Err(error) => {
                            self.nodes[id].flags |= FLAG_INCOMPLETE_LISTING;
                            record_error(&mut self.progress, &mut self.nodes, Some(id), error);
                            report(self.progress, DirectoryContext { scan: self, id });
                            continue;
                        }
                    };
                    child.link_to_index(id as u32, name_span, device, &mut self.devices);
                    if let Some(bytes) = child.logical_bytes() {
                        if !add_bytes(&mut self.progress.logical_bytes, bytes) {
                            child.set_partial();
                            child.error = Some(ScanError::Overflow);
                            record_error(
                                &mut self.progress,
                                &mut self.nodes,
                                Some(id),
                                ScanError::Overflow,
                            );
                        }
                    }
                    if child.kind == Kind::Directory {
                        self.nodes[id].set_has_subdirectories();
                    }
                    self.nodes.push(child);
                    self.nodes[id].child_count += 1;
                    self.progress.entries += 1;
                }
            }
            report(self.progress, DirectoryContext { scan: self, id });
        }
        if cancel.load(Ordering::Relaxed) {
            self.nodes[id].set_partial();
        }
    }

    fn walk(
        &mut self,
        reader: &DirectoryReader<'_>,
        report: &mut impl FnMut(Progress, DirectoryContext<'_>),
    ) {
        let cancel = reader.cancel;
        let mut cursor = 0;
        thread::scope(|scope| {
            let workers: Vec<_> = (0..MAX_DIRECTORY_WORKERS)
                .filter_map(|_| {
                    let (jobs, queue) = mpsc::channel::<DirectoryJob>();
                    thread::Builder::new()
                        .name("filescape-directory".into())
                        .spawn_scoped(scope, move || {
                            for DirectoryJob { id, path, events } in queue {
                                if cancel.load(Ordering::Relaxed) {
                                    continue;
                                }
                                let mut entries = reader.entries(&path, id);
                                loop {
                                    let batch: Vec<_> =
                                        entries.by_ref().take(ENTRY_BATCH_SIZE).collect();
                                    if batch.is_empty() || events.send(batch).is_err() {
                                        break;
                                    }
                                }
                            }
                        })
                        .ok()
                        .map(|_| jobs)
                })
                .collect();

            let batch_limit = workers.len().max(1);
            let mut batch = Vec::with_capacity(batch_limit);
            while cursor < self.nodes.len() && !cancel.load(Ordering::Relaxed) {
                // The node vector is the BFS queue. Dispatch a bounded group of directories
                // and commit each directory in order, with all of its children contiguous.
                while cursor < self.nodes.len()
                    && batch.len() < batch_limit
                    && !cancel.load(Ordering::Relaxed)
                {
                    let id = cursor;
                    cursor += 1;
                    if self.nodes[id].kind == Kind::Directory && !self.nodes[id].is_partial() {
                        batch.push(id);
                    }
                }
                if let [id] = batch.as_slice() {
                    let path = self.native_path(*id).expect("indexed directory path");
                    self.index_directory(*id, reader.entries(&path, *id), cancel, report);
                } else {
                    let results: Vec<_> = batch
                        .iter()
                        .zip(&workers)
                        .map(|(&id, worker)| {
                            let path = self.native_path(id).expect("indexed directory path");
                            let (events, results) = mpsc::sync_channel(2);
                            worker
                                .send(DirectoryJob { id, path, events })
                                .expect("directory worker");
                            (id, results)
                        })
                        .collect();
                    for (id, results) in results {
                        self.index_directory(id, results.into_iter().flatten(), cancel, report);
                    }
                }
                batch.clear();
            }
        });
        self.canceled = cancel.load(Ordering::Relaxed);
        if self.canceled {
            for node in &mut self.nodes[cursor..] {
                if node.kind == Kind::Directory {
                    node.set_partial();
                }
            }
        }
    }
}

/// Walk one selected directory and publish its breadth-first index after aggregation.
pub fn scan(
    root: &Path,
    options: Options<'_>,
    cancel: &AtomicBool,
    mut report: impl FnMut(Progress),
) -> Result<Scan, ScanError> {
    scan_with_directory(root, options, cancel, |progress, _| report(progress))
}

/// Resolve the reporting directory only when a consumer publishes an update.
pub struct DirectoryContext<'a> {
    scan: &'a Scan,
    id: usize,
}

impl DirectoryContext<'_> {
    pub fn display_path(&self) -> String {
        self.scan
            .native_path(self.id)
            .expect("indexed directory path")
            .to_string_lossy()
            .into_owned()
    }
}

/// Report the directory whose entries are being committed, even when workers read ahead.
pub fn scan_with_directory(
    root: &Path,
    options: Options<'_>,
    cancel: &AtomicBool,
    mut report: impl FnMut(Progress, DirectoryContext<'_>),
) -> Result<Scan, ScanError> {
    let root_metadata =
        fs::symlink_metadata(root).map_err(|error| ScanError::from(error.kind()))?;
    if kind(&root_metadata) != Kind::Directory {
        return Err(ScanError::InvalidRoot);
    }

    let mut names = NameArena::default();
    let mut devices = Vec::new();
    let root_name = root.file_name().unwrap_or(root.as_os_str());
    let root_span = names.push(root_name)?;
    let root_storage = storage::read(root, None, &root_metadata, Kind::Directory);
    let mut root_record = make_record(&root_metadata, &root_storage);
    root_record.link_to_index(
        u32::MAX,
        root_span,
        root_storage.identity.map(|(device, _)| device),
        &mut devices,
    );
    let mut index = Scan {
        root_path: root.to_path_buf(),
        nodes: vec![root_record],
        names,
        devices,
        file_types: OnceLock::new(),
        progress: Progress {
            entries: 1,
            ..Progress::default()
        },
        canceled: false,
    };
    report(
        index.progress,
        DirectoryContext {
            scan: &index,
            id: 0,
        },
    );
    index.walk(
        &DirectoryReader {
            root,
            root_metadata: &root_metadata,
            options,
            cancel,
        },
        &mut report,
    );

    let nodes = &mut index.nodes;
    for id in (1..nodes.len()).rev() {
        let child = &nodes[id];
        let parent_id = child.parent_id as usize;
        let bytes = child.sortable_bytes().unwrap_or(0);
        let child_partial = child.is_partial();
        let parent = &mut nodes[parent_id];
        if child_partial {
            parent.set_partial();
        }
        if !add_bytes(&mut parent.primary_bytes, bytes) {
            record_error(
                &mut index.progress,
                nodes,
                Some(parent_id),
                ScanError::Overflow,
            );
        }
    }
    aggregate_allocated(nodes);
    Ok(index)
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
    fn compares_file_presence_and_sizes_with_stable_filtered_pages() {
        use crate::ipc::{ChangeKind, ChangeSort};

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/grow"), b"x").unwrap();
        fs::write(root.join("shrink"), b"123").unwrap();
        fs::write(root.join("removed"), []).unwrap();
        let cancel = AtomicBool::new(false);
        let before = scan(root, OPTIONS, &cancel, |_| {}).unwrap();

        fs::write(root.join("nested/grow"), b"123456").unwrap();
        fs::write(root.join("shrink"), b"1").unwrap();
        fs::remove_file(root.join("removed")).unwrap();
        fs::write(root.join("added"), []).unwrap();
        let after = scan(root, OPTIONS, &cancel, |_| {}).unwrap();
        let comparison = Comparison::between(&before, &after, &cancel).unwrap();
        let page = comparison
            .page(&after, None, ChangeSort::Logical, 0, 1)
            .unwrap();
        assert_eq!(page.summary.total, 4);
        assert_eq!(page.summary.logical_delta.as_deref(), Some("3"));
        assert!(!page.summary.partial);
        assert_eq!(page.items[0].logical_delta, "5");
        assert_eq!(
            after.native_path(page.items[0].node_id.unwrap()),
            Some(root.join("nested/grow"))
        );
        let second = comparison
            .page(
                &after,
                Some(ChangeKind::Resized),
                ChangeSort::Logical,
                page.next_cursor.unwrap(),
                1,
            )
            .unwrap();
        assert_eq!(second.items[0].logical_delta, "-2");
        assert_eq!(second.next_cursor, None);
        for (kind, name, has_node) in [
            (ChangeKind::Added, "added", true),
            (ChangeKind::Removed, "removed", false),
        ] {
            let filtered = comparison
                .page(&after, Some(kind), ChangeSort::Allocated, 0, 1)
                .unwrap();
            assert_eq!(filtered.items[0].path, root.join(name).to_string_lossy());
            assert_eq!(filtered.items[0].logical_delta, "0");
            assert_eq!(filtered.items[0].node_id.is_some(), has_node);
            assert_eq!(filtered.next_cursor, None);
        }
        cancel.store(true, Ordering::Relaxed);
        assert!(Comparison::between(&before, &after, &cancel).is_none());
    }

    #[test]
    fn an_incomplete_listing_suppresses_unverified_additions_and_removals() {
        use crate::ipc::{ChangeKind, ChangeSort};

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let gone = root.join("gone");
        fs::create_dir(&gone).unwrap();
        fs::write(gone.join("item"), b"x").unwrap();
        fs::write(root.join("observed"), b"x").unwrap();
        let cancel = AtomicBool::new(false);
        let before = scan(root, OPTIONS, &cancel, |_| {}).unwrap();

        fs::write(root.join("observed"), b"xy").unwrap();
        let mut removed = false;
        let after = scan(root, OPTIONS, &cancel, |progress| {
            if progress.entries == 3 && !removed {
                fs::remove_dir_all(&gone).unwrap();
                removed = true;
            }
        })
        .unwrap();

        for (old, new, expected) in [(&before, &after, "1"), (&after, &before, "-1")] {
            let comparison = Comparison::between(old, new, &cancel).unwrap();
            let page = comparison
                .page(new, None, ChangeSort::Logical, 0, 10)
                .unwrap();
            assert!(page.summary.partial);
            assert_eq!(page.summary.logical_delta, None);
            assert_eq!(page.summary.allocated_delta, None);
            assert_eq!(page.summary.total, 1);
            assert_eq!(page.items[0].kind, ChangeKind::Resized);
            assert_eq!(page.items[0].logical_delta, expected);
            assert_eq!(page.items[0].path, root.join("observed").to_string_lossy());
        }
    }

    #[cfg(unix)]
    #[test]
    fn compares_native_names_and_deduplicates_allocated_totals() {
        use crate::ipc::{ChangeKind, ChangeSort};
        use std::{ffi::OsStr, os::unix::ffi::OsStrExt};

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let original = root.join(OsStr::from_bytes(b"file-\xff"));
        let visually_identical = root.join(OsStr::from_bytes(b"file-\xfe"));
        fs::write(&original, [1; 4096]).unwrap();
        fs::write(&visually_identical, [1; 2]).unwrap();
        let cancel = AtomicBool::new(false);
        let before = scan(root, OPTIONS, &cancel, |_| {}).unwrap();
        let alias = root.join("alias");
        fs::hard_link(&original, &alias).unwrap();
        let after = scan(root, OPTIONS, &cancel, |_| {}).unwrap();

        let comparison = Comparison::between(&before, &after, &cancel).unwrap();
        let page = comparison
            .page(&after, None, ChangeSort::Allocated, 0, 10)
            .unwrap();
        assert_eq!(page.summary.total, 1);
        assert_eq!(page.summary.logical_delta.as_deref(), Some("4096"));
        assert_eq!(page.summary.allocated_delta.as_deref(), Some("0"));
        assert_eq!(page.items[0].kind, ChangeKind::Added);
        assert_eq!(
            after.native_path(page.items[0].node_id.unwrap()),
            Some(alias)
        );
    }

    #[test]
    fn progress_tracks_committed_directories_across_parallel_reads_and_cancellation() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for name in ["first", "second"] {
            fs::create_dir(root.join(name)).unwrap();
            fs::write(root.join(name).join("item"), [1]).unwrap();
        }
        let cancel = AtomicBool::new(false);
        let mut paths = Vec::new();
        let index = scan_with_directory(root, OPTIONS, &cancel, |progress, directory| {
            paths.push(directory.display_path());
            if progress.logical_bytes == 2 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
        assert!(index.canceled);
        assert_eq!(paths.len(), 5);
        assert!(paths[..3]
            .iter()
            .all(|path| path == &root.to_string_lossy()));
        for (path, id) in paths[3..].iter().zip([1, 2]) {
            assert_eq!(path, &index.node(id).unwrap().path);
        }
    }

    #[test]
    fn node_record_remains_compact() {
        assert!(
            std::mem::size_of::<NodeRecord>() <= 88,
            "NodeRecord grew to {} bytes",
            std::mem::size_of::<NodeRecord>()
        );
    }

    #[test]
    fn aggregates_nested_files_and_paginates_without_double_counting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/item"), b"12345").unwrap();
        fs::write(root.join("file"), b"123").unwrap();
        fs::write(root.join("empty"), []).unwrap();
        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();

        assert_eq!(scan.len(), 5);
        assert_eq!(scan.progress.entries, 5);
        assert_eq!(scan.progress.logical_bytes, 8);
        assert_eq!(scan.node(0).unwrap().descendant_bytes, Some(8));
        let (first, next) = scan.children(0, 0, 2, ChildSort::scan_order()).unwrap();
        let (last, end) = scan
            .children(0, next.unwrap(), 2, ChildSort::scan_order())
            .unwrap();
        assert_eq!(end, None);
        let nested = first
            .iter()
            .chain(last.iter())
            .filter_map(|&id| scan.node(id))
            .find(|node| node.kind == Kind::Directory)
            .unwrap();
        assert_eq!(nested.descendant_bytes, Some(5));
        assert_eq!(nested.child_count, 1);
        assert!(scan.children(0, 8, 2, ChildSort::default()).is_none());
        assert!(scan.children(0, 0, 201, ChildSort::default()).is_none());
    }

    #[test]
    fn searches_the_scan_with_combined_filters_and_stable_pages() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("nested")).unwrap();
        fs::create_dir(root.join("ReportFolder.csv")).unwrap();
        fs::write(root.join("ReportA.CSV"), b"123").unwrap();
        fs::write(root.join("nested/reportB.csv"), b"1234").unwrap();
        fs::write(root.join("nested/report-small.csv"), b"1").unwrap();
        fs::write(root.join("nested/report.txt"), b"1234").unwrap();
        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        let filter = || SearchFilter {
            name: "REPORT",
            extension: "CSV",
            kind: Some(Kind::File),
            minimum_bytes: Some(3),
        };

        let (first, next) = scan.search(filter(), 0, 1).unwrap();
        let (second, end) = scan.search(filter(), next.unwrap(), 1).unwrap();
        assert_eq!(scan.node(first[0]).unwrap().name, "ReportA.CSV");
        let nested = scan.node(second[0]).unwrap();
        assert_eq!(nested.name, "reportB.csv");
        assert_eq!(end, None);
        assert_eq!(
            scan.directory_trail(nested.parent_id.unwrap()),
            Some(vec![0, nested.parent_id.unwrap()])
        );
        assert_eq!(scan.directory_trail(nested.id), None);
        assert_eq!(scan.search(filter(), 0, 0), None);
    }

    #[test]
    fn sorts_children_deterministically_across_pages_and_fields() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("beta_dir")).unwrap();
        fs::write(root.join("beta_dir/inner"), b"1234").unwrap(); // 4 B
        fs::create_dir(root.join("Alpha_dir")).unwrap();
        fs::write(root.join("Alpha_dir/inner"), b"1").unwrap(); // 1 B
        fs::write(root.join("zeta.bin"), b"12345678").unwrap(); // 8 B
        fs::write(root.join("alpha.txt"), b"12").unwrap(); // 2 B
        fs::write(root.join("empty.txt"), []).unwrap(); // 0 B

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();

        // Default sort: Size descending, directories mixed with files
        let (all_by_size, next) = scan.children(0, 0, 10, ChildSort::default()).unwrap();
        assert_eq!(next, None);
        let names: Vec<String> = all_by_size
            .iter()
            .map(|&id| scan.node(id).unwrap().name)
            .collect();
        assert_eq!(
            names,
            vec![
                "zeta.bin",
                "beta_dir",
                "alpha.txt",
                "Alpha_dir",
                "empty.txt"
            ]
        );

        // Paginated sort must match unpaginated order identically
        let mut paged = Vec::new();
        let mut offset = Some(0);
        while let Some(current) = offset {
            let (page, next_offset) = scan.children(0, current, 2, ChildSort::default()).unwrap();
            paged.extend(page);
            offset = next_offset;
        }
        assert_eq!(paged, all_by_size);

        // Directories first + Name ascending (case-insensitive)
        let dir_name_sort = ChildSort {
            field: SortField::Name,
            direction: SortDirection::Asc,
            directories_first: true,
        };
        let (by_dir_name, _) = scan.children(0, 0, 10, dir_name_sort).unwrap();
        let names: Vec<String> = by_dir_name
            .iter()
            .map(|&id| scan.node(id).unwrap().name)
            .collect();
        assert_eq!(
            names,
            vec![
                "Alpha_dir",
                "beta_dir",
                "alpha.txt",
                "empty.txt",
                "zeta.bin"
            ]
        );

        // Kind ascending: directories before files, tie-broken by name ascending
        let kind_sort = ChildSort {
            field: SortField::Kind,
            direction: SortDirection::Asc,
            directories_first: false,
        };
        let (by_kind, _) = scan.children(0, 0, 10, kind_sort).unwrap();
        assert_eq!(by_kind, by_dir_name);

        for (sort, ids) in [
            (ChildSort::default(), &all_by_size),
            (dir_name_sort, &by_dir_name),
        ] {
            for (rank, &id) in ids.iter().enumerate() {
                let page_offset = scan.child_page_offset(0, id, 2, sort).unwrap();
                assert_eq!(page_offset, rank / 2 * 2);
                assert!(scan
                    .children(0, page_offset, 2, sort)
                    .unwrap()
                    .0
                    .contains(&id));
            }
        }
        let nested = scan.children(by_dir_name[0], 0, 2, kind_sort).unwrap().0[0];
        assert_eq!(scan.child_page_offset(0, nested, 2, kind_sort), None);
        assert_eq!(
            scan.child_page_offset(0, by_dir_name[0], 0, kind_sort),
            None
        );

        // Size ascending
        let size_asc = ChildSort {
            field: SortField::Size,
            direction: SortDirection::Asc,
            directories_first: false,
        };
        let (by_size_asc, _) = scan.children(0, 0, 10, size_asc).unwrap();
        let names: Vec<String> = by_size_asc
            .iter()
            .map(|&id| scan.node(id).unwrap().name)
            .collect();
        assert_eq!(
            names,
            vec![
                "empty.txt",
                "Alpha_dir",
                "alpha.txt",
                "beta_dir",
                "zeta.bin"
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn sorts_missing_sizes_last_regardless_of_direction() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::write(root.join("small"), b"1").unwrap();
        fs::write(root.join("large"), b"12345").unwrap();
        symlink(root.join("missing-target"), root.join("broken_link")).unwrap();

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        let (desc, _) = scan
            .children(
                0,
                0,
                10,
                ChildSort {
                    field: SortField::Size,
                    direction: SortDirection::Desc,
                    directories_first: false,
                },
            )
            .unwrap();
        let desc_names: Vec<_> = desc.iter().map(|&id| scan.node(id).unwrap().name).collect();
        assert_eq!(desc_names, vec!["large", "small", "broken_link"]);

        let (asc, _) = scan
            .children(
                0,
                0,
                10,
                ChildSort {
                    field: SortField::Size,
                    direction: SortDirection::Asc,
                    directories_first: false,
                },
            )
            .unwrap();
        let asc_names: Vec<_> = asc.iter().map(|&id| scan.node(id).unwrap().name).collect();
        assert_eq!(asc_names, vec!["small", "large", "broken_link"]);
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
        if cfg!(any(unix, windows)) {
            assert_eq!(completed.node(0).unwrap().allocated_bytes, Some(0));
        }

        let partial = scan(root, OPTIONS, &cancel, |progress| {
            if progress.entries == 2 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
        assert!(partial.canceled);
        assert!(partial.node(0).unwrap().partial);
        assert!(partial.node(0).unwrap().allocated_partial);
        assert_eq!(partial.progress.logical_bytes, 0);
    }

    #[test]
    fn directory_workers_keep_breadth_first_ranges_and_cancel_with_buffered_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let folders = MAX_DIRECTORY_WORKERS + 1;
        let files_per_folder = ENTRY_BATCH_SIZE * 3 + 1;
        for branch in 0..folders {
            let directory = root.join(format!("branch-{branch}"));
            fs::create_dir(&directory).unwrap();
            for file in 0..files_per_folder {
                fs::write(directory.join(format!("file-{file}")), b"x").unwrap();
            }
        }

        let cancel = AtomicBool::new(false);
        let complete = scan(root, OPTIONS, &cancel, |_| {}).unwrap();
        let (branches, _) = complete
            .children(0, 0, folders, ChildSort::scan_order())
            .unwrap();
        assert_eq!(branches, (1..=folders).collect::<Vec<_>>());
        for (position, id) in branches.into_iter().enumerate() {
            let mut files = Vec::new();
            let mut offset = Some(0);
            while let Some(start) = offset {
                let (page, next) = complete
                    .children(id, start, 100, ChildSort::scan_order())
                    .unwrap();
                files.extend(page);
                offset = next;
            }
            let first = 1 + folders + position * files_per_folder;
            assert_eq!(files, (first..first + files_per_folder).collect::<Vec<_>>());
            assert_eq!(
                complete.node(id).unwrap().descendant_bytes,
                Some(files_per_folder as u64)
            );
        }
        assert_eq!(
            complete.progress.logical_bytes,
            (folders * files_per_folder) as u64
        );

        let partial = scan(root, OPTIONS, &cancel, |progress| {
            if progress.logical_bytes == 1 {
                cancel.store(true, Ordering::Relaxed);
            }
        })
        .unwrap();
        assert!(partial.canceled);
        assert_eq!(partial.progress.logical_bytes, 1);
        assert_eq!(partial.progress.entries, folders + 2);
        assert_eq!(partial.node(1).unwrap().child_count, 1);
        for id in 0..=folders {
            assert!(partial.node(id).unwrap().partial);
        }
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
        let (ancestors, next) = scan.diagnostics(0, 1).unwrap();
        assert_eq!(ancestors, vec![0]);
        assert_eq!(scan.node(0).unwrap().error, None);
        let (errors, end) = scan.diagnostics(next.unwrap(), 1).unwrap();
        let affected = scan.node(errors[0]).unwrap();
        assert_eq!(affected.name, "gone");
        assert_eq!(affected.error, Some(ScanError::Missing));
        assert_eq!(end, None);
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
        let entries = scan.children(0, 0, 10, ChildSort::scan_order()).unwrap().0;
        assert_eq!(entries.len(), 2);
        assert!(entries
            .iter()
            .any(|&id| scan.native_path(id).as_deref() == Some(path.as_path())));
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
        assert_eq!(
            scan.children(0, 0, 1, ChildSort::default()),
            Some((Vec::new(), None))
        );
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

    #[cfg(any(unix, windows))]
    #[test]
    fn counts_hard_links_once_per_directory_and_preserves_logical_sizes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("left/nested")).unwrap();
        fs::create_dir(root.join("right")).unwrap();
        let file = root.join("left/file");
        fs::write(&file, b"123").unwrap();
        fs::hard_link(&file, root.join("left/nested/left-link")).unwrap();
        fs::hard_link(&file, root.join("right/right-link")).unwrap();
        fs::write(root.join("right/independent"), b"other").unwrap();

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        let node = |name| {
            (1..scan.len())
                .filter_map(|id| scan.node(id))
                .find(|node| node.name == name)
                .unwrap()
        };
        assert_eq!(scan.progress.logical_bytes, 14);
        assert_eq!(scan.node(0).unwrap().descendant_bytes, Some(14));
        let original = node("file");
        assert!(original.file_identity.is_some());
        for link in [node("left-link"), node("right-link")] {
            assert_eq!(original.file_identity, link.file_identity);
            assert_eq!(original.allocated_bytes, link.allocated_bytes);
        }
        let unique = original.allocated_bytes.unwrap();
        let independent = node("independent").allocated_bytes.unwrap();
        assert_eq!(node("nested").allocated_bytes, Some(unique));
        assert_eq!(node("left").allocated_bytes, Some(unique));
        assert_eq!(node("right").allocated_bytes, Some(unique + independent));
        let root = scan.node(0).unwrap();
        assert_eq!(root.allocated_bytes, Some(unique + independent));
        assert!(!root.allocated_partial);
    }

    #[cfg(unix)]
    #[test]
    fn sparse_file_allocation_uses_reported_blocks() {
        use std::os::unix::fs::MetadataExt;

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("sparse");
        let logical = 16 * 1024 * 1024;
        fs::File::create(&path).unwrap().set_len(logical).unwrap();
        let allocated = fs::metadata(path).unwrap().blocks() * 512;
        let scan = scan(temp.path(), OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(scan.node(1).unwrap().allocated_bytes, Some(allocated));
        let root = scan.node(0).unwrap();
        assert_eq!(root.descendant_bytes, Some(logical));
        assert_eq!(root.allocated_bytes, Some(allocated));
        assert!(!root.allocated_partial);
    }

    #[test]
    fn directories_query_is_independent_of_mixed_children_and_paginates() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for index in 0..5 {
            fs::write(root.join(format!("large-{index}.bin")), vec![0u8; 64]).unwrap();
        }
        fs::create_dir(root.join("zeta_dir")).unwrap();
        fs::create_dir(root.join("Alpha_dir")).unwrap();
        fs::create_dir(root.join("beta_dir")).unwrap();
        fs::write(root.join("beta_dir/only-file.txt"), b"hi").unwrap();

        let scan = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        assert!(scan.node(0).unwrap().has_subdirectories);

        // Mixed children page 1 sorted by size descending contains only large files
        let (mixed_page, _) = scan.children(0, 0, 3, ChildSort::default()).unwrap();
        assert!(mixed_page
            .iter()
            .all(|&id| scan.node(id).unwrap().kind == Kind::File));

        // Directory-only query finds all 3 subdirectories sorted alphabetically across pages
        let (page1, next) = scan.directories(0, 0, 2, ChildSort::name_asc()).unwrap();
        assert_eq!(next, Some(2));
        let (page2, end) = scan.directories(0, 2, 2, ChildSort::name_asc()).unwrap();
        assert_eq!(end, None);

        let names: Vec<String> = page1
            .iter()
            .chain(page2.iter())
            .map(|&id| scan.node(id).unwrap().name)
            .collect();
        assert_eq!(names, vec!["Alpha_dir", "beta_dir", "zeta_dir"]);

        // Leaf directory containing only a file reports has_subdirectories = false
        let beta = scan.node(page1[1]).unwrap();
        assert_eq!(beta.name, "beta_dir");
        assert!(!beta.has_subdirectories);
        assert_eq!(
            scan.directories(beta.id, 0, 10, ChildSort::name_asc()),
            Some((Vec::new(), None))
        );
        assert!(scan
            .directories(beta.id, 1, 10, ChildSort::name_asc())
            .is_none());
    }
}
