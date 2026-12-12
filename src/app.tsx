import { useEffect, useState } from "react";
import {
  defaultSort,
  demoMode,
  explorer,
  type ChildSort,
  type Node,
  type Page,
  type Root,
  type ScanOptions,
  type SortField,
  type Status,
} from "./explorer-api";

const pageSize = 100;
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const errors: Record<string, string> = {
  permissionDenied: "Permission denied",
  missing: "Entry disappeared or could not be found",
  invalidRoot: "Select a directory that is not a symbolic link or reparse point",
  io: "Filesystem I/O error",
  overflow: "The byte total exceeded the supported range",
  invalidExclusions: "Enter up to 64 plain entry names, without path separators",
  busy: "A scan is already running",
  pickerUnavailable: "The folder picker is unavailable",
  workerUnavailable: "The scan worker could not start",
  invalidRootToken: "Choose the folder again before scanning",
  unknownScan: "This scan is no longer active",
  notReady: "The scan index is still being prepared",
  invalidNodeOrPage: "This entry or page is unavailable",
};

function errorText(error: unknown) {
  if (typeof error === "string") return errors[error] ?? error;
  return error instanceof Error ? error.message : "An unexpected error occurred";
}

function bytes(value: string | null) {
  return value === null ? "Unavailable" : number.format(BigInt(value)) + " B";
}

function timestamp(seconds: string | null) {
  if (seconds === null) return "Unavailable";
  const time = new Date(Number(seconds) * 1000);
  return Number.isNaN(time.getTime()) ? `${seconds} seconds since Unix epoch` : date.format(time);
}

