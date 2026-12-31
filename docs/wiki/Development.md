# Development

## Requirements

- Node.js 24
- pnpm 11
- Stable Rust
- For the desktop app, the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Ubuntu or Windows

## Run it

Commands on this page run unchanged in PowerShell and bash unless a label says otherwise. Run them from the repository root.

**PowerShell or bash**

```sh
git clone https://github.com/jimjamscott22/FileScape-v0.1.git
cd FileScape-v0.1
pnpm install --frozen-lockfile
pnpm tauri dev
```

To work on the interface alone, run `pnpm dev` and open <http://localhost:1420>. This browser demo uses built-in sample data and needs no native prerequisites.

If PowerShell says that running scripts is disabled when you run `pnpm`, type `pnpm.cmd` in its place.

## Repository layout

| Path | Contents |
| --- | --- |
| `crates/filescape-core/` | Scanner, index, sorting, search and shared IPC types. Builds without Tauri. |
| `src-tauri/` | Desktop host: folder picker, scan sessions and Tauri commands. |
| `src/` | React interface and the native and demo adapters. |
| `tests/` | Playwright browser tests against the demo. |
| `docs/` | Architecture notes and roadmap. |

## Checks

**PowerShell or bash**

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

`cargo check -p filescape` needs the native prerequisites. To run browser tests with a Chromium you already have, set `FILESCAPE_CHROMIUM_PATH` to its executable before `pnpm test`. The setting lasts until you close the terminal. Replace the example path with yours.

**PowerShell (Windows)**

```powershell
$env:FILESCAPE_CHROMIUM_PATH = 'C:\path\to\chrome.exe'
pnpm test
```

**bash (Ubuntu)**

```sh
export FILESCAPE_CHROMIUM_PATH=/path/to/chromium
pnpm test
```

CI runs on every pull request and on pushes to `main`, on Ubuntu 24.04 and Windows. Browser tests run on Ubuntu only, and they exercise the demo adapter, not the native scanner.

## Changing IPC types

The Rust definitions are the source of truth.

1. Edit `crates/filescape-core/src/ipc.rs` or `scanner.rs`.
2. For a new exported type, register it in `crates/filescape-core/examples/generate_bindings.rs`.
3. Run `pnpm generate:ipc`.
4. Commit `src/ipc.generated.ts` with the Rust change. CI fails if it is stale.

If you change how the core behaves, check the demo adapter in `src/explorer-api.ts` too, because it reimplements sorting, search and totals in TypeScript.

## Ground rules

- Keep the Rust core buildable and testable without Tauri system libraries.
- Keep native paths in Rust. Send IDs, display strings and byte counts as strings across IPC.
- Keep the app read-only, and scan only folders the user chose.
- Use temporary fixtures in tests.
- Remote access, cleanup, AI and 3D are out of scope for Phase 1.
- Group work into reviewable milestones, each with its own pull request.

The full guidance is in [AGENTS.md](https://github.com/jimjamscott22/FileScape-v0.1/blob/main/AGENTS.md).

## Testing a packaged build

On each target OS, install and launch the app. Scan a temporary fixture with known file sizes and check the entries and byte totals in the Inspector. Restart, scan a larger fixture, and cancel once the entry count starts rising. The indexed entries should still be browsable, with unfinished folders marked partial.
