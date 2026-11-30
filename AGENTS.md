# FileScape contributor guidance

- Keep the Rust core independently buildable and testable without Tauri system libraries.
- Keep native paths in Rust. Send opaque IDs, display strings and lossless serialized byte counts across IPC.
- Scope scans to explicitly selected roots. Use temporary fixtures for tests.
- Preserve read-only filesystem behavior. Leave remote access, cleanup, AI and 3D outside Phase 1.
- Run `pnpm build` and `cargo test --locked -p filescape-core` for relevant changes. Record native verification separately.
