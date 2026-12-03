import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import {
  reportReaCleanupFailure,
  type ReaCleanupReporter,
  type ReaCleanupStage,
} from "./cleanup-diagnostics.server";
import {
  REA_VERSION,
  reaStartRpc,
  reaGetRpc,
  reaCancelRpc,
  reaVerifyRpc,
  ReaPublicJobSchema,
  type ReaAvailability,
  type ReaErrorCode,
  type ReaPublicJob,
} from "./contracts.shared";
import { Operations, type ClockPorts } from "./runtime.server";
import {
  createReaJobStore,
  createOwnedReaJob,
  REA_PREREQUISITE_LABEL,
  type TrustedReaHost,
  type OwnedJobInput,
  type OwnedJobScope,
  type OwnedJobResult,
  type RecoveryResult,
} from "./jobs.server";
interface WorkspacePage {
  entries: {
    id: string;
    workspaceDirectory?: string;
    directory?: string | null;
    projectRootPath?: string;
  }[];
  pageInfo?: { hasMore: boolean; nextCursor: string | null };
}
export type ReaWorkspaceList = (input: {
  page: { limit: number; cursor?: string };
}) => Promise<WorkspacePage>;
interface Owner {
  workspaceId: string;
  cwd: string;
}
interface Failure {
  ok: false;
  code: ReaErrorCode;
}
const failure = (code: ReaErrorCode): Failure => ({ ok: false, code });
/** Trusted server construction ports, never a public configuration or RPC value. */
export interface ReaServicePorts extends ClockPorts {
  reportCleanupFailure?: ReaCleanupReporter;
  platform: string;
  configured: boolean;
  owner: Readonly<{ hostId: string; installId: string }> | null;
  canonicalDirectory(directory: string): Promise<string>;
  recover(end: number): Promise<RecoveryResult>;
  createJob(input: OwnedJobInput): { scope: OwnedJobScope; admitted: Promise<void> };
  publish(input: OwnedJobInput, result: OwnedJobResult): Promise<void>;
  quarantine(jobId: string | null, end: number): Promise<void>;
  join(end: number): Promise<boolean>;
}
interface RecordJob {
  jobId: string;
  kind: OwnedJobInput["kind"];
  selection: Readonly<{
    workspaceId: string;
    cwd: string;
    relativeDirectory: string;
    requestId: string;
  }>;
  originalEnd: number;
  workEnd: number;
  cancelled: boolean;
  admissionKnown: boolean;
  job: ReaPublicJob;
  input?: OwnedJobInput;
  scope?: OwnedJobScope;
  completion?: Promise<void>;
  actualResult?: OwnedJobResult;
}
const selectionKey = (workspaceId: string, requestId: string) =>
  JSON.stringify([workspaceId, requestId]);
const activeStates = new Set(["verifying", "validating", "capturing", "running", "cancelling"]);

/** Installation coordinator. Authentication belongs to explicit Verify and each
 * actual Analyze scope. Availability reads only completed private proof state. */
