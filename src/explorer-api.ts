import { invoke, isTauri } from "@tauri-apps/api/core";

import type { ChangePage, ChangeRow, ChangeSort, ChildSort, FileTypePage, FileTypeRow, IndexedQuery, Node, Page, QueryPage, Root, ScanOptions, SortDirection, Status } from "./ipc.generated";

export type * from "./ipc.generated";
export type SearchQuery = Extract<IndexedQuery, { mode: "search" }>;

export const defaultSort: ChildSort = { field: "size", direction: "desc", directoriesFirst: false };
export const directorySort: ChildSort = { field: "name", direction: "asc", directoriesFirst: false };

const native = {
  choose: () => invoke<Root | null>("choose_scan_root"),
  prepareRescan: (scanId: string) => invoke<Root>("prepare_rescan", { scanId }),
  start: (rootToken: string, options: ScanOptions) => invoke<string>("start_scan", { rootToken, options }),
  status: (scanId: string) => invoke<Status>("get_scan_status", { scanId }),
  cancel: (scanId: string) => invoke<void>("cancel_scan", { scanId }),
  children: (scanId: string, nodeId: number, offset: number, limit: number, sort: ChildSort = defaultSort, revealId?: number) =>
    invoke<Page>("get_children", { scanId, nodeId, offset, limit, sort, revealId }),
  directories: (scanId: string, nodeId: number, offset: number, limit: number, sort: ChildSort = directorySort) =>
    invoke<Page>("get_directories", { scanId, nodeId, offset, limit, sort }),
  details: (scanId: string, nodeId: number) => invoke<Node>("get_node_details", { scanId, nodeId }),
  query: (scanId: string, query: IndexedQuery, cursor: number, limit: number) =>
    invoke<QueryPage>("query_index", { scanId, query, cursor, limit }),
  fileTypes: (scanId: string, cursor: number, limit: number) =>
    invoke<FileTypePage>("get_file_types", { scanId, cursor, limit }),
  changes: (scanId: string, filter: ChangeRow["kind"] | null, sort: ChangeSort, cursor: number, limit: number) =>
    invoke<ChangePage | null>("get_changes", { scanId, filter, sort, cursor, limit }),
  directoryTrail: (scanId: string, nodeId: number) => invoke<Node[]>("get_directory_trail", { scanId, nodeId }),
};

const demoPath = "/FileScape Demo";
function demoNode(
  id: number,
  parentId: number | null,
  relativePath: string,
  bytes?: string,
  modifiedSeconds = "1764547200",
): Node {
  const path = demoPath + relativePath;
  return {
    id, parentId, path, name: path.split("/").at(-1) ?? path,
    kind: bytes === undefined ? "directory" : "file",
    logicalBytes: bytes ?? null,
    allocatedBytes: bytes === undefined ? null : ((BigInt(bytes) + 4095n) / 4096n * 4096n).toString(),
    allocatedPartial: false,
    descendantBytes: null,
    modifiedSeconds,
    createdSeconds: null,
    accessedSeconds: null,
    permissions: bytes === undefined ? "0755" : "0644",
    fileIdentity: null,
    childCount: 0, hasSubdirectories: false, partial: false, error: null,
  };
}
const fixtures: Node[] = [
  demoNode(0, null, "", undefined, "1764547200"),
  demoNode(1, 0, "/Projects", undefined, "1764547200"),
  demoNode(2, 0, "/Notes", undefined, "1764460800"),
  demoNode(3, 0, "/.preferences", "128", "1764374400"),
  demoNode(4, 1, "/Projects/README.md", "1459", "1764460800"),
  { ...demoNode(5, 1, "/Projects/data.csv", "9007199254740993", "1764547200"), allocatedBytes: "134217728" },
  demoNode(6, 2, "/Notes/filesystem.txt", "312", "1764460800"),
  demoNode(7, 2, "/Notes/empty.txt", "0", "1764374400"),
  { ...demoNode(8, 2, "/Notes/Archive"), partial: true, error: "permissionDenied" },
  demoNode(9, 2, "/Notes/Reference"),
  { ...demoNode(10, 2, "/Notes/draft.pdf", "7340032"), allocatedBytes: "6291456" },
  demoNode(11, 2, "/Notes/field-recording.wav", "4194304"),
  demoNode(12, 2, "/Notes/reading-list.txt", "16384"),
  demoNode(13, 9, "/Notes/Reference/atlas.pdf", "8388608"),
  demoNode(14, 9, "/Notes/Reference/photos.zip", "4194304"),
];

const kindRank: Record<Node["kind"], number> = {
  directory: 0,
  file: 1,
  symlink: 2,
  special: 3,
};

