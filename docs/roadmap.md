# FileScape Design Recommendations & Roadmap

This document tracks architectural, UX, and product-direction improvements for FileScape beyond the initial Phase 1 scaffold. All items preserve core invariants: an independently testable `filescape-core` crate, read-only filesystem traversal, native paths retained in Rust, and lossless 64-bit byte serialization across IPC.

---

## 1. Core Engine & Memory Scaling

- [x] **Compact `NodeRecord` storage & on-demand path reconstruction** (`e7f220c`)
  - Replaced duplicated full-path strings, stringified timestamps/permissions/identities, and per-node `Vec<usize>` child lists with an 80-byte fixed-width `NodeRecord` (guarded by `node_record_remains_compact`), a platform-safe `NameArena` (zero per-node heap allocations), device-ID interning, and contiguous BFS child ranges.
  - Reconstructs lossless native `PathBuf` values on demand via `Scan::native_path`, and uses `DirEntry::metadata()` + `DirEntry::file_name()` during traversal to avoid per-file full-path allocations.
- [x] **Typed IPC DTOs & batched progress checks** (`e7f220c`)
  - Eliminated intermediate `serde_json::Value` double-serialization in `src-tauri/src/explorer.rs` by returning typed `Node` DTOs directly, and batched `Instant::now()` checks in the scan progress callback.
- [ ] **Generated Rust ↔ TypeScript IPC types**
  - Introduce generated bindings (e.g., `ts-rs` or `tauri-specta`) so `src/explorer-api.ts` cannot drift from Rust DTOs.
- [x] **Bounded parallel directory traversal**
  - Read up to four directories concurrently with bounded buffers. Assemble the index in breadth-first order to preserve contiguous child ranges and stable pagination. Canceling retains the committed entries and marks incomplete branches partial.

---

## 2. Product Direction & Storage Analysis

- [x] **Rust-side sorting (`filescape-core`, IPC, demo, and UI)** (`e7f220c`)
  - Added `ChildSort`, `SortField` (`size`, `name`, `kind`, `modified`, `scanOrder`), `SortDirection`, and `directories_first` with `O(N)` partial selection (`select_nth_unstable_by`) and strict total ordering across pages.
  - Added persistent sort state, clickable `aria-sort` column headers, and a `Folders first` toggle in the table UI and browser demo.
- [x] **Rust-side filtering & global search**
  - Search indexed descendants by name substring, extension, entry kind, and minimum logical file bytes. Name and extension match without regard to ASCII case.
- [x] **Human-readable sizes + inline proportion bars**
  - Display compact binary units and each row's share of observed folder bytes. The Inspector and tooltips retain exact byte counts.
- [x] **Errors & Skipped diagnostic view**
  - List indexed errors and partial directories, with links to open each location. The view reports the scan's exclusion count for entries skipped by scan rules, which may be absent from the index.
- [x] **Allocated disk totals, hard-link deduplication & Windows parity**
  - The Inspector reports allocated bytes alongside logical bytes. Directory totals deduplicate hard links within each subtree and show a lower bound when allocation is incomplete.
  - Unix uses block counts and device/inode identities. Windows reads allocation and 128-bit file IDs through metadata handles, with separate handling for sparse and compressed files.
- [x] **2D storage visualization (treemap)**
  - Open the Storage map to see the largest entries by logical bytes. Selecting a tile reveals its table row and updates the Inspector. Open a folder tile to drill down with the directory tree and breadcrumbs. Smaller and zero-byte entries remain available in the table.

---

## 3. Desktop UX & Interaction Design

- [x] **Decouple sidebar directory tree from table pagination** (`76a7efa`)
  - Added `Scan::directories`, `get_directories` IPC, and a zero-overhead `has_subdirectories` bitflag on `NodeRecord` / `Node`.
  - Extracted a persistent, expandable `DirectoryTree` component in `Browser` backed by `explorer.directories` with alphabetical ordering, branch caching, per-branch `Load more folders` pagination, auto-expanded active trail, and one-click sibling folder navigation.
- [x] **Locked-viewport desktop shell & visual polish**
  - Desktop panes scroll independently and the table headers stay visible. Splitters support pointer and keyboard resizing. The table has kind icons, and the theme selector supports system, light, and dark.
- [x] **Preserve per-folder view state on Back/Forward**
  - Back and Forward restore the page, table scroll position, sort and Inspector selection for each visit. History lasts for the current scan.
- [x] **Re-scan current root & non-destructive scan options**
  - Re-scan the current root with updated options from Rust's retained native path. Dismiss changes before starting, toggle common exclusions, or cancel a replacement scan while keeping the current workspace.
- [x] **Keyboard-first navigation & row ergonomics**
  - Select anywhere on a row and double-click directories to enter them. Use `↑`/`↓` to select, `Enter` to open a folder, `Backspace` to go up, `Alt+←`/`Alt+→` for history, or `/` to search the scan. Breadcrumb separators and Up one level expose the folder hierarchy.
- [ ] **Live scan progress detail**
  - Surface the current directory path being traversed and scan throughput (entries/sec) during long scans.

---

## Phase 1 delivery

1. **Search, filtering & Errors view** in `filescape-core` + IPC + UI. Completed.
2. **Desktop shell upgrade** with independent-scroll panes, compact sizes, keyboard navigation, and non-destructive re-scan. Completed.
3. **2D storage visualization** with an interactive treemap synced with folder navigation, the table, and Inspector. Completed.
4. **Storage accuracy & scale.** Allocated totals, Windows metadata, and bounded parallel traversal. Completed.

---

## Phase 1 verification

The [checks for merge `5fe3a03`](https://github.com/jimjamscott22/FileScape-v0.1/actions/runs/51752635955) passed on Ubuntu and Windows and produced both installers. The Linux baseline also passed 15 core tests and 12 Chromium tests locally. See [packaged smoke tests and the remaining Ubuntu renderer check](architecture.md#native-verification).

## Proposed Phase 2 sequence

1. **Folder history** (implemented here). New folders inherit the current sort. Restore each visit independently, even if the Inspector selection is on another page. Opening a new folder after Back discards forward history. Verify with a multi-page fixture and search previews.
2. **Live scan progress**. Add an optional display path and an entries-per-second rate to the existing progress UI. For parallel scans, label the path as the most recently reported directory. Keep native paths in Rust and retain the existing update throttle. Test zero elapsed time, cancellation and replacement scans in the core and browser demo.
3. **Generated IPC types**. Once the progress fields settle, generate TypeScript definitions from Rust and check for drift in CI. Keep generation independent of desktop libraries. Verify nullability, enum casing and exact byte strings above JavaScript's safe integer limit against both adapters.

Run the repository checks for each milestone. Repeat the packaged smoke tests before release, including a standalone Ubuntu session with default graphics settings.
