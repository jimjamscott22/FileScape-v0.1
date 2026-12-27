# FileScape architecture

The Cargo workspace contains an independently testable Rust core and the Tauri desktop host. React uses a typed adapter for both native IPC and the labeled browser demo. All assets and demo files are bundled locally. The content security policy permits the local Tauri IPC endpoint.

## Shared IPC types

The desktop host uses the core's Serde types for scan options, status, sorting, query filters, pages, nodes and errors. The optional `bindings` feature derives TypeScript declarations with `ts-rs`. Both adapters consume the same generated types. The Tauri command names and argument lists remain in `src/explorer-api.ts`.

Custom byte serializers require explicit TypeScript string mappings. Rust tests cover their JSON representation, nullable fields, enum casing and tagged queries. CI runs `pnpm check:ipc` to compare the generated declarations with the committed file before type-checking the app and browser fixtures.

## Scan lifecycle

1. The OS folder picker gives the desktop host a native path. The host keeps that path in Rust and gives the UI a one-use root token and a display string. Re-scan issues a new token using the displayed scan's native root.
2. The host starts one blocking scan coordinator for the selected folder. It reads up to four directories concurrently, with bounded buffers between directory readers and the coordinator. The index doubles as the breadth-first queue. The coordinator checks for cancellation between entries and commits one directory at a time to keep its children contiguous.
3. The UI polls progress by scan ID. The host publishes the root immediately, then samples counters at most once every 75 milliseconds. It formats the reporting directory only for published samples. The nullable `lastDirectory` display string identifies the directory whose entries the coordinator was committing when sampled. Parallel readers can be ahead. The UI divides reported entries by elapsed seconds after the first 100 ms. Only active scans show that average and path. The host retains the terminal status. A successful replacement swaps the displayed index. A canceled or failed replacement leaves the existing index available. Canceling before any index is available publishes the partial first scan.
4. The in-memory index stores compact fixed-width node records, an arena of raw entry names, and contiguous BFS child ranges per directory. It serves one page at a time through scan-local node IDs with deterministic Rust-side sorting (`size`, `name`, `kind`, `modified`, or `scanOrder`, plus optional directories-first ordering) using `O(N)` partial selection per page (`limit` from 1 to 200). A dedicated directory-only query (`get_directories`) backs the expandable sidebar tree independently of table pagination and sorting. Missing entries and invalid pages return typed errors.
5. The storage map queries up to 16 of the current folder's largest children by logical bytes. Selecting a tile can request the table page containing its node ID under the current sort. Rust determines its page using the same comparator as the table.

## Filesystem semantics

- Scans use link metadata, never open file contents, and exclude symlinks and Windows reparse points from descent. Unix scans can stay on the root device using device IDs. Unix bind mounts on the same device are outside that detection. On Windows the reparse check is the current mount and junction safeguard. A scan of Linux `/` excludes `/proc`, `/sys`, and `/dev`.
- Hidden entries are included by default. Exact-name exclusions match case-sensitively across the scan. Excluded directories prune their descendants. Exclusion counts track skipped entries or subtree roots that traversal encounters.
- Logical totals sum regular-file sizes per path. Allocated totals sum regular-file storage, counting a hard-linked file once within each directory subtree. A file shared by sibling folders contributes to both sibling totals and only once to their parent's total. If measurements for one file ID differ during a scan, the subtree uses the largest observed allocation. Missing allocations and incomplete branches produce a lower bound.
- Unix allocation comes from reported 512-byte blocks and uses device and inode for identity. On Windows, FileScape reads allocation size, link count, and volume and file IDs through read-attributes handles. Compressed and sparse files use the reported compressed size. The Inspector shows Unix permission bits or the Windows read-only attribute.
- Rust retains the selected native root and reconstructs lossless descendant `PathBuf` values on demand from parent links and the raw name arena. Display strings can lose information for non-UTF-8 names. Copying in the inspector copies the displayed path. Byte values cross IPC as decimal strings and are formatted with `BigInt`. Node IDs are in-memory vector indexes and are valid only for their scan.
- Directory totals are separate from file sizes. Failed reads and canceled branches are marked partial and propagate to ancestors. Overflows saturate at the supported maximum and mark totals partial. Excluded hidden or named entries are outside the selected scope.
- Scans observe a live filesystem. Entries may change between metadata lookup and directory enumeration. The scanner rechecks directories before opening them, but pathname-based traversal cannot make concurrent renames or link substitutions atomic. The index is kept in memory and grows with the number of entries.

## Phase boundary

Phase 1 includes folder selection, scan options and progress, a paginated and sortable directory table, an independently queried expandable directory tree, breadcrumb and history navigation, an inspector, and the browser demo. Automatic recents, persistent panel preferences, and opening or revealing entries are outside this pass.

CI checks Linux and Windows compilation and runs the browser flow on Linux. Browser tests exercise the demo adapter.

## Native verification

- **Ubuntu 26.04.1, WebKitGTK 2.52.6.** On December 10, 2026, the native build of `93f10ff` passed a scripted smoke test on an isolated X11 display. The test used the GTK folder picker, scanned a temporary fixture, navigated into a subfolder and back, and checked the inspector's 8-byte directory total and 3-byte file size. It canceled a second scan of a 150,000-file fixture and confirmed that the partial index was available.
- **0.1 installers.** [PR #6](https://github.com/jimjamscott22/FileScape-v0.1/pull/6) records packaged smoke tests at `0276764`, identical in content to merge `5fe3a03`. Windows 11 x64 (locally built NSIS) and Ubuntu 24.04.5 under WSLg (CI Debian package) both passed installation, native folder selection, 12,288-byte logical and allocated totals, navigation, restart, cancellation and browsing partial results. WSLg required X11 and `WEBKIT_DISABLE_DMABUF_RENDERER=1` after a blank window. Standalone Ubuntu with its default renderer remains unverified.
- **Ubuntu 24.04.5 container, WebKitGTK 2.52.6.** On December 27, 2026, the Debian package rebuilt from `5e2302c` installed and rendered on Xvfb with default WebKit settings. A fixture opened through the GTK folder picker reported 16,384 logical bytes and 12,288 allocated bytes after hard-link deduplication. Folder navigation and Back worked, and selecting a zero-byte file under **Other entries** updated the Inspector. After relaunch, canceling a scan of a 147,456-file fixture left 17,457 indexed entries. Both completed and unfinished branches remained browsable, and the unfinished branch showed partial totals.
