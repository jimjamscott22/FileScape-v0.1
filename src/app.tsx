import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, type Ref, useState, type KeyboardEvent } from "react";
import { ExplorerPanes } from "./pane-splitter";
import { bytes, compactBytes } from "./format-bytes";
import { StorageMap } from "./storage-map";
import {
  defaultSort,
  demoMode,
  directorySort,
  explorer,
  type ChangeKind,
  type ChangePage,
  type ChangeSort,
  type ChangeSummary,
  type ChildSort,
  type FileType,
  type FileTypePage,
  type IndexedQuery,
  type Node,
  type Page,
  type QueryPage,
  type RequestError,
  type Root,
  type ScanError,
  type ScanOptions,
  type SearchQuery,
  type SortField,
  type Status,
} from "./explorer-api";

const pageSize = 100;
const directoryPageSize = 100;
const number = new Intl.NumberFormat();
const fractions = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const initialOptions: ScanOptions = { includeHidden: true, stayOnFilesystem: true, excludedNames: [] };
const exclusionPresets = [".git", "node_modules", "target"];
type Theme = "system" | "light" | "dark";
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
  invalidMinimumBytes: "Enter a whole number of bytes from 0 to 18,446,744,073,709,551,615",
} satisfies Record<RequestError | ScanError, string>;

function errorText(error: unknown) {
  if (typeof error === "string") return errors[error] ?? error;
  return error instanceof Error ? error.message : "An unexpected error occurred";
}

function exclusionNames(text: string) {
  return text.split("\n").map((name) => name.trim()).filter(Boolean);
}

function timestamp(seconds: string | null) {
  if (seconds === null) return "Unavailable";
  const time = new Date(Number(seconds) * 1000);
  return Number.isNaN(time.getTime()) ? `${seconds} seconds since Unix epoch` : date.format(time);
}