function asciiLower(text: string) {
  return text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

function demoExtension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? asciiLower(name.slice(dot + 1)) : null;
}

function cmpCodePoints(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpName(a: string, b: string) {
  return cmpCodePoints(asciiLower(a), asciiLower(b)) || cmpCodePoints(a, b);
}

function cmpOptionalBigInt(a: string | null, b: string | null, direction: SortDirection) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const left = BigInt(a);
  const right = BigInt(b);
  const ord = left < right ? -1 : left > right ? 1 : 0;
  return direction === "asc" ? ord : -ord;
}

function compareDemoNodes(a: Node, b: Node, sort: ChildSort) {
  if (sort.directoriesFirst) {
    const aDir = a.kind === "directory" ? 0 : 1;
    const bDir = b.kind === "directory" ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
  }
  let primary = 0;
  switch (sort.field) {
    case "scanOrder":
      primary = sort.direction === "asc" ? a.id - b.id : b.id - a.id;
      break;
    case "name": {
      const ord = cmpName(a.name, b.name);
      primary = sort.direction === "asc" ? ord : -ord;
      break;
    }
    case "size":
      primary = cmpOptionalBigInt(
        a.descendantBytes ?? a.logicalBytes,
        b.descendantBytes ?? b.logicalBytes,
        sort.direction,
      );
      break;
    case "kind": {
      const ord = kindRank[a.kind] - kindRank[b.kind];
      primary = sort.direction === "asc" ? ord : -ord;
      break;
    }
    case "modified":
      primary = cmpOptionalBigInt(a.modifiedSeconds, b.modifiedSeconds, sort.direction);
      break;
  }
  return primary || cmpName(a.name, b.name) || a.id - b.id;
}

let demoSequence = 0;
type DemoJob = {
  id: string;
  started: number;
  canceledAt: number | null;
  nodes: Node[];
  excluded: number;
  scope: string;
  revised: boolean;
  comparison: Omit<ChangePage, "nextCursor"> | null;
};
let demoJob: DemoJob | undefined;
let publishedDemoJob: DemoJob | undefined;
let pendingDemoToken: string | null = null;

function stageDemoRoot(): Root {
  pendingDemoToken = String(++demoSequence);
  return { token: pendingDemoToken, path: demoPath };
}

function jobFor(id: string) {
  if (demoJob?.id === id) return demoJob;
  if (publishedDemoJob?.id === id) return publishedDemoJob;
  throw new Error("Unknown scan");
}

function compareDemoScans(before: Node[], after: Node[]): DemoJob["comparison"] {
  const previous = new Map(before.filter((entry) => entry.kind === "file").map((entry) => [entry.path, entry]));
  const items: ChangeRow[] = [];
  for (const entry of after) {
    if (entry.kind !== "file") continue;
    const prior = previous.get(entry.path);
    previous.delete(entry.path);
    const logical = BigInt(entry.logicalBytes!) - BigInt(prior?.logicalBytes ?? 0);
    const allocated = BigInt(entry.allocatedBytes!) - BigInt(prior?.allocatedBytes ?? 0);
    if (!prior || logical !== 0n || allocated !== 0n) {
      items.push({
        kind: prior ? "resized" : "added",
        path: entry.path, nodeId: entry.id,
        logicalDelta: logical.toString(), allocatedDelta: allocated.toString(),
      });
    }
  }
  for (const entry of previous.values()) {
    items.push({
      kind: "removed", path: entry.path, nodeId: null,
      logicalDelta: (-BigInt(entry.logicalBytes!)).toString(),
      allocatedDelta: (-BigInt(entry.allocatedBytes!)).toString(),
    });
  }
  const partial = [...before, ...after].some((entry) => entry.partial);
  const totalDelta = (field: "logicalBytes" | "allocatedBytes") => {
    const sum = (nodes: Node[]) => nodes.reduce((total, entry) => total + BigInt(entry[field] ?? 0), 0n);
    return partial ? null : (sum(after) - sum(before)).toString();
  };
  return {
    items,
    summary: { total: items.length, partial, logicalDelta: totalDelta("logicalBytes"), allocatedDelta: totalDelta("allocatedBytes") },
  };
}

