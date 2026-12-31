# Installation

FileScape has installers for **Windows x64** and **Ubuntu 24.04 x64**. There is no macOS installer, and macOS has not been tested.

## Install a CI build

1. Sign in to GitHub and open the [Phase 1 checks workflow](https://github.com/jimjamscott22/FileScape-v0.1/actions/workflows/phase-1.yml).
2. Open a successful run, preferably the latest one on `main`.
3. Download the artifact for your platform and extract the ZIP. GitHub removes old artifacts after a while, so use a recent run.

| Platform | Artifact | Install |
| --- | --- | --- |
| Windows x64 | `filescape-windows-x64` | Run the `*-setup.exe`, then launch FileScape from the Start menu. |
| Ubuntu 24.04 x64 | `filescape-ubuntu-24.04-x64` | In an Ubuntu terminal (bash), run `sudo apt install ./<installer>.deb` with the real filename, then launch FileScape from the application menu. |

The Windows installer installs for the current user only. CI builds are **unsigned**.

## Build an installer yourself

You need Node.js 24, pnpm 11, stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system.

On Ubuntu, first install the packages that CI installs. Skip this step on Windows.

**Ubuntu only (bash)**

```sh
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev
```

Then build from the repository root ([clone it](Development#run-it) first).

**PowerShell (Windows) or bash (Ubuntu)**

```sh
pnpm install --frozen-lockfile
pnpm tauri build --ci '--' --locked
```

Keep the quotes around `'--'`. Without them, PowerShell can remove the `--` before pnpm sees it, and the build rejects `--locked`. Bash treats `'--'` the same as `--`.

The installer is written to `target/release/bundle/nsis/` on Windows or `target/release/bundle/deb/` on Ubuntu.

## Next step

Follow the [User guide](User-Guide) to run your first scan.
