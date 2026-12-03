import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vitest";
import { createRunnerAdapter, type RunnerPorts, type RunnerOriginal } from "./runner.server";
import { sha256 } from "./runtime.server";
import { snapshotFileListDigest } from "./runner-runtime/protocol.server.mjs";
import { fixture } from "./runner-test-fixtures.server";
import { evidence } from "./runner-evidence-fixture.server";
import type { ReaCleanupFailure } from "./cleanup-diagnostics.server";
function setup(result: "ready" | "partial" | "error" | "cancelled" = "ready") {
  const base = fixture(),
    jobRoot = "/owned/job",
    body = Buffer.from("const a=1;");
  const rows = [{ path: "main.js", bytes: body.length, sha256: sha256(body) }];
  const descriptor = {
    ...base.descriptor,
    snapshot: { files: 1, totalBytes: body.length, fileListDigest: snapshotFileListDigest(rows) },
  };
  const manifestBytes = Buffer.from(JSON.stringify(base.manifest));
  descriptor.resourceDigest = sha256(manifestBytes);
  const captured = evidence(`${jobRoot}/snapshot`);
  const failureCount = result === "partial" ? 1 : 0;
  captured.normalized_result.statistics.parse_failures = failureCount;
  const raw = Buffer.from(
    JSON.stringify({
      ...captured,
      parameters: {
        format: "directory",
        integrity_policy: "fail",
        max_heap_mb: 1024,
        analysis_timeout_ms: 300000,
        max_semantic_nodes: 1000,
        max_semantic_nodes_per_file: 1000,
      },
    }),
  );
  const code =
    result === "error" ? "analysis_failed" : result === "cancelled" ? "cancelled" : "none";
  const report = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      state: result,
      code,
      counts: {
        parsedFiles: 0,
        visitedAstNodes: 0,
        parseFailures: failureCount,
        semanticNodes: 0,
        mainHandlers: 0,
      },
    }),
  );
  const receipt = {
    ...base.receipt,
    ...descriptor,
    kind: "static-directory-final-v1",
    policyVersion: undefined,
    result,
    failure: {
      phase: result === "error" || result === "cancelled" ? "analysis" : "complete",
      code,
    },
    evidence: { bytes: raw.length, sha256: sha256(raw) },
    report: { bytes: report.length, sha256: sha256(report) },
  };
  const receiptBytes = Buffer.from(JSON.stringify(receipt));
  const summary = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      kind: "static-directory-summary-v1",
      jobId: descriptor.jobId,
      result,
      receiptSha256: sha256(receiptBytes),
    }) + "\n",
  );
  const map = new Map<string, Buffer>([
    ["job.json", Buffer.from(JSON.stringify(descriptor))],
    ["snapshot-manifest.json", Buffer.from(JSON.stringify(rows))],
    ["snapshot/main.js", body],
    ["receipt.json", receiptBytes],
    ["report.json", report],
    ["evidence.json", raw],
  ]);
  const abort = new AbortController();
  let now = 1000;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const ports: RunnerPorts = {
    now: () => now,
    wait: async (promise) => promise,
    resolveVerifiedRuntime: () => ({
      originalEnd: 91000,
      completion: Promise.resolve({
        manifestBytes,
        resourceDigest: descriptor.resourceDigest,
        resourcesRoot: "/owned/App.app/Contents/Resources",
        frameworksRoot: "/owned/App.app/Contents/Frameworks",
        userReadRoot: "/owned",
      }),
    }),
    verifyAdmittedIntent: () => ({
      originalEnd: 91000,
      signal: abort.signal,
      completion: Promise.resolve({
        jobRoot,
        descriptorBytes: map.get("job.json")!,
        owner: descriptor.owner,
        source: {
          workspaceId: "workspace",
          label: "captured",
          snapshotDigest: descriptor.snapshot.fileListDigest,
          fileCount: 1,
          bytes: body.length,
        },
        consent: true,
      }),
    }),
    stampLaunchIntent: vi.fn(async () => ({ accepted: true })),
    spawnOriginal: vi.fn(() => {
      queueMicrotask(() => {
        map.set("observer", Buffer.from("identity"));
        map.set("group-observer", Buffer.from("group"));
      });
      return child as RunnerOriginal;
    }),
    makeProfile: () => "(fixed-profile)",
    readFiles: {
      directory: async () => undefined,
      list: async () => ["main.js"],
      read: vi.fn(async (file) => map.get(file.slice(jobRoot.length + 1)) ?? null),
    },
  };
  const adapter = createRunnerAdapter(ports);
  async function prepared() {
    const runtime = await adapter.resolveRuntime(),
      intent = await adapter.prepareIntent({});
    expect(runtime.ok).toBe(true);
    expect(intent.ok).toBe(true);
    if (!runtime.ok || !intent.ok) throw Error("fixture");
    return { runtime: runtime.runtime, intent: intent.intent };
  }
  function close() {
    child.stdout.end(summary);
    child.stderr.end();
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
  }
  return {
    adapter,
    ports,
    child,
    prepared,
    close,
    map,
    summary,
    abort,
    descriptor,
    setNow: (n: number) => {
      now = n;
    },
  };
}
test("runner timing new: bound original and drained streams are passive ordered facts", async () => {
  const t = setup();
  const rows: Readonly<Record<string, unknown>>[] = [];
  t.ports.parentTimingDiagnostic = (row) => {
    rows.push(row);
  };
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  expect(rows.map((row) => row.event)).toEqual(["spawn_bound"]);
  expect(rows[0].originalEnd).toBe(91000);
  t.close();
  await lease.completion;
  await vi.waitFor(() =>
    expect(rows.map((row) => row.event)).toContain("original_close_and_drain"),
  );
  const drained = rows.find((row) => row.event === "original_close_and_drain");
  if (!drained) throw Error("missing drained diagnostic");
  expect((drained.facts as Record<string, unknown>).closed).toBe(true);
  expect((drained.facts as Record<string, unknown>).stdoutEnded).toBe(true);
  expect((drained.facts as Record<string, unknown>).stderrEnded).toBe(true);
  expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1);
});

