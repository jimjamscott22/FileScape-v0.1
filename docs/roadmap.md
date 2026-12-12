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
- [ ] **Bounded parallel directory traversal**
  - Move from single-threaded BFS to a bounded parallel walker to improve SSD and Windows scan throughput (4–10×) while preserving deterministic query ordering and responsive cancellation.

---

## 2. Product Direction & Storage Analysis

- [x] **Rust-side sorting (`filescape-core`, IPC, demo, and UI)** (`e7f220c`)
  - Added `ChildSort`, `SortField` (`size`, `name`, `kind`, `modified`, `scanOrder`), `SortDirection`, and `directories_first` with `O(N)` partial selection (`select_nth_unstable_by`) and strict total ordering across pages.
  - Added persistent sort state, clickable `aria-sort` column headers, and a `Folders first` toggle in the table UI and browser demo.
- [ ] **Rust-side filtering & global search**
  - Add fast in-memory search and filter queries across the indexed `Scan` (by name substring, extension, entry kind, or minimum byte size) so users can locate large or specific files anywhere under the scanned root.
- [ ] **Human-readable sizes + inline proportion bars**
  - Display compact units (`13.8 MB`, `1.72 GiB`) and subtle relative-size bars (% of parent folder) in the directory table while keeping exact `BigInt` byte counts in the Inspector and tooltips.
- [ ] **Errors & Skipped diagnostic view**
  - Add a Rust query and UI drawer listing all indexed nodes with `error.is_some()` (and partial branches) so users can jump straight to permission denials or disappeared entries instead of hunting folder by folder.
- [ ] **Allocated disk totals, hard-link deduplication & Windows parity**
  - Compute directory-level `allocated_bytes` totals deduplicated by `(dev, ino)` alongside logical totals so sparse files and hard-linked backups are measured accurately.
  - Implement Windows `allocated_bytes` and `file_identity` extraction to match Unix metadata depth.
- [ ] **2D storage visualization (treemap or sunburst/icicle)**
  - Add an interactive 2D spatial visualization synchronized with the table, directory tree, and Inspector—realizing the "FileScape" storage exploration concept ahead of any future 3D work.

---

## 3. Desktop UX & Interaction Design

- [x] **Decouple sidebar directory tree from table pagination** (`76a7efa`)
  - Added `Scan::directories`, `get_directories` IPC, and a zero-overhead `has_subdirectories` bitflag on `NodeRecord` / `Node`.
  - Extracted a persistent, expandable `DirectoryTree` component in `Browser` backed by `explorer.directories` with alphabetical ordering, branch caching, per-branch `Load more folders` pagination, auto-expanded active trail, and one-click sibling folder navigation.
- [ ] **Locked-viewport (`100vh`) desktop shell & visual polish**
  - Lock desktop viewports to `100vh` with independent scroll containers for the sidebar, table (with sticky column headers), and Inspector, plus resizable pane splitters, subtle kind icons (folder/file/symlink/special), and system/light theme support.
- [ ] **Preserve per-folder view state on Back/Forward**
  - Store pagination offset, scroll position, and selected entry per history entry so navigating Back/Forward restores where the user left off.
- [ ] **Re-scan current root & non-destructive scan options**
  - Retain the active scan's root `PathBuf` in Rust to allow one-click re-scanning with updated options without re-opening the OS folder picker.
  - Add a Dismiss/Cancel button to the scan options panel, quick exclusion presets (`.git`, `node_modules`, `target`), and keep the existing workspace visible until a replacement scan succeeds.
- [ ] **Keyboard-first navigation & row ergonomics**
  - Support full-row click selection, double-click to enter directories, keyboard navigation (`↑`/`↓` selection, `Enter` to open, `Backspace`/`Alt+Left` for up/back, `/` to filter), cleaner breadcrumb separators, and an "Up one level" control.
- [ ] **Live scan progress detail**
  - Surface the current directory path being traversed and scan throughput (entries/sec) during long scans.

---

## Suggested Next-Session Sequence

1. **Search, filtering & Errors view** in `filescape-core` + IPC + UI (finishes the core query surface).
2. **Desktop shell upgrade:** locked `100vh` independent-scroll panes, human-readable sizes + inline percentage bars, kind icons, keyboard navigation, and non-destructive re-scan.
3. **2D storage visualization:** interactive treemap or sunburst pane synced with the table and Inspector.
4. **Storage accuracy & scale:** deduplicated allocated totals, Windows metadata parity, and bounded parallel traversal.

---

## Verification Notes

- Verified on Linux (without Tauri GTK/WebKit system libraries): `cargo fmt --all -- --check`, `cargo clippy --locked -p filescape-core --all-targets -- -D warnings`, `cargo test --locked -p filescape-core` (12/12 passing), `pnpm build`, and `pnpm test` Playwright browser suite (5/5 passing).
- Native desktop verification (`cargo check --locked -p filescape` and runtime smoke tests on Ubuntu and Windows) still needs to be run via CI or on a host with Tauri prerequisites after commits `e7f220c` and `76a7efa`.
