//! Request and response types shared by the desktop host and the bindings generator.
use crate::{Kind, Node, Progress, ScanError};
use serde::{Deserialize, Serialize};

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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
    InvalidMinimumBytes,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Root {
    pub token: String,
    pub path: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    pub include_hidden: bool,
    pub stay_on_filesystem: bool,
    pub excluded_names: Vec<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanPhase {
    Scanning,
    Completed,
    Canceled,
    Failed,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: ScanPhase,
    pub progress: Progress,
    pub last_directory: Option<String>,
    #[cfg_attr(feature = "bindings", ts(type = "number"))]
    pub elapsed_ms: u64,
    pub root_id: Option<usize>,
    pub error: Option<ScanError>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Node>,
    pub offset: usize,
    pub next_offset: Option<usize>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum IndexedQuery {
    Search {
        name: String,
        extension: String,
        kind: Option<Kind>,
        minimum_bytes: Option<String>,
    },
    Diagnostics,
    FileType {
        file_type: FileType,
    },
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileType {
    Extension { suffix: String },
    NoExtension,
    UndecodableExtension,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTypeRow {
    pub file_type: FileType,
    pub files: usize,
    pub logical_bytes: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTypePage {
    pub items: Vec<FileTypeRow>,
    pub next_cursor: Option<usize>,
    pub partial: bool,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryPage {
    pub items: Vec<Node>,
    pub next_cursor: Option<usize>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Added,
    Removed,
    Resized,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeSort {
    Logical,
    Allocated,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummary {
    pub logical_delta: Option<String>,
    pub allocated_delta: Option<String>,
    pub partial: bool,
    pub total: usize,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRow {
    pub path: String,
    pub kind: ChangeKind,
    pub node_id: Option<usize>,
    pub logical_delta: String,
    pub allocated_delta: Option<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePage {
    pub summary: ChangeSummary,
    pub items: Vec<ChangeRow>,
    pub next_cursor: Option<usize>,
}
