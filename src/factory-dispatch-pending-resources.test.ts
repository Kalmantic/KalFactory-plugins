import { expect, test } from "vitest";
import { createPendingDispatchResources, type DispatchSession } from "./factory-dispatch.server";
import { PendingDispatchAttempt } from "./execution/pending-dispatch.server";
import type { BoundStationExecutor } from "./execution/bound-executor.server";
import type {
  GitArtifactStore,
  StationRunRequest,
  StationRunResult,
  WorkflowEngine,
  WorkflowRunHandle,
} from "./ports.shared";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const unused = async (): Promise<never> => {
  throw new Error("Unadmitted controlled port");
};

function fixture(
  options: {
    failCapture?: boolean;
    failDispose?: boolean;
    withoutLease?: boolean;
    exitStatus?: StationRunResult["exitStatus"];
    binding?: string;
    resolvedBinding?: StationRunResult["resolvedBinding"];
  } = {},
) {
  const read = gate(),
    write = gate(),
    dispose = gate(),
    resume = gate(),
    journal: string[] = [];
  let artifactDeletes = 0,
    captures = 0,
    disposals = 0,
    runs = 0,
    current = true;
  const owner = new PendingDispatchAttempt(() => current);
  const artifacts: GitArtifactStore = {
    openGenerationWorktree: unused,
    capture: unused,
    promote: unused,
    openCheckerWorktree: unused,
    verifyUnchanged: unused,
    verifyFinalCheckerUnchanged: unused,
    verifyWriterOutputUnchanged: unused,
    applyCommits: unused,
    syncWorkingTree: unused,
    listCaptures: unused,
    async disposeFactory() {
      artifactDeletes += 1;
      journal.push("artifact-delete");
    },
  };
  const bound: BoundStationExecutor = {
    async run(request) {
      runs += 1;
      journal.push(request.authority + "-run");
      await (request.authority === "write" ? write.promise : read.promise);
      return {
        stationId: request.stationId,
        rawText: "",
        exitStatus: options.exitStatus ?? "canceled",
        outcome: "completed" as "completed" | "incomplete" | "blocked" | "quota" | "failed",
        ...(options.binding ? { binding: options.binding } : {}),
        ...(options.resolvedBinding ? { resolvedBinding: options.resolvedBinding } : {}),
      };
    },
    async captureStoppedWrites() {
      captures += 1;
      journal.push("capture");
      if (options.failCapture && captures === 1)
        throw new Error("Controlled transient capture failure");
      return { writerCount: 1, artifactCommit: "retained", artifactDigest: "retained-digest" };
    },
    async recoverManagedPiAttempts(requests) {
      journal.push("native-recovery");
      await resume.promise;
      return requests.map((request) => request.attempt);
    },
    async resumeManagedPiAttempt(attempt) {
      journal.push("native-resume");
      await resume.promise;
      return {
        version: 1,
        goalId: attempt.goalId,
        generation: attempt.providerGeneration,
        objectiveDigest: attempt.objectiveDigest,
        sessionId: attempt.sessionId!,
        status: "active",
        revision: attempt.goalRevision! + 1,
        visibility: "branch-visible",
      };
    },
    async completeManagedPiAttempt(attempt) {
      journal.push("native-completion");
      await resume.promise;
      return {
        version: 1,
        goalId: attempt.goalId,
        generation: attempt.providerGeneration,
        objectiveDigest: attempt.objectiveDigest,
        sessionId: attempt.sessionId!,
        status: "completed",
        revision: attempt.goalRevision! + 1,
        visibility: "branch-visible",
      };
    },
    async restoreCaptures() {},
    async steer(request) {
      return { commandId: request.commandId, accepted: false };
    },
    lastCapture() {
      return null;
    },
    lastError() {
      return null;
    },
  };
  const handle: WorkflowRunHandle = {
    snapshot() {
      return { factoryId: "prepared-contract", revision: 3, tasks: [] };
    },
    command: unused,
    done: Promise.resolve({ engineFacts: [] }),
    async dispose() {
      disposals += 1;
      journal.push("dispose");
      if (options.failDispose && disposals === 1)
        throw new Error("Controlled transient dispose failure");
      await dispose.promise;
    },
  };
  const engine: WorkflowEngine = { id: "controlled", version: "1", start: unused, restore: unused };
  const session: DispatchSession = {
    factoryId: "prepared-contract",
    overlay: {},
    handle,
    engine,
    bound,
    artifacts,
    finished: Promise.resolve(),
    plan: { revision: 1, stations: [], resolvedAssurance: "single_path" },
    cwd: "/controlled/never-opened",
    goal: "No external work",
    settled: false,
    checkpointRoot: "/controlled/never-opened/checkpoint",
  };
  const prepared = createPendingDispatchResources({
    factoryId: session.factoryId,
    artifacts,
    lease: options.withoutLease ? undefined : owner,
  });
  const executor = prepared.setBound(bound);
  prepared.setEngine(engine);
  prepared.onOpened(session);
  const request = (authority: "read" | "write"): StationRunRequest => ({
    stationId: authority,
    skillId: "controlled",
    provider: "claude/opus",
    prompt: "Controlled",
    outputSchema: {},
    authority,
  });
  return {
    owner,
    prepared,
    executor,
    session,
    request,
    read,
    write,
    dispose,
    resume,
    journal,
    counts: () => ({ artifactDeletes, captures, disposals, runs }),
    removePendingIdentity: () => {
      current = false;
    },
  };
}

