# Sizes and scan results

## Logical and allocated bytes

| Measure | Meaning |
| --- | --- |
| **Logical** | The sum of regular file sizes, counted once per path. |
| **Allocated** | The storage used by regular files. A hard-linked file is counted once within each folder's total. |

The table and Storage map use **logical** bytes. The Inspector shows both.

Compact values use binary units (KiB, MiB, GiB). Tooltips and the Inspector give exact byte counts.

- On **Ubuntu**, allocation comes from the file's 512-byte block count.
- On **Windows**, it comes from the file's allocation size. Compressed and sparse files use their compressed size.

### Hard links

If two sibling folders each link to the same file, both folders include it in their allocated total, but their parent counts it once. The siblings can therefore add up to more than the parent.

## What `≥` and "Partial" mean

A total is a lower bound when FileScape could not measure everything under it. Common causes are:

- a folder could not be read, for example because permission was denied
- the scan was canceled
- a folder is on another filesystem and **Stay on this filesystem** is on
- an entry changed or disappeared during the scan
- an allocation size was not available (allocated totals only)

Partial status carries up to every parent folder.

Entries that you excluded, by name or by turning off hidden entries, are outside the scan. Excluding them does not mark a total partial.

## What is not followed

- Symbolic links are listed but not followed.
- Windows reparse points, including junctions, are listed as symbolic links and not followed.
- A scan of `/` on Linux skips `/proc`, `/sys` and `/dev`.

## Why totals can differ from other tools

FileScape can disagree with `du`, File Explorer or a disk usage analyzer for these reasons:

- Allocated totals count regular file storage only, not the space used by directories themselves.
- Links are not followed.
- Hard-linked files are counted once per folder total.
- Your scan options may skip entries.

## Changing filesystems

A scan reads a live filesystem. Files can be added, removed or renamed while it runs, so results are a snapshot taken over the length of the scan. Use **Re-scan current root** to refresh.

## Names that are not valid Unicode

FileScape keeps native paths exactly, but the displayed text of an unusual name can lose information. **Copy displayed path** copies what you see, so the copy may not match the real path for those names.
