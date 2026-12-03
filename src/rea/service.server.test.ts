import { expect, test, vi } from "vitest";
import { createReaService, createHostReaService, type ReaServicePorts } from "./service.server";
import type { OwnedJobInput, OwnedJobResult } from "./jobs.server";
import type { ReaCleanupFailure, ReaCleanupReporter } from "./cleanup-diagnostics.server";
const owner = { workspaceId: "workspace", cwd: "/owned/workspace" };
const list = async () => ({ entries: [{ id: owner.workspaceId, workspaceDirectory: owner.cwd }] });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function fixture() {
  let now = 1000;
  let disposeResult = { cleaned: true },
    publishFails = false,
    joinResult = true;
  const cleanupFailures: ReaCleanupFailure[] = [];
  const created: {
    input: OwnedJobInput;
    done: ReturnType<typeof deferred<OwnedJobResult>>;
    cancel: ReturnType<typeof vi.fn>;
  }[] = [];
  const ports: ReaServicePorts & { reportCleanupFailure?: ReaCleanupReporter } = {
    platform: "darwin",
    configured: true,
    owner: { hostId: "host", installId: "install" },
    now: () => now,
    wait: async (original) => original,
    canonicalDirectory: async (value) => value,
    recover: vi.fn(async () => ({ jobs: [], quarantined: false })),
    createJob: vi.fn((input) => {
      const done = deferred<OwnedJobResult>(),
        cancel = vi.fn();
      created.push({ input, done, cancel });
      return {
        admitted: Promise.resolve(),
        scope: {
          completion: done.promise,
          cancel,
          dispose: vi.fn(async () => disposeResult),
        },
      };
    }),
    publish: vi.fn(async () => {
      if (publishFails) throw new Error("controlled publish failure");
    }),
    quarantine: vi.fn(async () => undefined),
    join: vi.fn(async () => joinResult),
    reportCleanupFailure: (failure) => cleanupFailures.push(failure),
  };
  const service = createReaService(ports);
  async function settle(index: number, state: "verified" | "cancelled" | "error" = "verified") {
    const row = created[index];
    row.done.resolve({
      admitted: true,
      resourceDigest: "a".repeat(64),
      job: {
        jobId: row.input.jobId,
        state,
        cleanupComplete: true,
        code: state === "cancelled" ? "cancelled" : state === "error" ? "runtime_unverified" : null,
        report: null,
      },
    });
    await vi.waitFor(() => expect(ports.publish).toHaveBeenCalledTimes(index + 1));
    await vi.waitFor(() =>
      expect(service.availability().state).toBe(state === "verified" ? "ready" : "unavailable"),
    );
  }
  return {
    service,
    ports,
    created,
    settle,
    cleanupFailures,
    setDisposeResult: (value: { cleaned: boolean }) => {
      disposeResult = value;
    },
    setPublishFails: (value: boolean) => {
      publishFails = value;
    },
    setJoinResult: (value: boolean) => {
      joinResult = value;
    },
    setReporter: (reporter: ReaCleanupReporter) => {
      ports.reportCleanupFailure = reporter;
    },
    setNow: (value: number) => {
      now = value;
    },
  };
}

async function finishVerificationWith(
  t: ReturnType<typeof fixture>,
  result: Omit<OwnedJobResult["job"], "jobId">,
  expectedState: OwnedJobResult["job"]["state"] = result.state,
) {
  const admission = await t.service.verify(owner, list);
  if (!admission.ok) throw Error("fixture admission failed");
  t.created[0].done.resolve({
    admitted: true,
    resourceDigest: "a".repeat(64),
    job: { ...result, jobId: admission.jobId },
  });
  await vi.waitFor(async () => {
    expect(await t.service.get({ ...owner, jobId: admission.jobId }, list)).toMatchObject({
      ok: true,
      job: { state: expectedState },
    });
  });
  return admission;
}

test("reports scope disposal failure without changing the quarantined public outcome", async () => {
  const t = fixture();
  t.setDisposeResult({ cleaned: false });
  const admission = await finishVerificationWith(
    t,
    {
      state: "error",
      cleanupComplete: true,
      code: "runtime_unverified",
      report: null,
    },
    "cleanup_incomplete",
  );

  await vi.waitFor(() => expect(t.cleanupFailures).toHaveLength(1));
  expect(t.cleanupFailures[0]).toMatchObject({
    scope: "service",
    stage: "scope_dispose",
    deadlineExpired: false,
    pendingIO: false,
    uncertain: false,
  });
  expect(await t.service.get({ ...owner, jobId: admission.jobId }, list)).toMatchObject({
    ok: true,
    job: { state: "cleanup_incomplete", cleanupComplete: false, report: null },
  });
  expect(t.service.availability().reason).toBe("quarantined");
});

