use super::{Kind, NodeRecord, Scan};
use crate::ipc::{FileType, FileTypePage, FileTypeRow};
use std::{collections::HashMap, ffi::OsStr, path::Path};

fn extension(name: &OsStr) -> Option<&OsStr> {
    Path::new(name)
        .extension()
        .filter(|suffix| !suffix.is_empty())
}

impl Scan {
    /// Group indexed regular files by their final extension and rank them by logical bytes.
    pub fn file_types(&self, cursor: usize, limit: usize) -> Option<FileTypePage> {
        if limit == 0 || limit > 200 {
            return None;
        }
        let rows = self.file_types.get_or_init(|| self.summarize_file_types());
        let end = cursor.saturating_add(limit).min(rows.len());
        Some(FileTypePage {
            items: rows.get(cursor..end)?.to_vec(),
            next_cursor: (end < rows.len()).then_some(end),
            partial: self.canceled || self.nodes.first().is_some_and(NodeRecord::is_partial),
        })
    }

    /// List the indexed regular files contributing to one breakdown row.
    pub fn files_of_type(
        &self,
        file_type: &FileType,
        cursor: usize,
        limit: usize,
    ) -> Option<(Vec<usize>, Option<usize>)> {
        self.query_index(cursor, limit, |record| {
            if record.kind != Kind::File {
                return false;
            }
            let name = self.names.get(record.name_span());
            match (file_type, extension(&name)) {
                (FileType::NoExtension, None) => true,
                (FileType::UndecodableExtension, Some(extension)) => extension.to_str().is_none(),
                (FileType::Extension { suffix }, Some(extension)) => extension
                    .to_str()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case(suffix)),
                _ => false,
            }
        })
    }

    fn summarize_file_types(&self) -> Vec<FileTypeRow> {
        let mut totals = HashMap::<FileType, (usize, u128)>::new();
        for record in &self.nodes {
            let Some(bytes) = record.logical_bytes() else {
                continue;
            };
            let name = self.names.get(record.name_span());
            let file_type = match extension(&name) {
                None => FileType::NoExtension,
                Some(suffix) => match suffix.to_str() {
                    Some(suffix) => FileType::Extension {
                        suffix: suffix.to_ascii_lowercase(),
                    },
                    None => FileType::UndecodableExtension,
                },
            };
            let (files, logical_bytes) = totals.entry(file_type).or_default();
            *files += 1;
            *logical_bytes += u128::from(bytes);
        }
        let mut rows: Vec<_> = totals.into_iter().collect();
        rows.sort_unstable_by(|(a_type, (_, a_bytes)), (b_type, (_, b_bytes))| {
            b_bytes.cmp(a_bytes).then_with(|| a_type.cmp(b_type))
        });
        rows.into_iter()
            .map(|(file_type, (files, logical_bytes))| FileTypeRow {
                file_type,
                files,
                logical_bytes: logical_bytes.to_string(),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{scan, Options};
    use std::{fs, sync::atomic::AtomicBool};

    const OPTIONS: Options<'static> = Options {
        include_hidden: true,
        stay_on_filesystem: true,
        excluded_names: &[],
    };

    #[test]
    fn groups_regular_files_by_final_extension_and_pages_the_matches() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("folder.gz")).unwrap();
        fs::write(root.join("archive.tar.GZ"), b"12345").unwrap();
        fs::write(root.join("folder.gz/empty.gz"), b"").unwrap();
        fs::write(root.join(".profile"), b"1").unwrap();
        fs::write(root.join("notes.txt"), b"1").unwrap();
        let canceled = AtomicBool::new(false);
        let index = scan(root, OPTIONS, &canceled, |_| {}).unwrap();

        let first = index.file_types(0, 1).unwrap();
        assert!(!first.partial);
        let gzip = &first.items[0];
        assert_eq!(
            gzip.file_type,
            FileType::Extension {
                suffix: "gz".into()
            }
        );
        assert_eq!(gzip.files, 2);
        assert_eq!(gzip.logical_bytes, "5");
        let last = index.file_types(first.next_cursor.unwrap(), 2).unwrap();
        assert_eq!(
            last.items[0].file_type,
            FileType::Extension {
                suffix: "txt".into()
            }
        );
        assert_eq!(last.items[1].file_type, FileType::NoExtension);
        assert_eq!(last.next_cursor, None);

        let (first_ids, next) = index.files_of_type(&gzip.file_type, 0, 1).unwrap();
        let (last_ids, end) = index
            .files_of_type(&gzip.file_type, next.unwrap(), 1)
            .unwrap();
        assert_eq!(index.node(first_ids[0]).unwrap().name, "archive.tar.GZ");
        assert_eq!(index.node(last_ids[0]).unwrap().name, "empty.gz");
        assert_eq!(end, None);
        assert!(index.file_types(4, 1).is_none());
        assert!(index.file_types(0, 0).is_none());

        let canceled = AtomicBool::new(true);
        let index = scan(root, OPTIONS, &canceled, |_| {}).unwrap();
        assert!(index.file_types(0, 1).unwrap().partial);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_an_invalid_utf8_extension_distinct_from_its_display_label() {
        use std::os::unix::ffi::OsStrExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let native_name = OsStr::from_bytes(b"raw.\xff");
        fs::write(root.join(native_name), b"123").unwrap();
        fs::write(root.join("unicode.\u{fffd}"), b"1").unwrap();
        let index = scan(root, OPTIONS, &AtomicBool::new(false), |_| {}).unwrap();
        let page = index.file_types(0, 10).unwrap();
        assert_eq!(page.items.len(), 2);
        let raw = &page.items[0];
        assert_eq!(raw.file_type, FileType::UndecodableExtension);
        let (ids, _) = index.files_of_type(&raw.file_type, 0, 10).unwrap();
        assert_eq!(ids.len(), 1);
        assert_eq!(index.native_path(ids[0]), Some(root.join(native_name)));
    }
}
