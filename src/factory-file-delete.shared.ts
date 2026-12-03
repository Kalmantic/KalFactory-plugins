import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import {
  deleteFactoryFilesDecision,
  lexicalFactoryPathInsideRoot,
} from "./factory-storage-scan.shared";

export type FactoryDeleteReason =
  | "not_archived"
  | "outside_root"
  | "active_reference"
  | "missing_path"
  | "failed";

export interface FactoryDeleteTarget {
  factoryId: string;
  archived: boolean;
  cwd: string | null;
  activeReference: boolean;
}

export function factoryDeleteRoot(cwd: string): string | null {
  if (!path.isAbsolute(cwd)) return null;
  if (cwd.split(/[/\\]/).includes("..")) return null;
  const resolved = path.resolve(cwd);
  const parent = path.dirname(resolved);
  if (parent === resolved) return null;
  return parent;
}

export function planFactoryFileDeletion(input: { targets: readonly FactoryDeleteTarget[] }): {
  remove: Array<{ factoryId: string; cwd: string }>;
  untouched: Array<{ factoryId: string; reason: FactoryDeleteReason }>;
} {
  const remove: Array<{ factoryId: string; cwd: string }> = [];
  const untouched: Array<{ factoryId: string; reason: FactoryDeleteReason }> = [];
  const seen = new Set<string>();
  for (const target of input.targets) {
    if (seen.has(target.factoryId)) continue;
    seen.add(target.factoryId);
    if (!target.archived) {
      untouched.push({ factoryId: target.factoryId, reason: "not_archived" });
      continue;
    }
    if (target.activeReference) {
      untouched.push({ factoryId: target.factoryId, reason: "active_reference" });
      continue;
    }
    if (!target.cwd) {
      untouched.push({ factoryId: target.factoryId, reason: "missing_path" });
      continue;
    }
    const root = factoryDeleteRoot(target.cwd);
    if (!root) {
      untouched.push({ factoryId: target.factoryId, reason: "outside_root" });
      continue;
    }
    const decision = deleteFactoryFilesDecision({
      archived: true,
      cwd: target.cwd,
      approvedRoots: [root],
    });
    if (!decision.ok) {
      untouched.push({ factoryId: target.factoryId, reason: decision.reason });
      continue;
    }
    remove.push({ factoryId: target.factoryId, cwd: path.resolve(target.cwd) });
  }
  return { remove, untouched };
}

/** Removes a real directory. Symlinks are unlinked and their targets are not walked. */
export async function removeFactoryDirectory(cwd: string): Promise<void> {
  const root = path.resolve(cwd);
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Factory directory is not a real directory.");
  }
  await removeInside(root, root);
  await rmdir(root);
}

async function removeInside(root: string, directory: string): Promise<void> {
  const names = await readdir(directory);
  for (const name of names) {
    const absolute = path.resolve(directory, name);
    if (!lexicalFactoryPathInsideRoot(root, absolute)) continue;
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) {
      await unlink(absolute);
      continue;
    }
    if (stat.isDirectory()) {
      await removeInside(root, absolute);
      await rmdir(absolute);
      continue;
    }
    await unlink(absolute);
  }
}