test("reports terminal publication and final join failures at their boundaries", async () => {
  const publishing = fixture();
  publishing.setPublishFails(true);
  const publishedJob = await finishVerificationWith(
    publishing,
    {
      state: "error",
      cleanupComplete: true,
      code: "runtime_unverified",
      report: null,
    },
    "cleanup_incomplete",
  );
  await vi.waitFor(() => expect(publishing.cleanupFailures).toHaveLength(1));
  expect(publishing.cleanupFailures[0]).toMatchObject({
    scope: "service",
    stage: "terminal_publish",
  });
  expect(await publishing.service.get({ ...owner, jobId: publishedJob.jobId }, list)).toMatchObject(
    {
      ok: true,
      job: { state: "cleanup_incomplete", report: null },
    },
  );

  const joining = fixture();
  joining.setJoinResult(false);
  const joinedJob = await finishVerificationWith(
    joining,
    {
      state: "error",
      cleanupComplete: true,
      code: "runtime_unverified",
      report: null,
    },
    "cleanup_incomplete",
  );
  await vi.waitFor(() => expect(joining.cleanupFailures).toHaveLength(1));
  expect(joining.cleanupFailures[0]).toMatchObject({ scope: "service", stage: "final_store_join" });
  expect(await joining.service.get({ ...owner, jobId: joinedJob.jobId }, list)).toMatchObject({
    ok: true,
    job: { state: "cleanup_incomplete", report: null },
  });
});

test("clean error completion does not emit cleanup diagnostics", async () => {
  const t = fixture();
  await finishVerificationWith(t, {
    state: "error",
    cleanupComplete: true,
    code: "runtime_unverified",
    report: null,
  });
  expect(t.cleanupFailures).toEqual([]);
});

test("reporter exceptions cannot change cleanup quarantine or public failure", async () => {
  const t = fixture();
  t.setDisposeResult({ cleaned: false });
  t.setReporter(() => {
    throw new Error("controlled reporter failure");
  });
  const admission = await finishVerificationWith(
    t,
    {
      state: "error",
      cleanupComplete: true,
      code: "runtime_unverified",
      report: null,
    },
    "cleanup_incomplete",
  );
  expect(await t.service.get({ ...owner, jobId: admission.jobId }, list)).toMatchObject({
    ok: true,
    job: { state: "cleanup_incomplete", cleanupComplete: false, report: null },
  });
  expect(t.service.availability().reason).toBe("quarantined");
});
test("availability is pure and Analyze stays closed until explicit joined verification", async () => {
  const t = fixture();
  expect(t.service.availability()).toMatchObject({ state: "unavailable", runtimeVerified: false });
  expect(t.ports.createJob).not.toHaveBeenCalled();
  expect(t.ports.recover).not.toHaveBeenCalled();
  expect(
    await t.service.start({ ...owner, relativeDirectory: "src", consent: true }, list),
  ).toEqual({ ok: false, code: "runtime_unverified" });
  const admission = await t.service.verify(owner, list);
  expect(admission).toMatchObject({ ok: true, state: "verifying" });
  expect(t.created[0].input).toMatchObject({
    kind: "prerequisite_verification",
    originalEnd: 91000,
    workEnd: 81000,
  });
  expect(t.service.availability().runtimeVerified).toBe(false);
  await t.settle(0);
  expect(t.service.availability()).toMatchObject({ state: "ready", runtimeVerified: true });
  const analysis = await t.service.start(
    { ...owner, relativeDirectory: "src", consent: true, requestId: "request_1" },
    list,
  );
  expect(analysis).toMatchObject({ ok: true, state: "validating" });
  expect(t.created[1].input).toMatchObject({
    kind: "analysis",
    expectedResourceDigest: "a".repeat(64),
  });
});
test("singleton is reserved before deferred owner pagination; foreign owner cannot acquire", async () => {
  const t = fixture(),
    waiting = deferred<Awaited<ReturnType<typeof list>>>();
  const first = t.service.verify(owner, () => waiting.promise);
  await expect(t.service.verify(owner, list)).resolves.toEqual({ ok: false, code: "busy" });
  waiting.resolve({ entries: [] });
  await expect(first).resolves.toEqual({ ok: false, code: "invalid_workspace" });
  expect(t.ports.createJob).not.toHaveBeenCalled();
});
test("cancel during prerequisite proof never publishes ready, even when useful proof arrives", async () => {
  const t = fixture(),
    admission = await t.service.verify(owner, list);
  if (!admission.ok) throw Error("fixture");
  expect(await t.service.cancel({ ...owner, jobId: admission.jobId }, list)).toMatchObject({
    ok: true,
    job: { state: "cancelling" },
  });
  expect(t.created[0].cancel).toHaveBeenCalledTimes(1);
  t.created[0].done.resolve({
    admitted: true,
    resourceDigest: "a".repeat(64),
    job: {
      jobId: admission.jobId,
      state: "verified",
      cleanupComplete: true,
      code: null,
      report: null,
    },
  });
  await vi.waitFor(async () =>
    expect(await t.service.get({ ...owner, jobId: admission.jobId }, list)).toMatchObject({
      ok: true,
      job: { state: "cancelled", cleanupComplete: true },
    }),
  );
  expect(t.service.availability().runtimeVerified).toBe(false);
});
test("known failed prerequisite remains visible without automatic retry", async () => {
  const t = fixture(),
    admission = await t.service.verify(owner, list);
  await t.settle(0, "error");
  expect(await t.service.verify(owner, list)).toEqual(admission);
  expect(t.ports.createJob).toHaveBeenCalledTimes(1);
  expect(await t.service.get(owner, list)).toMatchObject({
    ok: true,
    job: { state: "error", code: "runtime_unverified" },
  });
});
test("idempotent immutable analysis request returns one original and refuses changed selection", async () => {
  const t = fixture();
  await t.service.verify(owner, list);
  await t.settle(0);
  const input = { ...owner, relativeDirectory: "src", consent: true as const, requestId: "one" };
  const first = await t.service.start(input, list);
  expect(await t.service.start(input, list)).toEqual(first);
  expect(t.ports.createJob).toHaveBeenCalledTimes(2);
  expect(await t.service.start({ ...input, relativeDirectory: "other" }, list)).toEqual({
    ok: false,
    code: "invalid_request",
  });
  expect(await t.service.get({ ...owner, cwd: "/foreign" }, list)).toEqual({
    ok: false,
    code: "not_found",
  });
});
test("cleanup uncertainty blocks new work and keeps report absent", async () => {
  const t = fixture(),
    admission = await t.service.verify(owner, list);
  if (!admission.ok) throw Error("fixture");
  t.created[0].done.resolve({
    admitted: true,
    resourceDigest: null,
    job: {
      jobId: admission.jobId,
      state: "cleanup_incomplete",
      cleanupComplete: false,
      code: "cleanup_incomplete",
      report: null,
    },
  });
  await vi.waitFor(() => expect(t.service.availability().reason).toBe("quarantined"));
  expect(await t.service.verify(owner, list)).toEqual({ ok: false, code: "quarantined" });
  expect(await t.service.get(owner, list)).toMatchObject({
    ok: true,
    job: { state: "cleanup_incomplete", report: null },
  });
});
test("shutdown closes admission synchronously and shares one original cleanup promise", async () => {
  const t = fixture();
  await t.service.verify(owner, list);
  const first = t.service.dispose(),
    second = t.service.dispose();
  expect(second).toBe(first);
  expect(t.created[0].cancel).toHaveBeenCalledTimes(1);
  expect(t.service.availability().reason).toBe("closed");
  expect(await t.service.verify(owner, list)).toEqual({ ok: false, code: "closed" });
  t.created[0].done.resolve({
    admitted: true,
    resourceDigest: null,
    job: {
      jobId: t.created[0].input.jobId,
      state: "cancelled",
      cleanupComplete: true,
      code: "cancelled",
      report: null,
    },
  });
  await expect(first).resolves.toEqual({ cleaned: true });
});

