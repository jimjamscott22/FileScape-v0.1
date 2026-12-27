import { useEffect, useRef, useState } from "react";
import { explorer, type Node } from "./explorer-api";
import { bytes, compactBytes } from "./format-bytes";

const tileLimit = 16;
const counts = new Intl.NumberFormat();

type Tile = { entry: Node | null; size: bigint };
type Box = { x: number; y: number; width: number; height: number };
type PlacedTile = Tile & Box;

function partition(tiles: Tile[], size: bigint, box: Box): PlacedTile[] {
  if (tiles.length === 1) return [{ ...tiles[0], ...box }];

  let split = 1;
  let sizeBefore = tiles[0].size;
  while (split < tiles.length - 1 && (sizeBefore + tiles[split].size) * 2n <= size) {
    sizeBefore += tiles[split].size;
    split += 1;
  }
  const fraction = Number(sizeBefore) / Number(size);
  const before = { ...box };
  const after = { ...box };
  if (box.width >= box.height) {
    before.width *= fraction;
    after.x += before.width;
    after.width -= before.width;
  } else {
    before.height *= fraction;
    after.y += before.height;
    after.height -= before.height;
  }
  return [
    ...partition(tiles.slice(0, split), sizeBefore, before),
    ...partition(tiles.slice(split), size - sizeBefore, after),
  ];
}

export function StorageMap({ scanId, folder, selected, onSelect, onOpen, describeError }: {
  scanId: string;
  folder: Node;
  selected: Node;
  onSelect: (entry: Node) => void;
  onOpen: (entry: Node) => void;
  describeError: (error: unknown) => string;
}) {
  const [entries, setEntries] = useState<Node[] | null>(null);
  const [problem, setProblem] = useState("");
  const size = BigInt(folder.descendantBytes ?? "0");

  useEffect(() => {
    if (size === 0n) return;
    let active = true;
    explorer.children(scanId, folder.id, 0, tileLimit).then((page) => {
      if (active) setEntries(page.items);
    }, (error) => { if (active) setProblem(describeError(error)); });
    return () => { active = false; };
  }, [scanId, folder.id, size, describeError]);

  const openable = selected.parentId === folder.id && selected.kind === "directory";
  return (
    <section className="storage-map" id="storage-map" aria-labelledby="storage-map-heading">
      <header className="storage-map-header">
        <h2 id="storage-map-heading">Logical storage by entry</h2>
        <div className="storage-map-actions">
          <span title={bytes(folder.descendantBytes)}>{folder.partial && "≥ "}{compactBytes(size)}</span>
          {openable && <button className="storage-map-open" onClick={() => onOpen(selected)}
            aria-label={`Open ${selected.name} from storage map`}>Open folder</button>}
        </div>
      </header>
      {size === 0n ? <p role="status">No logical bytes were indexed in this folder.</p>
        : problem ? <p className="alert" role="alert">{problem}</p>
        : entries === null ? <p role="status">Loading storage map…</p>
        : <Treemap scanId={scanId} folderId={folder.id} describeError={describeError} entries={entries} folderSize={size} childCount={folder.childCount} selectedId={selected.id}
            onSelect={onSelect} onOpen={onOpen} />}
    </section>
  );
}

