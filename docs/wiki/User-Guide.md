# User guide

- [Scanning a folder](#scanning-a-folder)
- [Browsing](#browsing)
- [Inspector](#inspector)
- [Storage map](#storage-map)
- [Search](#search)
- [Errors and skipped entries](#errors-and-skipped-entries)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Appearance and layout](#appearance-and-layout)

## Scanning a folder

Select **Choose folder** and pick a directory. Review the options, then select **Start scan**.

![The scan options panel](images/scan-options.png)

| Option | Default | What it does |
| --- | --- | --- |
| Include hidden entries | On | Includes names that start with `.`, and entries with the Windows hidden attribute. |
| Stay on this filesystem | On | On Ubuntu, does not descend into folders on a different device. Windows junctions and mount points are never descended into. |
| Exclude names | Empty | Skips every entry with exactly this name, anywhere in the scan. |

Exclusions are case-sensitive names, not paths or patterns. Enter one per line, up to 64. The **.git**, **node_modules** and **target** buttons add or remove those names.

### While a scan runs

The footer shows entries and bytes found so far, errors, excluded entries, elapsed time, average entries per second and the last reported folder. Browsing is available when the scan finishes or is canceled.

- **Cancel scan** keeps the entries already indexed. Unfinished folders are marked partial.
- **Re-scan current root** scans the same folder again with updated options. You can keep browsing the previous results while it runs. If you cancel the new scan, or it fails, the previous results stay.

Scan results are held in memory and are not saved when you close the app.

## Browsing

![The workspace](images/workspace.png)

- The **Directories** tree on the left lists folders alphabetically. Use **Load more folders** in very large branches.
- The **table** shows the current folder, 100 entries per page. Click a column heading to sort by name, kind, logical size or modified time. Largest first is the default. **Folders first** groups directories at the top.
- Double-click a folder, or select **Enter**, to open it.
- **Back**, **Forward**, **Up one level** and the breadcrumbs move around. Back and Forward restore the page, scroll position, sort order and selection of each visit.

## Inspector

Select any entry to see its details in the right pane: path, kind, logical and allocated bytes, modified, created and accessed times, permissions (Ubuntu) or the read-only attribute (Windows), file identity, and whether its totals are complete. Folders also show their number of indexed children.

**Copy displayed path** copies the path as shown. See [Sizes and scan results](Sizes-and-Scan-Results) for what the byte counts mean.

## Storage map

Select **Storage map** to compare the logical sizes of the entries in the current folder.

![The Storage map above the file table](images/storage-map.png)

- The largest entries get their own tiles, up to 16. An entry under 2% of the folder is grouped into **Other**.
- Click a tile to select it in the table and Inspector.
- Double-click a folder tile, or select it and use **Open folder**, to drill down.
- Expand **Other entries** to page through everything without its own tile, including empty files.

## Search

Select **Search scan** or press `/`. Search covers the whole scan, not only the current folder.

| Filter | Matching |
| --- | --- |
| Name contains | Part of the name. ASCII letter case is ignored. |
| Extension | The file extension, with or without the leading dot. ASCII letter case is ignored. |
| Kind | Directory, file, symbolic link or special. |
| Minimum file bytes | A whole number of bytes. Only regular files can match. |

Filters combine. Each result can be inspected, or opened in its folder with **Go to location**.

## Errors and skipped entries

**Errors & skipped** lists entries with errors and folders with partial totals, with a link to each location. It also reports how many entries your scan rules excluded. Excluded entries are not indexed, so they may not be listed individually.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `↑` / `↓` | Select the previous or next entry in the table |
| `Enter` | Open the selected folder |
| `Backspace` | Go up one level |
| `Alt` + `←` / `→` | Back or Forward |
| `/` | Search the scan |

Shortcuts are ignored while you are typing in a field.

To resize the side panes from the keyboard, focus a divider and use `←` / `→`. Hold `Shift` for larger steps, or press `Home` or `End` for the smallest or largest width.

## Appearance and layout

The **Theme** menu offers System, Light and Dark, and FileScape remembers your choice. Drag the dividers to resize the side panes.