test("known recovery data never restores runtime authority", async () => {
  const t = fixture();
  t.ports.recover = async () => ({
    quarantined: false,
    jobs: [
      {
        jobId: "historical",
        kind: "prerequisite_verification",
        requestId: "old",
        owner: { hostId: "host", installId: "install", workspaceId: owner.workspaceId },
        cwd: owner.cwd,
        relativeDirectory: "runtime-prerequisite",
        job: {
          jobId: "historical",
          state: "verified",
          cleanupComplete: true,
          code: null,
          report: null,
        },
      },
    ],
  });
  expect(await t.service.get(owner, list)).toMatchObject({ ok: true, job: { state: "verified" } });
  expect(t.service.availability().runtimeVerified).toBe(false);
  expect(t.ports.createJob).not.toHaveBeenCalled();
});
test("shutdown during owner lookup prevents durable or process acquisition", async () => {
  const t = fixture(),
    waiting = deferred<Awaited<ReturnType<typeof list>>>();
  const start = t.service.verify(owner, () => waiting.promise);
  const disposal = t.service.dispose();
  waiting.resolve(await list());
  expect(await start).toEqual({ ok: false, code: "closed" });
  expect(t.ports.createJob).not.toHaveBeenCalled();
  expect(await disposal).toEqual({ cleaned: true });
});
test("a shorter shutdown wait never permits late verified promotion", async () => {
  const t = fixture();
  await t.service.verify(owner, list);
  t.ports.wait = async (original, end) => {
    if (end < 90000) throw Error("short-view-expired");
    return original;
  };
  expect(await t.service.dispose()).toEqual({ cleaned: false });
  t.created[0].done.resolve({
    admitted: true,
    resourceDigest: "a".repeat(64),
    job: {
      jobId: t.created[0].input.jobId,
      state: "verified",
      cleanupComplete: true,
      code: null,
      report: null,
    },
  });
  await vi.waitFor(() => expect(t.ports.quarantine).toHaveBeenCalled());
  expect(t.service.availability().runtimeVerified).toBe(false);
  expect(t.ports.publish).not.toHaveBeenCalled();
});
test("missing host metadata never receives an operational runtime substitute", () => {
  expect(createHostReaService().availability()).toMatchObject({
    bundleConfigured: false,
    runtimeVerified: false,
    capabilities: [],
  });
});
