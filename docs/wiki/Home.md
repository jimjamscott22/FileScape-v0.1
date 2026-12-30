# FileScape

FileScape is a read-only filesystem explorer for Windows and Ubuntu. You choose a folder, FileScape scans it, and you can see what is in it and what is taking up space. It is built with a Rust scanning core, a Tauri desktop host and a React interface.

![The FileScape workspace showing the directory tree, file table and Inspector](images/workspace.png)

*Screenshots in this wiki come from the built-in browser demo, which uses sample data.*

## What you can do

- Scan a folder, watch its progress, and cancel while keeping what was already found.
- Browse with a directory tree, breadcrumbs, Back and Forward, and a sortable table.
- Compare sizes in a treemap called the [Storage map](User-Guide#storage-map).
- Search the whole scan by name, extension, kind and minimum size.
- Inspect logical and allocated bytes, timestamps, permissions and file identity.
- List the errors and partial folders from a scan.

FileScape never changes, moves or deletes your files, and a scan does not open their contents.

## Start here

| If you want to | Read |
| --- | --- |
| Install the app | [Installation](Installation) |
| Learn the interface | [User guide](User-Guide) |
| Understand the numbers, including `≥` | [Sizes and scan results](Sizes-and-Scan-Results) |
| Fix a problem | [Troubleshooting and FAQ](Troubleshooting-and-FAQ) |
| Work on the code | [Development](Development) and [Architecture](Architecture) |

## Project status

The current version is 0.1.0. Phase 1 (scanning, navigation, search, diagnostics, Inspector, Storage map and accurate storage totals) is complete. The first Phase 2 items (per-folder history, live scan progress and generated IPC types) are in place.

One verification item is still open: rendering on a standalone Ubuntu desktop session has not been confirmed. Remote access, file cleanup, AI features and 3D views are outside Phase 1.

See the [roadmap](https://github.com/jimjamscott22/FileScape-v0.1/blob/main/docs/roadmap.md) for details.

## License

FileScape is released under the [MIT License](https://github.com/jimjamscott22/FileScape-v0.1/blob/main/LICENSE).
