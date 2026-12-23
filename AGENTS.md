# FileScape contributor guidance

- Keep the Rust core independently buildable and testable without Tauri system libraries.
- Keep native paths in Rust. Send opaque IDs, display strings and lossless serialized byte counts across IPC.
- Scope scans to explicitly selected roots. Use temporary fixtures for tests.
- Preserve read-only filesystem behavior. Leave remote access, cleanup, AI and 3D outside Phase 1.
- Run `pnpm build` and `cargo test --locked -p filescape-core` for relevant changes. Record native verification separately.
- Group related changes into reviewable milestones. After each milestone, run the relevant checks, commit the work, push its branch, and open a pull request. Summarize the changes, checks run, and any verification still pending in the PR.
- Keep follow-up fixes in the milestone's open PR. Start the next milestone on a separate branch. If it depends on an unmerged PR, target that PR's branch and note the dependency.
