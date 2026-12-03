import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { FactoryPlan } from "./contracts.shared";
import { loadNativeCheckpoint } from "./engine/native-checkpoint-io.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { validateSealedProductCapture } from "./execution/sealed-artifact-verification.server";
import { resolveStartCommand } from "./execution/start-command.server";
import type { FactoryId } from "./ids.shared";
import {
  ExplicitHostReadyPathSchema,
  type FactoryHostReproofContext,
  type FactoryHostReproofInput,
} from "./readiness-recovery.shared";

const execFileAsync = promisify(execFile);
const HOST_REPROOF_FILE = "host-reproof.v1.json";
const GitObjectIdSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);

export const HostReproofDecisionSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: z.string().min(1),
    captureDigest: GitObjectIdSchema,
    artifactCommit: GitObjectIdSchema,
    stationId: z.string().min(1),
    generation: z.number().int().positive(),
    startCommand: z.array(z.string().min(1)).min(1),
    startCommandDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    readyPath: ExplicitHostReadyPathSchema,
    source: z.literal("host_explicit"),
    requestId: z.string().min(1).max(128),
  })
  .strict();

export type HostReproofDecision = z.output<typeof HostReproofDecisionSchema>;

interface TrustedCapture {
  stationId: string;
  generation: number;
  commit: string;
  digest: string;
}

export interface ReadinessRecoveryContextInput {
  cwd: string;
  factoryId: FactoryId;
  revision: number;
  factoryRoot: string;
  plan: FactoryPlan | null;
}

export interface PreparedHostReproof {
  context: FactoryHostReproofContext;
  decision: HostReproofDecision;
}

/**
 * This read-only lookup is deliberately called only when the user opens Host
 * check settings. It reads trusted Factory metadata and Git refs, but creates
 * no worktree and does not inspect the project capture JSON.
 */
export async function readHostReproofContext(
  input: ReadinessRecoveryContextInput,
): Promise<FactoryHostReproofContext> {
  const decision = await readHostReproofDecision(input.factoryRoot);
  const base = { revision: input.revision };
  const capture = await resolveTrustedCapture(input);
  if (!capture) {
    return {
      available: false,
      reason: "A trusted sealed product capture is not available for host reproof.",
      captureDigest: null,
      startCommand: null,
      startCommandDigest: null,
      attemptedPath: decision?.readyPath ?? null,
      ...base,
    };
  }
  const start = await resolveStartCommand(input.cwd);
  if (!start) {
    return {
      available: false,
      reason: "No recorded start command is available for this sealed Factory.",
      captureDigest: capture.digest,
      startCommand: null,
      startCommandDigest: null,
      attemptedPath: decision?.readyPath ?? null,
      ...base,
    };
  }
  return {
    available: true,
    reason: null,
    captureDigest: capture.digest,
    startCommand: [start.command, ...start.args],
    startCommandDigest: startCommandDigest([start.command, ...start.args]),
    attemptedPath: decision?.readyPath ?? start.readyPath,
    ...base,
  };
}

export async function prepareHostReproof(input: {
  request: FactoryHostReproofInput;
  revision: number;
  factoryRoot: string;
  plan: FactoryPlan | null;
}): Promise<PreparedHostReproof> {
  const context = await readHostReproofContext({
    cwd: input.request.cwd,
    factoryId: input.request.factoryId,
    revision: input.revision,
    factoryRoot: input.factoryRoot,
    plan: input.plan,
  });
  if (input.revision !== input.request.expectedRevision) {
    throw new ReadinessRecoveryError(
      "stale_revision",
      "Factory revision changed. Refresh Host check.",
    );
  }
  if (
    !context.available ||
    !context.captureDigest ||
    !context.startCommand ||
    !context.startCommandDigest
  ) {
    throw new ReadinessRecoveryError(
      "not_sealed",
      context.reason ?? "A trusted sealed product capture is required for host reproof.",
    );
  }
  if (context.captureDigest !== input.request.expectedCaptureDigest) {
    throw new ReadinessRecoveryError(
      "capture_changed",
      "The sealed product capture changed. Refresh Host check before reproving.",
    );
  }
  const trusted = await resolveTrustedCapture({
    cwd: input.request.cwd,
    factoryId: input.request.factoryId,
    revision: input.revision,
    factoryRoot: input.factoryRoot,
    plan: input.plan,
  });
  if (!trusted || trusted.digest !== input.request.expectedCaptureDigest) {
    throw new ReadinessRecoveryError(
      "capture_changed",
      "The sealed product capture changed. Refresh Host check before reproving.",
    );
  }
  const start = await resolveStartCommand(input.request.cwd);
  if (!start) {
    throw new ReadinessRecoveryError(
      "missing_start_command",
      "No recorded start command is available for this sealed Factory.",
    );
  }
  const startCommand = [start.command, ...start.args];
  if (startCommandDigest(startCommand) !== input.request.expectedStartCommandDigest) {
    throw new ReadinessRecoveryError(
      "start_command_changed",
      "The start command changed. Refresh Host check before reproving.",
    );
  }
  const sealed = await validateSealedProductCapture({
    cwd: input.request.cwd,
    factoryId: input.request.factoryId,
    capture: {
      stationId: trusted.stationId,
      commit: trusted.commit,
      digest: trusted.digest,
    },
    expectedRevision: `${trusted.stationId}-${String(trusted.generation)}`,
  });
  if (!sealed.ok) {
    throw new ReadinessRecoveryError("capture_changed", sealed.finding);
  }
  const decision = HostReproofDecisionSchema.parse({
    schemaVersion: 1,
    factoryId: input.request.factoryId,
    captureDigest: trusted.digest,
    artifactCommit: trusted.commit,
    stationId: trusted.stationId,
    generation: trusted.generation,
    startCommand,
    startCommandDigest: startCommandDigest(startCommand),
    readyPath: input.request.readyPath,
    source: "host_explicit",
    requestId: input.request.requestId,
  });
  await persistHostReproofDecision(input.factoryRoot, decision);
  return { context, decision };
}