export function App() {
  const [root, setRoot] = useState<Root | null>(null);
  const [options, setOptions] = useState<ScanOptions>({ includeHidden: true, stayOnFilesystem: true, excludedNames: [] });
  const [excludedText, setExcludedText] = useState("");
  const [scanId, setScanId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [problem, setProblem] = useState("");
  const scanning = scanId !== null && (status === null || status.phase === "scanning");

  useEffect(() => {
    if (scanId === null) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout>;
    const id = scanId;
    async function poll() {
      try {
        const current = await explorer.status(id);
        if (!active) return;
        setStatus(current);
        setProblem("");
        if (current.phase === "scanning") timeout = setTimeout(poll, 150);
      } catch (error) {
        if (!active) return;
        setProblem(errorText(error));
        timeout = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timeout); };
  }, [scanId]);

  async function choose() {
    setBusy(true);
    setProblem("");
    try {
      const selected = await explorer.choose();
      if (selected) setRoot(selected);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    if (!root) return;
    setBusy(true);
    setProblem("");
    try {
      const id = await explorer.start(root.token, { ...options, excludedNames: excludedText.split("\n").map((name) => name.trim()).filter(Boolean) });
      setRoot(null);
      setStatus(null);
      setCanceling(false);
      setScanId(id);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (scanId === null) return;
    setCanceling(true);
    try {
      await explorer.cancel(scanId);
    } catch (error) {
      setProblem(errorText(error));
      setCanceling(false);
    }
  }

  const phase = status?.phase;
  const hasIndex = scanId !== null && status?.rootId != null;

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">FileScape{demoMode && <span className="demo">Browser demo</span>}</div>
        <button className="primary" disabled={busy || scanning} onClick={choose}>
          {demoMode ? "Choose demo folder" : "Choose folder"}
        </button>
      </header>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {root && (
        <section className="scan-options" aria-labelledby="scan-options">
          <h2 id="scan-options">Scan options</h2>
          <p className="path">{root.path}</p>
          <label><input type="checkbox" checked={options.includeHidden} onChange={(event) =>
            setOptions({ ...options, includeHidden: event.target.checked })} /> Include hidden entries</label>
          <label><input type="checkbox" checked={options.stayOnFilesystem} onChange={(event) =>
            setOptions({ ...options, stayOnFilesystem: event.target.checked })} /> Stay on this filesystem</label>
          <label className="exclusions">Exclude names (one per line)<textarea rows={2} value={excludedText}
            onChange={(event) => setExcludedText(event.target.value)} /></label>
          <button className="primary" disabled={busy} onClick={start}>Start scan</button>
        </section>
      )}
      {hasIndex ? <Browser key={scanId} scanId={scanId} rootId={status.rootId!} /> : (
        <main className="welcome">
          <h1>{scanning ? "Scanning folder" : phase === "failed" ? "Scan failed" : "Explore your files"}</h1>
          <p>{scanning
            ? "You can browse the entries when the scan finishes."
            : phase === "failed"
              ? errorText(status?.error)
              : demoMode
                ? "Browse sample data. This demo does not read your filesystem."
                : "Choose a folder to inspect its contents and storage usage."}</p>
          {scanning && <button disabled={canceling} onClick={cancel}>{canceling ? "Canceling…" : "Cancel scan"}</button>}
        </main>
      )}
      <footer className="status">
        <span role="status">{phase === "completed" ? (status?.progress.errors ? "Completed with errors" : "Completed")
          : phase === "canceled" ? "Canceled · partial results"
          : phase === "failed" ? "Failed"
          : scanning ? (canceling ? "Canceling" : "Scanning") : "Ready"}</span>
        {status && <>
          <span>{number.format(status.progress.entries)} entries</span>
          <span>{bytes(status.progress.logicalBytes)} observed</span>
          <span>{number.format(status.progress.errors)} errors{status.progress.lastError && ` · ${errorText(status.progress.lastError)}`}</span>
          <span>{number.format(status.progress.excluded)} excluded</span>
          <span>{(status.elapsedMs / 1000).toFixed(1)} s</span>
        </>}
      </footer>
    </div>
  );
}

function Browser({ scanId, rootId }: { scanId: string; rootId: number }) {
  const [trail, setTrail] = useState<Node[]>([]);
  const [position, setPosition] = useState(0);
  const [history, setHistory] = useState<Node[][]>([]);
  const [sort, setSort] = useState<ChildSort>(defaultSort);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let active = true;
    explorer.details(scanId, rootId).then((node) => {
      if (active) {
        setTrail([node]);
        setHistory([[node]]);
      }
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, rootId]);

  function navigate(next: Node[]) {
    if (next.at(-1)?.id === trail.at(-1)?.id) return;
    setHistory([...history.slice(0, position + 1), next]);
    setPosition(position + 1);
    setTrail(next);
  }

  function move(step: number) {
    setTrail(history[position + step]);
    setPosition(position + step);
  }

  const folder = trail.at(-1);
  return (
    <main className="workspace">
      <nav className="navigation" aria-label="Folder navigation">
        <button disabled={position === 0} onClick={() => move(-1)}>Back</button>
        <button disabled={position + 1 >= history.length} onClick={() => move(1)}>Forward</button>
        {trail.map((item, index) => (
          <button key={item.id} aria-current={index === trail.length - 1 ? "location" : undefined}
            onClick={() => navigate(trail.slice(0, index + 1))}>{item.name}</button>
        ))}
      </nav>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {folder && (
        <Folder
          key={folder.id}
          scanId={scanId}
          folder={folder}
          trail={trail}
          sort={sort}
          onSortChange={setSort}
          navigate={navigate}
        />
      )}
    </main>
  );
}

function Folder({ scanId, folder, trail, sort, onSortChange, navigate }: {
  scanId: string;
  folder: Node;
  trail: Node[];
  sort: ChildSort;
  onSortChange: (sort: ChildSort) => void;
  navigate: (trail: Node[]) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState(folder);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let active = true;
    explorer.children(scanId, folder.id, offset, pageSize, sort).then((result) => {
      if (active) setPage(result);
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, folder.id, offset, sort]);

  function changePage(next: number) {
    setPage(null);
    setProblem("");
    setOffset(next);
  }

  function updateSort(next: ChildSort) {
    setPage(null);
    setProblem("");
    setOffset(0);
    onSortChange(next);
  }

  function toggleField(field: SortField) {
    if (sort.field === field) {
      updateSort({ ...sort, direction: sort.direction === "asc" ? "desc" : "asc" });
      return;
    }
    const defaultDirection = field === "size" || field === "modified" ? "desc" : "asc";
    updateSort({ ...sort, field, direction: defaultDirection });
  }

  function ariaSort(field: SortField): "ascending" | "descending" | "none" {
    if (sort.field !== field) return "none";
    return sort.direction === "asc" ? "ascending" : "descending";
  }

  function sortIndicator(field: SortField) {
    if (sort.field !== field) return null;
    return <span aria-hidden="true"> {sort.direction === "asc" ? "↑" : "↓"}</span>;
  }

  return (
    <div className="explorer">
      <aside className="directories" aria-label="Directory tree">
        <h2>Directories</h2>
        <ol className="tree">{trail.map((item, index) => (
          <li key={item.id}>
            <button className="entry" aria-current={folder.id === item.id ? "location" : undefined}
              onClick={() => { setSelected(item); navigate(trail.slice(0, index + 1)); }}>{item.name}</button>
          </li>
        ))}</ol>
        <ul className="tree children">{page?.items.filter((entry) => entry.kind === "directory").map((entry) => (
          <li key={entry.id}><button className="entry" onClick={() => navigate([...trail, entry])}>{entry.name}</button></li>
        ))}</ul>
      </aside>
      <section className="contents" aria-labelledby="folder">
        <div className="contents-header">
          <h1 id="folder">{folder.name}</h1>
          <label className="sort-toggle">
            <input
              type="checkbox"
              checked={sort.directoriesFirst}
              onChange={(event) => updateSort({ ...sort, directoriesFirst: event.target.checked })}
            />
            Folders first
          </label>
        </div>
        {folder.partial && <p>Partial results · totals reflect observed entries.</p>}
        {problem ? <p className="alert" role="alert">{problem}</p> : !page ? <p>Loading entries…</p> :
          page.items.length === 0 ? <p>{folder.partial ? "No entries were indexed here." : "No entries in this view."}</p> :
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col" aria-sort={ariaSort("name")}>
                <button type="button" className="sort-header" onClick={() => toggleField("name")}>
                  Name{sortIndicator("name")}
                </button>
              </th>
              <th scope="col" aria-sort={ariaSort("kind")}>
                <button type="button" className="sort-header" onClick={() => toggleField("kind")}>
                  Kind{sortIndicator("kind")}
                </button>
              </th>
              <th scope="col" aria-sort={ariaSort("size")}>
                <button type="button" className="sort-header" onClick={() => toggleField("size")}>
                  Logical size{sortIndicator("size")}
                </button>
              </th>
              <th scope="col" aria-sort={ariaSort("modified")}>
                <button type="button" className="sort-header" onClick={() => toggleField("modified")}>
                  Modified{sortIndicator("modified")}
                </button>
              </th>
              <th scope="col">Open</th>
            </tr></thead>
            <tbody>{page.items.map((entry) => (
              <tr key={entry.id} onDoubleClick={entry.kind === "directory" ? () => navigate([...trail, entry]) : undefined}>
                <td><button className="entry" aria-pressed={selected.id === entry.id} onClick={() => setSelected(entry)}>{entry.name}</button></td>
                <td>{entry.kind}</td>
                <td>{entry.partial && "≥ "}{bytes(entry.descendantBytes ?? entry.logicalBytes)}</td>
                <td className="timestamp">{timestamp(entry.modifiedSeconds)}</td>
                <td>{entry.kind === "directory" && <button aria-label={`Enter ${entry.name}`}
                  onClick={() => navigate([...trail, entry])}>Enter</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>}
        {(offset > 0 || page?.nextOffset != null) && <nav className="pagination" aria-label="Entry pages">
          <button disabled={!page || offset === 0} onClick={() => changePage(offset - pageSize)}>Previous</button>
          <span>Page {offset / pageSize + 1}</span>
          <button disabled={page?.nextOffset == null} onClick={() => { if (page?.nextOffset != null) changePage(page.nextOffset); }}>Next</button>
        </nav>}
      </section>
      <Inspector key={selected.id} entry={selected} />
    </div>
  );
}

function Inspector({ entry }: { entry: Node }) {
  const [copyStatus, setCopyStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(entry.path);
      setCopyStatus("Path copied");
    } catch {
      setCopyStatus("Clipboard unavailable. Select the displayed path to copy it.");
    }
  }

  return (
    <aside className="inspector" aria-labelledby="inspector">
      <h2 id="inspector">Inspector</h2>
      <strong>{entry.name}</strong>
      <p className="path">{entry.path}</p>
      <button onClick={copy}>Copy displayed path</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <dl>
        <dt>Kind</dt><dd>{entry.kind}</dd>
        {entry.kind === "directory" ? <>
          <dt>Indexed children</dt><dd>{number.format(entry.childCount)}</dd>
          <dt>Descendant logical bytes</dt><dd>{entry.partial && "≥ "}{bytes(entry.descendantBytes)}</dd>
        </> : <>
          <dt>Logical bytes</dt><dd>{bytes(entry.logicalBytes)}</dd>
          <dt>Allocated bytes</dt><dd>{bytes(entry.allocatedBytes)}</dd>
        </>}
        <dt>Modified</dt><dd>{timestamp(entry.modifiedSeconds)}</dd>
        <dt>Created</dt><dd>{timestamp(entry.createdSeconds)}</dd>
        <dt>Accessed</dt><dd>{timestamp(entry.accessedSeconds)}</dd>
        <dt>Permissions / attributes</dt><dd>{entry.permissions}</dd>
        {entry.fileIdentity && <><dt>File identity (device:inode)</dt><dd>{entry.fileIdentity}</dd></>}
        <dt>Scan completeness</dt><dd>{entry.partial ? "Partial" : "Complete within scan options"}</dd>
        {entry.error && <><dt>Scan error</dt><dd>{errorText(entry.error)}</dd></>}
      </dl>
    </aside>
  );
}
