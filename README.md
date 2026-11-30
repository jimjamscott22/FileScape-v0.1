# FileScape-v0.1
A cross-platform, interactive 3D filesystem explorer and storage analysis tool built with Rust, Tauri, React, and Three.js. Discover, visualize, and better understand your digital environment.

## Development

The initial scaffold contains a React/Vite entry point, a Tauri v2 desktop shell, and a standalone Rust core crate. The welcome screen shows the current scaffold status.

Use Node.js 24 and pnpm 11. Install stable Rust and the native dependencies for your platform to run Tauri. See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for Ubuntu and Windows setup.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:1420 to view the starter screen in a browser. Use `pnpm tauri dev` to launch the desktop window on a machine with the native prerequisites.

```sh
pnpm build
cargo test --locked -p filescape-core
```

The [architecture notes](docs/architecture.md) describe the Phase 1 build order and filesystem boundaries.
