import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createRuntimeAuthority,
  sha256,
  type AdmissionEnvelope,
  type ClockPorts,
  type RuntimeHandle,
  type VerifiedRuntime,
} from "./runtime.server";
import {
  createIntentAuthority,
  validateArtifacts,
  ChildCleanupIncomplete,
  type IntentData,
  type IntentPorts,
  type JobIntent,
  type ReadFiles,
  type ValidatedArtifacts,
} from "./runner-files.server";
import {
  createOwnership,
  launchOwned,
  type Original,
  type OwnedRecord,
} from "./runner-runtime/owned-launch.server.mjs";
import { createProfile } from "./runner-runtime/profile.server.mjs";
import {
  reportReaCleanupFailure,
  type ReaCleanupReporter,
  type ReaCleanupStage,
} from "./cleanup-diagnostics.server";
interface Stream {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}
export interface RunnerOriginal extends Original {
  readonly stdin: Stream & { end(): unknown };
  readonly stdout: Stream;
  readonly stderr: Stream;
}
export interface SpawnSpec {
  readonly command: "/usr/bin/sandbox-exec";
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly shell: false;
  readonly detached: false;
  readonly stdio: readonly ["pipe", "pipe", "pipe"];
}
interface LaunchStamp {
  jobId: string;
  nonce: string;
  owner: IntentData["descriptor"]["owner"];
  resourceDigest: string;
  fileListDigest: string;
  originalEnd: number;
}
export interface RunnerPorts extends ClockPorts {
  reportCleanupFailure?: ReaCleanupReporter;
  /** Private passive parent-timing sink; production uses the fixed daemon log line. */
  parentTimingDiagnostic?: (row: Readonly<Record<string, unknown>>) => void;
  resolveVerifiedRuntime(): AdmissionEnvelope<VerifiedRuntime | null>;
  verifyAdmittedIntent: IntentPorts["verifyAdmittedIntent"];
  /** Settles only after durable stamp IO is joined. Throws are acquisition unknown. */
  stampLaunchIntent(stamp: Readonly<LaunchStamp>): Promise<Readonly<{ accepted: boolean }>>;
  spawnOriginal(spec: SpawnSpec): RunnerOriginal;
  readFiles: ReadFiles;
  makeProfile: typeof createProfile;
}
type ErrorCode =
  | "resource_mismatch"
  | "invalid_request"
  | "analysis_failed"
  | "evidence_invalid"
  | "deadline"
  | "cancelled";
type RefusedCode =
  | "invalid_runtime"
  | "invalid_intent"
  | "busy"
  | "intent_consumed"
  | "cancelled_before_acquisition"
  | "work_deadline_before_acquisition"
  | "launch_stamp_refused"
  | "launch_stamp_cancelled"
  | "launch_stamp_deadline"
  | "late_success_after_cancel";
type IncompleteCode =
  | "acquisition_unknown"
  | "spawn_ambiguous"
  | "original_unclosed"
  | "transport_invalid"
  | "artifacts_invalid"
  | "child_cleanup_incomplete"
  | "shutdown_deadline";
export type RunnerOutcome =
  | {
      state: "ready" | "partial";
      code: "none";
      cleaned: true;
      quarantined: false;
      artifacts: ValidatedArtifacts;
    }
  | {
      state: "error";
      code: ErrorCode;
      cleaned: true;
      quarantined: false;
      artifacts: ValidatedArtifacts;
    }
  | {
      state: "cancelled";
      code: "cancelled";
      cleaned: true;
      quarantined: false;
      artifacts: ValidatedArtifacts;
    }
  | {
      state: "refused";
      code: Exclude<RefusedCode, "late_success_after_cancel">;
      cleaned: true;
      quarantined: false;
      acquisition: "none" | "joined";
      artifacts: null;
    }
  | {
      state: "refused";
      code: "late_success_after_cancel";
      cleaned: true;
      quarantined: false;
      acquisition: "joined";
      artifacts: ValidatedArtifacts;
    }
  | {
      state: "cleanup_incomplete";
      code: IncompleteCode;
      cleaned: false;
      quarantined: true;
      acquisition: "unknown" | "returned";
      artifacts: null;
    };
