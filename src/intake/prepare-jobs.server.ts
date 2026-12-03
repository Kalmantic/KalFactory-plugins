import { isFactoryObserver } from "../factory-request-access.server";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import { z } from "zod";
import { resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { ensureFactoryGitRepository } from "../execution/git-artifact.server";
import { tryPrepareLease } from "./prepare-lease.server";
import {
  FactoryIntakePrepareV2InputSchema,
  FactoryIntakeResultSchema,
  type FactoryIntakePrepareV2Input,
  type FactoryIntakeResult,
} from "./contracts.shared";
import type { FactoryIntakeService } from "./service.server";

const MAX_REGISTRY_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_BYTES = 128 * 1024;
const TERMINAL_RESULT_RESERVE_BYTES = 24 * 1024;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const HASH = /^[a-f0-9]{64}$/;
const jobSchema = z
  .object({
    version: z.literal(1),
    requestId: z.string().min(1).max(128),
    fingerprint: z.string().regex(HASH),
    ownerDigest: z.string().regex(HASH).optional(),
    input: FactoryIntakePrepareV2InputSchema.optional(),
    aliasOf: z.string().min(1).max(128).optional(),
    status: z.enum(["pending", "complete", "failed"]),
    result: FactoryIntakeResultSchema.nullable(),
  })
  .strict();
const registrySchema = z
  .object({
    version: z.literal(1),
    jobs: z.record(z.string().regex(HASH), jobSchema),
    pending: z.record(z.string().regex(HASH), z.string().min(1).max(128)),
  })
  .strict();
type Job = z.infer<typeof jobSchema>;
type Registry = z.infer<typeof registrySchema>;
type JobResult =
  | { ok: true; status: Job["status"]; result: FactoryIntakeResult | null }
  | { ok: false; status: "missing"; result: null; message: string };

const locks = new Map<string, Promise<unknown>>();
const active = new Map<string, Promise<void>>();
const failures = new Map<string, FactoryIntakeResult>();
const registryFile = (root: string) => path.join(root, "registry.json");
const leaseFile = (root: string, id: string) => path.join(root, "locks", `job-${digest(id)}`);

async function locked<T>(root: string, action: () => Promise<T>): Promise<T> {
  const prior = locks.get(root) ?? Promise.resolve();
  const next = prior
    .catch(() => undefined)
    .then(async () => {
      let release: (() => Promise<void>) | null = null;
      for (let attempt = 0; attempt < 100 && !release; attempt++) {
        release = await tryPrepareLease(path.join(root, "locks", "registration"));
        if (!release) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (!release) throw new Error("Factory preparation is busy or needs recovery. Please retry.");
      try {
        return await action();
      } finally {
        await release();
      }
    });
  locks.set(root, next);
  void next.then(
    () => {
      if (locks.get(root) === next) locks.delete(root);
    },
    () => {
      if (locks.get(root) === next) locks.delete(root);
    },
  );
  return await next;
}

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
async function safeDirectory(dir: string): Promise<void> {
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (
      !(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")
    )
      throw error;
  }
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory() || (await realpath(dir)) !== dir)
    throw new Error("The Factory preparation directory is not safe.");
}
async function rootFor(cwd: string): Promise<string> {
  const common = await resolveGitCommonDir(cwd);
  const base = path.join(common, "openkals");
  const root = path.join(base, "intake-preparations");
  for (const dir of [base, root, path.join(root, "locks")]) await safeDirectory(dir);
  return root;
}
function fingerprintFor(input: FactoryIntakePrepareV2Input): string {
  const { requestId: _requestId, ...logical } = FactoryIntakePrepareV2InputSchema.parse(input);
  return digest(JSON.stringify(logical));
}
function projectRoot(input: FactoryIntakePrepareV2Input): string {
  if (input.project.kind === "new") throw new Error("Choose a project before preparing a brief.");
  return input.project.cwd;
}
function validateRegistry(registry: Registry): void {
  for (const [key, job] of Object.entries(registry.jobs)) {
    if (key !== digest(job.requestId)) throw new Error("Invalid job identity");
    if (job.aliasOf) {
      if (
        job.status !== "pending" ||
        job.result !== null ||
        job.input !== undefined ||
        job.aliasOf === job.requestId
      )
        throw new Error("Invalid alias");
    } else {
      if (
        !job.input ||
        job.input.project.kind === "new" ||
        job.input.requestId !== job.requestId ||
        fingerprintFor(job.input) !== job.fingerprint ||
        Buffer.byteLength(JSON.stringify(job.input), "utf8") > MAX_INPUT_BYTES
      )
        throw new Error("Invalid job input");
      if (job.status === "pending" && job.result !== null) throw new Error("Invalid pending job");
      if (
        job.status !== "pending" &&
        (!job.result ||
          job.result.ok !== (job.status === "complete") ||
          (job.result.ok && (!job.result.workspaceId || !job.result.cwd)))
      )
        throw new Error("Invalid terminal job");
    }
  }
  for (const [fingerprint, requestId] of Object.entries(registry.pending)) {
    const job = registry.jobs[digest(requestId)];
    const expected = job?.ownerDigest
      ? pendingKey(job.ownerDigest, job.fingerprint)
      : job?.fingerprint;
    if (!job || job.requestId !== requestId || expected !== fingerprint)
      throw new Error("Invalid pending index");
  }
}
const pendingKey = (ownerDigest: string, fingerprint: string) =>
  digest(`${ownerDigest}\0${fingerprint}`);
export async function readPreparationRegistry(
  root: string,
  io: Pick<typeof import("node:fs/promises"), "lstat" | "open"> = { lstat, open },
): Promise<Registry> {
  const file = registryFile(root);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await io.lstat(file);
  } catch (error) {
    if (missing(error)) return { version: 1, jobs: {}, pending: {} };
    throw new Error("The saved Factory preparation could not be read safely.");
  }
  try {
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_REGISTRY_BYTES)
      throw new Error("Invalid file");
    const handle = await io.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let text: string;
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.size > MAX_REGISTRY_BYTES
      )
        throw new Error("Registry changed");
      text = await handle.readFile("utf8");
      if (Buffer.byteLength(text, "utf8") > MAX_REGISTRY_BYTES)
        throw new Error("Registry too large");
    } finally {
      await handle.close();
    }
    const registry = registrySchema.parse(JSON.parse(text));
    validateRegistry(registry);
    return registry;
  } catch {
    throw new Error("The saved Factory preparation could not be read safely.");
  }
}
const readRegistry = readPreparationRegistry;
async function saveRegistry(root: string, registry: Registry): Promise<void> {
  validateRegistry(registry);
  const data = `${JSON.stringify(registry)}\n`;
  const pendingCount = Object.values(registry.jobs).filter(
    (job) => !job.aliasOf && job.status === "pending",
  ).length;
  if (
    Buffer.byteLength(data, "utf8") + pendingCount * TERMINAL_RESULT_RESERVE_BYTES >
    MAX_REGISTRY_BYTES
  )
    throw new Error(
      "Factory preparation history is full. Keep existing worktrees and contact support.",
    );
  const target = registryFile(root);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(data, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
    if (process.platform !== "win32") {
      const dir = await open(root, "r");
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
function resolveJob(registry: Registry, id: string): Job | null {
  let job = registry.jobs[digest(id)] ?? null;
  if (job && job.requestId !== id) throw new Error("The saved Factory preparation is invalid.");
  const visited = new Set<string>();
  while (job?.aliasOf) {
    if (visited.has(job.requestId) || visited.size >= 32)
      throw new Error("The saved Factory preparation is invalid.");
    visited.add(job.requestId);
    const next: Job | undefined = registry.jobs[digest(job.aliasOf)];
    if (
      !next ||
      next.requestId !== job.aliasOf ||
      next.fingerprint !== job.fingerprint ||
      next.ownerDigest !== job.ownerDigest
    )
      throw new Error("The saved Factory preparation is invalid.");
    job = next;
  }
  return job;
}
function indexedJob(registry: Registry, ownerDigest: string, fingerprint: string): Job | null {
  const id = registry.pending[pendingKey(ownerDigest, fingerprint)];
  if (!id) return null;
  const job = resolveJob(registry, id);
  if (!job || job.fingerprint !== fingerprint)
    throw new Error("The saved Factory preparation index is invalid.");
  return job;
}
function blocksDuplicate(job: Job): boolean {
  return job.status === "pending" || job.result?.code === "intake_prepare_recovery_required";
}
function competingJob(registry: Registry, ownerDigest: string, job: Job): Job | null {
  const other = indexedJob(registry, ownerDigest, job.fingerprint);
  return other && other.requestId !== job.requestId && blocksDuplicate(other) ? other : null;
}
function aliasJob(
  registry: Registry,
  ownerDigest: string,
  from: Pick<Job, "requestId" | "fingerprint">,
  to: Job,
): void {
  registry.jobs[digest(from.requestId)] = {
    version: 1,
    requestId: from.requestId,
    fingerprint: from.fingerprint,
    ownerDigest,
    aliasOf: to.requestId,
    status: "pending",
    result: null,
  };
}
function minimalResult(result: FactoryIntakeResult): FactoryIntakeResult {
  const minimal = {
    ok: result.ok,
    code: result.code,
    message: result.message,
    workspaceId: result.workspaceId,
    cwd: result.cwd,
    name: result.name,
    intake: null,
  };
  if (Buffer.byteLength(JSON.stringify(minimal), "utf8") > TERMINAL_RESULT_RESERVE_BYTES - 1024)
    return recoveryFailure();
  return minimal;
}
function failedResult(): FactoryIntakeResult {
  return {
    ok: false,
    code: "intake_prepare_failed",
    message: "Factory could not prepare this PR. Retry PM review.",
    workspaceId: null,
    cwd: null,
    name: null,
    intake: null,
  };
}
function recoveryFailure(): FactoryIntakeResult {
  return {
    ok: false,
    code: "intake_prepare_recovery_required",
    message:
      "Factory could not verify or save the preparation safely. Keep the existing worktree and contact support before retrying.",
    workspaceId: null,
    cwd: null,
    name: null,
    intake: null,
  };
}
async function recoverOwnerlessPending(root: string, registry: Registry, job: Job): Promise<Job> {
  const recovered = { ...job, status: "failed" as const, result: recoveryFailure() };
  registry.jobs[digest(job.requestId)] = recovered;
  if (registry.pending[job.fingerprint] === job.requestId) delete registry.pending[job.fingerprint];
  await saveRegistry(root, registry);
  return recovered;
}
async function reconcilePendingJob(
  root: string,
  registry: Registry,
  ownerDigest: string,
  job: Job,
): Promise<Job> {
  if (job.status !== "pending") return job;
  if (!job.ownerDigest) return { ...job, status: "failed", result: recoveryFailure() };
  if (job.ownerDigest !== ownerDigest)
    return { ...job, status: "failed", result: recoveryFailure() };
  const competing = competingJob(registry, ownerDigest, job);
  if (!competing) {
    // Claim the fingerprint before starting a recovered pending worker.
    const key = pendingKey(ownerDigest, job.fingerprint);
    if (registry.pending[key] !== job.requestId) {
      registry.pending[key] = job.requestId;
      await saveRegistry(root, registry);
    }
    return job;
  }
  const release = await tryPrepareLease(leaseFile(root, job.requestId));
  if (!release) return job;
  try {
    aliasJob(registry, ownerDigest, job, competing);
    await saveRegistry(root, registry);
    return competing;
  } finally {
    await release();
  }
}

export function createIntakePreparationJobs(
  intake: Pick<FactoryIntakeService, "prepare">,
  options: { acquireJobLease?: typeof tryPrepareLease; ownerDigest?: string } = {},
) {
  const ownerDigest = options.ownerDigest ?? digest("legacy-direct-intake-preparation-owner");
  if (!HASH.test(ownerDigest)) throw new Error("Invalid Factory preparation owner identity.");
  function launch(root: string, job: Job, openkals: openKalsApi): void {
    const key = `${ownerDigest}\0${root}\0${job.requestId}`;
    if (active.has(key)) return;
    const run = (async () => {
      const release = await (options.acquireJobLease ?? tryPrepareLease)(
        leaseFile(root, job.requestId),
      );
      if (!release) return;
      try {
        const fresh = await locked(root, async () =>
          resolveJob(await readRegistry(root), job.requestId),
        );
        if (
          !fresh ||
          fresh.status !== "pending" ||
          fresh.ownerDigest !== ownerDigest ||
          fresh.requestId !== job.requestId ||
          fresh.fingerprint !== job.fingerprint
        )
          return;
        let result: FactoryIntakeResult;
        try {
          result = minimalResult(await intake.prepare(fresh.input!, openkals));
        } catch {
          result = failedResult();
        }
        await locked(root, async () => {
          const registry = await readRegistry(root);
          const current = resolveJob(registry, job.requestId);
          if (
            !current ||
            current.requestId !== job.requestId ||
            current.status !== "pending" ||
            current.ownerDigest !== ownerDigest ||
            current.fingerprint !== job.fingerprint
          )
            return;
          registry.jobs[digest(job.requestId)] = {
            ...current,
            status: result.ok ? "complete" : "failed",
            result,
          };
          await saveRegistry(root, registry);
        });
      } finally {
        await release();
      }
    })();
    active.set(key, run);
    void run
      .catch(async () => {
        const failure = recoveryFailure();
        failures.set(key, failure);
        try {
          await locked(root, async () => {
            const registry = await readRegistry(root);
            const current = resolveJob(registry, job.requestId);
            if (
              current &&
              current.requestId === job.requestId &&
              current.status === "pending" &&
              current.ownerDigest === ownerDigest &&
              current.fingerprint === job.fingerprint
            ) {
              registry.jobs[digest(job.requestId)] = {
                ...current,
                status: "failed",
                result: failure,
              };
              await saveRegistry(root, registry);
            }
          });
        } catch {
          /* Retain in-process block when storage is unavailable. */
        }
      })
      .finally(() => {
        if (active.get(key) === run) active.delete(key);
      });
  }
  async function start(
    input: FactoryIntakePrepareV2Input,
    openkals: openKalsApi,
  ): Promise<JobResult> {
    if (Buffer.byteLength(JSON.stringify(input), "utf8") > MAX_INPUT_BYTES)
      throw new Error("PR preparation details are too large.");
    // A folder with no repository yet (Build Something New's new project) gets
    // one first: the job registry lives in the repository it prepares. The
    // workspace preparation would make the same repository a moment later.
    if (input.project.kind === "existing") await ensureFactoryGitRepository(projectRoot(input));
    const root = await rootFor(projectRoot(input));
    const fingerprint = fingerprintFor(input);
    const job = await locked(root, async () => {
      const registry = await readRegistry(root);
      const record = registry.jobs[digest(input.requestId)];
      if (record && (record.requestId !== input.requestId || record.fingerprint !== fingerprint))
        throw new Error("This request is already associated with different PR details.");
      const existing = record ? resolveJob(registry, input.requestId) : null;
      if (existing?.status === "pending" && !existing.ownerDigest)
        return await recoverOwnerlessPending(root, registry, existing);
      if (!existing?.ownerDigest && existing?.result?.code === "intake_prepare_recovery_required")
        return existing;
      if (existing && existing.ownerDigest !== ownerDigest)
        throw new Error("This preparation belongs to a different selected host.");
      if (existing?.status === "pending")
        return await reconcilePendingJob(root, registry, ownerDigest, existing);
      if (existing?.result?.code === "intake_prepare_recovery_required") return existing;
      if (existing) {
        const competing = competingJob(registry, ownerDigest, existing);
        if (competing) {
          aliasJob(registry, ownerDigest, existing, competing);
          await saveRegistry(root, registry);
          return competing;
        }
        const retry: Job = { ...existing, status: "pending", result: null };
        registry.jobs[digest(retry.requestId)] = retry;
        registry.pending[pendingKey(ownerDigest, fingerprint)] = retry.requestId;
        await saveRegistry(root, registry);
        return retry;
      }
      const legacy = Object.values(registry.jobs).find(
        (candidate) =>
          !candidate.ownerDigest &&
          !candidate.aliasOf &&
          candidate.fingerprint === fingerprint &&
          (candidate.status === "pending" ||
            candidate.result?.code === "intake_prepare_recovery_required"),
      );
      if (legacy?.status === "pending")
        return await recoverOwnerlessPending(root, registry, legacy);
      if (legacy?.result?.code === "intake_prepare_recovery_required") return legacy;
      const other = indexedJob(registry, ownerDigest, fingerprint);
      if (other && blocksDuplicate(other)) {
        aliasJob(registry, ownerDigest, { requestId: input.requestId, fingerprint }, other);
        await saveRegistry(root, registry);
        return other;
      }
      const next: Job = {
        version: 1,
        requestId: input.requestId,
        fingerprint,
        ownerDigest,
        input,
        status: "pending",
        result: null,
      };
      registry.jobs[digest(input.requestId)] = next;
      registry.pending[pendingKey(ownerDigest, fingerprint)] = input.requestId;
      await saveRegistry(root, registry);
      return next;
    });
    if (job.status === "pending") {
      const failure = failures.get(`${ownerDigest}\0${root}\0${job.requestId}`);
      if (failure) return { ok: true, status: "failed", result: failure };
      launch(root, job, openkals);
    }
    return { ok: true, status: job.status, result: job.result };
  }
  async function status(cwd: string, requestId: string, openkals: openKalsApi): Promise<JobResult> {
    const root = await rootFor(cwd);
    const job = await locked(root, async () => {
      const registry = await readRegistry(root);
      const saved = resolveJob(registry, requestId);
      if (!saved) return null;
      if (saved.status === "pending" && !saved.ownerDigest)
        return await recoverOwnerlessPending(root, registry, saved);
      if (!saved.ownerDigest && saved.result?.code === "intake_prepare_recovery_required")
        return saved;
      if (saved.ownerDigest !== ownerDigest) return null;
      return await reconcilePendingJob(root, registry, ownerDigest, saved);
    });
    if (!job)
      return {
        ok: false,
        status: "missing",
        result: null,
        message: "The saved PM review preparation was not found.",
      };
    if (job.status === "pending") {
      const failure = failures.get(`${ownerDigest}\0${root}\0${job.requestId}`);
      if (failure) return { ok: true, status: "failed", result: failure };
      if (!isFactoryObserver()) launch(root, job, openkals);
    }
    return { ok: true, status: job.status, result: job.result };
  }
  return { start, status };
}