test("runner timing new: thrown sink does not replace original failure", async () => {
  const t = setup();
  t.ports.parentTimingDiagnostic = () => {
    throw Error("diagnostic sink refused");
  };
  const request = await t.prepared();
  const original = Error("actual spawn refusal");
  t.ports.spawnOriginal = () => {
    throw original;
  };
  const lease = t.adapter.start(request);
  await expect(lease.completion).resolves.toMatchObject({
    state: "cleanup_incomplete",
    code: "spawn_ambiguous",
    cleaned: false,
  });
  expect(await lease.dispose(91000)).toEqual({ cleaned: false });
});

test("runner timing review: spawn row reports pre-spawn clock after bind", async () => {
  const t = setup();
  const rows: Readonly<Record<string, unknown>>[] = [];
  t.ports.parentTimingDiagnostic = (row) => {
    rows.push(row);
  };
  const originalSpawn = t.ports.spawnOriginal.bind(t.ports);
  t.ports.spawnOriginal = vi.fn((spec) => {
    t.setNow(6000);
    return originalSpawn(spec);
  });
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(rows[0]?.event).toBe("spawn_bound"));
  expect(rows[0].elapsedMs).toBe(0);
  expect(rows[0].remainingWorkMs).toBe(80000);
  expect(rows[0].operationMs).toBe(5000);
  t.close();
  await lease.completion;
});

