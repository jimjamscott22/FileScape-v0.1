# FileScape-v0.1

FileScape is a cross-platform, read-only filesystem explorer. Phase 1 provides folder scanning, directory navigation, and a metadata inspector.

## Development

Use Node.js 24, pnpm 11, and stable Rust. For the desktop app, install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Ubuntu or Windows.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

Choose a folder, review the scan options, and start the scan. Progress shows observed entries and bytes. Canceling preserves the entries already indexed. Use the directory list or table to enter a folder, and select an entry to inspect its details.

Run `pnpm dev` and open http://localhost:1420 for the labeled browser demo. The demo uses built-in fixtures and requires no native prerequisites.

## Checks

```sh
pnpm build
pnpm exec playwright install chromium
pnpm test
cargo fmt --all -- --check
cargo clippy --locked -p filescape-core --all-targets -- -D warnings
cargo test --locked -p filescape-core
cargo check --locked -p filescape
```

Use `FILESCAPE_CHROMIUM_PATH` to point the browser tests at a compatible local Chromium executable. The desktop Cargo check needs the native prerequisites. On each target OS, smoke-test choosing a temporary fixture folder, scanning it, canceling a longer scan, browsing its children, and confirming its byte totals in the inspector.

See [architecture and filesystem semantics](docs/architecture.md) for platform behavior and scope.
