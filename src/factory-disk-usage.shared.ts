import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

export type FactoryDiskCategory = "product" | "worktree" | "evidence" | "other";

export interface FactoryDiskUsage {
  state: "ready" | "unavailable" | "cancelled" | "incomplete";
  estimate: boolean;
  productBytes: number | null;
  worktreeBytes: number | null;
  evidenceBytes: number | null;
  otherBytes: number | null;
  totalBytes: number | null;
}

const EMPTY_BYTES = {
  product: 0,
  worktree: 0,
  evidence: 0,
  other: 0,
};

export function factoryDiskCategory(relativePath: string): FactoryDiskCategory {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (
    normalized === ".git/openkals-worktrees" ||
    normalized.startsWith(".git/openkals-worktrees/") ||
    normalized === ".openfactory/worktrees" ||
    normalized.startsWith(".openfactory/worktrees/")
  ) {
    return "worktree";
  }
  if (
    normalized === "test-evidence" ||
    normalized.startsWith("test-evidence/") ||
    normalized === "factory-host-evidence" ||
    normalized.startsWith("factory-host-evidence/") ||
    normalized === ".openfactory/evidence" ||
    normalized.startsWith(".openfactory/evidence/")
  ) {
    return "evidence";
  }
  if (normalized === ".openfactory" || normalized.startsWith(".openfactory/")) return "other";
  return "product";
}

export function summarizeFactoryDisk(input: {
  bytes: Record<FactoryDiskCategory, number>;
  unreadable: ReadonlySet<FactoryDiskCategory>;
  cancelled: boolean;
  unavailable: boolean;
}): FactoryDiskUsage {
  if (input.unavailable) {
    return {
      state: "unavailable",
      estimate: false,
      productBytes: null,
      worktreeBytes: null,
      evidenceBytes: null,
      otherBytes: null,
      totalBytes: null,
    };
  }
  const value = (category: FactoryDiskCategory): number | null => {
    if (input.unreadable.has(category) && input.bytes[category] === 0) return null;
    return input.bytes[category];
  };
  const productBytes = value("product");
  const worktreeBytes = value("worktree");
  const evidenceBytes = value("evidence");
  const otherBytes = value("other");
  const known = [productBytes, worktreeBytes, evidenceBytes, otherBytes].filter(
    (bytes): bytes is number => bytes !== null,
  );
  const incomplete = input.unreadable.size > 0;
  const totalBytes = incomplete ? null : known.reduce((sum, bytes) => sum + bytes, 0);
  let state: FactoryDiskUsage["state"] = "ready";
  if (input.cancelled) state = "cancelled";
  else if (incomplete) state = "incomplete";
  return {
    state,
    estimate: input.cancelled || incomplete,
    productBytes,
    worktreeBytes,
    evidenceBytes,
    otherBytes,
    totalBytes,
  };
}

export async function measureFactoryDisk(
  root: string,
  signal?: AbortSignal,
): Promise<FactoryDiskUsage> {
  const bytes = { ...EMPTY_BYTES };
  const unreadable = new Set<FactoryDiskCategory>();
  let cancelled = false;
  let visited = 0;
  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch {
    return summarizeFactoryDisk({ bytes, unreadable, cancelled: false, unavailable: true });
  }
  if (!rootStat.isDirectory()) {
    return summarizeFactoryDisk({ bytes, unreadable, cancelled: false, unavailable: true });
  }

  const pending = [root];
  while (pending.length > 0) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const directory = pending.pop();
    if (!directory) break;
    let names: string[];
    try {
      names = await readdir(directory);
    } catch {
      unreadable.add(factoryDiskCategory(path.relative(root, directory)));
      continue;
    }
    for (const name of names) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const absolute = path.join(directory, name);
      const relative = path.relative(root, absolute);
      if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
      let stat;
      try {
        stat = await lstat(absolute);
      } catch {
        unreadable.add(factoryDiskCategory(relative));
        continue;
      }
      const category = factoryDiskCategory(relative);
      if (stat.isSymbolicLink()) {
        bytes[category] += stat.size;
      } else if (stat.isDirectory()) {
        pending.push(absolute);
      } else if (stat.isFile()) {
        bytes[category] += stat.size;
      }
      visited += 1;
      if (visited % 32 === 0) {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    }
  }
  return summarizeFactoryDisk({ bytes, unreadable, cancelled, unavailable: false });
}
