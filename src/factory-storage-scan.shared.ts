import path from "node:path";
import { FACTORY_LABEL_FACTORY_ID } from "./recovery/ledger-state.shared";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FactoryStorageInput {
  factoryId: string;
  name: string;
  lifecycle: string;
  ownership: "known" | "unknown";
  cwd: string | null;
  updatedAt: string | null;
  agentCount: number | null;
  workspaceCount: number | null;
  estimatedBytes: number | null;
}

export interface FactoryStorageRecord {
  factoryId: string;
  name: string;
  status: "delivered" | "stopped" | "needs_attention" | "running" | "damaged";
  selectable: boolean;
  selected: boolean;
  cwd: string | null;
  agentCount: number | null;
  workspaceCount: number | null;
  estimatedBytes: number | null;
  archived: boolean;
}

export interface FactoryStorageScan {
  suggested: FactoryStorageRecord[];
  keep: FactoryStorageRecord[];
}

function scanStatus(
  lifecycle: string,
  ownership: "known" | "unknown",
): FactoryStorageRecord["status"] {
  if (ownership === "unknown" || lifecycle === "damaged") return "damaged";
  if (lifecycle === "delivered_single_path") return "delivered";
  if (lifecycle === "archived" || lifecycle === "failed") return "stopped";
  if (lifecycle === "needs_attention") return "needs_attention";
  if (lifecycle === "running" || lifecycle === "forming" || lifecycle === "waiting_for_provider") {
    return "running";
  }
  return "needs_attention";
}

function olderThan(updatedAt: string | null, nowMs: number, days: number): boolean {
  if (!updatedAt) return false;
  const then = Date.parse(updatedAt);
  if (Number.isNaN(then)) return false;
  return nowMs - then >= days * DAY_MS;
}

export function classifyFactoryStorage(input: {
  nowMs: number;
  thresholdDays: number;
  records: readonly FactoryStorageInput[];
}): FactoryStorageScan {
  const suggested: FactoryStorageRecord[] = [];
  const keep: FactoryStorageRecord[] = [];
  for (const record of input.records) {
    const status = scanStatus(record.lifecycle, record.ownership);
    const terminal = status === "delivered" || status === "stopped";
    const selectable = terminal && record.ownership === "known" && record.cwd !== null;
    const row: FactoryStorageRecord = {
      factoryId: record.factoryId,
      name: record.name,
      status,
      selectable,
      selected: selectable && olderThan(record.updatedAt, input.nowMs, input.thresholdDays),
      cwd: record.cwd,
      agentCount: record.agentCount,
      workspaceCount: record.workspaceCount,
      estimatedBytes: record.estimatedBytes,
      archived: record.lifecycle === "archived",
    };
    if (terminal) suggested.push(row);
    else keep.push(row);
  }
  return { suggested, keep };
}

export function countFactoryAgents(
  agents: readonly { labels: Readonly<Record<string, string>> }[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const agent of agents) {
    const factoryId = agent.labels[FACTORY_LABEL_FACTORY_ID];
    if (!factoryId) continue;
    counts.set(factoryId, (counts.get(factoryId) ?? 0) + 1);
  }
  return counts;
}

export function ledgerWorkspaceCount(input: {
  sourceWorkspaceId: string | null;
  executionWorkspaceId: string | null;
}): number {
  const ids = new Set<string>();
  if (input.sourceWorkspaceId) ids.add(input.sourceWorkspaceId);
  if (input.executionWorkspaceId) ids.add(input.executionWorkspaceId);
  return ids.size;
}

export function lexicalFactoryPathInsideRoot(root: string, target: string): boolean {
  if (target.includes("\0") || root.includes("\0")) return false;
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return resolved === normalizedRoot || resolved.startsWith(rootWithSep);
}

export function partitionFactoryArchive(input: {
  factoryIds: readonly string[];
  records: readonly FactoryStorageRecord[];
}): {
  archive: FactoryStorageRecord[];
  untouched: Array<{ factoryId: string; reason: "not_selectable" | "unknown" }>;
} {
  const byId = new Map(input.records.map((record) => [record.factoryId, record]));
  const archive: FactoryStorageRecord[] = [];
  const untouched: Array<{ factoryId: string; reason: "not_selectable" | "unknown" }> = [];
  const seen = new Set<string>();
  for (const factoryId of input.factoryIds) {
    if (seen.has(factoryId)) continue;
    seen.add(factoryId);
    const row = byId.get(factoryId);
    if (!row) {
      untouched.push({ factoryId, reason: "unknown" });
      continue;
    }
    if (!row.selectable) {
      untouched.push({ factoryId, reason: "not_selectable" });
      continue;
    }
    archive.push(row);
  }
  return { archive, untouched };
}

export async function applyFactoryArchive(input: {
  factoryIds: readonly string[];
  records: readonly FactoryStorageRecord[];
  archiveOne: (factoryId: string) => Promise<void>;
}): Promise<{
  completed: string[];
  untouched: Array<{ factoryId: string; reason: "not_selectable" | "unknown" | "unchanged" }>;
}> {
  const decision = partitionFactoryArchive(input);
  const completed: string[] = [];
  const untouched: Array<{
    factoryId: string;
    reason: "not_selectable" | "unknown" | "unchanged";
  }> = [...decision.untouched];
  for (const row of decision.archive) {
    try {
      await input.archiveOne(row.factoryId);
      completed.push(row.factoryId);
    } catch {
      untouched.push({ factoryId: row.factoryId, reason: "unchanged" });
    }
  }
  return { completed, untouched };
}

export function deleteFactoryFilesDecision(input: {
  archived: boolean;
  cwd: string;
  approvedRoots: readonly string[];
}): { ok: true } | { ok: false; reason: "not_archived" | "outside_root" } {
  if (!input.archived) return { ok: false, reason: "not_archived" };
  if (!input.approvedRoots.some((root) => lexicalFactoryPathInsideRoot(root, input.cwd))) {
    return { ok: false, reason: "outside_root" };
  }
  return { ok: true };
}