const demo: typeof native = {
  choose: async () => stageDemoRoot(),
  prepareRescan: async (id) => {
    if (publishedDemoJob?.id !== id) throw new Error("Unknown scan");
    return stageDemoRoot();
  },
  start: async (token, options) => {
    if (demoJob && (await demo.status(demoJob.id)).phase === "scanning") throw new Error("A scan is already running");
    if (token !== pendingDemoToken) throw new Error("Choose the folder again before scanning");
    if (options.excludedNames.length > 64 || options.excludedNames.some((name) => !name || new TextEncoder().encode(name).length > 1024 || name.includes("/") || name.includes("\\") || name.includes("\0"))) {
      throw new Error("Enter up to 64 plain entry names, without path separators");
    }
    const scope = JSON.stringify([options.includeHidden, options.stayOnFilesystem, [...new Set(options.excludedNames)].sort()]);
    const baseline = publishedDemoJob?.scope === scope && publishedDemoJob.canceledAt === null ? publishedDemoJob : undefined;
    const revised = baseline ? !baseline.revised : false;
    const entries = revised ? [
      ...fixtures.filter((node) => node.id !== 7).map((node) => node.id === 5
        ? { ...node, logicalBytes: "9007199259983873", allocatedBytes: "134221824" }
        : node.id === 11 ? demoNode(11, 2, "/Notes/field-recording.wav", "1048576") : node),
      demoNode(15, 1, "/Projects/export.zip", "2097152"),
    ] : fixtures;
    const excluded = new Set<number>();
    const nodes = entries.filter((node) => {
      const skip = node.parentId !== null && (excluded.has(node.parentId)
        || options.excludedNames.includes(node.name)
        || (!options.includeHidden && node.name.startsWith(".")));
      if (skip) excluded.add(node.id);
      return !skip;
    });
    pendingDemoToken = null;
    demoJob = {
      id: token, started: performance.now(), canceledAt: null,
      nodes, excluded: excluded.size, scope, revised,
      comparison: baseline ? compareDemoScans(baseline.nodes, nodes) : null,
    };
    return demoJob.id;
  },
  status: async (id) => {
    const job = jobFor(id);
    const elapsedMs = Math.min(1600, (job.canceledAt ?? performance.now()) - job.started);
    const phase = elapsedMs >= 1600 ? "completed" : job.canceledAt !== null ? "canceled" : "scanning";
    if (job === demoJob && (phase === "completed" || (phase === "canceled" && !publishedDemoJob))) {
      publishedDemoJob = job;
    }
    const indexed = Math.max(1, Math.ceil(job.nodes.length * elapsedMs / 1600));
    const nodes = job.nodes.slice(0, indexed);
    const parentId = nodes.at(-1)?.parentId ?? 0;
    const failures = nodes.filter((entry) => entry.error !== null);
    return {
      phase, elapsedMs, rootId: phase !== "scanning" && job === publishedDemoJob ? 0 : null, error: null,
      lastDirectory: phase === "scanning" ? nodes.find((node) => node.id === parentId)?.path ?? null : null,
      progress: {
        entries: nodes.length, excluded: job.excluded,
        errors: failures.length, lastError: failures.at(-1)?.error ?? null,
        logicalBytes: nodes.reduce((total, node) => total + BigInt(node.logicalBytes ?? 0), 0n).toString(),
      },
    };
  },
  cancel: async (id) => {
    const job = jobFor(id);
    if ((await demo.status(id)).phase === "scanning") job.canceledAt = performance.now();
  },
  children: async (id, nodeId, offset, limit, sort = defaultSort, revealId) => {
    const nodes = await demoIndex(id);
    const entries = nodes
      .filter((node) => node.parentId === nodeId)
      .sort((a, b) => compareDemoNodes(a, b, sort));
    if (revealId !== undefined) {
      const index = entries.findIndex((entry) => entry.id === revealId);
      if (index < 0) throw new Error("This entry or page is unavailable");
      offset = Math.floor(index / limit) * limit;
    }
    return { items: entries.slice(offset, offset + limit), offset, nextOffset: offset + limit < entries.length ? offset + limit : null };
  },
  directories: async (id, nodeId, offset, limit, sort = directorySort) => {
    const nodes = await demoIndex(id);
    const entries = nodes
      .filter((node) => node.parentId === nodeId && node.kind === "directory")
      .sort((a, b) => compareDemoNodes(a, b, sort));
    return { items: entries.slice(offset, offset + limit), offset, nextOffset: offset + limit < entries.length ? offset + limit : null };
  },
  details: async (id, nodeId) => {
    const node = (await demoIndex(id)).find((item) => item.id === nodeId);
    if (!node) throw new Error("Unknown entry");
    return node;
  },
  query: async (id, query, cursor, limit) => {
    const nodes = await demoIndex(id);
    const entries = nodes.filter((entry) => {
      if (entry.id < cursor) return false;
      if (query.mode === "diagnostics") return entry.error !== null || (entry.kind === "directory" && entry.partial);
      if (query.mode === "fileType") {
        if (entry.kind !== "file") return false;
        const suffix = demoExtension(entry.name);
        return query.fileType.kind === "extension" ? suffix === query.fileType.suffix :
          query.fileType.kind === "noExtension" && suffix === null;
      }
      if (entry.parentId === null || (query.kind !== null && query.kind !== entry.kind)) return false;
      if (query.minimumBytes !== null && (entry.logicalBytes === null || BigInt(entry.logicalBytes) < BigInt(query.minimumBytes))) {
        return false;
      }
      const name = asciiLower(entry.name);
      const dot = name.lastIndexOf(".");
      return name.includes(asciiLower(query.name)) && (!query.extension || (dot > 0 && name.slice(dot + 1) === asciiLower(query.extension)));
    });
    return { items: entries.slice(0, limit), nextCursor: entries[limit]?.id ?? null };
  },
  fileTypes: async (id, cursor, limit) => {
    const nodes = await demoIndex(id);
    const totals = new Map<string | null, { files: number; bytes: bigint }>();
    for (const entry of nodes) {
      if (entry.kind !== "file") continue;
      const suffix = demoExtension(entry.name);
      const total = totals.get(suffix) ?? { files: 0, bytes: 0n };
      total.files++;
      total.bytes += BigInt(entry.logicalBytes ?? 0);
      totals.set(suffix, total);
    }
    const sorted = [...totals].sort(([aSuffix, a], [bSuffix, b]) =>
      a.bytes > b.bytes ? -1 : a.bytes < b.bytes ? 1 :
        aSuffix === null ? 1 : bSuffix === null ? -1 : cmpCodePoints(aSuffix, bSuffix));
    const end = cursor + limit;
    const items = sorted.slice(cursor, end).map(([suffix, total]): FileTypeRow => ({
      fileType: suffix === null ? { kind: "noExtension" } : { kind: "extension", suffix },
      files: total.files,
      logicalBytes: total.bytes.toString(),
    }));
    return { items, nextCursor: end < sorted.length ? end : null, partial: nodes[0]?.partial ?? false };
  },
  changes: async (id, filter, sort, cursor, limit) => {
    const comparison = jobFor(id).comparison;
    if (!comparison) return null;
    const magnitude = (row: ChangeRow) => {
      const value = sort === "logical" ? row.logicalDelta : row.allocatedDelta;
      if (value === null) return null;
      const count = BigInt(value);
      return (count < 0n ? -count : count).toString();
    };
    const items = comparison.items
      .filter((row) => filter === null || row.kind === filter)
      .sort((a, b) => cmpOptionalBigInt(magnitude(a), magnitude(b), "desc"));
    const end = cursor + limit;
    return { summary: comparison.summary, items: items.slice(cursor, end), nextCursor: end < items.length ? end : null };
  },
  directoryTrail: async (id, nodeId) => {
    const nodes = await demoIndex(id);
    let node = nodes.find((entry) => entry.id === nodeId);
    if (node?.kind !== "directory") throw new Error("Unknown directory");
    const trail: Node[] = [];
    while (node) {
      trail.push(node);
      const parentId: number | null = node.parentId;
      node = nodes.find((entry) => entry.id === parentId);
    }
    return trail.reverse();
  },
};