export async function readHostReproofDecision(
  factoryRoot: string,
): Promise<HostReproofDecision | null> {
  const target = path.join(factoryRoot, HOST_REPROOF_FILE);
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) return null;
    return HostReproofDecisionSchema.parse(JSON.parse(await readFile(target, "utf8")));
  } catch {
    return null;
  }
}

/**
 * Dispatch uses this strict variant: an on-disk decision is an authorization
 * boundary, so malformed or unsafe metadata must block rather than degrade to
 * a newly inferred readiness path.
 */
export async function readStrictHostReproofDecision(
  factoryRoot: string,
): Promise<HostReproofDecision | null> {
  const target = path.join(factoryRoot, HOST_REPROOF_FILE);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ReadinessRecoveryError(
      "unsafe_storage",
      "Host reproof metadata could not be read safely.",
    );
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 128 * 1024) {
    throw new ReadinessRecoveryError(
      "unsafe_storage",
      "Host reproof metadata is not a regular Factory-owned file.",
    );
  }
  try {
    const parsed = HostReproofDecisionSchema.safeParse(JSON.parse(await readFile(target, "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // The generic error below avoids exposing malformed local metadata.
  }
  throw new ReadinessRecoveryError(
    "invalid_decision",
    "Host reproof metadata is invalid. Open Host check and choose a path again.",
  );
}

export async function persistHostReproofDecision(
  factoryRoot: string,
  decision: HostReproofDecision,
): Promise<void> {
  const parsed = HostReproofDecisionSchema.parse(decision);
  await mkdir(factoryRoot, { recursive: true });
  const target = path.join(factoryRoot, HOST_REPROOF_FILE);
  const targetInfo = await lstat(target).catch(() => null);
  if (targetInfo && (!targetInfo.isFile() || targetInfo.isSymbolicLink())) {
    throw new ReadinessRecoveryError(
      "unsafe_storage",
      "Host reproof storage is not a regular Factory-owned file.",
    );
  }
  const existing = await readHostReproofDecision(factoryRoot);
  if (existing?.requestId === parsed.requestId && !sameDecision(existing, parsed)) {
    throw new ReadinessRecoveryError(
      "request_conflict",
      "This host reproof request ID was already used for a different decision.",
    );
  }
  if (existing && sameDecision(existing, parsed)) return;
  const temporary = `${target}.${process.pid}.${createHash("sha256").update(parsed.requestId).digest("hex")}.tmp`;
  await writeFile(temporary, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, target);
}

export function startCommandDigest(startCommand: readonly string[]): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify([...startCommand]))
    .digest("hex")}`;
}

export class ReadinessRecoveryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function resolveTrustedCapture(
  input: ReadinessRecoveryContextInput,
): Promise<TrustedCapture | null> {
  if (!input.plan) return null;
  const checkpoint = await loadNativeCheckpoint(input.factoryRoot);
  if (!checkpoint || checkpoint.factoryId !== input.factoryId) return null;
  const reviewRoles = new Set(
    input.plan.stations
      .filter((station) => station.authority === "verify" && station.reviewsOutput)
      .map((station) => station.reviewsOutput),
  );
  const candidates = checkpoint.tasks.filter(
    (task) =>
      task.authority === "write" &&
      task.status === "completed" &&
      task.generation > 0 &&
      reviewRoles.has(task.sourceRole ?? task.role),
  );
  if (candidates.length !== 1) return null;
  const candidate = candidates[0];
  if (!candidate) return null;
  const store = await createGitArtifactStore({ repoRoot: input.cwd });
  const captures = await store.listCaptures(input.factoryId);
  const capture = captures.find(
    (entry) => entry.revision === `${candidate.id}-${String(candidate.generation)}`,
  );
  if (!capture) return null;
  const digest = await treeDigest(input.cwd, capture.commit);
  return digest
    ? {
        stationId: candidate.id,
        generation: candidate.generation,
        commit: capture.commit,
        digest,
      }
    : null;
}

async function treeDigest(cwd: string, commit: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", `${commit}^{tree}`], {
      cwd,
    });
    const digest = stdout.trim();
    return GitObjectIdSchema.safeParse(digest).success ? digest : null;
  } catch {
    return null;
  }
}

function sameDecision(left: HostReproofDecision, right: HostReproofDecision): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