export interface RunnerLease {
  readonly completion: Promise<RunnerOutcome>;
  cancel(): void;
  dispose(shutdownEnd: number): Promise<{ cleaned: boolean }>;
}
function refused(
  code: RefusedCode,
  acquisition: "none" | "joined" = "none",
  artifacts: ValidatedArtifacts | null = null,
): RunnerOutcome {
  if (code === "late_success_after_cancel") {
    assert(
      artifacts &&
        acquisition === "joined" &&
        (artifacts.childResult === "ready" || artifacts.childResult === "partial"),
    );
    return Object.freeze({
      state: "refused",
      code,
      cleaned: true,
      quarantined: false,
      acquisition: "joined",
      artifacts,
    });
  }
  assert(artifacts === null);
  return Object.freeze({
    state: "refused",
    code,
    cleaned: true,
    quarantined: false,
    acquisition,
    artifacts: null,
  });
}
const incomplete = (code: IncompleteCode, returned = false): RunnerOutcome =>
  Object.freeze({
    state: "cleanup_incomplete",
    code,
    cleaned: false,
    quarantined: true,
    acquisition: returned ? "returned" : "unknown",
    artifacts: null,
  });
function environment(jobRoot: string): Readonly<Record<string, string>> {
  return Object.freeze({
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    TZ: "UTC",
    HOME: `${jobRoot}/home`,
    TMPDIR: `${jobRoot}/tmp`,
    TMP: `${jobRoot}/tmp`,
    TEMP: `${jobRoot}/tmp`,
    XDG_CACHE_HOME: `${jobRoot}/cache`,
    ELECTRON_RUN_AS_NODE: "1",
    NO_UPDATE_NOTIFIER: "1",
  });
}
function refusedLease(code: RefusedCode): RunnerLease {
  const outcome = refused(code);
  const completion = Promise.resolve(outcome);
  void completion.catch(() => undefined);
  return Object.freeze({
    completion,
    cancel: () => undefined,
    dispose: async (shutdownEnd: number) => ({
      cleaned: Number.isSafeInteger(shutdownEnd) && shutdownEnd >= 0,
    }),
  });
}
/** Entirely internal server composition. Every mandatory port is captured through
 * its owning object so receiver-dependent trusted implementations remain valid. */
