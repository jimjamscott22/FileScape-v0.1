use super::{Kind, NodeRecord, Scan, FLAG_INCOMPLETE_LISTING};
use crate::ipc::{ChangeKind, ChangePage, ChangeRow, ChangeSort, ChangeSummary};
use std::{
    cmp::Reverse,
    collections::HashMap,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

/// Storage changes between two indexes of the same root and scan scope.
#[derive(Debug)]
pub struct Comparison {
    summary: ChangeSummary,
    rows: Vec<Change>,
    allocated_order: Vec<usize>,
}

#[derive(Debug)]
struct Change {
    location: Location,
    kind: ChangeKind,
    logical: i128,
    allocated: Option<i128>,
}

#[derive(Debug)]
enum Location {
    Current(usize),
    Removed(PathBuf),
}

impl Comparison {
    /// The caller checks that scan settings match. Neither index is retained.
    pub fn between(before: &Scan, after: &Scan, cancel: &AtomicBool) -> Option<Self> {
        if before.canceled || after.canceled || before.root_path != after.root_path {
            return None;
        }
        let old_root = &before.nodes[0];
        let new_root = &after.nodes[0];
        let partial = old_root.is_partial() || new_root.is_partial();
        let mut pending = vec![(Some(0), Some(0))];
        let mut rows = Vec::new();

        while let Some((old, new)) = pending.pop() {
            if cancel.load(Ordering::Relaxed) {
                return None;
            }
            let a = old.map(|id| &before.nodes[id]);
            let b = new.map(|id| &after.nodes[id]);
            let old_file = a.filter(|node| node.kind == Kind::File);
            let new_file = b.filter(|node| node.kind == Kind::File);
            if old_file.is_some() || new_file.is_some() {
                let logical = delta(
                    file_bytes(old_file, NodeRecord::logical_bytes),
                    file_bytes(new_file, NodeRecord::logical_bytes),
                )
                .expect("regular files have logical sizes");
                let allocated = delta(
                    file_bytes(old_file, NodeRecord::allocated_bytes),
                    file_bytes(new_file, NodeRecord::allocated_bytes),
                );
                let kind = match (old_file, new_file) {
                    (None, Some(_)) => Some(ChangeKind::Added),
                    (Some(_), None) => Some(ChangeKind::Removed),
                    _ if logical != 0 || allocated.is_some_and(|bytes| bytes != 0) => {
                        Some(ChangeKind::Resized)
                    }
                    _ => None,
                };
                if let Some(kind) = kind {
                    let location = if let Some(id) = new.filter(|_| new_file.is_some()) {
                        Location::Current(id)
                    } else {
                        Location::Removed(
                            before
                                .native_path(old.expect("old file"))
                                .expect("indexed file"),
                        )
                    };
                    rows.push(Change {
                        location,
                        kind,
                        logical,
                        allocated,
                    });
                }
            }

            let old_dir = a.filter(|node| node.kind == Kind::Directory);
            let new_dir = b.filter(|node| node.kind == Kind::Directory);
            match (old_dir, new_dir) {
                (Some(a), Some(b)) => {
                    let mut new_children: HashMap<_, _> = children(b)
                        .map(|id| (after.names.get(after.nodes[id].name_span()), id))
                        .collect();
                    for id in children(a) {
                        let name = before.names.get(before.nodes[id].name_span());
                        let matched = new_children.remove(&name);
                        if matched.is_some() || listing_complete(b) {
                            pending.push((Some(id), matched));
                        }
                    }
                    if listing_complete(a) {
                        // Preserve the scan's order for ties rather than iterating the map.
                        for id in children(b) {
                            let name = after.names.get(after.nodes[id].name_span());
                            if new_children.contains_key(&name) {
                                pending.push((None, Some(id)));
                            }
                        }
                    }
                }
                (Some(a), None) => pending.extend(children(a).map(|id| (Some(id), None))),
                (None, Some(b)) => pending.extend(children(b).map(|id| (None, Some(id)))),
                (None, None) => {}
            }
        }

        rows.sort_by_key(|row| Reverse(row.logical.unsigned_abs()));
        let mut allocated_order: Vec<_> = (0..rows.len()).collect();
        allocated_order.sort_by_key(|&i| Reverse(rows[i].allocated.map(i128::unsigned_abs)));
        let logical_delta = (!partial)
            .then(|| delta(old_root.descendant_bytes(), new_root.descendant_bytes()))
            .flatten();
        let allocated_delta = (!old_root.allocated_partial() && !new_root.allocated_partial())
            .then(|| delta(old_root.allocated_bytes(), new_root.allocated_bytes()))
            .flatten();
        Some(Self {
            summary: ChangeSummary {
                logical_delta: logical_delta.map(|bytes| bytes.to_string()),
                allocated_delta: allocated_delta.map(|bytes| bytes.to_string()),
                partial,
                total: rows.len(),
            },
            rows,
            allocated_order,
        })
    }

    pub fn page(
        &self,
        after: &Scan,
        filter: Option<ChangeKind>,
        sort: ChangeSort,
        cursor: usize,
        limit: usize,
    ) -> Option<ChangePage> {
        if !(1..=500).contains(&limit) || cursor > self.rows.len() {
            return None;
        }
        let mut matches = (cursor..self.rows.len()).filter_map(|position| {
            let row = match sort {
                ChangeSort::Logical => &self.rows[position],
                ChangeSort::Allocated => &self.rows[self.allocated_order[position]],
            };
            filter
                .is_none_or(|kind| kind == row.kind)
                .then_some((position, row))
        });
        let items = matches
            .by_ref()
            .take(limit)
            .map(|(_, row)| {
                let (path, node_id) = match &row.location {
                    Location::Current(id) => {
                        (after.native_path(*id).expect("current file"), Some(*id))
                    }
                    Location::Removed(path) => (path.clone(), None),
                };
                ChangeRow {
                    path: path.to_string_lossy().into_owned(),
                    kind: row.kind,
                    node_id,
                    logical_delta: row.logical.to_string(),
                    allocated_delta: row.allocated.map(|bytes| bytes.to_string()),
                }
            })
            .collect();
        Some(ChangePage {
            summary: self.summary.clone(),
            items,
            next_cursor: matches.next().map(|(position, _)| position),
        })
    }
}

fn children(node: &NodeRecord) -> std::ops::Range<usize> {
    let start = node.first_child as usize;
    start..start + node.child_count as usize
}

fn listing_complete(node: &NodeRecord) -> bool {
    node.flags & FLAG_INCOMPLETE_LISTING == 0
}

fn file_bytes(node: Option<&NodeRecord>, read: fn(&NodeRecord) -> Option<u64>) -> Option<u64> {
    node.map_or(Some(0), read)
}

fn delta(before: Option<u64>, after: Option<u64>) -> Option<i128> {
    Some(i128::from(after?) - i128::from(before?))
}
