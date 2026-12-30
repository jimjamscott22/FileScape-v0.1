# Troubleshooting and FAQ

## The window is blank under WSLg

In testing, the Ubuntu package under WSLg showed a blank window until it was run on X11 with `WEBKIT_DISABLE_DMABUF_RENDERER` set to `1`. Set it in the Ubuntu terminal, not in PowerShell, and then start FileScape from that same terminal.

**Ubuntu only (bash), including Ubuntu under WSLg**

```sh
export WEBKIT_DISABLE_DMABUF_RENDERER=1
```

Rendering on a standalone Ubuntu desktop session has not been confirmed yet. If you see a blank window there, please [open an issue](https://github.com/jimjamscott22/FileScape-v0.1/issues) with your Ubuntu version, session type (Xorg or Wayland) and graphics hardware.

## Error messages

| Message | What to do |
| --- | --- |
| Select a directory that is not a symbolic link or reparse point | Choose the real target folder instead of the link or junction. |
| Permission denied | Some entries could not be read. Totals that include them show `≥`. |
| Entry disappeared or could not be found | The filesystem changed during the scan. Re-scan to refresh. |
| Enter up to 64 plain entry names, without path separators | Use names such as `node_modules`, not paths such as `src/node_modules`. |
| A scan is already running | Wait for it to finish, or cancel it. |
| Choose the folder again before scanning | Pick the folder again, then start the scan. |

## FAQ

**Can FileScape delete or move files?**
No. It is read-only.

**Does it read what is inside my files?**
No. A scan reads filesystem metadata such as names, sizes and timestamps.

**Are my scan results saved?**
No. They are kept in memory until you close the app.

**Why is a folder on another drive empty or partial?**
**Stay on this filesystem** is on by default. Turn it off and re-scan. Windows junctions and mount points are not followed either way, so scan the target folder directly.

**Why is the size different from what another tool reports?**
See [Why totals can differ](Sizes-and-Scan-Results#why-totals-can-differ-from-other-tools).

**How large a folder can it scan?**
The index lives in memory and grows with the number of entries. Exclude large folders you do not need, such as `node_modules` or `target`.

**Is the browser demo scanning my files?**
No. The demo at `http://localhost:1420` uses built-in sample data.