async function demoIndex(id: string) {
  const status = await demo.status(id);
  return jobFor(id).nodes.slice(0, status.progress.entries).map((node, _, indexed) => {
    if (node.kind !== "directory") return node;
    const children = indexed.filter((entry) => entry.parentId === node.id);
    const descendants = indexed.filter((entry) => entry.path.startsWith(node.path + "/"));
    let logical = 0n;
    const allocations = new Map<number | string, bigint>();
    let allocatedPartial = false;
    for (const entry of descendants) {
      if (entry.kind !== "file") continue;
      logical += BigInt(entry.logicalBytes ?? 0);
      if (entry.allocatedBytes === null) {
        allocatedPartial = true;
        continue;
      }
      const key = entry.fileIdentity ?? entry.id;
      const count = BigInt(entry.allocatedBytes);
      if (count > (allocations.get(key) ?? 0n)) allocations.set(key, count);
    }
    const partial = node.partial || status.phase === "canceled" || descendants.some((entry) => entry.partial);
    return {
      ...node,
      childCount: children.length,
      hasSubdirectories: children.some((entry) => entry.kind === "directory"),
      descendantBytes: logical.toString(),
      allocatedBytes: [...allocations.values()].reduce((total, value) => total + value, 0n).toString(),
      allocatedPartial: allocatedPartial || partial,
      partial,
    };
  });
}

export const demoMode = !isTauri();
export const explorer = demoMode ? demo : native;
