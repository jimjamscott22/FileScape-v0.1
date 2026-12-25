//! Read-only filesystem traversal and scan-local indexing.

pub mod ipc;
mod scanner;
mod storage;

pub use scanner::*;