export function createRunnerAdapter(ports: RunnerPorts) {
  const runtime = createRuntimeAuthority({
    now: () => ports.now(),
    wait: (promise, end) => ports.wait(promise, end),
    resolveVerifiedRuntime: () => ports.resolveVerifiedRuntime(),
  });
  const files = createIntentAuthority({
    now: () => ports.now(),
    wait: (promise, end) => ports.wait(promise, end),
    readFiles: ports.readFiles,
    verifyAdmittedIntent: (value) => ports.verifyAdmittedIntent(value),
  });
  let singleton: RunnerLease | null = null;
  const retained: unknown[] = [];
  return {
    resolveRuntime: () => runtime.resolveRuntime(),
    prepareIntent: (value: unknown) => files.prepareIntent(value),
    start(request: { runtime: RuntimeHandle; intent: JobIntent }): RunnerLease {
      let r: ReturnType<typeof runtime.lookup>, foundData: ReturnType<typeof files.lookup>;
      try {
        r = runtime.lookup(request?.runtime);
        foundData = files.lookup(request?.intent);
      } catch {
        return refusedLease("invalid_runtime");
      }
      if (!r) return refusedLease("invalid_runtime");
      if (!foundData) return refusedLease("invalid_intent");
      const data = foundData;
      if (singleton || files.hasQuarantine()) return refusedLease("busy");
      if (data.consumed) return refusedLease("intent_consumed");
      data.consumed = true;
      let cancelled = false,
        eof = false,
        acquiring = false,
        stampStarted = false,
        stampSettled = false,
        stampAcknowledged = false,
        returned = false;
      let stage: IncompleteCode = "acquisition_unknown";
      let cleanupStage: ReaCleanupStage = "acquisition";
      let original: OwnedRecord<RunnerOriginal> | null = null;
      const ownership = createOwnership<RunnerOriginal>();
      const end = data.descriptor.endMonotonicMs,
        workEnd = data.descriptor.workEndMonotonicMs;
      let terminal: RunnerOutcome | null = null;
      let settle!: (value: RunnerOutcome) => void;
      const completion = new Promise<RunnerOutcome>((resolve) => {
        settle = resolve;
      });
      void completion.catch(() => undefined);
      const finish = (outcome: RunnerOutcome): void => {
        if (terminal) return;
        try {
          if (outcome.cleaned && ports.now() >= end)
            outcome = incomplete("shutdown_deadline", returned);
          if ((outcome.state === "ready" || outcome.state === "partial") && cancelledNow())
            outcome = refused("late_success_after_cancel", "joined", outcome.artifacts);
        } catch {
          outcome = incomplete("acquisition_unknown", returned);
        }
        terminal = outcome;
        if (!outcome.cleaned)
          reportReaCleanupFailure(ports.reportCleanupFailure, () => ({
            scope: "runner",
            stage: cleanupStage,
            deadlineExpired: ports.now() >= end,
            pendingIO: data.io.pending.size > 0,
            uncertain: data.io.uncertain,
          }));
        if (outcome.cleaned && singleton === lease) singleton = null;
        settle(outcome);
      };
      const endInput = (): void => {
        if (eof || !original || original.closed || original.exited) return;
        eof = true;
        try {
          original.child.stdin.end();
        } catch {
          original.failed = true;
        }
      };
      const cancel = (): void => {
        cancelled = true;
        endInput();
      };
      const cancelledNow = (): boolean => cancelled || data.signal?.aborted === true;
      const fence = (): void => {
        assert(!cancelledNow() && ports.now() < workEnd);
      };
      const onAbort = (): void => cancel();
      data.signal?.addEventListener("abort", onAbort, { once: true });
      const streams = {
        stdoutEnded: false,
        stderrEnded: false,
        failed: false,
        stdout: Buffer.alloc(0),
        stdoutBytes: 0,
        stderrBytes: 0,
        stderrHash: createHash("sha256"),
      };
      let resolveStreams!: () => void;
      const streamDone = new Promise<void>((resolve) => {
        resolveStreams = resolve;
      });
      let stdoutDone = false,
        stderrDone = false;
      let diagnosticSeq = 0,
        diagnosticDropped = 0,
        spawnStarted: number | null = null,
        boundAt: number | null = null,
        firstFailureCategory:
          | "assertion_refused"
          | "child_cleanup_incomplete"
          | "other_refused"
          | null = null;
      const diagnosticNow = (): number | null => {
        try {
          const value = ports.now();
          return Number.isFinite(value) && Number.isSafeInteger(Math.trunc(value)) ? value : null;
        } catch {
          return null;
        }
      };
      const diagnosticNumber = (value: number): number | null =>
        Number.isFinite(value) && Math.abs(value) <= 3600000 ? Math.trunc(value) : null;
      const emitDiagnostic = (
        event: "spawn_bound" | "original_close_and_drain" | "first_failure",
        startedAt: number | null,
      ): void => {
        try {
          if (diagnosticSeq >= 3) {
            diagnosticDropped = Math.min(4, diagnosticDropped + 1);
            return;
          }
          const emittedAt = diagnosticNow();
          const now = event === "spawn_bound" ? spawnStarted : emittedAt;
          const pendingIO = data.io.pending.size;
          const closed = original?.closed ?? false;
          const exited = original?.exited ?? false;
          const uncertain = data.io.uncertain;
          if (
            ![end, workEnd, pendingIO].every(
              (value) => Number.isSafeInteger(value) && value >= 0,
            ) ||
            ![
              returned,
              closed,
              exited,
              streams.stdoutEnded,
              streams.stderrEnded,
              streams.failed,
              uncertain,
            ].every((value) => typeof value === "boolean")
          ) {
            diagnosticDropped = Math.min(4, diagnosticDropped + 1);
            return;
          }
          const row = Object.freeze({
            schemaVersion: 1,
            scope: "runner",
            event,
            seq: diagnosticSeq + 1,
            ordinal: null,
            originalEnd: end,
            workEnd,
            elapsedMs: now === null ? null : diagnosticNumber(now - (end - 90000)),
            remainingWorkMs: now === null ? null : diagnosticNumber(workEnd - now),
            remainingEndMs: now === null ? null : diagnosticNumber(end - now),
            operationMs:
              emittedAt === null || startedAt === null
                ? null
                : diagnosticNumber(emittedAt - startedAt),
            facts: Object.freeze({
              stage: cleanupStage,
              firstFailureCategory,
              returned,
              closed,
              exited,
              stdoutEnded: streams.stdoutEnded,
              stderrEnded: streams.stderrEnded,
              streamsFailed: streams.failed,
              pendingIO,
              uncertain,
            }),
          });
          const line = `factory.rea.parent_timing ${JSON.stringify(row)}`;
          if (Buffer.byteLength(line, "utf8") + 1 > 640) {
            diagnosticDropped = Math.min(4, diagnosticDropped + 1);
            return;
          }
          diagnosticSeq++;
          if (ports.parentTimingDiagnostic) ports.parentTimingDiagnostic(row);
          else console.error(line);
        } catch {
          diagnosticDropped = Math.min(4, diagnosticDropped + 1);
        }
      };
      const bind = (record: OwnedRecord<RunnerOriginal>): void => {
        original = record;
        returned = true;
        stage = "transport_invalid";
        record.child.stdin.on("error", () => {
          streams.failed = true;
          endInput();
        });
        for (const name of ["stdout", "stderr"] as const) {
          const stream = record.child[name];
          stream.on("data", (chunk) => {
            try {
              const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
              if (name === "stdout") {
                streams.stdoutBytes += bytes.length;
                if (streams.stdoutBytes <= 8193)
                  streams.stdout = Buffer.concat([streams.stdout, bytes]);
                else {
                  streams.failed = true;
                  endInput();
                }
              } else {
                streams.stderrBytes += bytes.length;
                streams.stderrHash.update(bytes);
                if (streams.stderrBytes > 8192) {
                  streams.failed = true;
                  endInput();
                }
              }
            } catch {
              streams.failed = true;
              endInput();
            }
          });
          const done = (ended: boolean): void => {
            if (name === "stdout") {
              streams.stdoutEnded ||= ended;
              stdoutDone = true;
            } else {
              streams.stderrEnded ||= ended;
              stderrDone = true;
            }
            if (stdoutDone && stderrDone) resolveStreams();
          };
          stream.on("end", () => done(true));
          stream.on("close", () => done(false));
          stream.on("error", () => {
            streams.failed = true;
            done(false);
            endInput();
          });
        }
        boundAt = diagnosticNow();
        emitDiagnostic("spawn_bound", spawnStarted);
      };
      let disposal: Promise<{ cleaned: boolean }> | null = null;
      let disposeEnd = end;
      const lease: RunnerLease = Object.freeze({
        completion,
        cancel,
        dispose(shutdownEnd: number): Promise<{ cleaned: boolean }> {
          cancel();
          if (!Number.isSafeInteger(shutdownEnd) || shutdownEnd < 0)
            return Promise.resolve({ cleaned: false });
          // Each caller may tighten its view; none replaces the original child end.
          const view = Math.min(shutdownEnd, end);
          if (terminal) return Promise.resolve({ cleaned: terminal.cleaned });
          if (disposal && view >= disposeEnd) return disposal;
          disposeEnd = view;
          const pending = Promise.resolve()
            .then(() => ports.wait(completion, view))
            .then(
              (outcome) => ({ cleaned: outcome.cleaned }),
              () => {
                finish(incomplete("shutdown_deadline", returned));
                return { cleaned: false };
              },
            );
          void pending.catch(() => undefined);
          disposal = pending;
          return pending;
        },
      });
      singleton = lease;
      async function acquire(): Promise<RunnerOutcome> {
        if (cancelledNow()) return refused("cancelled_before_acquisition");
        if (ports.now() >= workEnd) return refused("work_deadline_before_acquisition");
        acquiring = true;
        data.io.afterYield = fence;
        try {
          assert(data);
          assert(r);
          assert(data.descriptor.resourceDigest === r.resourceDigest);
          fence();
          await runtime.verify(r, data.io, workEnd);
          fence();
          await files.verifySnapshot(data, workEnd);
          fence();
          await files.requireNativeAbsent(data, workEnd);
          fence();
          const profile = ports.makeProfile({
            jobRoot: data.jobRoot,
            runtimeRoot: r.runtimeRoot,
            frameworkRoot: r.frameworksRoot,
            helper: r.helper,
            userReadRoot: r.userReadRoot,
          });
          const stampPromise = data.io.invoke(ports, workEnd, () => {
            stampStarted = true;
            return ports.stampLaunchIntent(
              Object.freeze({
                jobId: data.descriptor.jobId,
                nonce: data.descriptor.nonce,
                owner: data.descriptor.owner,
                resourceDigest: r.resourceDigest,
                fileListDigest: data.descriptor.snapshot.fileListDigest,
                originalEnd: end,
              }),
            );
          });
          void stampPromise.then(
            () => {
              stampSettled = true;
              stampAcknowledged = true;
            },
            () => {
              stampSettled = true;
            },
          );
          const stamp = await data.io.bounded(ports, stampPromise, workEnd);
          if (cancelledNow()) return refused("launch_stamp_cancelled", "joined");
          if (ports.now() >= workEnd) return refused("launch_stamp_deadline", "joined");
          if (stamp.accepted !== true) return refused("launch_stamp_refused", "joined");
          stage = "spawn_ambiguous";
          data.io.afterYield = undefined;
          original = launchOwned({
            ownership,
            kind: "control",
            admit: fence,
            spawn: () => {
              spawnStarted = diagnosticNow();
              return ports.spawnOriginal(
                Object.freeze({
                  command: "/usr/bin/sandbox-exec",
                  args: Object.freeze([
                    "-p",
                    profile,
                    r.helper,
                    r.entry,
                    data.jobRoot,
                    String(end),
                  ]),
                  cwd: data.jobRoot,
                  env: environment(data.jobRoot),
                  shell: false,
                  detached: false,
                  stdio: Object.freeze(["pipe", "pipe", "pipe"] as const),
                }),
              );
            },
            bind,
          });
          returned = true;
          if (cancelledNow()) endInput();
          stage = "original_unclosed";
          cleanupStage = "original_close";
          const closeAndStreams = Promise.all([original.done, streamDone]);
          // Observe the same originals through settlement, including after a bounded view refuses.
          void Promise.allSettled([original.done, streamDone]).then(() => {
            emitDiagnostic("original_close_and_drain", boundAt);
          });
          await data.io.bounded(ports, closeAndStreams, end);
          assert(
            original.closed && original.exited && original.captured && original.signal === null,
          );
          stage = "transport_invalid";
          cleanupStage = "transport";
          assert(
            !streams.failed &&
              streams.stdoutEnded &&
              streams.stderrEnded &&
              streams.stdoutBytes <= 8193 &&
              streams.stdout.length === streams.stdoutBytes &&
              streams.stdout.at(-1) === 10,
          );
          const summary = streams.stdout.subarray(0, -1);
          assert(summary.length <= 8192 && !summary.includes(10));
          stage = "artifacts_invalid";
          cleanupStage = "post_runtime";
          await runtime.verify(r, data.io, end);
          cleanupStage = "post_snapshot";
          await files.verifySnapshot(data, end);
          cleanupStage = "post_native";
          await files.verifyNative(data, r, end);
          cleanupStage = "artifacts";
          const artifacts = await validateArtifacts(
            files,
            data,
            summary,
            Object.freeze({
              closed: true,
              exited: true,
              code: original.code,
              signal: null,
              stdoutEnded: true,
              stderrEnded: true,
              stdoutBytes: streams.stdoutBytes,
              stdoutSha256: sha256(streams.stdout),
              stderrBytes: streams.stderrBytes,
              stderrSha256: streams.stderrHash.copy().digest("hex"),
            }),
            end,
          );
          cleanupStage = "final_proof";
          assert(!original.failed && original.code === 0 && !streams.failed && ports.now() < end);
          if (artifacts.childResult === "ready" || artifacts.childResult === "partial") {
            if (cancelledNow()) return refused("late_success_after_cancel", "joined", artifacts);
            return Object.freeze({
              state: artifacts.projection?.state ?? artifacts.childResult,
              code: "none",
              cleaned: true,
              quarantined: false,
              artifacts,
            });
          }
          if (artifacts.childResult === "cancelled") {
            assert(cancelledNow());
            return Object.freeze({
              state: "cancelled",
              code: "cancelled",
              cleaned: true,
              quarantined: false,
              artifacts,
            });
          }
          return Object.freeze({
            state: "error",
            code: artifacts.childCode as ErrorCode,
            cleaned: true,
            quarantined: false,
            artifacts,
          });
        } catch (error) {
          if (firstFailureCategory === null) {
            try {
              if (error instanceof ChildCleanupIncomplete)
                firstFailureCategory = "child_cleanup_incomplete";
              else if ((error as { code?: unknown } | null)?.code === "ERR_ASSERTION")
                firstFailureCategory = "assertion_refused";
              else firstFailureCategory = "other_refused";
            } catch {
              firstFailureCategory = "other_refused";
            }
          }
          emitDiagnostic("first_failure", boundAt ?? spawnStarted);
          if (error instanceof ChildCleanupIncomplete) stage = "child_cleanup_incomplete";
          data.io.afterYield = undefined;
          returned ||= ownership.attempts.some((attempt) => attempt.originalReturned);
          original ??= ownership.records[0] ?? null;
          endInput();
          if (original && !original.closed) {
            try {
              await data.io.bounded(ports, original.done, end);
            } catch {
              /* Original remains retained; no force fallback. */
            }
          }
          if (data.io.uncertain || (stampStarted && (!stampSettled || !stampAcknowledged)))
            return incomplete("acquisition_unknown", returned);
          const knownNoSpawn =
            !ownership.attempts.length ||
            (ownership.attempts.length === 1 &&
              ownership.firstFailure?.stage === "admission" &&
              !ownership.attempts[0].originalReturned);
          if (knownNoSpawn && !data.io.pending.size && cancelledNow())
            return refused(
              stampStarted ? "launch_stamp_cancelled" : "cancelled_before_acquisition",
              "joined",
            );
          if (knownNoSpawn && !data.io.pending.size && ports.now() >= workEnd)
            return refused(
              stampStarted ? "launch_stamp_deadline" : "work_deadline_before_acquisition",
              "joined",
            );
          return incomplete(stage, returned);
        } finally {
          data.io.afterYield = undefined;
          data.signal?.removeEventListener("abort", onAbort);
        }
      }
      const acquisition = Promise.resolve().then(acquire);
      retained.push({ acquisition, ownership, streams, data, lease });
      void acquisition.then(finish, () => finish(incomplete("acquisition_unknown", returned)));
      // The hard-end view cannot release an unresolved original or renew a lease.
      void Promise.resolve()
        .then(() => ports.wait(acquisition, end))
        .then(
          () => undefined,
          () => {
            cancel();
            finish(incomplete(acquiring ? "original_unclosed" : "acquisition_unknown", returned));
          },
        );
      return lease;
    },
  };
}
