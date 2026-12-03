import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { structuredResultDigest } from "../context-provenance.server";
import type { NativeCheckpointFile } from "../engine/native-checkpoint.shared";
import type { StationRunRequest } from "../ports.shared";
import {
  ContextHandoffReceiptSchema,
  type ContextHandoffReceipt,
} from "../projections/factory-snapshot.shared";

const HANDOFF_FILE = "context-handoffs.v1.json";
const execFileAsync = promisify(execFile);
const writeQueues = new Map<string, Promise<void>>();
const HandoffFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: z.string().min(1),
    handoffs: z.array(ContextHandoffReceiptSchema),
  })
  .strict();

export interface PreparedContextSource {
  sourceStationId: string;
  sourceGeneration: number;
  targetStationId: string;
  targetGeneration: number;
  sourceKind: ContextHandoffReceipt["sourceKind"];
  sourcePath: string;
  sourceDigest: string;
  summary: string;
  runContractId?: string;
  sourceAuthorHost?: string;
}

export interface AcceptedContextSend {
  targetAgentId: string;
  targetProvider: ContextHandoffReceipt["targetProvider"];
  targetAgentGeneration: number;
  targetMessageId: string;
}

export interface ContextHandoffRecorder {
  register(request: StationRunRequest, sources: readonly PreparedContextSource[]): void;
  accepted(request: StationRunRequest, send: AcceptedContextSend): Promise<void>;
}

export function createContextHandoffRecorder(input: {
  root: string;
  factoryId: string;
  now?: () => Date;
}): ContextHandoffRecorder {
  const pending = new WeakMap<StationRunRequest, readonly PreparedContextSource[]>();
  return {
    register(request, sources) {
      if (sources.length > 0) pending.set(request, sources);
    },
    async accepted(request, send) {
      const sources = pending.get(request);
      pending.delete(request);
      if (!sources?.length) return;
      const acceptedAt = (input.now?.() ?? new Date()).toISOString();
      const receipts = sources.flatMap((source) => {
        const parsed = ContextHandoffReceiptSchema.safeParse({
          ...source,
          ...send,
          acceptedAt,
          ...(request.runContract?.contractId
            ? { runContractId: request.runContract.contractId }
            : {}),
          ...(request.authorHost ? { sourceAuthorHost: request.authorHost } : {}),
        });
        return parsed.success ? [parsed.data] : [];
      });
      if (receipts.length === 0) return;
      const key = path.resolve(input.root);
      const work = (writeQueues.get(key) ?? Promise.resolve()).then(async () => {
        const existing = await loadContextHandoffs(input.root, input.factoryId);
        const byEdge = new Map<string, ContextHandoffReceipt>();
        for (const receipt of [...existing, ...receipts]) {
          byEdge.set(`${receipt.sourceStationId}\u0000${receipt.targetStationId}`, receipt);
        }
        await writeContextHandoffs(input.root, input.factoryId, [...byEdge.values()]);
      });
      const settled = work.catch(() => undefined);
      writeQueues.set(key, settled);
      // A receipt is telemetry. Persistence failure must not fail or cancel a running station.
      await settled;
      if (writeQueues.get(key) === settled) writeQueues.delete(key);
    },
  };
}

export async function loadContextHandoffs(
  root: string,
  factoryId: string,
): Promise<ContextHandoffReceipt[]> {
  try {
    const raw = await readFile(path.join(root, HANDOFF_FILE), "utf8");
    const parsed = HandoffFileSchema.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.factoryId === factoryId ? parsed.data.handoffs : [];
  } catch {
    return [];
  }
}