export function App() {
  const [root, setRoot] = useState<Root | null>(null);
  const [options, setOptions] = useState(initialOptions);
  const lastOptions = useRef(initialOptions);
  const [excludedText, setExcludedText] = useState("");
  const [scanId, setScanId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [displayed, setDisplayed] = useState<{ id: string; status: Status } | null>(null);
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [problem, setProblem] = useState("");
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem("filescape-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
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
        if (current.rootId !== null) {
          setDisplayed((previous) => current.phase === "completed" || (current.phase === "canceled" && !previous)
            ? { id, status: current } : previous);
        }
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

  async function choose(rescan = false) {
    setBusy(true);
    setProblem("");
    try {
      const selected = rescan && displayed ? await explorer.prepareRescan(displayed.id) : await explorer.choose();
      if (selected) setRoot(selected);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function dismiss() {
    setRoot(null);
    setProblem("");
    setOptions(lastOptions.current);
    setExcludedText(lastOptions.current.excludedNames.join("\n"));
  }

  async function start() {
    if (!root) return;
    setBusy(true);
    setProblem("");
    try {
      const submitted = { ...options, excludedNames: exclusionNames(excludedText) };
      const id = await explorer.start(root.token, submitted);
      lastOptions.current = submitted;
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
  const showingPrevious = displayed !== null && displayed.id !== scanId;
  const excluded = exclusionNames(excludedText);

  return (
    <div className="app" data-theme={theme}>
      <header className="toolbar">
        <div className="brand">FileScape{demoMode && <span className="demo">Browser demo</span>}</div>
        <div className="toolbar-actions">
          <label className="theme">Theme <select value={theme} onChange={(event) => {
            const next = event.target.value as Theme;
            setTheme(next);
            localStorage.setItem("filescape-theme", next);
          }}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select></label>
          {showingPrevious && scanning ? (
            <button disabled={canceling} onClick={cancel}>{canceling ? "Canceling…" : "Cancel scan"}</button>
          ) : displayed && <button disabled={busy} onClick={() => void choose(true)}>Re-scan current root</button>}
          <button className="primary" disabled={busy || scanning} onClick={() => void choose()}>
            {demoMode ? "Choose demo folder" : "Choose folder"}
          </button>
        </div>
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
          <div className="exclusion-presets" role="group" aria-label="Quick exclusions">
            {exclusionPresets.map((name) => <button key={name} type="button" aria-pressed={excluded.includes(name)} onClick={() => {
              const next = excluded.includes(name) ? excluded.filter((item) => item !== name) : [...excluded, name];
              setExcludedText(next.join("\n"));
            }}>{name}</button>)}
          </div>
          <button disabled={busy} onClick={dismiss}>Dismiss</button>
          <button className="primary" disabled={busy} onClick={start}>Start scan</button>
        </section>
      )}
      {displayed ? <Browser key={displayed.id} scanId={displayed.id} rootId={displayed.status.rootId!} excluded={displayed.status.progress.excluded} /> : (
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
          : phase === "canceled" ? (showingPrevious ? "Canceled · showing previous scan" : "Canceled · partial results")
          : phase === "failed" ? (showingPrevious ? "Scan failed · showing previous scan" : "Failed")
          : scanning ? (canceling ? "Canceling" : showingPrevious ? "Scanning · showing previous scan" : "Scanning") : "Ready"}</span>
        {showingPrevious && phase === "failed" && <span role="alert">{errorText(status?.error)}</span>}
        {status && <>
          <span>{number.format(status.progress.entries)} entries</span>
          {scanning && <span title="Average since scan started">
            {status.elapsedMs >= 100 ? number.format(Math.round(status.progress.entries * 1000 / status.elapsedMs)) : "—"} entries/s
          </span>}
          <span>{bytes(status.progress.logicalBytes)} observed</span>
          <span>{number.format(status.progress.errors)} {status.progress.errors === 1 ? "error" : "errors"}{status.progress.lastError && ` · ${errorText(status.progress.lastError)}`}</span>
          <span>{number.format(status.progress.excluded)} excluded</span>
          <span>{(status.elapsedMs / 1000).toFixed(1)} s</span>
          {scanning && status.lastDirectory && <div className="scan-directory">
            Last reported folder <bdi title={status.lastDirectory}>{status.lastDirectory}</bdi>
          </div>}
        </>}
      </footer>
    </div>
  );
}

type TablePosition = { offset: number; scrollTop: number; scrollLeft: number };
type Visit = { trail: Node[]; selected: Node; sort: ChildSort; table?: TablePosition };
type ScanQueryMode = "search" | "diagnostics";

function Browser({ scanId, rootId, excluded }: { scanId: string; rootId: number; excluded: number }) {
  const readTable = useRef<() => TablePosition | undefined>(null);
  const [position, setPosition] = useState(0);
  const [history, setHistory] = useState<Visit[]>([]);
  const visit = history[position];
  const trail = visit?.trail ?? [];
  const [sort, setSort] = useState<ChildSort>(defaultSort);
  const [selected, setSelected] = useState<Node | null>(null);
  const [view, setView] = useState<ScanQueryMode | "fileTypes" | "changes" | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const workspace = useRef<HTMLElement>(null);
  const focusFolder = useRef(false);

  useEffect(() => {
    let active = true;
    explorer.details(scanId, rootId).then((node) => {
      if (active) {
        setHistory([{ trail: [node], selected: node, sort: defaultSort }]);
        setSelected(node);
      }
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, rootId]);

  function snapshot(): Visit {
    // While a query is open the Inspector can show a result from another folder.
    return view ? visit : { trail, selected: selected ?? visit.selected, sort, table: readTable.current?.() };
  }

  function saveVisit(current: Visit) {
    const updated = history.slice();
    updated[position] = current;
    setHistory(updated);
  }

  function showQuery(mode: typeof view) {
    if (!visit) return;
    if (!view) saveVisit(snapshot());
    if (!mode) setSelected(visit.selected);
    setView(mode);
  }

  function navigate(next: Node[], entry?: Node) {
    const target = next.at(-1);
    if (!target) return;
    setView(null);
    setSelected(entry ?? target);
    const destination = { trail: next, selected: entry ?? target, sort };
    if (target.id === trail.at(-1)?.id) {
      if (view) saveVisit(destination);
      return;
    }
    setHistory([...history.slice(0, position), snapshot(), destination]);
    setPosition(position + 1);
  }

  function move(step: number) {
    const next = history[position + step];
    if (!next) return;
    saveVisit(snapshot());
    setView(null);
    setPosition(position + step);
    setSelected(next.selected);
    setSort(next.sort);
  }

  const rootNode = trail[0];
  const folder = trail.at(-1);
  const inspected = selected ?? folder;

  useEffect(() => {
    if (!view && focusFolder.current) {
      workspace.current?.querySelector<HTMLElement>("#folder")?.focus();
      focusFolder.current = false;
    }
  }, [folder?.id, view]);

  const handleShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    const target = event.target;
    if (!folder || event.defaultPrevented || event.ctrlKey || event.metaKey || event.isComposing ||
      (target instanceof Element && (target.closest("input, textarea, select, [contenteditable]") ||
       (target !== document.body && !workspace.current?.contains(target))))) return;
    if (event.key === "/" && !event.altKey) {
      event.preventDefault();
      if (view === "search") workspace.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      else showQuery("search");
    } else if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const step = event.key === "ArrowLeft" ? -1 : 1;
      if (history[position + step]) {
        focusFolder.current = true;
        move(step);
      }
    } else if (event.key === "Backspace" && !event.altKey && trail.length > 1) {
      event.preventDefault();
      focusFolder.current = true;
      navigate(trail.slice(0, -1));
    }
  });

  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <main className="workspace" ref={workspace}>
      <nav className="navigation" aria-label="Folder navigation">
        <button disabled={position === 0} onClick={() => move(-1)}>Back</button>
        <button disabled={position + 1 >= history.length} onClick={() => move(1)}>Forward</button>
        <button disabled={trail.length < 2} onClick={() => navigate(trail.slice(0, -1))}>Up one level</button>
        <ol className="breadcrumbs" aria-label="Folder path">
          {trail.map((item, index) => (
            <li key={item.id}>
              {index > 0 && <span aria-hidden="true">›</span>}
              <button aria-current={index === trail.length - 1 ? "location" : undefined}
                onClick={() => navigate(trail.slice(0, index + 1))}>{item.name}</button>
            </li>
          ))}
        </ol>
        <div className="query-actions" role="group" aria-label="Scan queries">
          <button disabled={!folder} aria-pressed={view === "search"}
            onClick={() => showQuery(view === "search" ? null : "search")}>Search scan</button>
          <button disabled={!folder} aria-pressed={view === "diagnostics"}
            onClick={() => showQuery(view === "diagnostics" ? null : "diagnostics")}>Errors &amp; skipped</button>
          <button disabled={!folder} aria-pressed={view === "fileTypes"}
            onClick={() => showQuery(view === "fileTypes" ? null : "fileTypes")}>File types</button>
          <button disabled={!folder} aria-pressed={view === "changes"}
            onClick={() => showQuery(view === "changes" ? null : "changes")}>Changes</button>
        </div>
      </nav>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {rootNode && folder && inspected && (
        <ExplorerPanes
          tree={<DirectoryTree
            scanId={scanId}
            root={rootNode}
            trail={trail}
            selected={inspected}
            onNavigate={navigate}
          />}
          contents={view === "changes" ? <ScanChanges scanId={scanId} navigate={navigate} />
            : view === "fileTypes" ? <ScanFileTypes scanId={scanId} selected={inspected} onSelect={setSelected} navigate={navigate} />
            : view ? <ScanQueryPanel
            key={view}
            mode={view}
            scanId={scanId}
            excluded={excluded}
            selected={inspected}
            onSelect={setSelected}
            navigate={navigate}
          /> : <Folder
            key={`folder-${folder.id}`}
            scanId={scanId}
            folder={folder}
            readTable={readTable}
            initialTable={visit.table}
            trail={trail}
            sort={sort}
            onSortChange={setSort}
            selected={inspected}
            onSelect={setSelected}
            navigate={navigate}
            onKeyboardNavigate={(next) => { focusFolder.current = true; navigate(next); }}
            mapOpen={mapOpen}
            toggleMap={() => setMapOpen((open) => !open)}
          />}
          inspector={<Inspector key={`inspector-${inspected.id}`} entry={inspected} />}
        />
      )}
    </main>
  );
}

const diagnostics: IndexedQuery = { mode: "diagnostics" };

type QueryActions = {
  scanId: string;
  selected: Node;
  onSelect: (entry: Node) => void;
  navigate: (trail: Node[], entry: Node) => void;
};

function fileTypeLabel(fileType: FileType) {
  switch (fileType.kind) {
    case "extension": return `.${fileType.suffix}`;
    case "noExtension": return "No extension";
    case "undecodableExtension": return "Unreadable extension";
  }
}

function ScanFileTypes(actions: QueryActions) {
  const { scanId } = actions;
  const [cursors, setCursors] = useState([0]);
  const [page, setPage] = useState<FileTypePage | null>(null);
  const [problem, setProblem] = useState("");
  const [query, setQuery] = useState<Extract<IndexedQuery, { mode: "fileType" }> | null>(null);
  const cursor = cursors.at(-1)!;

  useEffect(() => {
    let active = true;
    explorer.fileTypes(scanId, cursor, pageSize).then((result) => {
      if (active) setPage(result);
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, cursor]);

  function changePage(next: number[]) {
    setPage(null);
    setProblem("");
    setCursors(next);
  }

  return (
    <section className="contents" aria-labelledby="scan-file-types">
      <h1 id="scan-file-types">{query ? `Files · ${fileTypeLabel(query.fileType)}` : "File types"}</h1>
      {page?.partial && <p>Partial scan. Totals include the files indexed so far.</p>}
      {query ? <>
        <button autoFocus onClick={() => setQuery(null)}>Back to file types</button>
        <IndexResults {...actions} query={query} />
      </> : <>
        {problem && <p className="alert" role="alert">{problem}</p>}
        {!page ? (!problem && <p role="status">Loading file types…</p>) : page.items.length === 0 ? (
          <p role="status">No files were indexed.</p>
        ) : (
          <table className="file-types-table" aria-label="File type breakdown">
            <thead><tr><th scope="col">Extension</th><th scope="col">Files</th><th scope="col" aria-sort="descending">Logical size</th></tr></thead>
            <tbody>
              {page.items.map(({ fileType, files, logicalBytes }) => {
                const label = fileTypeLabel(fileType);
                return <tr key={label}>
                  <th scope="row"><button className="entry" onClick={() => setQuery({ mode: "fileType", fileType })}>{label}</button></th>
                  <td>{number.format(files)}</td>
                  <td title={bytes(logicalBytes)}>{compactBytes(BigInt(logicalBytes))}</td>
                </tr>;
              })}
            </tbody>
          </table>
        )}
        {(cursors.length > 1 || page?.nextCursor != null) && <nav className="pagination" aria-label="File type pages">
          <button disabled={cursors.length === 1} onClick={() => changePage(cursors.slice(0, -1))}>Previous</button>
          <span>Page {cursors.length}</span>
          <button disabled={page?.nextCursor == null} onClick={() => {
            if (page?.nextCursor != null) changePage([...cursors, page.nextCursor]);
          }}>Next</button>
        </nav>}
      </>}
    </section>
  );
}

const changeLabels: Record<ChangeKind, string> = { added: "Added", removed: "Removed", resized: "Resized" };

function signedBytes(value: string | null) {
  return (value !== null && BigInt(value) > 0n ? "+" : "") + bytes(value);
}

function ScanChanges({ scanId, navigate }: Pick<QueryActions, "scanId" | "navigate">) {
  const [filter, setFilter] = useState<ChangeKind | "">("");
  const [sort, setSort] = useState<ChangeSort>("logical");
  const [cursors, setCursors] = useState([0]);
  const [page, setPage] = useState<ChangePage | null | undefined>();
  const [summary, setSummary] = useState<ChangeSummary | null>(null);
  const [problem, setProblem] = useState("");
  const [opening, setOpening] = useState(false);
  const jump = useRef<AbortController | null>(null);
  const cursor = cursors.at(-1)!;

  useEffect(() => {
    let active = true;
    explorer.changes(scanId, filter || null, sort, cursor, pageSize).then((result) => {
      if (!active) return;
      setPage(result);
      setSummary(result?.summary ?? null);
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, filter, sort, cursor]);

  useEffect(() => () => jump.current?.abort(), []);

  function changePage(next: number[]) {
    setProblem("");
    setPage(undefined);
    setCursors(next);
  }

  async function openLocation(nodeId: number) {
    const request = new AbortController();
    jump.current = request;
    setOpening(true);
    setProblem("");
    try {
      const entry = await explorer.details(scanId, nodeId);
      if (entry.parentId === null || request.signal.aborted) return;
      const trail = await explorer.directoryTrail(scanId, entry.parentId);
      if (!request.signal.aborted) navigate(trail, entry);
    } catch (error) {
      if (!request.signal.aborted) setProblem(errorText(error));
    } finally {
      if (!request.signal.aborted) setOpening(false);
    }
  }

  return <section className="contents" aria-labelledby="scan-changes">
    <h1 id="scan-changes">Changes since previous scan</h1>
    {page === null && <p role="status">Rescan this folder with the same scan settings to compare.</p>}
    {summary && <>
      <p>{number.format(summary.total)} file {summary.total === 1 ? "change" : "changes"}</p>
      <dl className="change-totals">
        <div><dt>Logical total change</dt><dd>{signedBytes(summary.logicalDelta)}</dd></div>
        <div><dt>Allocated total change</dt><dd>{signedBytes(summary.allocatedDelta)}</dd></div>
      </dl>
      <p className="muted">The allocated total counts hard-linked files once.</p>
      {summary.partial && <p>Some folders could not be fully scanned. Only verified file changes are shown.</p>}
      {summary.total > 0 && <div className="query-form" role="group" aria-label="Change filters">
        <label>Change type<select value={filter} disabled={opening} onChange={(event) => {
          setFilter(event.target.value as ChangeKind | "");
          changePage([0]);
        }}>
          <option value="">All changes</option>
          {Object.entries(changeLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select></label>
        <label>Sort by<select value={sort} disabled={opening} onChange={(event) => {
          setSort(event.target.value as ChangeSort);
          changePage([0]);
        }}>
          <option value="logical">Largest logical change</option>
          <option value="allocated">Largest allocated change</option>
        </select></label>
      </div>}
    </>}
    {problem && <p className="alert" role="alert">{problem}</p>}
    {page === undefined && !problem && <p role="status">Loading changes…</p>}
    {page?.items.length === 0 && <p role="status">{filter ? "No changes of this type." : "No file changes found."}</p>}
    {page && page.items.length > 0 && <ul className="query-results" aria-label="File changes">
      {page.items.map((row, position) => <li key={cursor + position}>
        <div className="query-result">
          <strong>{changeLabels[row.kind]}</strong>
          {row.nodeId !== null && <button disabled={opening} onClick={() => void openLocation(row.nodeId!)}>Go to location</button>}
        </div>
        <p className="path">{row.path}</p>
        <dl className="change-totals">
          <div><dt>Logical</dt><dd>{signedBytes(row.logicalDelta)}</dd></div>
          <div><dt>Allocated</dt><dd>{signedBytes(row.allocatedDelta)}</dd></div>
        </dl>
      </li>)}
    </ul>}
    {(cursors.length > 1 || page?.nextCursor != null) && <nav className="pagination" aria-label="Change pages">
      <button disabled={cursors.length === 1 || opening} onClick={() => changePage(cursors.slice(0, -1))}>Previous</button>
      <span>Page {number.format(cursors.length)}</span>
      <button disabled={page?.nextCursor == null || opening} onClick={() => changePage([...cursors, page!.nextCursor!])}>Next</button>
    </nav>}
  </section>;
}

function ScanQueryPanel({ mode, excluded, ...actions }: QueryActions & {
  mode: ScanQueryMode;
  excluded: number;
}) {
  const [search, setSearch] = useState<{ query: SearchQuery; attempt: number } | null>(null);
  const [problem, setProblem] = useState("");
  const activeQuery = mode === "diagnostics" ? diagnostics : search?.query;

  return (
    <section className="contents" aria-labelledby="scan-query">
      <h1 id="scan-query">{mode === "diagnostics" ? "Errors & skipped" : "Search this scan"}</h1>
      {mode === "search" ? (
        <form className="query-form" aria-label="Search filters" onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const minimumBytes = String(fields.get("minimumBytes") ?? "").trim();
          if (minimumBytes && (!/^\d{1,20}$/.test(minimumBytes) || BigInt(minimumBytes) > 18446744073709551615n)) {
            setProblem(errorText("invalidMinimumBytes"));
            return;
          }
          setProblem("");
          const query: SearchQuery = {
            mode: "search",
            name: String(fields.get("name") ?? ""),
            extension: String(fields.get("extension") ?? "").trim().replace(/^\./, ""),
            kind: (fields.get("kind") || null) as Node["kind"] | null,
            minimumBytes: minimumBytes || null,
          };
          setSearch((previous) => ({ query, attempt: (previous?.attempt ?? 0) + 1 }));
        }}>
          <label>Name contains<input name="name" type="search" autoFocus /></label>
          <label>Extension<input name="extension" type="text" placeholder="e.g. csv" /></label>
          <label>Kind<select name="kind">
            <option value="">Any kind</option>
            <option value="directory">Directory</option>
            <option value="file">File</option>
            <option value="symlink">Symbolic link</option>
            <option value="special">Special</option>
          </select></label>
          <label>Minimum file bytes<input name="minimumBytes" inputMode="numeric" /></label>
          <button className="primary" type="submit">Search</button>
        </form>
      ) : <p>{number.format(excluded)} excluded by scan rules. The list shows indexed errors and partial folders.</p>}
      {problem && <p className="alert" role="alert">{problem}</p>}
      {activeQuery && <IndexResults key={search?.attempt} {...actions} query={activeQuery} />}
    </section>
  );
}

function IndexResults({ scanId, selected, onSelect, navigate, query }: QueryActions & { query: IndexedQuery }) {
  const [cursors, setCursors] = useState([0]);
  const [page, setPage] = useState<QueryPage | null>(null);
  const [problem, setProblem] = useState("");
  const [opening, setOpening] = useState(false);
  const jump = useRef<AbortController | null>(null);
  const cursor = cursors.at(-1)!;

  useEffect(() => {
    let active = true;
    explorer.query(scanId, query, cursor, pageSize).then((result) => {
      if (active) setPage(result);
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, query, cursor]);

  useEffect(() => () => jump.current?.abort(), []);

  function changePage(next: number[]) {
    setPage(null);
    setProblem("");
    setCursors(next);
  }

  async function openLocation(entry: Node) {
    const directoryId = entry.kind === "directory" ? entry.id : entry.parentId;
    if (directoryId === null) return;
    const request = new AbortController();
    jump.current = request;
    setOpening(true);
    setProblem("");
    try {
      const trail = await explorer.directoryTrail(scanId, directoryId);
      if (!request.signal.aborted) navigate(trail, entry);
    } catch (error) {
      if (!request.signal.aborted) setProblem(errorText(error));
    } finally {
      if (!request.signal.aborted) setOpening(false);
    }
  }

  return <>
    {problem && <p className="alert" role="alert">{problem}</p>}
    {!page ? (!problem && <p role="status">Loading results…</p>) : page.items.length === 0 ? (
      <p role="status">{query.mode === "diagnostics" ? "No indexed errors or partial folders." : "No indexed entries match these filters."}</p>
    ) : (
      <ul className="query-results" aria-label={query.mode === "diagnostics" ? "Scan diagnostics" : query.mode === "fileType" ? "Files in this group" : "Search results"}>
        {page.items.map((entry) => <li key={entry.id}>
          <div className="query-result">
            <button className="entry" aria-pressed={selected.id === entry.id} onClick={() => onSelect(entry)}>{entry.name}</button>
            <button disabled={opening} aria-label={`Go to location of ${entry.name}`} onClick={() => void openLocation(entry)}>Go to location</button>
          </div>
          <p className="path">{entry.path}</p>
          {query.mode === "diagnostics" && <p>{entry.error ? errorText(entry.error) : "Partial folder"}</p>}
        </li>)}
      </ul>
    )}
    {(cursors.length > 1 || page?.nextCursor != null) && <nav className="pagination" aria-label="Result pages">
      <button disabled={opening || cursors.length === 1} onClick={() => changePage(cursors.slice(0, -1))}>Previous</button>
      <span>Page {cursors.length}</span>
      <button disabled={opening || page?.nextCursor == null} onClick={() => {
        if (page?.nextCursor != null) changePage([...cursors, page.nextCursor]);
      }}>Next</button>
    </nav>}
  </>;
}

type DirectoryBranch = {
  items: Node[];
  nextOffset: number | null;
  loading: boolean;
  error: string;
};

function DirectoryTree({ scanId, root, trail, selected, onNavigate }: {
  scanId: string;
  root: Node;
  trail: Node[];
  selected: Node;
  onNavigate: (trail: Node[]) => void;
}) {
  const [expanded, setExpanded] = useState<Record<number, boolean>>(() => ({ [root.id]: true }));
  const [branches, setBranches] = useState<Record<number, DirectoryBranch>>({});
  const branchesRef = useRef(branches);
  branchesRef.current = branches;
  const inFlightRef = useRef(new Set<string>());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadBranch = useCallback((nodeId: number, offset: number) => {
    const key = `${nodeId}:${offset}`;
    if (inFlightRef.current.has(key)) return;
    inFlightRef.current.add(key);
    setBranches((prev) => ({
      ...prev,
      [nodeId]: {
        items: offset === 0 ? [] : (prev[nodeId]?.items ?? []),
        nextOffset: prev[nodeId]?.nextOffset ?? null,
        loading: true,
        error: "",
      },
    }));
    explorer.directories(scanId, nodeId, offset, directoryPageSize, directorySort).then(
      (result) => {
        inFlightRef.current.delete(key);
        if (!mountedRef.current) return;
        setBranches((prev) => {
          const existing = offset === 0 ? [] : (prev[nodeId]?.items ?? []);
          const seen = new Set(existing.map((item) => item.id));
          const merged = [...existing, ...result.items.filter((item) => !seen.has(item.id))];
          return {
            ...prev,
            [nodeId]: {
              items: merged,
              nextOffset: result.nextOffset,
              loading: false,
              error: "",
            },
          };
        });
      },
      (error) => {
        inFlightRef.current.delete(key);
        if (!mountedRef.current) return;
        setBranches((prev) => ({
          ...prev,
          [nodeId]: {
            items: prev[nodeId]?.items ?? [],
            nextOffset: prev[nodeId]?.nextOffset ?? null,
            loading: false,
            error: errorText(error),
          },
        }));
      },
    );
  }, [scanId]);

  useEffect(() => {
    const toExpand = trail.filter((item) => item.hasSubdirectories);
    if (toExpand.length === 0) return;
    setExpanded((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const item of toExpand) {
        if (!next[item.id]) {
          next[item.id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    for (const item of toExpand) {
      if (!branchesRef.current[item.id]) {
        loadBranch(item.id, 0);
      }
    }
  }, [trail, loadBranch]);

  function toggleBranch(node: Node) {
    const nextOpen = !expanded[node.id];
    setExpanded((prev) => ({ ...prev, [node.id]: nextOpen }));
    if (nextOpen && node.hasSubdirectories && !branchesRef.current[node.id]) {
      loadBranch(node.id, 0);
    }
  }

  const currentFolderId = trail.at(-1)?.id;
  const trailChildByParent = new Map<number, Node>();
  for (let index = 0; index + 1 < trail.length; index++) {
    trailChildByParent.set(trail[index].id, trail[index + 1]);
  }

  function renderNode(node: Node, nodeTrail: Node[]) {
    const isExpanded = Boolean(expanded[node.id]);
    const branch = branches[node.id];
    const activeChild = trailChildByParent.get(node.id)
      ?? (selected.kind === "directory" && selected.parentId === node.id ? selected : undefined);
    const loadedItems = branch?.items ?? [];
    const visibleChildren = activeChild && !loadedItems.some((item) => item.id === activeChild.id)
      ? [...loadedItems, activeChild]
      : loadedItems;

    return (
      <li key={node.id}>
        <div className="tree-row">
          {node.hasSubdirectories ? (
            <button
              type="button"
              className="tree-toggle"
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.name}`}
              onClick={() => toggleBranch(node)}
            >
              {isExpanded ? "▾" : "▸"}
            </button>
          ) : (
            <span className="tree-spacer" aria-hidden="true" />
          )}
          <button
            type="button"
            className="entry"
            aria-current={currentFolderId === node.id ? "location" : undefined}
            data-selected={selected.id === node.id && currentFolderId !== node.id}
            onClick={() => onNavigate(nodeTrail)}
          >
            {node.name}
          </button>
        </div>
        {isExpanded && node.hasSubdirectories && (
          <ul className="tree">
            {visibleChildren.map((child) => renderNode(child, [...nodeTrail, child]))}
            {branch?.loading && <li className="tree-status">Loading folders…</li>}
            {branch?.error && <li className="alert" role="alert">{branch.error}</li>}
            {branch && branch.nextOffset !== null && !branch.loading && (
              <li>
                <button
                  type="button"
                  className="tree-more"
                  onClick={() => loadBranch(node.id, branch.nextOffset!)}
                >
                  Load more folders
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  }

  return (
    <aside className="directories" id="directory-tree" aria-label="Directory tree">
      <h2>Directories</h2>
      <ul className="tree tree-root">{renderNode(root, [root])}</ul>
    </aside>
  );
}

function Folder({ readTable, initialTable, scanId, folder, trail, sort, onSortChange, selected, onSelect, navigate, onKeyboardNavigate, mapOpen, toggleMap }: {
  scanId: string;
  readTable: Ref<() => TablePosition | undefined>;
  initialTable?: TablePosition;
  folder: Node;
  trail: Node[];
  sort: ChildSort;
  onSortChange: (sort: ChildSort) => void;
  selected: Node;
  onSelect: (entry: Node) => void;
  navigate: (trail: Node[]) => void;
  onKeyboardNavigate: (trail: Node[]) => void;
  mapOpen: boolean;
  toggleMap: () => void;
}) {
  const [request, setRequest] = useState<{ offset: number; revealId?: number; restore?: TablePosition }>(() => ({
    offset: initialTable?.offset ?? 0,
    restore: initialTable,
    revealId: !initialTable && selected.parentId === folder.id ? selected.id : undefined,
  }));
  const [page, setPage] = useState<Page | null>(null);
  const [problem, setProblem] = useState("");
  const tableScroll = useRef<HTMLDivElement>(null);
  const offset = page?.offset ?? request.offset;

  useEffect(() => {
    let active = true;
    explorer.children(scanId, folder.id, request.offset, pageSize, sort, request.revealId).then((result) => {
      if (active) setPage(result);
    }, (error) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [scanId, folder.id, request, sort]);

  useImperativeHandle(readTable, () => () => {
    if (!page) return request.restore;
    const { scrollTop = 0, scrollLeft = 0 } = tableScroll.current ?? {};
    return { offset: page.offset, scrollTop, scrollLeft };
  }, [page, request]);

  useLayoutEffect(() => {
    if (!page) return;
    if (request.restore) {
      tableScroll.current?.scrollTo(request.restore.scrollLeft, request.restore.scrollTop);
    } else if (request.revealId !== undefined) {
      revealTableRow(tableScroll.current, request.revealId);
    }
  }, [page, request]);

  function changePage(next: number) {
    setPage(null);
    setProblem("");
    setRequest({ offset: next });
  }

  function updateSort(next: ChildSort) {
    setPage(null);
    setProblem("");
    setRequest({ offset: 0 });
    onSortChange(next);
  }

  function selectFromMap(entry: Node) {
    onSelect(entry);
    if (page?.items.some(({ id }) => id === entry.id)) {
      revealTableRow(tableScroll.current, entry.id);
      return;
    }
    setPage(null);
    setProblem("");
    setRequest({ offset, revealId: entry.id });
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

  function handleKeys(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (!page?.items.length || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !(target instanceof HTMLElement) || !target.closest(".entry, #folder")) return;
    const focusedId = target.closest<HTMLElement>("[data-entry-id]")?.dataset.entryId;
    const index = page.items.findIndex((entry) => entry.id === (focusedId === undefined ? selected.id : Number(focusedId)));
    if (event.key === "Enter" && page.items[index]?.kind === "directory") {
      event.preventDefault();
      onKeyboardNavigate([...trail, page.items[index]]);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? Math.min(index + 1, page.items.length - 1)
        : index < 0 ? page.items.length - 1 : Math.max(0, index - 1);
      const entry = page.items[next];
      onSelect(entry);
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-entry-id="${entry.id}"]`)?.focus();
    }
  }

  return (
    <section className="contents folder-contents" aria-labelledby="folder" onKeyDown={handleKeys}>
      <div className="contents-header">
        <h1 id="folder" tabIndex={-1}>{folder.name}</h1>
        <div className="folder-actions">
          <label className="sort-toggle">
            <input
              type="checkbox"
              checked={sort.directoriesFirst}
              onChange={(event) => updateSort({ ...sort, directoriesFirst: event.target.checked })}
            />
            Folders first
          </label>
          <button type="button" aria-pressed={mapOpen} aria-controls={mapOpen ? "storage-map" : undefined}
            onClick={toggleMap}>Storage map</button>
        </div>
      </div>
      {folder.partial && <p>Partial results · totals reflect observed entries.</p>}
      {mapOpen && <StorageMap scanId={scanId} folder={folder} selected={selected} onSelect={selectFromMap}
        onOpen={(entry) => onKeyboardNavigate([...trail, entry])} describeError={errorText} />}
      {problem ? <p className="alert" role="alert">{problem}</p> : !page ? <p>Loading entries…</p> :
        page.items.length === 0 ? <p>{folder.partial ? "No entries were indexed here." : "No entries in this view."}</p> :
        <div className="table-scroll" ref={tableScroll}><table>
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
            <tr key={entry.id} data-selected={selected.id === entry.id} onClick={(event) => {
              onSelect(entry);
              event.currentTarget.querySelector<HTMLButtonElement>(".entry")?.focus({ preventScroll: true });
            }}
              onDoubleClick={entry.kind === "directory" ? () => navigate([...trail, entry]) : undefined}>
              <td><button className="entry" data-entry-id={entry.id} aria-pressed={selected.id === entry.id}>{entry.name}</button></td>
              <td><span className={`kind-icon kind-${entry.kind}`} aria-hidden="true" />{entry.kind}</td>
              <SizeCell entry={entry} total={folder.descendantBytes} />
              <td className="timestamp">{timestamp(entry.modifiedSeconds)}</td>
              <td>{entry.kind === "directory" && <button aria-label={`Enter ${entry.name}`}
                onClick={(event) => { event.stopPropagation(); navigate([...trail, entry]); }}>Enter</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>}
      {(offset > 0 || page?.nextOffset != null) && <nav className="pagination" aria-label="Entry pages">
        <button disabled={!page || offset === 0} onClick={() => changePage(offset - pageSize)}>Previous</button>
        <span>Page {offset / pageSize + 1}</span>
        <button disabled={page?.nextOffset == null} onClick={() => { if (page?.nextOffset != null) changePage(page.nextOffset); }}>Next</button>
      </nav>}
    </section>
  );
}

function revealTableRow(scroller: HTMLDivElement | null, id: number) {
  const row = scroller?.querySelector<HTMLButtonElement>(`[data-entry-id="${id}"]`)?.closest("tr");
  if (!scroller || !row || scroller.scrollHeight <= scroller.clientHeight) return;
  const bounds = row.getBoundingClientRect();
  const viewport = scroller.getBoundingClientRect();
  const headerHeight = scroller.querySelector("thead")?.getBoundingClientRect().height ?? 0;
  const top = viewport.top + headerHeight;
  if (bounds.top < top) scroller.scrollTop += bounds.top - top;
  else if (bounds.bottom > viewport.bottom) scroller.scrollTop += bounds.bottom - viewport.bottom;
}

function SizeCell({ entry, total }: { entry: Node; total: string | null }) {
  const value = entry.descendantBytes ?? entry.logicalBytes;
  if (value === null) return <td>Unavailable</td>;
  const count = BigInt(value);
  const parent = BigInt(total ?? "0");
  const proportion = parent > 0n ? Number((count * 1000n + parent / 2n) / parent) / 10 : null;
  const share = proportion === null ? null : proportion === 0 && count > 0n ? "<0.1%" : `${fractions.format(proportion)}%`;
  const exact = `${entry.partial ? "≥ " : ""}${bytes(value)}`;
  return <td className="size-cell" title={share ? `${exact} · ${share} of observed folder total` : exact}>
    <span>{entry.partial && "≥ "}{compactBytes(count)}</span>
    {proportion !== null && <progress max={100} value={proportion} aria-label={`${share} of observed folder total`} />}
  </td>;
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
    <aside className="inspector" id="inspector-pane" aria-labelledby="inspector">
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
          <dt>Descendant allocated bytes</dt><dd title="Counts each hard-linked file once within this folder">
            {entry.allocatedPartial && entry.allocatedBytes !== null && "≥ "}{bytes(entry.allocatedBytes)}
          </dd>
        </> : <>
          <dt>Logical bytes</dt><dd>{bytes(entry.logicalBytes)}</dd>
          <dt>Allocated bytes</dt><dd>{bytes(entry.allocatedBytes)}</dd>
        </>}
        <dt>Modified</dt><dd>{timestamp(entry.modifiedSeconds)}</dd>
        <dt>Created</dt><dd>{timestamp(entry.createdSeconds)}</dd>
        <dt>Accessed</dt><dd>{timestamp(entry.accessedSeconds)}</dd>
        <dt>Permissions / attributes</dt><dd>{entry.permissions}</dd>
        {entry.fileIdentity && <><dt>File identity</dt><dd>{entry.fileIdentity}</dd></>}
        <dt>Scan completeness</dt><dd>{entry.partial ? "Partial" : "Complete within scan options"}</dd>
        {entry.error && <><dt>Scan error</dt><dd>{errorText(entry.error)}</dd></>}
      </dl>
    </aside>
  );
}