test("strict prepared drain retains original read, writer and dispose promises before artifact removal", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const read = f.executor.run(f.request("read"), signal),
    write = f.executor.run(f.request("write"), signal);
  try {
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    expect(f.journal.slice(2)).toEqual(["capture", "dispose"]);
    expect(f.session.abandoned).toBe(true);
    expect(await f.owner.drain(Date.now())).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.read.resolve();
    await read;
    expect(await f.owner.drain(Date.now())).toBe(false);
    f.write.resolve();
    await write;
    expect(await f.owner.drain(Date.now())).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.dispose.resolve();
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
    expect(f.counts()).toEqual({ artifactDeletes: 1, captures: 1, disposals: 1, runs: 2 });
  } finally {
    f.read.resolve();
    f.write.resolve();
    f.dispose.resolve();
    await Promise.all([read, write]);
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
  }
});

test("executor arriving after Stop is canceled before the bound port can open work", async () => {
  const f = fixture();
  f.owner.cancel("archive", Date.now() + 1_000);
  f.owner.finish();
  f.dispose.resolve();
  expect(await f.executor.run(f.request("write"), new AbortController().signal)).toEqual({
    stationId: "write",
    rawText: "",
    exitStatus: "canceled",
    outcome: "blocked",
  });
  expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
  expect(f.counts().runs).toBe(0);
});

test("normal handoff removes pending lease checks from subsequent executor delegation", async () => {
  const f = fixture();
  f.owner.transfer();
  f.removePendingIdentity();
  f.read.resolve();
  expect((await f.executor.run(f.request("read"), new AbortController().signal)).stationId).toBe(
    "read",
  );
  f.owner.cancel("shutdown", Date.now());
  await f.prepared.resource.cleanup();
  expect(f.counts()).toEqual({ artifactDeletes: 0, captures: 0, disposals: 0, runs: 1 });
  expect(f.session.abandoned).toBeUndefined();
});

test.each(["capture", "dispose"] as const)(
  "settled %s failure is explicit and exact pending cleanup can retry",
  async (failure) => {
    const f = fixture({ failCapture: failure === "capture", failDispose: failure === "dispose" });
    f.dispose.resolve();
    f.owner.cancel("archive", Date.now() + 1_000);
    f.owner.finish();
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.owner.cancel("archive", Date.now() + 1_000);
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
    expect(f.counts().captures).toBe(failure === "capture" ? 2 : 1);
    expect(f.counts().disposals).toBe(failure === "dispose" ? 2 : 1);
    expect(f.counts().artifactDeletes).toBe(1);
  },
);

test("completion admission remains pending through actual prepared work and permits only once on transfer", async () => {
  const f = fixture(),
    outcomes: boolean[] = [];
  const admission = f.prepared.completionAdmission.then((allowed) => {
    outcomes.push(allowed);
  });
  f.read.resolve();
  await f.executor.run(f.request("read"), new AbortController().signal);
  expect(outcomes).toEqual([]);
  f.owner.transfer();
  await admission;
  expect(outcomes).toEqual([true]);
  f.prepared.resource.transfer();
  expect(await f.prepared.completionAdmission).toBe(true);
  expect(outcomes).toEqual([true]);
});