export function createReaService(ports: ReaServicePorts) {
  let closed = false,
    quarantine = false,
    disposalTimedOut = false;
  let verifiedResourceDigest: string | null = null;
  let reservation: { token: object; originalEnd: number } | null = null;
  let active: RecordJob | null = null,
    verificationAttempt: RecordJob | null = null;
  let disposal: Promise<{ cleaned: boolean }> | null = null;
  let recoveryOriginal: Promise<RecoveryResult> | null = null;
  let recoveryApplied = false;
  const records = new Map<string, RecordJob>();
  const requests = new Map<string, { jobId: string; cwd: string; relativeDirectory: string }>();
  const terminal: string[] = [];
  const operations = new Set<Operations>();
  const now = () => ports.now();
  const fence = (end: number) => assert(now() < end);
  function makeOps(): Operations {
    const value = new Operations();
    operations.add(value);
    return value;
  }
  async function invoke<T>(io: Operations, end: number, call: () => Promise<T>): Promise<T> {
    return io.bounded(ports, io.invoke(ports, end, call), end);
  }
  function finishOps(io: Operations): void {
    if (io.pending.size || io.uncertain) quarantine = true;
    else operations.delete(io);
  }
  function markQuarantine(row?: RecordJob): void {
    quarantine = true;
    verifiedResourceDigest = null;
    const end = row?.originalEnd ?? reservation?.originalEnd ?? now() + 7000;
    try {
      const io = makeOps();
      const original = io.invoke(ports, end, () =>
        ports.quarantine(row?.admissionKnown ? row.jobId : null, end),
      );
      void original.then(
        () => finishOps(io),
        () => {
          quarantine = true;
          finishOps(io);
        },
      );
    } catch {
      quarantine = true;
    }
  }
  const availability = (): ReaAvailability => {
    const ready =
      !closed && !quarantine && ports.platform === "darwin" && verifiedResourceDigest !== null;
    let reason: ReaAvailability["reason"] = ports.configured
      ? "runtime_unverified"
      : "bundle_not_configured";
    if (ready) reason = "ready";
    if (ports.platform !== "darwin") reason = "unsupported_platform";
    if (quarantine) reason = "quarantined";
    if (closed) reason = "closed";
    return {
      state: ready ? "ready" : ports.platform === "darwin" ? "unavailable" : "unsupported",
      reason,
      bundleConfigured: ports.configured,
      bundleExpectedVersion: REA_VERSION,
      runtimeVerified: ready,
      version: ready ? REA_VERSION : null,
      capabilities: ready ? ["static_directory"] : [],
    };
  };
  async function owns(
    input: Owner,
    list: ReaWorkspaceList,
    end: number,
    io: Operations,
  ): Promise<boolean> {
    if (!path.isAbsolute(input.cwd) || path.normalize(input.cwd) !== input.cwd) return false;
    let cursor: string | undefined;
    const cursors = new Set<string>(),
      matches: WorkspacePage["entries"] = [];
    for (let page = 0; page < 20; page++) {
      if (closed) return false;
      const result = await invoke(io, end, () =>
        list({ page: { limit: 100, ...(cursor ? { cursor } : {}) } }),
      );
      if (closed || result.entries.length > 100) return false;
      matches.push(...result.entries.filter((entry) => entry.id === input.workspaceId));
      if (!result.pageInfo?.hasMore) {
        if (matches.length !== 1) return false;
        const directory = matches[0].workspaceDirectory ?? matches[0].directory;
        if (!directory || !path.isAbsolute(directory)) return false;
        const authoritative = await invoke(io, end, () => ports.canonicalDirectory(directory));
        if (closed) return false;
        const requested = await invoke(io, end, () => ports.canonicalDirectory(input.cwd));
        return !closed && authoritative === requested && requested === input.cwd;
      }
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (!cursor || cursors.has(cursor)) return false;
      cursors.add(cursor);
    }
    return false;
  }
  function retain(row: RecordJob): void {
    records.set(row.jobId, row);
    if (row.kind === "analysis")
      requests.set(selectionKey(row.selection.workspaceId, row.selection.requestId), {
        jobId: row.jobId,
        cwd: row.selection.cwd,
        relativeDirectory: row.selection.relativeDirectory,
      });
    if (row.job.cleanupComplete) {
      terminal.push(row.jobId);
      while (terminal.length > 10) records.delete(terminal.shift()!);
    }
  }
  async function recover(io: Operations, end: number): Promise<void> {
    if (!recoveryOriginal) {
      recoveryOriginal = io.invoke(ports, end, () => ports.recover(end));
      void recoveryOriginal.catch(() => undefined);
    }
    const recovered = await io.bounded(ports, recoveryOriginal, end);
    if (closed) return;
    if (recovered.quarantined) quarantine = true;
    if (recoveryApplied) return;
    recoveryApplied = true;
    for (const saved of recovered.jobs) {
      if (
        !ports.owner ||
        saved.owner.hostId !== ports.owner.hostId ||
        saved.owner.installId !== ports.owner.installId ||
        records.has(saved.jobId)
      )
        continue;
      if (saved.kind === "analysis")
        requests.set(selectionKey(saved.owner.workspaceId, saved.requestId), {
          jobId: saved.jobId,
          cwd: saved.cwd,
          relativeDirectory: saved.relativeDirectory,
        });
      if (!saved.job) continue;
      retain({
        jobId: saved.jobId,
        kind: saved.kind,
        selection: {
          workspaceId: saved.owner.workspaceId,
          cwd: saved.cwd,
          relativeDirectory: saved.relativeDirectory,
          requestId: saved.requestId,
        },
        originalEnd: 0,
        workEnd: 0,
        cancelled: saved.job.state === "cancelled",
        admissionKnown: true,
        job: saved.job,
      });
    }
  }
  const publicView = (row: RecordJob) => ({
    ok: true as const,
    job: ReaPublicJobSchema.parse(row.job),
  });
  const incomplete = (row: RecordJob): ReaPublicJob => ({
    jobId: row.jobId,
    state: "cleanup_incomplete",
    cleanupComplete: false,
    code: "cleanup_incomplete",
    report: null,
  });
  async function complete(row: RecordJob): Promise<void> {
    const io = makeOps();
    let final: ReaPublicJob;
    let stage: ReaCleanupStage = "scope_completion";
    try {
      const result = await io.bounded(ports, row.scope!.completion, row.originalEnd);
      row.actualResult = result; // Retain canonical result before any projection or disposal.
      stage = "scope_dispose";
      const disposed = await invoke(io, row.originalEnd, () => row.scope!.dispose(row.originalEnd));
      if (!disposed.cleaned || disposalTimedOut || quarantine) throw Error("cleanup");
      stage = "result_projection";
      assert(result.job.jobId === row.jobId);
      final = ReaPublicJobSchema.parse(result.job);
      if (final.report)
        assert(
          final.report.source.workspaceId === row.selection.workspaceId &&
            final.report.source.label === row.selection.relativeDirectory,
        );
      if ((row.cancelled || closed) && ["verified", "ready", "partial"].includes(final.state))
        final = {
          jobId: row.jobId,
          state: "cancelled",
          cleanupComplete: true,
          code: "cancelled",
          report: null,
        };
      if (!final.cleanupComplete) throw Error("cleanup");
      stage = "terminal_publish";
      if (result.admitted)
        await invoke(io, row.originalEnd, () =>
          ports.publish(row.input!, {
            admitted: true,
            job: final,
            resourceDigest: result.resourceDigest,
          }),
        );
      stage = "final_store_join";
      if (!(await invoke(io, row.originalEnd, () => ports.join(row.originalEnd))))
        throw Error("journal-unjoined");
      fence(row.originalEnd);
      if (row.kind === "prerequisite_verification" && final.state === "verified") {
        assert(result.resourceDigest && /^[a-f\d]{64}$/u.test(result.resourceDigest));
        if (!closed && !row.cancelled && !quarantine)
          verifiedResourceDigest = result.resourceDigest;
      }
      if (final.code === "runtime_unverified" || final.code === "resource_mismatch")
        verifiedResourceDigest = null;
    } catch {
      reportReaCleanupFailure(ports.reportCleanupFailure, () => ({
        scope: "service",
        stage,
        deadlineExpired: now() >= row.originalEnd,
        pendingIO: io.pending.size > 0,
        uncertain: io.uncertain,
      }));
      final = incomplete(row);
      markQuarantine(row);
      // The scope and original completion remain reachable if a bounded view failed.
      try {
        if (row.scope) await invoke(io, row.originalEnd, () => row.scope!.dispose(row.originalEnd));
      } catch {
        quarantine = true;
      }
    }
    row.job = ReaPublicJobSchema.parse(final);
    if (final.cleanupComplete) {
      terminal.push(row.jobId);
      while (terminal.length > 10) records.delete(terminal.shift()!);
      if (active === row) active = null;
    }
    finishOps(io);
  }
  function basic(): Failure | null {
    if (closed) return failure("closed");
    if (ports.platform !== "darwin") return failure("unsupported_platform");
    if (!ports.configured || !ports.owner) return failure("runtime_unverified");
    if (quarantine) return failure("quarantined");
    return null;
  }
  async function admit(
    kind: OwnedJobInput["kind"],
    input: Owner & { relativeDirectory?: string; requestId?: string },
    list: ReaWorkspaceList,
  ) {
    const rejected = basic();
    if (rejected) return rejected;
    const existingRequest =
      kind === "analysis" && input.requestId
        ? requests.get(selectionKey(input.workspaceId, input.requestId))
        : undefined;
    const repeat = kind === "prerequisite_verification" ? verificationAttempt : null;
    const replay = Boolean(existingRequest || repeat);
    const start = now(),
      originalEnd = start + (replay ? 10000 : 90000),
      workEnd = replay ? originalEnd : originalEnd - 10000;
    const token = {};
    if (!replay) {
      if (active || reservation) return failure("busy");
      if (kind === "analysis" && !verifiedResourceDigest) return failure("runtime_unverified");
      reservation = { token, originalEnd };
    }
    const io = makeOps();
    try {
      const owned = await owns(input, list, workEnd, io);
      if (closed) return failure("closed");
      if (!owned) return failure("invalid_workspace");
      await recover(io, workEnd);
      if (closed) return failure("closed");
      if (quarantine) return failure("quarantined");
      const restored =
        kind === "analysis" && input.requestId
          ? requests.get(selectionKey(input.workspaceId, input.requestId))
          : undefined;
      const request = existingRequest ?? restored;
      if (request) {
        if (request.cwd !== input.cwd || request.relativeDirectory !== input.relativeDirectory)
          return failure("invalid_request");
        return { ok: true as const, jobId: request.jobId, state: "validating" as const };
      }
      if (repeat) {
        if (
          repeat.selection.workspaceId !== input.workspaceId ||
          repeat.selection.cwd !== input.cwd
        )
          return failure("invalid_request");
        return { ok: true as const, jobId: repeat.jobId, state: "verifying" as const };
      }
      // Recovery may have loaded prior request identities but never runtime authority.
      if (kind === "analysis" && !verifiedResourceDigest) return failure("runtime_unverified");
      const jobId = randomUUID();
      const row: RecordJob = {
        jobId,
        kind,
        originalEnd,
        workEnd,
        cancelled: false,
        admissionKnown: false,
        selection: Object.freeze({
          workspaceId: input.workspaceId,
          cwd: input.cwd,
          relativeDirectory: input.relativeDirectory ?? REA_PREREQUISITE_LABEL,
          requestId: input.requestId ?? randomUUID(),
        }),
        job: {
          jobId,
          state: kind === "analysis" ? "validating" : "verifying",
          cleanupComplete: false,
          code: null,
          report: null,
        },
      };
      active = row;
      retain(row);
      if (kind === "prerequisite_verification") verificationAttempt = row;
      row.input = Object.freeze({
        kind,
        jobId,
        requestId: row.selection.requestId,
        owner: { ...ports.owner!, workspaceId: input.workspaceId },
        cwd: input.cwd,
        relativeDirectory: row.selection.relativeDirectory,
        originalEnd,
        workEnd,
        expectedResourceDigest: kind === "analysis" ? verifiedResourceDigest : null,
        cancelled: () => row.cancelled || closed,
        onState: (state: "capturing" | "running") => {
          if (!row.cancelled && !closed && activeStates.has(row.job.state))
            row.job = { ...row.job, state };
        },
      });
      const acquired = ports.createJob(row.input);
      row.scope = acquired.scope;
      row.completion = complete(row);
      void row.completion.catch(() => undefined);
      await io.bounded(ports, acquired.admitted, workEnd);
      row.admissionKnown = true;
      if (closed) {
        row.cancelled = true;
        row.scope.cancel();
        return failure("closed");
      }
      return kind === "analysis"
        ? { ok: true as const, jobId, state: "validating" as const }
        : { ok: true as const, jobId, state: "verifying" as const };
    } catch {
      if (active?.scope && active.completion) {
        try {
          await io.bounded(ports, active.completion, originalEnd);
          const code = active.job.code;
          if (
            active.job.cleanupComplete &&
            code &&
            [
              "resource_limit",
              "invalid_target",
              "source_changed",
              "deadline",
              "runtime_unverified",
              "invalid_request",
            ].includes(code)
          )
            return failure(code as ReaErrorCode);
        } catch {
          markQuarantine(active);
        }
      }
      if (active && !active.scope) {
        active.job = incomplete(active);
        markQuarantine(active);
      }
      if (io.pending.size || io.uncertain) markQuarantine(active ?? undefined);
      return failure(
        quarantine ? "quarantined" : now() >= workEnd ? "deadline" : "invalid_workspace",
      );
    } finally {
      finishOps(io);
      if (reservation?.token === token && !quarantine) reservation = null;
    }
  }
  return {
    availability,
    async verify(input: Owner, list: ReaWorkspaceList) {
      if (!reaVerifyRpc.input.safeParse(input).success) return failure("invalid_workspace");
      const result = await admit("prerequisite_verification", input, list);
      return result.ok
        ? { ok: true as const, jobId: result.jobId, state: "verifying" as const }
        : result;
    },
    async start(
      input: Owner & { relativeDirectory: string; consent: true; requestId?: string },
      list: ReaWorkspaceList,
    ) {
      if (!reaStartRpc.input.safeParse(input).success) return failure("invalid_target");
      const result = await admit("analysis", input, list);
      return result.ok
        ? { ok: true as const, jobId: result.jobId, state: "validating" as const }
        : result;
    },
    async get(input: Owner & { jobId?: string }, list: ReaWorkspaceList) {
      if (!reaGetRpc.input.safeParse(input).success) return failure("not_found");
      if (closed) return failure("closed");
      const io = makeOps(),
        end = now() + 10000;
      try {
        const owned = await owns(input, list, end, io);
        if (closed) return failure("closed");
        if (!owned) return failure("not_found");
        await recover(io, end);
        if (closed) return failure("closed");
        const row = input.jobId
          ? records.get(input.jobId)
          : [...records.values()]
              .reverse()
              .find(
                (value) =>
                  value.selection.workspaceId === input.workspaceId &&
                  value.selection.cwd === input.cwd,
              );
        return row &&
          row.selection.workspaceId === input.workspaceId &&
          row.selection.cwd === input.cwd
          ? publicView(row)
          : failure("not_found");
      } catch {
        return failure("not_found");
      } finally {
        finishOps(io);
      }
    },
    async cancel(input: Owner & { jobId: string }, list: ReaWorkspaceList) {
      if (!reaCancelRpc.input.safeParse(input).success) return failure("not_found");
      if (closed) return failure("closed");
      const io = makeOps(),
        end = now() + 10000;
      try {
        const owned = await owns(input, list, end, io);
        if (closed) return failure("closed");
        if (!owned) return failure("not_found");
        await recover(io, end);
        if (closed) return failure("closed");
        const row = records.get(input.jobId);
        if (
          !row ||
          row.selection.workspaceId !== input.workspaceId ||
          row.selection.cwd !== input.cwd
        )
          return failure("not_found");
        if (activeStates.has(row.job.state)) {
          row.cancelled = true;
          row.job = { ...row.job, state: "cancelling" };
          row.scope?.cancel();
        }
        return publicView(row);
      } catch {
        return failure("not_found");
      } finally {
        finishOps(io);
      }
    },
    dispose(): Promise<{ cleaned: boolean }> {
      closed = true;
      if (disposal) return disposal;
      const row = active;
      if (row) {
        row.cancelled = true;
        row.scope?.cancel();
      }
      const end = Math.min(
        row?.originalEnd ?? reservation?.originalEnd ?? now() + 7000,
        now() + 7000,
      );
      disposal = (async () => {
        try {
          if (row?.completion) {
            fence(end);
            await ports.wait(row.completion, end);
            fence(end);
          }
          for (;;) {
            fence(end);
            const batch = [...operations].flatMap((io) => [...io.pending]);
            if (!batch.length) break;
            await ports.wait(Promise.allSettled(batch), end);
            fence(end);
          }
          const joined = await ports.wait(ports.join(end), end);
          fence(end);
          return {
            cleaned:
              joined &&
              !quarantine &&
              ![...operations].some((io) => io.uncertain || io.pending.size),
          };
        } catch {
          disposalTimedOut = true;
          markQuarantine(row ?? undefined);
          return { cleaned: false };
        }
      })();
      void disposal.catch(() => undefined);
      return disposal;
    },
  };
}

