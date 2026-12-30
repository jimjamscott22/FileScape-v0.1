# Architecture

FileScape is a Cargo workspace plus a React frontend.

```mermaid
flowchart LR
  UI["React UI (src/)"] --> Adapter["explorer-api.ts"]
  Adapter -->|Tauri IPC| Host["Desktop host (src-tauri/)"]
  Adapter -->|in a browser| Demo["Demo fixtures"]
  Host --> Core["filescape-core"]
  Core --> FS[("Filesystem (read-only)")]
```

## Layers

- **`filescape-core`** walks the chosen folder and owns the index. It provides paging, sorting, search, diagnostics and storage totals.
- **Desktop host** runs the folder picker, keeps native paths, runs one scan at a time on a background thread and exposes Tauri commands.
- **React UI** calls the host through a typed adapter. In a normal browser the same adapter serves sample data.

## IPC commands

| Command | Purpose |
| --- | --- |
| `choose_scan_root` | Open the folder picker and return a root token and display path. |
| `prepare_rescan` | Issue a new token for the current scan's folder. |
| `start_scan` | Start scanning with the chosen options. |
| `get_scan_status` | Report phase, progress and the last directory. |
| `cancel_scan` | Ask the running scan to stop. |
| `get_children` | Return one sorted page of a folder's entries. |
| `get_directories` | Return one page of subfolders for the tree. |
| `get_node_details` | Return one entry. |
| `query_index` | Search the scan or list diagnostics. |
| `get_directory_trail` | Return the folders from the root to a directory. |

Shared types are generated from Rust with `ts-rs`. See [Changing IPC types](Development#changing-ipc-types).

## Scan lifecycle

1. The picker gives the host a native path. The UI receives only a token and a display string.
2. A coordinator thread walks the tree breadth-first, reading up to four directories at once. It commits one directory at a time, so each folder's children are contiguous in the index.
3. The UI polls for progress. The host samples counters at most once every 75 ms.
4. When the walk ends, folder totals are summed from the leaves up and hard links are deduplicated.
5. The UI asks for pages of up to 200 entries by scan-local node ID.

## Index design

- Each entry is a compact fixed-width record.
- Raw names live in a shared arena, and full paths are rebuilt from parent links only when needed.
- Sorting happens in Rust and selects only the requested page instead of sorting the whole folder.
- Byte counts cross IPC as decimal strings and are handled with `BigInt`, so large values stay exact.
- Node IDs are valid only for the scan that produced them.

## Safety and limits

- The scanner reads metadata and does not open file contents. On Windows it opens handles with read-attributes access only.
- It does not follow symbolic links or reparse points.
- The content security policy limits the app to its own bundled assets and local Tauri IPC.
- It rechecks a directory before opening it, but traversal by pathname cannot make concurrent renames or link swaps atomic.

The detailed notes and native verification records are in [docs/architecture.md](https://github.com/jimjamscott22/FileScape-v0.1/blob/main/docs/architecture.md).