test("runner timing review: failed view does not turn late original drain into success", async () => {
  const t = setup();
  const rows: Readonly<Record<string, unknown>>[] = [];
  t.ports.parentTimingDiagnostic = (row) => {
    rows.push(row);
  };
  const ordinaryWait = t.ports.wait.bind(t.ports);
  const ordinarySpawn = t.ports.spawnOriginal.bind(t.ports);
  let originalSpawned = false;
  const request = await t.prepared();
  t.ports.spawnOriginal = vi.fn((spec) => {
    const child = ordinarySpawn(spec);
    originalSpawned = true;
    return child;
  });
  t.ports.wait = (promise, limit) =>
    originalSpawned && limit === 91000
      ? Promise.reject(Error("controlled view refusal"))
      : ordinaryWait(promise, limit);
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  await expect(lease.completion).resolves.toMatchObject({
    state: "cleanup_incomplete",
    cleaned: false,
  });
  expect(rows.map((row) => row.event)).toContain("first_failure");
  expect(rows.map((row) => row.event)).not.toContain("original_close_and_drain");
  t.child.stdout.end(t.summary);
  t.child.emit("exit", 0, null);
  t.child.emit("close", 0, null);
  await Promise.resolve();
  expect(rows.map((row) => row.event)).not.toContain("original_close_and_drain");
  t.child.stderr.end();
  await vi.waitFor(() =>
    expect(rows.map((row) => row.event)).toContain("original_close_and_drain"),
  );
  const first = rows.find((row) => row.event === "first_failure");
  const late = rows.find((row) => row.event === "original_close_and_drain");
  if (!first || !late) throw Error("missing passive facts");
  expect((late.facts as Record<string, unknown>).firstFailureCategory).toBe(
    (first.facts as Record<string, unknown>).firstFailureCategory,
  );
  expect(await lease.dispose(91000)).toEqual({ cleaned: false });
});
test.each([false, true])(
  "post-runtime cleanup diagnostics preserve failure with throwing sink %s",
  async (throwing) => {
    const t = setup();
    const failures: ReaCleanupFailure[] = [];
    t.ports.reportCleanupFailure = (value) => {
      failures.push(value);
      if (throwing) throw Error("sink failure");
    };
    const request = await t.prepared();
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    t.ports.resolveVerifiedRuntime = () => ({
      originalEnd: 91000,
      completion: Promise.resolve(null),
    });
    t.close();
    await expect(lease.completion).resolves.toMatchObject({
      state: "cleanup_incomplete",
      code: "artifacts_invalid",
      cleaned: false,
    });
    expect(await lease.dispose(90000)).toEqual({ cleaned: false });
    expect(failures).toEqual([
      {
        scope: "runner",
        stage: "post_runtime",
        deadlineExpired: false,
        pendingIO: false,
        uncertain: false,
      },
    ]);
    expect(Object.isFrozen(failures[0])).toBe(true);
  },
);

