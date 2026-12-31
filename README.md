# FileScape-v0.1

FileScape is a cross-platform, read-only filesystem explorer. Phase 1 provides folder scanning, directory navigation, and a metadata inspector.

## Install a 0.1 build

Download the artifact for your platform from a successful [Phase 1 checks run](https://github.com/jimjamscott22/FileScape-v0.1/actions/workflows/phase-1.yml) and extract the ZIP.

- **Windows x64** — Run the `*-setup.exe` from `filescape-windows-x64`, then launch FileScape from the Start menu. The installer is per-user. CI builds are unsigned.
- **Ubuntu 24.04 x64** — Extract `filescape-ubuntu-24.04-x64`, then run `sudo apt install ./<installer>.deb` with the extracted filename. Launch FileScape from the application menu.

To build the installer locally, install the development prerequisites below and run `pnpm tauri build --ci -- --locked`. Find the installer under `target/release/bundle/nsis/` on Windows or `target/release/bundle/deb/` on Ubuntu.

## Development

Use Node.js 24, pnpm 11, and stable Rust. For the desktop app, install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Ubuntu or Windows.

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

Choose a folder, review the scan options, and start the scan. During a scan or re-scan, the footer shows observed entries and bytes, average entries per second, and the last reported folder. Hover over a shortened folder path to see it in full. Canceling preserves the entries already indexed. Use the directory list or table to enter a folder, and select an entry to inspect its details.

Open **Storage map** to compare logical sizes across the folder. Expand **Other entries** to browse items without individual tiles, including zero-byte files. Selecting an entry reveals it in the sorted table and Inspector. Double-click a folder to enter it.

Re-scan a folder with the same settings in the current session, then open **Changes** to see added, removed, and resized files. Filter by change type, sort by logical or allocated byte change, and use **Go to location** to inspect a file in the new scan. A partial scan shows verified file changes and leaves scope totals unavailable. Allocated totals count hard-linked files once.

Open **File types** after a scan to see which extensions account for the most logical bytes. Select a group to inspect the matching files or jump to their folders. Each indexed file entry contributes to the total, including hard links and zero-byte files. Partial scans show totals for the files indexed so far.

Run `pnpm dev` and open http://localhost:1420 for the labeled browser demo. The demo uses built-in fixtures and requires no native prerequisites.

## Shared IPC types

Edit the Rust definitions in `crates/filescape-core/src/ipc.rs` or `scanner.rs`. For a new exported type, also register its declaration in `examples/generate_bindings.rs` under that crate. Run `pnpm generate:ipc` and commit `src/ipc.generated.ts` with the Rust change. The generator uses the optional `bindings` feature and needs no Tauri system libraries. Browser builds use the checked-in file.

## Checks

```sh
pnpm check:ipc
pnpm build
pnpm exec playwright install chromium
pnpm test
cargo fmt --all -- --check
cargo clippy --locked -p filescape-core --all-targets -- -D warnings
cargo test --locked -p filescape-core
cargo check --locked -p filescape
```

Use `FILESCAPE_CHROMIUM_PATH` to point the browser tests at a compatible local Chromium executable. The desktop Cargo check needs the native prerequisites.

On each target OS, install and launch the packaged app. Choose a temporary fixture with known file sizes in the native folder picker, scan it, and check its entries and logical and allocated totals in the Inspector. Restart the app, select a larger temporary fixture, and cancel after the entry count starts increasing. Verify that indexed entries can still be browsed and that unfinished folders are marked **Partial**.

See [architecture and filesystem semantics](docs/architecture.md) for platform behavior and scope.
