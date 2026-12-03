import assert from "node:assert/strict";
import path from "node:path";
import { constants, type Stats } from "node:fs";
import { open, lstat, realpath, mkdir, opendir, link, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createParentRuntimeBridge, type ParentBridgeInput } from "./parent-runtime.server";
import { createDirectorySnapshot, type SnapshotScope } from "./target.server";
import {
  createRunnerAdapter,
  type RunnerLease,
  type RunnerOutcome,
  type RunnerOriginal,
} from "./runner.server";
import { createStableReadFiles, decodeJSON, type ReadFiles } from "./runner-files.server";
import { Operations, UncertainIO, sha256, type ClockPorts } from "./runtime.server";
import { snapshotFileListDigest, parseDescriptor } from "./runner-runtime/protocol.server.mjs";
import { createProfile } from "./runner-runtime/profile.server.mjs";
import { ReaPublicJobSchema, RelativeDirectorySchema, type ReaPublicJob } from "./contracts.shared";
import { ReaError } from "./errors.server";
import {
  reportReaCleanupFailure,
  type ReaCleanupReporter,
  type ReaCleanupStage,
} from "./cleanup-diagnostics.server";

export type TrustedReaHost = ParentBridgeInput["host"];
export const REA_PREREQUISITE_LABEL = "runtime-prerequisite";
export interface OwnedJobInput {
  readonly kind: "analysis" | "prerequisite_verification";
  readonly jobId: string;
  readonly requestId: string;
  readonly owner: ParentBridgeInput["owner"];
  readonly cwd: string;
  readonly relativeDirectory: string;
  readonly originalEnd: number;
  readonly workEnd: number;
  readonly expectedResourceDigest: string | null;
  readonly cancelled: () => boolean;
  readonly onState: (state: "capturing" | "running") => void;
}
export interface OwnedJobResult {
  readonly admitted: boolean;
  readonly job: ReaPublicJob;
  readonly resourceDigest: string | null;
}
export interface OwnedJobScope {
  readonly completion: Promise<OwnedJobResult>;
  cancel(): void;
  dispose(end: number): Promise<{ cleaned: boolean }>;
}
export interface RecoveredJob {
  readonly kind: OwnedJobInput["kind"];
  readonly requestId: string;
  readonly owner: ParentBridgeInput["owner"];
  readonly cwd: string;
  readonly relativeDirectory: string;
  readonly jobId: string;
  readonly job: ReaPublicJob | null;
}
export interface RecoveryResult {
  readonly jobs: readonly RecoveredJob[];
  readonly quarantined: boolean;
}
const same = (a: Stats, b: Stats) =>
  ["dev", "ino", "size", "uid", "mode", "nlink", "mtimeMs", "ctimeMs"].every(
    (key) => a[key as keyof Stats] === b[key as keyof Stats],
  );