async function writeContextHandoffs(
  root: string,
  factoryId: string,
  handoffs: ContextHandoffReceipt[],
): Promise<void> {
  const payload = HandoffFileSchema.parse({ schemaVersion: 1, factoryId, handoffs });
  await mkdir(root, { recursive: true });
  const target = path.join(root, HANDOFF_FILE);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(payload)}\n`, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function currentContextHandoffs(input: {
  root: string;
  repoRoot: string;
  factoryId: string;
  checkpoint: NativeCheckpointFile | null;
}): Promise<ContextHandoffReceipt[]> {
  const checkpoint = input.checkpoint;
  if (!checkpoint || checkpoint.factoryId !== input.factoryId) return [];
  const saved = await loadContextHandoffs(input.root, input.factoryId);
  if (saved.length === 0) return [];
  const tasks = new Map(checkpoint.tasks.map((task) => [task.id, task]));
  const captures = await readCurrentCaptures(input.repoRoot);
  const current: ContextHandoffReceipt[] = [];
  for (const receipt of saved) {
    const source = tasks.get(receipt.sourceStationId);
    const target = tasks.get(receipt.targetStationId);
    if (
      !source ||
      !target ||
      source.generation !== receipt.sourceGeneration ||
      source.status !== "completed" ||
      target.generation !== receipt.targetGeneration ||
      !target.dependsOn.includes(source.id)
    ) {
      continue;
    }
    if (receipt.sourceKind === "capture") {
      const capture = captures[receipt.sourceStationId];
      if (!capture || receipt.sourcePath !== `git:${capture.commit}`) continue;
      if (captureSourceDigest(capture.commit, capture.digest) !== receipt.sourceDigest) continue;
      try {
        if (!source.resolvedBinding?.generation) continue;
        const revision = `${receipt.sourceStationId}-${source.resolvedBinding.generation}`;
        const ref = `refs/openkals/factory/${input.factoryId}/${revision}`;
        const resolved = await execFileAsync("git", ["rev-parse", "--verify", ref], {
          cwd: input.repoRoot,
        });
        if (resolved.stdout.trim() !== capture.commit) continue;
        const tree = await execFileAsync("git", ["rev-parse", `${capture.commit}^{tree}`], {
          cwd: input.repoRoot,
        });
        if (tree.stdout.trim() !== capture.digest) continue;
      } catch {
        continue;
      }
    } else {
      const bytes = await readSafeRegularFile(input.repoRoot, receipt.sourcePath);
      if (!bytes || sha256(bytes) !== receipt.sourceDigest) continue;
      if (
        source.lastResultGeneration !== source.generation ||
        !source.lastRawText ||
        structuredResultDigest(source.lastRawText) !==
          structuredResultDigest(bytes.toString("utf8"))
      )
        continue;
    }
    current.push(receipt);
  }
  return current;
}

async function readCurrentCaptures(
  repoRoot: string,
): Promise<Record<string, { commit: string; digest: string }>> {
  try {
    const bytes = await readSafeRegularFile(repoRoot, ".openfactory/module-captures.json");
    if (!bytes) return {};
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (!value || typeof value !== "object") return {};
    const captures: Record<string, { commit: string; digest: string }> = {};
    for (const [stationId, raw] of Object.entries(value)) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      if (typeof row.commit !== "string" || typeof row.digest !== "string") continue;
      captures[stationId] = { commit: row.commit, digest: row.digest };
    }
    return captures;
  } catch {
    return {};
  }
}

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Git tree ids may be SHA-1; the receipt uses a uniform SHA-256 provenance digest. */
export function captureSourceDigest(commit: string, tree: string): string {
  return sha256(`${commit}\u0000${tree}`);
}

export async function readSafeRegularFile(root: string, relative: string): Promise<Buffer | null> {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes("..")) return null;
  try {
    const canonicalRoot = await realpath(root);
    const file = path.join(canonicalRoot, relative);
    const [canonicalFile, metadata] = await Promise.all([realpath(file), lstat(file)]);
    if (!metadata.isFile() || !canonicalFile.startsWith(`${canonicalRoot}${path.sep}`)) return null;
    return await readFile(file);
  } catch {
    return null;
  }
}