test("pending Stop permanently denies completion before capture even after retry and attempted transfer", async () => {
  const f = fixture();
  f.owner.cancel("archive", Date.now() + 1_000);
  expect(await f.prepared.completionAdmission).toBe(false);
  expect(f.journal).toEqual(["capture", "dispose"]);
  f.prepared.resource.transfer();
  expect(f.prepared.transferred).toBe(false);
  f.owner.cancel("archive", Date.now() + 1_000);
  expect(await f.prepared.completionAdmission).toBe(false);
  f.owner.finish();
  f.dispose.resolve();
  expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
});

test("without a pending lease completion admission is immediately permitted and pending Stop is inert", async () => {
  const f = fixture({ withoutLease: true });
  expect(await f.prepared.completionAdmission).toBe(true);
  f.prepared.resource.stop(Date.now());
  expect(await f.prepared.completionAdmission).toBe(true);
  expect(f.prepared.transferred).toBe(true);
  expect(f.counts()).toEqual({ artifactDeletes: 0, captures: 0, disposals: 0, runs: 0 });
});

test.each(["completed", "failed", "canceled"] as const)(
  "station result %s clears historical authentication only for successful completion",
  async (exitStatus) => {
    const f = fixture({ exitStatus, withoutLease: true, binding: "claude/opus" });
    const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
    f.session.overlay.lastStationProviderIssue = issue;
    const operation = f.executor.run(f.request("read"), new AbortController().signal);
    expect(f.session.overlay.lastStationProviderIssue).toEqual(issue);
    f.read.resolve();
    await operation;
    expect(f.session.overlay.lastStationProviderIssue).toEqual(
      exitStatus === "completed" ? null : issue,
    );
  },
);

test.each(["aborted", "abandoned"] as const)(
  "late station completion after %s does not erase historical authentication",
  async (stopped) => {
    const f = fixture({ exitStatus: "completed", withoutLease: true, binding: "claude/opus" });
    const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
    f.session.overlay.lastStationProviderIssue = issue;
    const controller = new AbortController();
    const operation = f.executor.run(f.request("read"), controller.signal);
    if (stopped === "aborted") controller.abort();
    else f.session.abandoned = true;
    f.read.resolve();
    await operation;
    expect(f.session.overlay.lastStationProviderIssue).toEqual(issue);
  },
);

test.each([undefined, "codex/gpt-6-sol", "claude"])(
  "a successful station on %s does not clear another or unidentified provider's auth failure",
  async (binding) => {
    const f = fixture({ exitStatus: "completed", withoutLease: true, binding });
    const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
    f.session.overlay.lastStationProviderIssue = issue;
    f.read.resolve();
    await f.executor.run(f.request("read"), new AbortController().signal);
    expect(f.session.overlay.lastStationProviderIssue).toEqual(issue);
  },
);

test("resolved execution identity takes precedence over a requested binding when clearing auth history", async () => {
  const f = fixture({
    exitStatus: "completed",
    withoutLease: true,
    binding: "claude/opus",
    resolvedBinding: {
      provider: "codex/gpt-6-sol",
      independenceClass: "openai-codex",
      agentId: "actual-agent",
      generation: 1,
    },
  });
  const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
  f.session.overlay.lastStationProviderIssue = issue;
  f.read.resolve();
  await f.executor.run(f.request("read"), new AbortController().signal);
  expect(f.session.overlay.lastStationProviderIssue).toEqual(issue);
});

test("unidentified historical authentication remains visible after a successful station", async () => {
  const f = fixture({ exitStatus: "completed", withoutLease: true, binding: "claude/opus" });
  const issue = { code: "authentication", phase: "station" } as const;
  f.session.overlay.lastStationProviderIssue = issue;
  f.read.resolve();
  await f.executor.run(f.request("read"), new AbortController().signal);
  expect(f.session.overlay.lastStationProviderIssue).toEqual(issue);
});

const resumeAttempt: import("./engine/managed-pi-attempt.shared").ManagedPiAttempt = {
  version: 1,
  factoryId: "factory_resume",
  stationId: "station_check",
  engineGeneration: 1,
  providerGeneration: 1,
  provider: "pi/fixture/cheap",
  authority: "read",
  attemptId: "attempt-1",
  goalId: "goal-1",
  objectiveDigest: "a".repeat(64),
  phase: "active",
  agentId: "agent-1",
  sessionId: "session-1",
  goalRevision: 1,
  turns: [],
  resume: { commandId: "resume-1", goalRevision: 1 },
};

