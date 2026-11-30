# FileScape architecture

The Cargo workspace contains `filescape-core` and the Tauri desktop host. The core is the default Cargo workspace member so its checks run without building the desktop host. Vite serves the same React entry point for browser development and the native window. The shell uses local assets, a restrictive production CSP, and currently registers zero application commands.

## Phase 1 implementation order

1. Develop the read-only scanner in the core crate. Walk explicitly selected roots in a bounded background task, keep native paths in Rust, support cancellation and record partial results and recoverable errors.
2. Add the native folder picker and typed IPC for scan status, paginated children and node details. Keep byte totals and IDs lossless at the JavaScript boundary.
3. Build directory browsing and the inspector against the typed contracts. Provide a browser mock with labeled demo data for the same flows.
4. Verify fixture accounting, cancellation and error handling. Smoke-test the native workflow on Ubuntu and Windows with the required WebView dependencies.

The scaffold keeps the repository's MIT license and uses `com.filescape.desktop` as a provisional application identifier. Installer packaging and graphics dependencies are deferred.
