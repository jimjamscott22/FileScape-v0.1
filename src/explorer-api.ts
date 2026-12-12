import { invoke, isTauri } from "@tauri-apps/api/core";

export type ScanOptions = { includeHidden: boolean; stayOnFilesystem: boolean; excludedNames: string[] };
export type SortField = "scanOrder" | "name" | "size" | "kind" | "modified";
export type SortDirection = "asc" | "desc";
export type ChildSort = { field: SortField; direction: SortDirection; directoriesFirst: boolean };
export const defaultSort: ChildSort = { field: "size", direction: "desc", directoriesFirst: false };
export const directorySort: ChildSort = { field: "name", direction: "asc", directoriesFirst: false };

export type Root = { token: string; path: string };
export type Node = {
  id: number;
  parentId: number | null;
  name: string;
  path: string;
  kind: "directory" | "file" | "symlink" | "special";
  logicalBytes: string | null;
  allocatedBytes: string | null;
  descendantBytes: string | null;
  modifiedSeconds: string | null;
  createdSeconds: string | null;
  accessedSeconds: string | null;
  permissions: string;
  fileIdentity: string | null;
  childCount: number;
  hasSubdirectories: boolean;
  partial: boolean;
  error: string | null;
};
export type Progress = {
  entries: number;
  logicalBytes: string;
  errors: number;
  excluded: number;
  lastError: string | null;
};
export type Status = {
  phase: "scanning" | "completed" | "canceled" | "failed";
  progress: Progress;
  rootId: number | null;
  elapsedMs: number;
  error: string | null;
};
export type Page = { items: Node[]; nextOffset: number | null };

const native = {
  choose: () => invoke<Root | null>("choose_scan_root"),
  start: (rootToken: string, options: ScanOptions) => invoke<string>("start_scan", { rootToken, options }),
  status: (scanId: string) => invoke<Status>("get_scan_status", { scanId }),
  cancel: (scanId: string) => invoke<void>("cancel_scan", { scanId }),
  children: (scanId: string, nodeId: number, offset: number, limit: number, sort: ChildSort = defaultSort) =>
    invoke<Page>("get_children", { scanId, nodeId, offset, limit, sort }),
  directories: (scanId: string, nodeId: number, offset: number, limit: number, sort: ChildSort = directorySort) =>
    invoke<Page>("get_directories", { scanId, nodeId, offset, limit, sort }),
  details: (scanId: string, nodeId: number) => invoke<Node>("get_node_details", { scanId, nodeId }),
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
    allocatedBytes: null,
    descendantBytes: null,
    modifiedSeconds,
    createdSeconds: null,
    accessedSeconds: null,
    permissions: bytes === undefined ? "0755" : "0644",
    fileIdentity: null,
    childCount: 0, hasSubdirectories: false, partial: false, error: null,
  };
}
const fixtures = [
  demoNode(0, null, "", undefined, "1764547200"),
  demoNode(1, 0, "/Projects", undefined, "1764547200"),
  demoNode(2, 0, "/Notes", undefined, "1764460800"),
  demoNode(3, 0, "/.preferences", "128", "1764374400"),
  demoNode(4, 1, "/Projects/README.md", "1459", "1764460800"),
  demoNode(5, 1, "/Projects/data.csv", "9007199254740993", "1764547200"),
  demoNode(6, 2, "/Notes/filesystem.txt", "312", "1764460800"),
  demoNode(7, 2, "/Notes/empty.txt", "0", "1764374400"),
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
let demoJob: { id: string; started: number; canceledAt: number | null; nodes: Node[] } | undefined;
function jobFor(id: string) {
  if (demoJob?.id !== id) throw new Error("Unknown scan");
  return demoJob;
}

const demo: typeof native = {
  choose: async () => ({ token: "demo", path: demoPath }),
  start: async (_token, options) => {
    if (options.excludedNames.length > 64 || options.excludedNames.some((name) => new TextEncoder().encode(name).length > 1024 || name.includes("/") || name.includes("\\") || name.includes("\0"))) {
      throw new Error("Enter up to 64 plain entry names, without path separators");
    }
    const excluded = new Set<number>();
    const nodes = fixtures.filter((node) => {
      const skip = node.parentId !== null && (excluded.has(node.parentId)
        || options.excludedNames.includes(node.name)
        || (!options.includeHidden && node.name.startsWith(".")));
      if (skip) excluded.add(node.id);
      return !skip;
    });
    demoJob = {
      id: String(++demoSequence), started: performance.now(), canceledAt: null,
      nodes,
    };
    return demoJob.id;
  },
  status: async (id) => {
    const job = jobFor(id);
    const elapsedMs = Math.min(1600, (job.canceledAt ?? performance.now()) - job.started);
    const phase = elapsedMs >= 1600 ? "completed" : job.canceledAt !== null ? "canceled" : "scanning";
    const indexed = Math.max(1, Math.ceil(job.nodes.length * elapsedMs / 1600));
    const nodes = job.nodes.slice(0, indexed);
    return {
      phase, elapsedMs, rootId: phase === "scanning" ? null : 0, error: null,
      progress: {
        entries: nodes.length, excluded: fixtures.length - job.nodes.length, errors: 0, lastError: null,
        logicalBytes: nodes.reduce((total, node) => total + BigInt(node.logicalBytes ?? 0), 0n).toString(),
      },
    };
  },
  cancel: async (id) => {
    const job = jobFor(id);
    job.canceledAt ??= performance.now();
  },
  children: async (id, nodeId, offset, limit, sort = defaultSort) => {
    const nodes = await demoIndex(id);
    const entries = nodes
      .filter((node) => node.parentId === nodeId)
      .sort((a, b) => compareDemoNodes(a, b, sort));
    return { items: entries.slice(offset, offset + limit), nextOffset: offset + limit < entries.length ? offset + limit : null };
  },
  directories: async (id, nodeId, offset, limit, sort = directorySort) => {
    const nodes = await demoIndex(id);
    const entries = nodes
      .filter((node) => node.parentId === nodeId && node.kind === "directory")
      .sort((a, b) => compareDemoNodes(a, b, sort));
    return { items: entries.slice(offset, offset + limit), nextOffset: offset + limit < entries.length ? offset + limit : null };
  },
  details: async (id, nodeId) => {
    const node = (await demoIndex(id)).find((item) => item.id === nodeId);
    if (!node) throw new Error("Unknown entry");
    return node;
  },
};

async function demoIndex(id: string) {
  const status = await demo.status(id);
  return jobFor(id).nodes.slice(0, status.progress.entries).map((node, _, indexed) => ({
    ...node,
    childCount: indexed.filter((entry) => entry.parentId === node.id).length,
    hasSubdirectories: indexed.some((entry) => entry.parentId === node.id && entry.kind === "directory"),
    descendantBytes: node.kind === "directory"
      ? indexed.filter((entry) => entry.path.startsWith(node.path + "/"))
        .reduce((sum, entry) => sum + BigInt(entry.logicalBytes ?? 0), 0n).toString()
      : null,
    partial: status.phase === "canceled" && node.kind === "directory",
  }));
}

export const demoMode = !isTauri();
export const explorer = demoMode ? demo : native;