test("a stopped preparation denies native Resume before its bound port", async () => {
  const f = fixture();
  try {
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    await expect(f.executor.resumeManagedPiAttempt!(resumeAttempt)).rejects.toThrow();
    expect(f.journal).not.toContain("native-resume");
  } finally {
    f.resume.resolve();
    f.dispose.resolve();
    f.read.resolve();
    f.write.resolve();
    await f.owner.drain(Date.now() + 1_000);
  }
});

test("Stop during native Resume waits for the original operation and rejects its late acknowledgement", async () => {
  const f = fixture();
  const pending = f.executor.resumeManagedPiAttempt!(resumeAttempt);
  const rejected = expect(pending).rejects.toThrow("Factory stopped during Pi resume");
  try {
    expect(f.journal).toContain("native-resume");
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    f.dispose.resolve();
    expect(await f.owner.drain(Date.now())).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.resume.resolve();
    await rejected;
    expect(await f.owner.drain(Date.now() + 1_000)).toBe(true);
  } finally {
    f.resume.resolve();
    f.dispose.resolve();
    f.read.resolve();
    f.write.resolve();
    await pending.catch(() => undefined);
    await f.owner.drain(Date.now() + 1_000);
  }
});

const completionAttempt: import("./engine/managed-pi-attempt.shared").ManagedPiAttempt = {
  ...resumeAttempt,
  resume: undefined,
  phase: "receipt_accepted",
  receiptDigest: "b".repeat(64),
  completionCommandId: "complete-1",
  turns: [
    { phase: "settled", dispatchId: "dispatch-1", promptDigest: "c".repeat(64), turnId: "turn-1" },
  ],
};

test("a stopped preparation denies native completion before its bound port", async () => {
  const f = fixture();
  try {
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    await expect(f.executor.completeManagedPiAttempt!(completionAttempt)).rejects.toThrow();
    expect(f.journal).not.toContain("native-completion");
  } finally {
    f.resume.resolve();
    f.dispose.resolve();
    f.read.resolve();
    f.write.resolve();
    await f.owner.drain(Date.now() + 1000);
  }
});

test("Stop during completion retains its original operation and denies a late acknowledgement", async () => {
  const f = fixture();
  const pending = f.executor.completeManagedPiAttempt!(completionAttempt);
  const rejected = expect(pending).rejects.toThrow("Factory stopped during Pi completion recovery");
  try {
    expect(f.journal).toContain("native-completion");
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    f.dispose.resolve();
    expect(await f.owner.drain(Date.now())).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.resume.resolve();
    await rejected;
    expect(await f.owner.drain(Date.now() + 1000)).toBe(true);
  } finally {
    f.resume.resolve();
    f.dispose.resolve();
    f.read.resolve();
    f.write.resolve();
    await pending.catch(() => undefined);
    await f.owner.drain(Date.now() + 1000);
  }
});

test("the pending wrapper returns verified native history after its lease check", async () => {
  const f = fixture();
  try {
    const pending = f.executor.recoverManagedPiAttempts!([
      { attempt: resumeAttempt, status: "paused" },
    ]);
    expect(f.journal).toContain("native-recovery");
    f.resume.resolve();
    await expect(pending).resolves.toEqual([resumeAttempt]);
  } finally {
    f.resume.resolve();
    f.read.resolve();
    f.write.resolve();
    f.dispose.resolve();
  }
});

test("Stop drains native reconciliation but rejects its late proof", async () => {
  const f = fixture();
  const pending = f.executor.recoverManagedPiAttempts!([
    { attempt: resumeAttempt, status: "paused" },
  ]);
  const rejected = expect(pending).rejects.toThrow("Factory stopped during Pi recovery");
  try {
    f.owner.cancel("archive", Date.now());
    f.owner.finish();
    f.dispose.resolve();
    expect(await f.owner.drain(Date.now())).toBe(false);
    expect(f.counts().artifactDeletes).toBe(0);
    f.resume.resolve();
    await rejected;
    expect(await f.owner.drain(Date.now() + 1000)).toBe(true);
  } finally {
    f.resume.resolve();
    f.dispose.resolve();
    f.read.resolve();
    f.write.resolve();
    await pending.catch(() => {});
    await f.owner.drain(Date.now() + 1000);
  }
});