const containsControl = (value: string) =>
  Array.from(value).some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
function configuredHost(host: TrustedReaHost | undefined): host is TrustedReaHost {
  if (
    !host ||
    typeof host.serverId !== "string" ||
    !host.serverId ||
    typeof host.pluginId !== "string" ||
    !host.pluginId ||
    host.installationId !== host.pluginId
  )
    return false;
  if (
    typeof host.home !== "string" ||
    !path.isAbsolute(host.home) ||
    path.normalize(host.home) !== host.home ||
    host.home === "/" ||
    containsControl(host.home)
  )
    return false;
  if (host.packagedRuntime === null) return true;
  const location = host.packagedRuntime;
  return Boolean(
    location &&
    [location.resourcesPath, location.nodeExecPath].every(
      (value) =>
        typeof value === "string" &&
        path.isAbsolute(value) &&
        path.normalize(value) === value &&
        !containsControl(value),
    ),
  );
}

/** Production binding is server-only; no environment selector or test adapter. */
export function createHostReaService(host?: TrustedReaHost) {
  host = configuredHost(host) ? host : undefined;
  const now = () => Number(process.hrtime.bigint() / 1000000n);
  const clock: ClockPorts = {
    now,
    wait<T>(original: Promise<T>, end: number): Promise<T> {
      const admitted = now() < end;
      void original.catch(() => undefined);
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("deadline")), Math.max(0, end - now()));
        void original.then(
          (value) => {
            clearTimeout(timer);
            if (admitted && now() < end) resolve(value);
            else reject(Error("deadline"));
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
    },
  };
  const store = host ? createReaJobStore(host, clock) : null;
  const reportCleanupFailure: ReaCleanupReporter = (failure) =>
    console.error("factory.rea.cleanup", JSON.stringify(failure));
  return createReaService({
    ...clock,
    reportCleanupFailure,
    platform:
      process.platform === "darwin" && process.arch !== "arm64"
        ? "unsupported_arch"
        : process.platform,
    configured: Boolean(host?.packagedRuntime),
    owner: host ? { hostId: host.serverId, installId: host.installationId } : null,
    canonicalDirectory: canonicalWorkspaceDirectory,
    recover: (end) =>
      store ? store.recover(end) : Promise.resolve({ jobs: [], quarantined: false }),
    createJob: (input) => {
      assert(host && store);
      return createOwnedReaJob(host, input, clock, store, reportCleanupFailure);
    },
    publish: (input, result) => {
      assert(store);
      return store.terminal(input, result.job, result.resourceDigest);
    },
    quarantine: (jobId, end) => {
      assert(store);
      return store.quarantine(jobId, end);
    },
    join: (end) => (store ? store.join(end) : Promise.resolve(true)),
  });
}

/** Observed canonical ownership fence; not an atomic filesystem snapshot. */
export async function canonicalWorkspaceDirectory(directory: string): Promise<string> {
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory)
    throw Error("invalid-workspace");
  let current = path.parse(directory).root;
  for (const component of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const value = await lstat(current);
    if (value.isSymbolicLink() || !value.isDirectory()) throw Error("invalid-workspace");
  }
  return realpath(directory);
}