test("forged start returns synchronous observed refusal without IO or spawn", async () => {
  const t = setup();
  const lease = t.adapter.start({ runtime: {}, intent: {} } as never);
  expect(lease).not.toBeInstanceOf(Promise);
  await expect(lease.completion).resolves.toMatchObject({
    state: "refused",
    code: "invalid_runtime",
    acquisition: "none",
  });
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test("normal artifacts accepted only after original close and both drained streams", async () => {
  const t = setup();
  expect(t.map.has("observer")).toBe(false);
  expect(t.map.has("group-observer")).toBe(false);
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  let settled = false;
  void lease.completion.then(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  expect(settled).toBe(false);
  t.close();
  const outcome = await lease.completion;
  expect(outcome).toMatchObject({
    state: "ready",
    cleaned: true,
    artifacts: { childResult: "ready", semanticNodesIndependentlyChecked: false },
  });
  expect(await lease.dispose(90000)).toEqual({ cleaned: true });
  const consumed = t.adapter.start(request);
  await expect(consumed.completion).resolves.toMatchObject({ code: "intent_consumed" });
});
test("analysis_failed remains a clean runner error when cancellation joins originals and disposal", async () => {
  const t = setup("error");
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  lease.cancel();
  t.close();
  await expect(lease.completion).resolves.toMatchObject({
    state: "error",
    code: "analysis_failed",
    cleaned: true,
    quarantined: false,
    artifacts: {
      childResult: "error",
      childCode: "analysis_failed",
      original: { closed: true, exited: true, stdoutEnded: true, stderrEnded: true },
    },
  });
  expect(await lease.dispose(90000)).toEqual({ cleaned: true });
});
test.each(["ready", "partial"] as const)(
  "late clean %s after cancel preserves child result and refuses parent success",
  async (result) => {
    const t = setup(result);
    const request = await t.prepared();
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    lease.cancel();
    t.close();
    expect(await lease.completion).toMatchObject({
      state: "refused",
      code: "late_success_after_cancel",
      acquisition: "joined",
      artifacts: { childResult: result },
    });
  },
);
test("cancel before queued acquisition has no IO and consumed singleton refuses unrelated busy call", async () => {
  const t = setup();
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  const busy = t.adapter.start(request);
  lease.cancel();
  await expect(busy.completion).resolves.toMatchObject({ code: "busy" });
  await expect(lease.completion).resolves.toMatchObject({
    code: "cancelled_before_acquisition",
    acquisition: "none",
  });
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test("cancel delayed preflight prevents any subsequent file read or spawn", async () => {
  const t = setup();
  const request = await t.prepared();
  let resolve!: () => void;
  t.ports.readFiles.directory = vi.fn(
    () =>
      new Promise<void>((r) => {
        resolve = r;
      }),
  );
  const reads = vi.mocked(t.ports.readFiles.read).mock.calls.length;
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.readFiles.directory).toHaveBeenCalledTimes(1));
  lease.cancel();
  resolve();
  await expect(lease.completion).resolves.toMatchObject({
    code: "cancelled_before_acquisition",
    acquisition: "joined",
  });
  expect(vi.mocked(t.ports.readFiles.read).mock.calls.length).toBe(reads);
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test("stamp refusal proves no spawn; synchronous stamp throw remains unknown", async () => {
  for (const throwing of [false, true]) {
    const t = setup();
    const request = await t.prepared();
    t.ports.stampLaunchIntent = throwing
      ? () => {
          throw Error("PRIVATE_SENTINEL");
        }
      : async () => ({ accepted: false });
    const outcome = await t.adapter.start(request).completion;
    expect(outcome).toMatchObject(
      throwing
        ? { state: "cleanup_incomplete", code: "acquisition_unknown" }
        : { state: "refused", code: "launch_stamp_refused", acquisition: "joined" },
    );
    expect(JSON.stringify(outcome)).not.toContain("PRIVATE_SENTINEL");
    expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
  }
});
test("shorter disposal timeout never renews argv deadline or auto-clears quarantine after late close", async () => {
  const t = setup();
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  const spec = vi.mocked(t.ports.spawnOriginal).mock.calls[0][0];
  t.ports.wait = async (promise, end) => {
    if (end === 2000) throw Error("timeout");
    return promise;
  };
  expect(await lease.dispose(2000)).toEqual({ cleaned: false });
  t.close();
  await Promise.resolve();
  expect(await lease.completion).toMatchObject({ code: "shutdown_deadline", quarantined: true });
  expect(spec.args.at(-1)).toBe("91000");
  await expect(t.adapter.start(request).completion).resolves.toMatchObject({ code: "busy" });
});
test.each(["error", "cancelled"] as const)("actual child %s stays distinct", async (result) => {
  const t = setup(result);
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  if (result === "cancelled") lease.cancel();
  t.close();
  await expect(lease.completion).resolves.toMatchObject({
    state: result,
    artifacts: { childResult: result },
  });
});

function closeChanged(t: ReturnType<typeof setup>, code = 0) {
  const receipt = t.map.get("receipt.json")!;
  const value = JSON.parse(receipt.toString()) as { jobId: string; result: string };
  t.child.stdout.end(
    JSON.stringify({
      schemaVersion: 1,
      kind: "static-directory-summary-v1",
      jobId: value.jobId,
      result: value.result,
      receiptSha256: sha256(receipt),
    }) + "\n",
  );
  t.child.stderr.end();
  t.child.emit("exit", code, null);
  t.child.emit("close", code, null);
}
function changeEvidence(
  t: ReturnType<typeof setup>,
  change: (value: ReturnType<typeof evidence> & { parameters: Record<string, unknown> }) => void,
) {
  const raw = t.map.get("evidence.json")!;
  const value = JSON.parse(raw.toString()) as ReturnType<typeof evidence> & {
    parameters: Record<string, unknown>;
  };
  change(value);
  const updated = Buffer.from(JSON.stringify(value));
  t.map.set("evidence.json", updated);
  const receipt = JSON.parse(t.map.get("receipt.json")!.toString());
  receipt.evidence = { bytes: updated.length, sha256: sha256(updated) };
  t.map.set("receipt.json", Buffer.from(JSON.stringify(receipt)));
}
test.each([
  "operation",
  "subject",
  "normalized",
  "format",
  "parameter-extra",
  "parameter-missing",
  "root",
  "counts",
  "nodes",
] as const)("correctly hashed wrong %s evidence cannot mint report", async (kind) => {
  const t = setup();
  const request = await t.prepared();
  changeEvidence(t, (value) => {
    switch (kind) {
      case "operation":
        value.operation = "other";
        break;
      case "subject":
        value.subject.local_path = "/other";
        break;
      case "normalized":
        value.normalized_result.input_path = "/other";
        break;
      case "format":
        value.subject.format = "other";
        break;
      case "parameter-extra":
        value.parameters.extra = true;
        break;
      case "parameter-missing":
        delete value.parameters.integrity_policy;
        break;
      case "root":
        value.subject.digest.sha256 = "f".repeat(64);
        break;
      case "counts":
        value.normalized_result.statistics.parsed_javascript_files = 1;
        break;
      case "nodes":
        Object.assign(value.normalized_result.semantic_graph, { nodes: [{}] });
        break;
    }
  });
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  lease.cancel();
  closeChanged(t);
  await expect(lease.completion).resolves.toMatchObject({
    state: "cleanup_incomplete",
    code: "artifacts_invalid",
    quarantined: true,
  });
});
test("absent evidence error is accepted only with empty hash, null counts and both files absent", async () => {
  const t = setup("error");
  const request = await t.prepared();
  t.map.delete("evidence.json");
  const report = JSON.parse(t.map.get("report.json")!.toString());
  report.counts = null;
  const reportBytes = Buffer.from(JSON.stringify(report));
  t.map.set("report.json", reportBytes);
  const receipt = JSON.parse(t.map.get("receipt.json")!.toString());
  receipt.evidence = { bytes: 0, sha256: sha256("") };
  receipt.report = { bytes: reportBytes.length, sha256: sha256(reportBytes) };
  t.map.set("receipt.json", Buffer.from(JSON.stringify(receipt)));
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  closeChanged(t);
  await expect(lease.completion).resolves.toMatchObject({
    state: "error",
    artifacts: { evidencePresence: "absent", projection: null },
  });
});
test.each(["both", "changed", "missing"] as const)(
  "evidence %s refuses authentication",
  async (kind) => {
    const t = setup();
    const request = await t.prepared();
    if (kind === "both") t.map.set("partial-evidence.json", t.map.get("evidence.json")!);
    if (kind === "changed") t.map.set("evidence.json", Buffer.from("{}"));
    if (kind === "missing") t.map.delete("evidence.json");
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    t.close();
    await expect(lease.completion).resolves.toMatchObject({ code: "artifacts_invalid" });
  },
);
test.each(["extra", "BOM", "UTF8", "cap", "truncated", "stderr"] as const)(
  "transport %s cannot accept summary",
  async (kind) => {
    const t = setup();
    const request = await t.prepared();
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    let bytes = t.summary;
    if (kind === "extra") bytes = Buffer.concat([bytes, Buffer.from("{}\n")]);
    if (kind === "BOM") bytes = Buffer.concat([Buffer.from([239, 187, 191]), bytes]);
    if (kind === "UTF8") bytes = Buffer.from([255, 10]);
    if (kind === "cap") bytes = Buffer.from("x".repeat(8194) + "\n");
    if (kind === "truncated") bytes = bytes.subarray(0, -1);
    t.child.stdout.end(bytes);
    if (kind === "stderr") t.child.stderr.emit("error", Error("PRIVATE_SENTINEL"));
    t.child.stderr.end();
    t.child.emit("exit", 0, null);
    t.child.emit("close", 0, null);
    const outcome = await lease.completion;
    expect(outcome.state).toBe("cleanup_incomplete");
    expect(JSON.stringify(outcome)).not.toContain("PRIVATE_SENTINEL");
  },
);
test("spawn throw remains ambiguous; returned child stream fault is captured and joined before outcome", async () => {
  for (const returned of [false, true]) {
    const t = setup();
    const request = await t.prepared();
    if (returned)
      Object.defineProperty(t.child, "stdout", {
        get() {
          throw Error("PRIVATE_SENTINEL");
        },
      });
    else
      t.ports.spawnOriginal = vi.fn(() => {
        throw Error("PRIVATE_SENTINEL");
      });
    const lease = t.adapter.start(request);
    if (returned) {
      await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
      let settled = false;
      void lease.completion.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      t.child.emit("exit", 0, null);
      t.child.emit("close", 0, null);
    }
    const outcome = await lease.completion;
    expect(outcome).toMatchObject({
      state: "cleanup_incomplete",
      acquisition: returned ? "returned" : "unknown",
    });
    expect(JSON.stringify(outcome)).not.toContain("PRIVATE_SENTINEL");
  }
});
test("delayed stamp cancellation joins exact original and never invokes spawn", async () => {
  const t = setup();
  const request = await t.prepared();
  let resolve!: (v: { accepted: boolean }) => void;
  t.ports.stampLaunchIntent = vi.fn(
    () =>
      new Promise<{ accepted: boolean }>((r) => {
        resolve = r;
      }),
  );
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.stampLaunchIntent).toHaveBeenCalledTimes(1));
  lease.cancel();
  resolve({ accepted: true });
  await expect(lease.completion).resolves.toMatchObject({
    state: "refused",
    code: "launch_stamp_cancelled",
    acquisition: "joined",
  });
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test("legacy manifest rejected and wrong admitted owner produces no intent brand", async () => {
  for (const mode of ["legacy", "owner"]) {
    const t = setup();
    if (mode === "legacy")
      t.map.set("snapshot-manifest.json", Buffer.from(JSON.stringify({ version: 1, files: [] })));
    else {
      const original = t.ports.verifyAdmittedIntent;
      t.ports.verifyAdmittedIntent = (value) => {
        const envelope = original(value);
        return {
          ...envelope,
          completion: envelope.completion.then((input) =>
            input ? { ...input, owner: { ...input.owner, hostId: "wrong" } } : input,
          ),
        };
      };
    }
    await expect(t.adapter.prepareIntent({})).resolves.toMatchObject({
      ok: false,
      code: "intent_invalid",
      acquisition: "joined",
    });
    expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
  }
});

test("clean ready may downgrade UI projection to partial without rewriting child result", async () => {
  const t = setup();
  const request = await t.prepared();
  changeEvidence(t, (value) => {
    value.normalized_result.graph.coverage.status = "partial";
  });
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  closeChanged(t);
  await expect(lease.completion).resolves.toMatchObject({
    state: "partial",
    artifacts: { childResult: "ready", projection: { state: "partial" } },
  });
});
test.each([
  "ready-phase",
  "error-code",
  "cancelled-without-parent",
  "partial-zero",
  "ready-failures",
  "cleanup",
] as const)("child result consistency %s is not upgraded", async (kind) => {
  const t = setup(
    kind === "error-code"
      ? "error"
      : kind === "cancelled-without-parent"
        ? "cancelled"
        : kind === "ready-failures"
          ? "partial"
          : "ready",
  );
  const request = await t.prepared();
  const receipt = JSON.parse(t.map.get("receipt.json")!.toString());
  const report = JSON.parse(t.map.get("report.json")!.toString());
  if (kind === "ready-phase") receipt.failure.phase = "analysis";
  if (kind === "error-code") receipt.failure.code = "invalid_request";
  if (kind === "partial-zero") {
    receipt.result = "partial";
    report.state = "partial";
  }
  if (kind === "ready-failures") {
    receipt.result = "ready";
    report.state = "ready";
  }
  if (kind === "cleanup") {
    receipt.result = "cleanup_incomplete";
    receipt.failure = { phase: "cleanup", code: "cleanup_incomplete" };
    receipt.authorityClosed = false;
  }
  const reportBytes = Buffer.from(JSON.stringify(report));
  t.map.set("report.json", reportBytes);
  receipt.report = { bytes: reportBytes.length, sha256: sha256(reportBytes) };
  t.map.set("receipt.json", Buffer.from(JSON.stringify(receipt)));
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  closeChanged(t, kind === "cleanup" ? 1 : 0);
  await expect(lease.completion).resolves.toMatchObject({
    state: "cleanup_incomplete",
    code: kind === "cleanup" ? "child_cleanup_incomplete" : "artifacts_invalid",
  });
});
test("normal exit without original close cannot publish until close and both ends", async () => {
  const t = setup();
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  let settled = false;
  void lease.completion.then(() => {
    settled = true;
  });
  t.child.stdout.end(t.summary);
  t.child.stderr.end();
  t.child.emit("exit", 0, null);
  await Promise.resolve();
  expect(settled).toBe(false);
  t.child.emit("close", 0, null);
  await expect(lease.completion).resolves.toMatchObject({ cleaned: true });
});
test("same disposal operation shares an equal or longer caller view and sends EOF once", async () => {
  const t = setup();
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  const eof = vi.spyOn(t.child.stdin, "end");
  const first = lease.dispose(90000),
    second = lease.dispose(91000);
  expect(second).toBe(first);
  t.close();
  expect(await first).toEqual({ cleaned: true });
  expect(eof).toHaveBeenCalledTimes(1);
});

test.each(["job.json", "observer", "snapshot/main.js"] as const)(
  "post-preparation %s drift refuses before spawn",
  async (name) => {
    const t = setup();
    const request = await t.prepared();
    t.map.set(name, Buffer.from("changed"));
    const outcome = await t.adapter.start(request).completion;
    expect(outcome.state).toBe("cleanup_incomplete");
    expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
  },
);
test("work deadline before stamp invocation is known no-spawn and does not start durable IO", async () => {
  const t = setup();
  const request = await t.prepared();
  t.ports.makeProfile = () => {
    t.setNow(81000);
    return "(fixed-profile)";
  };
  await expect(t.adapter.start(request).completion).resolves.toMatchObject({
    state: "refused",
    code: "work_deadline_before_acquisition",
    acquisition: "joined",
  });
  expect(t.ports.stampLaunchIntent).not.toHaveBeenCalled();
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test.each(["ready", "partial"] as const)(
  "cancel during closed child %s artifact validation retains canonical result",
  async (result) => {
    const t = setup(result);
    const request = await t.prepared();
    const read = t.ports.readFiles.read;
    let resume!: (value: Buffer | null) => void;
    t.ports.readFiles.read = (file, ...args) =>
      file.endsWith("/receipt.json")
        ? new Promise<Buffer | null>((resolve) => {
            resume = resolve;
          })
        : read.call(t.ports.readFiles, file, ...args);
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    t.close();
    await vi.waitFor(() => expect(resume).toBeTypeOf("function"));
    lease.cancel();
    resume(t.map.get("receipt.json")!);
    await expect(lease.completion).resolves.toMatchObject({
      state: "refused",
      code: "late_success_after_cancel",
      artifacts: { childResult: result },
    });
  },
);

test("preexisting exact native destination refuses before spawning child-owned exclusive copies", async () => {
  const t = setup();
  const request = await t.prepared();
  t.map.set("observer", Buffer.from("identity"));
  t.map.set("group-observer", Buffer.from("group"));
  t.ports.spawnOriginal = vi.fn(() => {
    throw Error("spawn must not run");
  });
  await t.adapter.start(request).completion;
  expect(t.ports.spawnOriginal).not.toHaveBeenCalled();
});
test("asynchronous stdin EPIPE is captured without throwing and original remains joined", async () => {
  const t = setup();
  const request = await t.prepared();
  const lease = t.adapter.start(request);
  await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
  expect(() =>
    t.child.stdin.emit("error", Object.assign(Error("PRIVATE_SENTINEL"), { code: "EPIPE" })),
  ).not.toThrow();
  let settled = false;
  void lease.completion.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  t.close();
  const outcome = await lease.completion;
  expect(outcome).toMatchObject({
    state: "cleanup_incomplete",
    code: "transport_invalid",
    acquisition: "returned",
  });
  expect(JSON.stringify(outcome)).not.toContain("PRIVATE_SENTINEL");
});

test.each(["ready", "partial"] as const)(
  "queued finalization cancellation refuses validated %s without rewriting child result",
  async (result) => {
    const t = setup(result);
    const request = await t.prepared();
    const read = t.ports.readFiles.read,
      now = t.ports.now;
    let armed = false,
      finalChecks = 0,
      queued = false;
    let lease!: ReturnType<typeof t.adapter.start>;
    t.ports.readFiles.read = (file, ...args) =>
      read.call(t.ports.readFiles, file, ...args).then((value) => {
        if (file.endsWith("/partial-evidence.json")) armed = true;
        return value;
      });
    t.ports.now = () => {
      if (armed && ++finalChecks === 2) {
        queued = true;
        queueMicrotask(() => {
          if (result === "ready") lease.cancel();
          else void lease.dispose(90000);
        });
      }
      return now();
    };
    lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    t.close();
    const outcome = await lease.completion;
    expect(queued).toBe(true);
    expect(outcome).toMatchObject({
      state: "refused",
      code: "late_success_after_cancel",
      artifacts: { childResult: result },
    });
  },
);

test.each(["valid", "original", "native", "analysis-evidence", "failure", "nonce"] as const)(
  "authenticated startup cancellation %s keeps the parent boundary",
  async (kind) => {
    const t = setup("cancelled");
    const request = await t.prepared();
    const receipt = JSON.parse(t.map.get("receipt.json")!.toString());
    const report = JSON.parse(t.map.get("report.json")!.toString());
    receipt.failure = { phase: "startup", code: "cancelled" };
    for (const key of Object.keys(receipt.originals)) receipt.originals[key] = 0;
    receipt.nativeFacts = [];
    receipt.evidence = { bytes: 0, sha256: sha256(Buffer.alloc(0)) };
    report.counts = null;
    t.map.delete("evidence.json");
    if (kind === "original") {
      for (const key of ["attempts", "returned", "registered", "closed", "drained"])
        receipt.originals[key] = 1;
    }
    if (kind === "native") receipt.nativeFacts = [{ operation: "identity", status: "present" }];
    if (kind === "analysis-evidence") receipt.evidence.bytes = 1;
    if (kind === "failure") receipt.failure.code = "analysis_failed";
    if (kind === "nonce") receipt.nonce = "0".repeat(64);
    const reportBytes = Buffer.from(JSON.stringify(report));
    t.map.set("report.json", reportBytes);
    receipt.report = { bytes: reportBytes.length, sha256: sha256(reportBytes) };
    t.map.set("receipt.json", Buffer.from(JSON.stringify(receipt)));
    const lease = t.adapter.start(request);
    await vi.waitFor(() => expect(t.ports.spawnOriginal).toHaveBeenCalledTimes(1));
    lease.cancel();
    closeChanged(t);
    await expect(lease.completion).resolves.toMatchObject(
      kind === "valid"
        ? { state: "cancelled", cleaned: true, artifacts: { childResult: "cancelled" } }
        : { state: "cleanup_incomplete", code: "artifacts_invalid", quarantined: true },
    );
  },
);