function Treemap({ scanId, folderId, describeError, entries, folderSize, childCount, selectedId, onSelect, onOpen }: {
  scanId: string;
  folderId: number;
  describeError: (error: unknown) => string;
  entries: Node[];
  folderSize: bigint;
  childCount: number;
  selectedId: number;
  onSelect: (entry: Node) => void;
  onOpen: (entry: Node) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 600, height: 220 });

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width > 0 && height > 0) setBounds({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const tiles: Tile[] = [];
  let shown = 0n;
  for (const entry of entries) {
    const size = BigInt(entry.descendantBytes ?? entry.logicalBytes ?? "0");
    // Very small rectangles are unreadable and remain available in the table.
    if (size * 50n < folderSize) break;
    tiles.push({ entry, size });
    shown += size;
  }
  const visibleCount = tiles.length;
  const otherCount = childCount - tiles.length;
  if (folderSize > shown) tiles.push({ entry: null, size: folderSize - shown });
  tiles.sort((a, b) => a.size === b.size ? 0 : a.size > b.size ? -1 : 1);
  // A saturated folder total can be smaller than the sum of its indexed children.
  const scale = shown > folderSize ? shown : folderSize;
  const placed = partition(tiles, scale, { x: 0, y: 0, ...bounds });

  return <>
    <div className="storage-tiles" ref={container} role="group" aria-label="Storage map tiles">
      {placed.map(({ entry, size, x, y, width, height }) => {
        if (width <= 0 || height <= 0) return null;
        const name = entry?.name ?? "Other";
        const exactSize = `${entry?.partial ? "≥ " : ""}${bytes(size.toString())}`;
        const style = {
          left: `${x / bounds.width * 100}%`, top: `${y / bounds.height * 100}%`,
          width: `${width / bounds.width * 100}%`, height: `${height / bounds.height * 100}%`,
        };
        const label = width >= 55 && height >= 28 && <span className="storage-tile-label">
          <strong>{name}</strong>
          {width >= 75 && height >= 54 && <span>{entry?.partial && "≥ "}{compactBytes(size)}</span>}
        </span>;
        return entry ? (
          <button key={entry.id} className={`storage-tile storage-tile-${entry.kind}`} style={style}
            aria-label={`${name}, ${entry.kind}, ${exactSize}`} aria-pressed={selectedId === entry.id}
            title={`${name} · ${exactSize}`} onClick={() => onSelect(entry)}
            onDoubleClick={entry.kind === "directory" ? () => onOpen(entry) : undefined}>{label}</button>
        ) : (
          <div key="other" className="storage-tile storage-tile-other" style={style} title={`Other entries · ${exactSize}`}>{label}</div>
        );
      })}
    </div>
    {otherCount > 0 && <p className="storage-map-note">{counts.format(otherCount)} {otherCount === 1 ? "additional entry" : "additional entries"} in the table.</p>}
    {otherCount > 0 && <details className="storage-more" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Other entries</summary>
      {expanded && <OtherEntries scanId={scanId} folderId={folderId} start={visibleCount} count={otherCount}
        selectedId={selectedId} onSelect={onSelect} onOpen={onOpen} describeError={describeError} />}
    </details>}
  </>;
}

function OtherEntries({ scanId, folderId, start, count, selectedId, onSelect, onOpen, describeError }: {
  scanId: string;
  folderId: number;
  start: number;
  count: number;
  selectedId: number;
  onSelect: (entry: Node) => void;
  onOpen: (entry: Node) => void;
  describeError: (error: unknown) => string;
}) {
  const [offset, setOffset] = useState(0);
  const [smaller, setSmaller] = useState<Node[] | null>(null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let active = true;
    setProblem("");
    setSmaller(null);
    // Use the same descending size order as the tiles, independent of table sorting.
    explorer.children(scanId, folderId, start + offset, tileLimit).then(page => {
      if (active) setSmaller(page.items);
    }, error => { if (active) setProblem(describeError(error)); });
    return () => { active = false; };
  }, [scanId, folderId, start, offset, describeError]);

  return <>
    {count > tileLimit && <nav aria-label="Other entry pages" className="storage-map-actions">
      <button disabled={!offset} onClick={() => setOffset(offset - tileLimit)}>Previous entries</button>
      <span>{counts.format(offset + 1)}–{counts.format(Math.min(offset + tileLimit, count))} of {counts.format(count)}</span>
      <button disabled={offset + tileLimit >= count} onClick={() => setOffset(offset + tileLimit)}>Next entries</button>
    </nav>}
    {problem ? <p role="alert">{problem}</p> : !smaller ? <p role="status">Loading entries…</p> :
      <div className="storage-list">
        {smaller.map(entry => {
          const size = entry.descendantBytes ?? entry.logicalBytes;
          const exact = (entry.partial ? "≥ " : "") + bytes(size);
          return <button key={entry.id} aria-pressed={entry.id === selectedId}
            title={entry.name + " · " + exact} onClick={() => onSelect(entry)}
            onDoubleClick={entry.kind === "directory" ? () => onOpen(entry) : undefined}>
            <span>{entry.name}</span> {exact}
          </button>;
        })}
      </div>}
  </>;
}