const preanalysisCancel = Symbol("owned-preanalysis-cancel");
const record = (value: unknown): Record<string, unknown> => {
  assert(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
};
const missing = (error: unknown) =>
  error && typeof error === "object" && "code" in error && error.code === "ENOENT";
const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u.test(value);

/** One installation-scoped IO owner. Original operations survive deadline views;
 * failures retain partial directories. No PID is ever recovered from disk. */
export function createReaJobStore(host: TrustedReaHost, clock: ClockPorts) {
  const io = new Operations();
  const handles = new Set<Awaited<ReturnType<typeof open>>>();
  const directories = new Set<Awaited<ReturnType<typeof opendir>>>();
  const identities = new Map<string, { dev: number; ino: number; uid: number; mode: number }>();
  const root = path.join(host.home, "plugin-runtime", sha256(host.pluginId), "rea-v1");
  let quarantined = false,
    recovery: Promise<RecoveryResult> | null = null;
  const check = (end: number) => assert(Number.isSafeInteger(end) && clock.now() < end);
  async function canonical(directory: string, end: number): Promise<void> {
    assert(path.isAbsolute(directory) && path.normalize(directory) === directory);
    let current = path.parse(directory).root;
    for (const part of directory.slice(current.length).split(path.sep).filter(Boolean)) {
      check(end);
      current = path.join(current, part);
      const value = await lstat(current);
      check(end);
      assert(!value.isSymbolicLink() && value.isDirectory());
    }
    assert((await realpath(directory)) === directory);
    check(end);
  }
  async function ownedDirectory(directory: string, end: number): Promise<void> {
    await canonical(directory, end);
    const value = await lstat(directory);
    check(end);
    assert(value.uid === process.getuid!() && (value.mode & 0o777) === 0o700);
    const captured = identities.get(directory);
    if (captured)
      assert(
        captured.dev === value.dev &&
          captured.ino === value.ino &&
          captured.uid === value.uid &&
          captured.mode === value.mode,
      );
    else
      identities.set(directory, {
        dev: value.dev,
        ino: value.ino,
        uid: value.uid,
        mode: value.mode,
      });
  }
  function transaction<T>(end: number, call: () => Promise<T>): Promise<T> {
    // The operation, including FD cleanup, is retained before any caller awaits it.
    const original = io.invoke(clock, end, call);
    return io.bounded(clock, original, end);
  }
  async function close(handle: Awaited<ReturnType<typeof open>>): Promise<void> {
    try {
      await handle.close();
      handles.delete(handle);
    } catch {
      quarantined = true;
      throw new UncertainIO();
    }
  }
  async function closeDirectory(iterator: Awaited<ReturnType<typeof opendir>>): Promise<void> {
    try {
      await iterator.close();
      directories.delete(iterator);
    } catch {
      quarantined = true;
      throw new UncertainIO();
    }
  }
  async function readRaw(
    file: string,
    cap: number,
    end: number,
    privateFile: boolean,
  ): Promise<{ bytes: Buffer; mtimeMs: number }> {
    await canonical(path.dirname(file), end);
    const before = await lstat(file);
    check(end);
    assert(
      before.isFile() &&
        !before.isSymbolicLink() &&
        before.nlink === 1 &&
        before.size <= cap &&
        before.size >= 0,
    );
    if (privateFile) assert(before.uid === process.getuid!() && (before.mode & 0o777) === 0o600);
    const bytes = Buffer.alloc(before.size + 1);
    check(end);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    handles.add(handle);
    try {
      assert(same(before, await handle.stat()));
      check(end);
      let count = 0;
      while (count < bytes.length) {
        check(end);
        const row = await handle.read(bytes, count, bytes.length - count, count);
        check(end);
        if (!row.bytesRead) break;
        count += row.bytesRead;
      }
      assert(
        count === before.size &&
          same(before, await handle.stat()) &&
          same(before, await lstat(file)),
      );
      await canonical(path.dirname(file), end);
      return { bytes: bytes.subarray(0, count), mtimeMs: before.mtimeMs };
    } finally {
      await close(handle);
    }
  }
  async function exclusiveRaw(
    file: string,
    bytes: Buffer,
    end: number,
    mode: number,
  ): Promise<void> {
    await canonical(path.dirname(file), end);
    check(end);
    const handle = await open(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    handles.add(handle);
    try {
      await handle.writeFile(bytes);
      check(end);
      await handle.sync();
      check(end);
      assert((await handle.stat()).size === bytes.length);
    } finally {
      await close(handle);
    }
    check(end);
  }
  async function ensureRoot(end: number): Promise<void> {
    await canonical(host.home, end);
    const home = await lstat(host.home);
    check(end);
    assert(home.uid === process.getuid!() && (home.mode & 0o022) === 0);
    let current = host.home;
    for (const part of ["plugin-runtime", sha256(host.pluginId), "rea-v1"]) {
      current = path.join(current, part);
      check(end);
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))
          throw error;
      }
      await ownedDirectory(current, end);
    }
  }
  async function names(end: number): Promise<string[]> {
    await ownedDirectory(root, end);
    const iterator = await opendir(root);
    directories.add(iterator);
    const result: string[] = [];
    try {
      for (;;) {
        check(end);
        const item = await iterator.read();
        check(end);
        if (!item) break;
        assert(result.length < 512);
        result.push(item.name);
      }
    } finally {
      await closeDirectory(iterator);
    }
    return result;
  }
  async function recover(end: number): Promise<RecoveryResult> {
    try {
      await ownedDirectory(root, end);
    } catch (error) {
      if (missing(error)) return { jobs: [], quarantined: false };
      throw error;
    }
    const rows: { entry: RecoveredJob; mtimeMs: number }[] = [];
    for (const name of await names(end)) {
      if (name === "installation-quarantine.json") {
        quarantined = true;
        continue;
      }
      if (!uuid(name)) {
        quarantined = true;
        continue;
      }
      const directory = path.join(root, name);
      try {
        await ownedDirectory(directory, end);
        const admission = record(
          decodeJSON(
            (await readRaw(path.join(directory, "admission.json"), 32768, end, true)).bytes,
            32768,
          ),
        );
        const owner = record(admission.owner);
        assert(
          admission.schemaVersion === 1 &&
            admission.jobId === name &&
            (admission.kind === "analysis" || admission.kind === "prerequisite_verification"),
        );
        assert(
          owner.hostId === host.serverId &&
            owner.installId === host.installationId &&
            typeof owner.workspaceId === "string" &&
            owner.workspaceId.length > 0 &&
            owner.workspaceId.length <= 128,
        );
        assert(
          typeof admission.cwd === "string" &&
            path.isAbsolute(admission.cwd) &&
            path.normalize(admission.cwd) === admission.cwd,
        );
        assert(
          typeof admission.requestId === "string" &&
            /^[A-Za-z0-9_-]{1,128}$/u.test(admission.requestId),
        );
        assert(RelativeDirectorySchema.safeParse(admission.relativeDirectory).success);
        let job: ReaPublicJob;
        let mtimeMs = 0;
        try {
          // Publication occurs only after its original private FD close. An
          // unfinished stage or a quarantine marker prevents terminal recovery.
          const children = await (async () => {
            const iterator = await opendir(directory);
            directories.add(iterator);
            const values: string[] = [];
            try {
              for (;;) {
                check(end);
                const entry = await iterator.read();
                if (!entry) break;
                assert(values.length < 520);
                values.push(entry.name);
              }
            } finally {
              await closeDirectory(iterator);
            }
            return values;
          })();
          assert(!children.includes("terminal.stage") && !children.includes("quarantine.json"));
          const terminalBytes = await readRaw(
            path.join(directory, "terminal.json"),
            2097152,
            end,
            true,
          );
          mtimeMs = terminalBytes.mtimeMs;
          const terminal = record(decodeJSON(terminalBytes.bytes, 2097152));
          assert(
            terminal.schemaVersion === 1 &&
              terminal.jobId === name &&
              JSON.stringify(terminal.owner) === JSON.stringify(owner),
          );
          job = ReaPublicJobSchema.parse(terminal.job);
          assert(job.jobId === name && job.cleanupComplete);
          if (job.state === "verified") assert(admission.kind === "prerequisite_verification");
          if (job.report)
            assert(
              admission.kind === "analysis" &&
                job.report.source.workspaceId === owner.workspaceId &&
                job.report.source.label === admission.relativeDirectory,
            );
        } catch {
          quarantined = true;
          job = {
            jobId: name,
            state: "cleanup_incomplete",
            cleanupComplete: false,
            code: "cleanup_incomplete",
            report: null,
          };
        }
        rows.push({
          mtimeMs,
          entry: {
            kind: admission.kind,
            requestId: admission.requestId,
            owner: owner as unknown as ParentBridgeInput["owner"],
            cwd: admission.cwd,
            relativeDirectory: String(admission.relativeDirectory),
            jobId: name,
            job,
          },
        });
      } catch {
        quarantined = true;
      }
      // Retain at most ten complete projections while preserving request identities.
      const clean = rows
        .filter((row) => row.entry.job?.cleanupComplete)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const old of clean.slice(0, Math.max(0, clean.length - 10)))
        old.entry = { ...old.entry, job: null };
    }
    rows.sort((a, b) => a.mtimeMs - b.mtimeMs || a.entry.jobId.localeCompare(b.entry.jobId));
    return { jobs: rows.map((row) => row.entry), quarantined };
  }
  return {
    recover(end: number): Promise<RecoveryResult> {
      if (!recovery) {
        recovery = transaction(end, () => recover(end)).catch(() => {
          quarantined = true;
          return { jobs: [], quarantined: true };
        });
        void recovery.catch(() => undefined);
      }
      return recovery;
    },
    readHint(file: string, end: number) {
      return transaction(end, async () => (await readRaw(file, 8388608, end, false)).bytes);
    },
    create(input: OwnedJobInput, admission: unknown): Promise<void> {
      return transaction(input.workEnd, async () => {
        await ensureRoot(input.workEnd);
        assert(!quarantined);
        if ((await names(input.workEnd)).length >= 512) throw new ReaError("resource_limit");
        const jobRoot = path.join(root, input.jobId);
        await mkdir(jobRoot, { mode: 0o700 });
        try {
          await ownedDirectory(jobRoot, input.workEnd);
          await exclusiveRaw(
            path.join(jobRoot, "admission.json"),
            Buffer.from(JSON.stringify(admission)),
            input.workEnd,
            0o600,
          );
        } catch {
          quarantined = true;
          throw new UncertainIO();
        }
      });
    },
    mkdir(jobId: string, relative: string, mode: number, end: number) {
      return transaction(end, async () => {
        const directory = path.join(root, jobId, relative);
        await ownedDirectory(path.join(root, jobId), end);
        await mkdir(directory, { mode });
        check(end);
      });
    },
    write(jobId: string, relative: string, bytes: Buffer, end: number, mode = 0o600) {
      return transaction(end, async () => {
        await ownedDirectory(path.join(root, jobId), end);
        await exclusiveRaw(path.join(root, jobId, relative), bytes, end, mode);
      });
    },
    terminal(input: OwnedJobInput, job: ReaPublicJob, digest: string | null): Promise<void> {
      return transaction(input.originalEnd, async () => {
        const directory = path.join(root, input.jobId);
        await ownedDirectory(directory, input.originalEnd);
        const bytes = Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            jobId: input.jobId,
            owner: input.owner,
            job,
            resourceDigest: digest,
          }),
        );
        assert(bytes.length <= 2097152);
        await exclusiveRaw(path.join(directory, "terminal.stage"), bytes, input.originalEnd, 0o600);
        check(input.originalEnd);
        await link(path.join(directory, "terminal.stage"), path.join(directory, "terminal.json"));
        check(input.originalEnd);
        await unlink(path.join(directory, "terminal.stage"));
        check(input.originalEnd);
      });
    },
    quarantine(jobId: string | null, end: number): Promise<void> {
      quarantined = true;
      return transaction(end, async () => {
        await ensureRoot(end);
        const file = jobId
          ? path.join(root, jobId, "quarantine.json")
          : path.join(root, "installation-quarantine.json");
        try {
          await exclusiveRaw(
            file,
            Buffer.from('{"schemaVersion":1,"quarantined":true}'),
            end,
            0o600,
          );
        } catch (error) {
          if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))
            throw error;
        }
      });
    },
    async join(end: number): Promise<boolean> {
      try {
        for (;;) {
          check(end);
          const batch = [...io.pending];
          if (!batch.length) break;
          await clock.wait(Promise.allSettled(batch), end);
        }
        return !io.uncertain && handles.size === 0 && directories.size === 0;
      } catch {
        quarantined = true;
        return false;
      }
    },
    jobRoot: (jobId: string) => path.join(root, jobId),
    receipt: () =>
      Object.freeze({
        pendingIO: io.pending.size,
        openFD: handles.size + directories.size,
        uncertain: io.uncertain,
        quarantined,
      }),
  };
}
export type ReaJobStore = ReturnType<typeof createReaJobStore>;

