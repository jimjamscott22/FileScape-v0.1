use std::{ffi::OsStr, fs::Metadata, path::Path};

use crate::Kind;

#[derive(Default)]
pub(crate) struct StorageMetadata {
    pub allocated: Option<u64>,
    pub identity: Option<(u64, u128)>,
    pub may_share_allocation: bool,
}

#[cfg(unix)]
pub(crate) fn read(
    _path: &Path,
    _name: Option<&OsStr>,
    metadata: &Metadata,
    kind: Kind,
) -> StorageMetadata {
    use std::os::unix::fs::MetadataExt;

    StorageMetadata {
        allocated: if kind == Kind::File {
            metadata.blocks().checked_mul(512)
        } else {
            None
        },
        identity: Some((metadata.dev(), u128::from(metadata.ino()))),
        may_share_allocation: kind == Kind::File && metadata.nlink() != 1,
    }
}

#[cfg(windows)]
pub(crate) fn read(
    path: &Path,
    name: Option<&OsStr>,
    metadata: &Metadata,
    kind: Kind,
) -> StorageMetadata {
    use std::{
        borrow::Cow,
        fs::{File, OpenOptions},
        os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FileCompressionInfo, FileIdInfo, FileStandardInfo, GetFileInformationByHandleEx,
        FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_SPARSE_FILE, FILE_COMPRESSION_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
        FILE_INFO_BY_HANDLE_CLASS, FILE_READ_ATTRIBUTES, FILE_STANDARD_INFO,
    };

    if !matches!(kind, Kind::File | Kind::Directory) {
        return StorageMetadata::default();
    }
    let path = match name {
        Some(name) => Cow::Owned(path.join(name)),
        None => Cow::Borrowed(path),
    };
    let Ok(file) = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path.as_ref())
    else {
        return StorageMetadata::default();
    };

    fn query<T>(file: &File, class: FILE_INFO_BY_HANDLE_CLASS, output: &mut T) -> bool {
        // Each caller pairs the information class with its documented output struct.
        unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                class,
                (output as *mut T).cast(),
                std::mem::size_of::<T>() as u32,
            ) != 0
        }
    }

    let mut standard = FILE_STANDARD_INFO::default();
    if !query(&file, FileStandardInfo, &mut standard)
        || standard.Directory != (kind == Kind::Directory)
    {
        return StorageMetadata::default();
    }
    let mut id = FILE_ID_INFO::default();
    let identity = query(&file, FileIdInfo, &mut id).then(|| {
        (
            id.VolumeSerialNumber,
            u128::from_le_bytes(id.FileId.Identifier),
        )
    });
    let allocated = if kind == Kind::Directory {
        None
    } else if metadata.file_attributes() & (FILE_ATTRIBUTE_COMPRESSED | FILE_ATTRIBUTE_SPARSE_FILE)
        != 0
    {
        let mut compression = FILE_COMPRESSION_INFO::default();
        query(&file, FileCompressionInfo, &mut compression)
            .then(|| u64::try_from(compression.CompressedFileSize).ok())
            .flatten()
    } else {
        u64::try_from(standard.AllocationSize).ok()
    };
    StorageMetadata {
        allocated,
        identity,
        may_share_allocation: standard.NumberOfLinks != 1,
    }
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn read(
    _path: &Path,
    _name: Option<&OsStr>,
    _metadata: &Metadata,
    _kind: Kind,
) -> StorageMetadata {
    StorageMetadata::default()
}