/** Preserve the exact FD-owning original, not only the runner's deadline view. */
export function retainJobReadFiles(
  clock: ClockPorts,
  io: Operations,
  original: ReadFiles,
): ReadFiles {
  return {
    read: (file, cap, end, readOnly) =>
      io.invoke(clock, end, () => original.read(file, cap, end, readOnly)),
    directory: (directory, end, readOnly) =>
      io.invoke(clock, end, () => original.directory(directory, end, readOnly)),
    list: (directory, end) => io.invoke(clock, end, () => original.list(directory, end)),
  };
}

/** Actual production composition: fixed B bridge, canonical runner and owned
 * snapshot. No caller-selected process, environment, module or trust adapter. */
export function createOwnedReaJob(
  host: TrustedReaHost,
  input: OwnedJobInput,
  clock: ClockPorts,
  store: ReaJobStore,
  reportCleanupFailure?: ReaCleanupReporter,
): { scope: OwnedJobScope; admitted: Promise<void> } {
  let resolveAdmission!: () => void, rejectAdmission!: (error: unknown) => void;
  const admitted = new Promise<void>((resolve, reject) => {
    resolveAdmission = resolve;
    rejectAdmission = reject;
  });
  void admitted.catch(() => undefined);
  let cancelRequested = false,
    terminal = false,
    uncertain = false,
    admittedKnown = false;
  let snapshot: SnapshotScope | null = null,
    bridge: ReturnType<typeof createParentRuntimeBridge> | null = null,
    runner: RunnerLease | null = null;
  const fileOps = new Operations();
  let adapter: ReturnType<typeof createRunnerAdapter> | null = null;
  let outcome: RunnerOutcome | null = null,
    resourceDigest: string | null = null;
  let proofStarted = false,
    proofSucceeded = false;
  const signal = new AbortController(),
    jobRoot = store.jobRoot(input.jobId);
  const cancelled = () => cancelRequested || input.cancelled();
  const fence = (cleanup = false) =>
    assert(clock.now() < (cleanup ? input.originalEnd : input.workEnd));
  let cleanupReported = false;
  async function join(limit: number): Promise<boolean> {
    limit = Math.min(limit, input.originalEnd);
    let stage: ReaCleanupStage = "snapshot_join";
    const failed = (): false => {
      if (!cleanupReported) {
        cleanupReported = true;
        reportReaCleanupFailure(reportCleanupFailure, () => ({
          scope: "job",
          stage,
          deadlineExpired: clock.now() >= limit,
          pendingIO: fileOps.pending.size > 0,
          uncertain: uncertain || fileOps.uncertain,
        }));
      }
      return false;
    };
    try {
      if (snapshot && !(await clock.wait(snapshot.join(limit), limit)).joined) return failed();
      stage = "runner_dispose";
      if (runner && !(await clock.wait(runner.dispose(limit), limit)).cleaned) return failed();
      stage = "bridge_join";
      if (bridge && !(await clock.wait(bridge.join(limit), limit)).joined) return failed();
      stage = "file_ops_drain";
      for (;;) {
        assert(clock.now() < limit);
        const batch = [...fileOps.pending];
        if (!batch.length) break;
        await clock.wait(Promise.allSettled(batch), limit);
      }
      if (uncertain || (adapter && fileOps.uncertain)) return failed();
      stage = "store_join";
      const joined = (await store.join(limit)) && clock.now() < limit;
      return joined || failed();
    } catch {
      uncertain = true;
      return failed();
    }
  }
  const safe = (
    state: ReaPublicJob["state"],
    code: ReaPublicJob["code"],
    cleanupComplete: boolean,
    report: ReaPublicJob["report"] = null,
  ) => ReaPublicJobSchema.parse({ jobId: input.jobId, state, code, cleanupComplete, report });
  async function run(): Promise<OwnedJobResult> {
    let result: ReaPublicJob | null = null;
    try {
      fence();
      assert(
        input.originalEnd - input.workEnd === 10000 && input.originalEnd - clock.now() <= 90000,
      );
      assert(
        host.serverId === input.owner.hostId &&
          host.installationId === input.owner.installId &&
          host.installationId === host.pluginId &&
          uuid(input.jobId),
      );
      const admission = {
        schemaVersion: 1,
        kind: input.kind,
        jobId: input.jobId,
        requestId: input.requestId,
        nonce: randomUUID(),
        owner: input.owner,
        cwd: input.cwd,
        relativeDirectory: input.relativeDirectory,
        originalEnd: input.originalEnd,
        workEnd: input.workEnd,
      };
      await store.create(input, admission);
      fence();
      admittedKnown = true;
      resolveAdmission();
      if (cancelled()) throw preanalysisCancel;
      let source: {
        workspaceId: string;
        label: string;
        snapshotDigest: string;
        fileCount: number;
        bytes: number;
      };
      if (input.kind === "prerequisite_verification") {
        await store.mkdir(input.jobId, "snapshot", 0o500, input.workEnd);
        await store.write(
          input.jobId,
          "snapshot-manifest.json",
          Buffer.from("[]"),
          input.workEnd,
          0o400,
        );
        source = {
          workspaceId: input.owner.workspaceId,
          label: REA_PREREQUISITE_LABEL,
          snapshotDigest: snapshotFileListDigest([]),
          fileCount: 0,
          bytes: 0,
        };
      } else {
        input.onState("capturing");
        snapshot = createDirectorySnapshot(
          {
            workspaceId: input.owner.workspaceId,
            workspaceRoot: input.cwd,
            relativeDirectory: input.relativeDirectory,
            jobDirectory: jobRoot,
            originalEnd: input.originalEnd,
            workEnd: input.workEnd,
          },
          clock,
          cancelled,
        );
        const captured = await clock.wait(snapshot.completion, input.workEnd);
        fence();
        source = captured.source;
      }
      if (cancelled()) throw preanalysisCancel;
      assert(host.packagedRuntime);
      const hint = await store.readHint(
        path.join(host.packagedRuntime.resourcesPath, "rea/runtime-manifest.json"),
        input.workEnd,
      );
      fence();
      if (cancelled()) throw preanalysisCancel;
      resourceDigest = sha256(hint);
      if (input.kind === "analysis" && resourceDigest !== input.expectedResourceDigest)
        throw new ReaError("runtime_unverified");
      const descriptor = {
        schemaVersion: 1,
        kind: "static-directory-v1",
        jobId: input.jobId,
        nonce: admission.nonce,
        owner: input.owner,
        snapshot: {
          fileListDigest: source.snapshotDigest,
          files: source.fileCount,
          totalBytes: source.bytes,
        },
        resourceDigest,
        endMonotonicMs: input.originalEnd,
        workEndMonotonicMs: input.workEnd,
        policyVersion: "owned-static-v1",
      };
      const descriptorBytes = Buffer.from(JSON.stringify(descriptor));
      parseDescriptor(descriptorBytes, clock.now());
      await store.write(input.jobId, "job.json", descriptorBytes, input.workEnd);
      for (const name of ["home", "tmp", "cache"])
        await store.mkdir(input.jobId, name, 0o700, input.workEnd);
      if (cancelled()) throw preanalysisCancel;
      bridge = createParentRuntimeBridge(
        { host, owner: input.owner, jobRoot, descriptorBytes, originalEnd: input.originalEnd },
        clock,
      );
      proofStarted = true;
      if (input.kind === "prerequisite_verification") {
        const verified = await clock.wait(
          bridge.resolveVerifiedRuntime().completion,
          input.workEnd,
        );
        fence();
        assert(verified && verified.resourceDigest === resourceDigest);
        proofSucceeded = true;
        if (cancelled()) throw preanalysisCancel;
        result = safe("verified", null, true);
      } else {
        const originalFiles = createStableReadFiles({ ...clock, uid: process.getuid!() });
        adapter = createRunnerAdapter({
          ...clock,
          reportCleanupFailure,
          resolveVerifiedRuntime: () => bridge!.resolveVerifiedRuntime(),
          verifyAdmittedIntent: () => ({
            originalEnd: input.originalEnd,
            signal: signal.signal,
            completion: Promise.resolve({
              jobRoot,
              descriptorBytes,
              owner: input.owner,
              source,
              consent: true,
            }),
          }),
          readFiles: retainJobReadFiles(clock, fileOps, originalFiles),
          makeProfile: createProfile,
          stampLaunchIntent: async (stamp) => {
            fence();
            if (cancelled()) return { accepted: false };
            assert(
              stamp.jobId === input.jobId &&
                stamp.nonce === admission.nonce &&
                stamp.originalEnd === input.originalEnd &&
                stamp.resourceDigest === resourceDigest,
            );
            await store.write(
              input.jobId,
              "launch-intent.json",
              Buffer.from(JSON.stringify(stamp)),
              input.workEnd,
            );
            fence();
            return { accepted: true };
          },
          spawnOriginal: (spec) =>
            spawn(spec.command, [...spec.args], {
              cwd: spec.cwd,
              env: spec.env,
              shell: false,
              detached: false,
              stdio: [...spec.stdio],
            }) as unknown as RunnerOriginal,
        });
        const runtime = await adapter.resolveRuntime();
        fence();
        if (!runtime.ok)
          throw new ReaError(
            runtime.code === "runtime_deadline" ? "deadline" : "runtime_unverified",
          );
        proofSucceeded = true;
        if (cancelled()) throw preanalysisCancel;
        const intent = await adapter.prepareIntent({});
        fence();
        if (!intent.ok) {
          if (intent.code === "intent_cleanup_incomplete") {
            uncertain = true;
            throw new UncertainIO();
          }
          if (intent.code === "intent_cancelled" && cancelled() && proofSucceeded)
            throw preanalysisCancel;
          throw new ReaError(intent.code === "intent_deadline" ? "deadline" : "invalid_request");
        }
        if (cancelled()) throw preanalysisCancel;
        input.onState("running");
        runner = adapter.start({ runtime: runtime.runtime, intent: intent.intent });
        if (cancelled()) runner.cancel();
        outcome = await clock.wait(runner.completion, input.originalEnd);
        if (outcome.state === "ready" || outcome.state === "partial") {
          assert(outcome.cleaned && !outcome.quarantined && outcome.artifacts.projection);
          result = safe(outcome.state, null, true, outcome.artifacts.projection);
        } else if (outcome.state === "cancelled") result = safe("cancelled", "cancelled", true);
        else if (outcome.state === "cleanup_incomplete")
          result = safe("cleanup_incomplete", "cleanup_incomplete", false);
        else if (outcome.state === "error")
          result = safe(
            "error",
            outcome.code === "evidence_invalid" ? "invalid_evidence" : outcome.code,
            true,
          );
        else {
          const cancellation = [
            "cancelled_before_acquisition",
            "launch_stamp_cancelled",
            "late_success_after_cancel",
          ].includes(outcome.code);
          result = cancellation
            ? safe("cancelled", "cancelled", true)
            : safe(
                "error",
                outcome.code.includes("deadline")
                  ? "deadline"
                  : outcome.code === "invalid_runtime"
                    ? "runtime_unverified"
                    : "invalid_request",
                true,
              );
        }
      }
    } catch (error) {
      if (!admittedKnown) rejectAdmission(Error("durable-admission-refused"));
      if (error === preanalysisCancel && (!proofStarted || proofSucceeded))
        result = safe("cancelled", "cancelled", true);
      else if (snapshot?.receipt().cancelled && !proofStarted && cancelled())
        result = safe("cancelled", "cancelled", true);
      else
        result = safe(
          "error",
          error instanceof ReaError && error.code !== "closed"
            ? (error.code as ReaPublicJob["code"])
            : clock.now() >= input.workEnd
              ? "deadline"
              : "runtime_unverified",
          true,
        );
    }
    if (!(await join(input.originalEnd)) || !result || result.state === "cleanup_incomplete")
      result = safe("cleanup_incomplete", "cleanup_incomplete", false);
    if (cancelled() && result.state === "verified") result = safe("cancelled", "cancelled", true);
    if (result.state === "verified") {
      try {
        const receipt = bridge!.receipt();
        assert(
          receipt.attempts === 1 &&
            receipt.spentTotal === 14 &&
            !receipt.failed &&
            !receipt.uncertain &&
            receipt.pendingIO === 0 &&
            receipt.pendingFD === 0,
        );
      } catch {
        result = safe("cleanup_incomplete", "cleanup_incomplete", false);
        uncertain = true;
      }
    }
    terminal = true;
    return Object.freeze({ admitted: admittedKnown, job: result, resourceDigest });
  }
  const completion = Promise.resolve().then(run);
  void completion.catch(() => undefined);
  let disposal: Promise<{ cleaned: boolean }> | null = null;
  const scope: OwnedJobScope = Object.freeze({
    completion,
    cancel() {
      cancelRequested = true;
      signal.abort();
      runner?.cancel();
    },
    dispose(end: number) {
      if (disposal) return disposal;
      cancelRequested ||= !terminal;
      if (!terminal) {
        signal.abort();
        runner?.cancel();
      }
      const limit = Math.min(end, input.originalEnd);
      disposal = (async () => {
        try {
          const value = await clock.wait(completion, limit);
          return { cleaned: value.job.cleanupComplete && (await join(limit)) };
        } catch {
          uncertain = true;
          const marker = store.quarantine(admittedKnown ? input.jobId : null, input.originalEnd);
          void marker.catch(() => undefined);
          return { cleaned: false };
        }
      })();
      void disposal.catch(() => undefined);
      return disposal;
    },
  });
  return { scope, admitted };
}
