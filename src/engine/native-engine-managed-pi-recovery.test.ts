import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointDurablySync,
} from "./native-checkpoint-io.server";
import {
  prepareManagedPiHandoff,
  acknowledgeManagedPiHandoffPause,
  confirmManagedPiHandoff,
} from "./managed-pi-attempt.shared";
import { expect, test, vi } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import type { StationRunRequest, StationRunResult, StationExecutor } from "../ports.shared";
import { managedPiAttemptId, managedPiCompletionId } from "./managed-pi-attempt.server";
import type { ManagedPiAttempt } from "./managed-pi-attempt.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  type NativeCheckpoint,
} from "./native-engine.server";

const factoryId = "factory_pirecovery";
function checkpoint(): NativeCheckpoint {
  const identity = {
    factoryId,
    stationId: "station_discovery",
    engineGeneration: 1,
    providerGeneration: 1,
    goalId: "goal-1",
  };
  return {
    factoryId,
    epoch: 1,
    revision: 2,
    assembly: softwareApplicationPreset({
      packDigest: `sha256:${"ab".repeat(32)}`,
      defaultMakerProvider: "pi/fixture/cheap",
      documentationProvider: "pi/fixture/cheap",
      providerPool: ["pi/fixture/cheap"],
      resolvedProviderClasses: { pi: "fixture" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    }),
    plan: {
      revision: 1,
      resolvedAssurance: "single_path",
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          skillId: "discovery",
          authority: "read",
          provider: "pi/fixture/cheap",
          independenceClass: "fixture",
          providerPin: "required",
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    },
    goal: "Review the private fixture",
    cwd: "/tmp/private-pi-fixture",
    tasks: [
      {
        id: "station_discovery",
        role: "discovery",
        skillId: "discovery",
        provider: "pi/fixture/cheap",
        providerPin: "required",
        authority: "read",
        parallelizable: false,
        dependsOn: [],
        status: "started",
        generation: 1,
        attempts: 1,
      },
    ],
    commandIds: [],
    engineFacts: ["accepted", "checkpointed"],
    managedPiAttempts: [
      {
        version: 1,
        ...identity,
        provider: "pi/fixture/cheap",
        authority: "read",
        attemptId: managedPiAttemptId(identity),
        objectiveDigest: "a".repeat(64),
        phase: "active",
        agentId: "agent-1",
        sessionId: "session-1",
        goalRevision: 0,
        turns: [],
      },
    ],
  };
}
function fixture(saved = checkpoint()) {
  const requests: StationRunRequest[] = [];
  const verify = vi.fn<NonNullable<StationExecutor["recoverManagedPiAttempts"]>>(async () => {});
  const writes = vi.fn();
  const resume = vi.fn(async (attempt: ManagedPiAttempt) => ({
    version: 1 as const,
    goalId: attempt.goalId,
    generation: attempt.providerGeneration,
    objectiveDigest: attempt.objectiveDigest,
    sessionId: attempt.sessionId!,
    status: "active" as const,
    revision: attempt.goalRevision! + 1,
    visibility: "branch-visible" as const,
  }));
  const complete = vi.fn(async (attempt: ManagedPiAttempt) => ({
    version: 1 as const,
    goalId: attempt.goalId,
    generation: attempt.providerGeneration,
    objectiveDigest: attempt.objectiveDigest,
    sessionId: attempt.sessionId!,
    status: "completed" as const,
    revision: attempt.goalRevision! + 1,
    visibility: "branch-visible" as const,
  }));
  const executor = {
    completeManagedPiAttempt: complete,
    resumeManagedPiAttempt: resume,
    recoverManagedPiAttempts: verify,
    async run(request: StationRunRequest): Promise<StationRunResult> {
      requests.push(request);
      return new Promise(() => {});
    },
    async steer() {
      return { commandId: "unused", accepted: false };
    },
  };
  const checkpoints = new Map([[factoryId, saved]]);
  const engine = createNativeWorkflowEngine({
    checkpoints,
    persistManagedPiCheckpoint: writes,
  });
  return {
    saved,
    requests,
    verify,
    resume,
    complete,
    writes,
    checkpoints,
    engine,
    context: createEngineContext(executor),
  };
}

test.each(["empty", "settled"] as const)(
  "restores a retained Pi attempt on the original generation and model (%s)",
  async (kind) => {
    const saved = checkpoint();
    saved.managedPiAttempts![0]!.turns = {
      empty: [],
      settled: [
        {
          phase: "settled" as const,
          dispatchId: "recorded-turn",
          turnId: "native-turn",
          promptDigest: "b".repeat(64),
        },
      ],
    }[kind];
    const f = fixture(saved);
    await f.engine.restore({ factoryId, epoch: 2 }, f.context);
    try {
      await vi.waitFor(() => expect(f.requests).toHaveLength(1));
      expect(f.verify).toHaveBeenCalledOnce();
      expect(f.requests[0]).toMatchObject({
        targetTaskGeneration: 1,
        provider: "pi/fixture/cheap",
        providerPin: "required",
        managedPiRecoveryAttemptId: f.saved.managedPiAttempts![0]!.attemptId,
      });
      expect(f.requests[0]!.managedPiJournal).toBeDefined();
    } finally {
      detachNativeEngineRun(f.engine, factoryId);
    }
  },
);

test("keeps a restored user-paused Pi station paused without dispatch", async () => {
  const saved = checkpoint();
  Object.assign(saved.tasks[0]!, { status: "waiting", controlState: "paused", pausedBy: "you" });
  const f = fixture(saved);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    expect(handle.snapshot().tasks[0]!.status).toBe("waiting");
    expect(f.verify).toHaveBeenCalledWith([
      { attempt: saved.managedPiAttempts![0], status: "paused" },
    ]);
    expect(f.requests).toHaveLength(0);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("restores completed Pi results without replaying their station", async () => {
  const saved = checkpoint();
  const attempt = saved.managedPiAttempts![0]!;
  Object.assign(attempt, {
    phase: "completed",
    goalRevision: 1,
    turns: [
      {
        phase: "settled",
        dispatchId: "dispatch-1",
        promptDigest: "b".repeat(64),
        turnId: "turn-1",
      },
    ],
    receiptDigest: createHash("sha256").update('{"ok":true}').digest("hex"),
    completionCommandId: "completion-1",
  });
  Object.assign(saved.tasks[0]!, {
    status: "completed",
    lastRawText: '{"ok":true}',
    lastOutcome: "completed",
  });
  const f = fixture(saved);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await handle.done;
    expect(f.verify).toHaveBeenCalledWith([{ attempt, status: "completed" }]);
    expect(f.requests).toHaveLength(0);
  } finally {
    await handle.dispose();
  }
});

test.each(["reserved", "uncertain", "different-model", "failed-task"])(
  "withholds %s before any host recovery or checkpoint write",
  async (kind) => {
    const saved = checkpoint();
    const attempt = saved.managedPiAttempts![0]!;
    if (kind === "reserved") {
      Object.assign(attempt, { phase: "reserved" });
      delete attempt.agentId;
      delete attempt.sessionId;
      delete attempt.goalRevision;
    }
    if (kind === "uncertain")
      Object.assign(attempt, { phase: "uncertain", previousPhase: "active" });
    if (kind === "different-model") saved.tasks[0]!.provider = "pi/fixture/different";
    if (kind === "failed-task") saved.tasks[0]!.status = "failed";
    const f = fixture(saved);
    await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
      code: "managed_pi_recovery_required",
    });
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.writes).not.toHaveBeenCalled();
    expect(f.requests).toHaveLength(0);
  },
);

test("does not open a run when host recovery is denied", async () => {
  const f = fixture();
  f.verify.mockRejectedValueOnce(new Error("Private host refused ownership"));
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
});

test.each(["task", "receipt"])(
  "withholds a completed journal with mismatched %s evidence",
  async (kind) => {
    const saved = checkpoint();
    Object.assign(saved.managedPiAttempts![0]!, {
      phase: "completed",
      goalRevision: 1,
      turns: [
        {
          phase: "settled",
          dispatchId: "dispatch-1",
          promptDigest: "b".repeat(64),
          turnId: "turn-1",
        },
      ],
      receiptDigest: createHash("sha256").update('{"ok":true}').digest("hex"),
      completionCommandId: "completion-1",
    });
    Object.assign(saved.tasks[0]!, {
      status: kind === "task" ? "started" : "completed",
      lastRawText: kind === "receipt" ? '{"ok":false}' : '{"ok":true}',
    });
    const f = fixture(saved);
    await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
      code: "managed_pi_recovery_required",
    });
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.writes).not.toHaveBeenCalled();
  },
);

test("a changed checkpoint invalidates an in-flight host verification before run admission", async () => {
  const f = fixture();
  let release!: () => void;
  f.verify.mockImplementationOnce(
    async () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const restoring = f.engine.restore({ factoryId, epoch: 2 }, f.context);
  const rejected = expect(restoring).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  await vi.waitFor(() => expect(release).toBeDefined());
  f.saved.revision++;
  release();
  await rejected;
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
});

test("explicit Resume activates the saved Pi goal before admitting its first turn", async () => {
  const saved = checkpoint();
  Object.assign(saved.tasks[0]!, { status: "waiting", controlState: "paused", pausedBy: "you" });
  saved.managedPiAttempts![0]!.goalRevision = 1;
  const f = fixture(saved);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await handle.command({
      id: "resume-user-1",
      kind: "resume_station",
      stationId: "station_discovery",
      expectedGeneration: 1,
      expectedRevision: handle.snapshot().revision,
    });
    expect(f.resume).toHaveBeenCalledOnce();
    expect(f.resume.mock.calls[0]![0]).toMatchObject({
      goalRevision: 1,
      resume: { commandId: "resume-user-1", goalRevision: 1 },
    });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]).toMatchObject({
      targetTaskGeneration: 1,
      provider: "pi/fixture/cheap",
      managedPiRecoveryAttemptId: saved.managedPiAttempts![0]!.attemptId,
    });
    expect(f.requests[0]!.freshSession).not.toBe(true);
    const writes = f.writes.mock.calls.map(([checkpoint]) => checkpoint as NativeCheckpoint);
    expect(
      writes.some(
        (checkpoint) =>
          (checkpoint.managedPiAttempts![0] as ManagedPiAttempt & { resume?: unknown }).resume !==
            undefined && checkpoint.tasks[0]!.controlState === "paused",
      ),
    ).toBe(true);
    expect(writes.at(-1)?.managedPiAttempts?.[0]?.goalRevision).toBe(2);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

function pausedCheckpoint() {
  const saved = checkpoint();
  Object.assign(saved.tasks[0]!, { status: "waiting", controlState: "paused", pausedBy: "you" });
  saved.managedPiAttempts![0]!.goalRevision = 1;
  return saved;
}
function resumeCommand(handle: { snapshot(): { revision: number } }, id = "resume-user-1") {
  return {
    id,
    kind: "resume_station",
    stationId: "station_discovery",
    expectedGeneration: 1,
    expectedRevision: handle.snapshot().revision,
  };
}

test("a failed intent write stops Resume before native activation", async () => {
  const f = fixture(pausedCheckpoint());
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  f.writes.mockImplementation((saved: NativeCheckpoint) => {
    if (saved.managedPiAttempts![0]!.resume) throw Error("Controlled disk failure");
  });
  await expect(handle.command(resumeCommand(handle))).rejects.toThrow("Controlled disk failure");
  expect(f.resume).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
  expect(handle.snapshot().tasks[0]!.status).toBe("waiting");
  expect((await handle.done).managedPiFailure).toBeDefined();
  detachNativeEngineRun(f.engine, factoryId);
});

test("an unknown activation outcome keeps Pause and retries the same saved command", async () => {
  const f = fixture(pausedCheckpoint());
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  f.resume.mockRejectedValueOnce(new Error("Controlled lost acknowledgement"));
  try {
    await expect(handle.command(resumeCommand(handle))).rejects.toMatchObject({
      code: "managed_pi_resume_unconfirmed",
    });
    expect(handle.snapshot().tasks[0]!.status).toBe("waiting");
    expect(f.requests).toHaveLength(0);
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.resume).toEqual({
      commandId: "resume-user-1",
      goalRevision: 1,
    });
    await handle.command(resumeCommand(handle, "retry-from-second-client"));
    expect(f.resume.mock.calls.map(([attempt]) => attempt.resume?.commandId)).toEqual([
      "resume-user-1",
      "resume-user-1",
    ]);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    const saved = f.checkpoints.get(factoryId)!;
    expect(saved.commandIds).toContain("resume-user-1");
    expect(saved.commandIds).toContain("retry-from-second-client");
    expect(saved.managedPiAttempts![0]!.resume).toBeUndefined();
    expect(saved.managedPiAttempts![0]!.goalRevision).toBe(2);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("restore replays a durable Resume intent before admitting its first turn", async () => {
  const saved = pausedCheckpoint();
  saved.managedPiAttempts![0]!.resume = { commandId: "saved-resume", goalRevision: 1 };
  const f = fixture(saved);
  await f.engine.restore({ factoryId, epoch: 3 }, f.context);
  try {
    expect(f.resume).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]!.targetTaskGeneration).toBe(1);
    expect(f.checkpoints.get(factoryId)?.commandIds).toContain("saved-resume");
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.goalRevision).toBe(2);
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.resume).toBeUndefined();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("a checkpoint saved after activation but before launch retains its original generation", async () => {
  const saved = checkpoint();
  saved.tasks[0]!.status = "queued";
  saved.managedPiAttempts![0]!.goalRevision = 2;
  const f = fixture(saved);
  await f.engine.restore({ factoryId, epoch: 3 }, f.context);
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]!.targetTaskGeneration).toBe(1);
    expect(f.resume).not.toHaveBeenCalled();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("detaching while native activation is pending withholds a late acknowledgement", async () => {
  const f = fixture(pausedCheckpoint());
  let release!: () => void;
  const goal = {
    version: 1 as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    sessionId: "session-1",
    status: "active" as const,
    revision: 2,
    visibility: "branch-visible" as const,
  };
  f.resume.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return goal;
  });
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  const pending = handle.command(resumeCommand(handle));
  const rejected = expect(pending).rejects.toMatchObject({ code: "managed_pi_resume_canceled" });
  await vi.waitFor(() => expect(release).toBeDefined());
  detachNativeEngineRun(f.engine, factoryId);
  release();
  await rejected;
  expect(f.requests).toHaveLength(0);
  expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.resume?.commandId).toBe(
    "resume-user-1",
  );
});

test("a failed activation acknowledgement write cannot dispatch", async () => {
  const f = fixture(pausedCheckpoint());
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  f.writes.mockImplementation((saved: NativeCheckpoint) => {
    if (saved.managedPiAttempts![0]!.goalRevision === 2)
      throw Error("Controlled acknowledgement write failure");
  });
  await expect(handle.command(resumeCommand(handle))).rejects.toThrow(
    "Controlled acknowledgement write failure",
  );
  expect(f.resume).toHaveBeenCalledOnce();
  expect(f.requests).toHaveLength(0);
  expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.resume?.commandId).toBe(
    "resume-user-1",
  );
  expect((await handle.done).managedPiFailure).toBeDefined();
  detachNativeEngineRun(f.engine, factoryId);
});

test("changing a paused station's model never activates its previous model", async () => {
  const f = fixture(pausedCheckpoint());
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await handle.command({
      ...resumeCommand(handle, "user-model-change"),
      kind: "switch_station_provider",
      provider: "pi/fixture/other",
      independenceClass: "fixture",
    });
    await expect(handle.command(resumeCommand(handle))).rejects.toMatchObject({
      code: "managed_pi_resume_mismatch",
    });
    expect(handle.snapshot().tasks[0]!.status).toBe("waiting");
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.requests).toHaveLength(0);
    expect(f.checkpoints.get(factoryId)?.tasks[0]?.provider).toBe("pi/fixture/other");
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

function acceptedCheckpoint(authority: "read" | "write" = "read"): NativeCheckpoint {
  const saved = checkpoint();
  const attempt = saved.managedPiAttempts![0]!;
  const task = saved.tasks[0]!;
  attempt.phase = "receipt_accepted";
  attempt.authority = authority;
  attempt.turns = [
    {
      phase: "settled",
      dispatchId: "accepted-dispatch",
      promptDigest: "b".repeat(64),
      turnId: "accepted-turn",
    },
  ];
  attempt.receiptDigest = createHash("sha256").update('{"ok":true}').digest("hex");
  if (authority === "write") {
    attempt.artifactCommit = "c".repeat(40);
    attempt.artifactDigest = "d".repeat(40);
  }
  attempt.completionCommandId = managedPiCompletionId(
    attempt,
    attempt.receiptDigest,
    attempt.artifactCommit,
    attempt.artifactDigest,
  );
  Object.assign(task, {
    authority,
    independenceClass: "fixture",
    status: "completed",
    lastOutcome: "completed",
    lastRawText: '{"ok":true}',
    lastResultGeneration: task.generation,
    resolvedBinding: {
      provider: attempt.provider,
      independenceClass: "fixture",
      agentId: attempt.agentId!,
      generation: attempt.providerGeneration,
    },
  });
  saved.plan.stations[0]!.authority = authority;
  return saved;
}

test.each(["read", "write"] as const)(
  "restore acknowledges a durably accepted %s result without repeating its turn",
  async (authority) => {
    const saved = acceptedCheckpoint(authority);
    const f = fixture(saved);
    const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
    try {
      await handle.done;
      expect(f.complete).toHaveBeenCalledExactlyOnceWith(saved.managedPiAttempts![0]);
      expect(f.requests).toHaveLength(0);
      const restored = f.checkpoints.get(factoryId)!;
      expect(restored.managedPiAttempts![0]).toMatchObject({
        phase: "completed",
        goalRevision: 1,
        receiptDigest: saved.managedPiAttempts![0]!.receiptDigest,
      });
      expect(restored.tasks[0]).toMatchObject({
        status: "completed",
        lastRawText: '{"ok":true}',
        generation: 1,
      });
    } finally {
      await handle.dispose();
    }
  },
);

test.each([
  "receipt",
  "binding-model",
  "binding-agent",
  "binding-generation",
  "binding-class",
  "task-model",
  "authority",
  "generation",
  "result-generation",
  "outcome",
  "status",
  "completion-id",
  "revision-overflow",
])("withholds accepted completion with mismatched %s before host recovery", async (kind) => {
  const saved = acceptedCheckpoint("write");
  const attempt = saved.managedPiAttempts![0]!,
    task = saved.tasks[0]!;
  if (kind === "receipt") task.lastRawText = '{"ok":false}';
  if (kind === "binding-model") task.resolvedBinding!.provider = "pi/fixture/other";
  if (kind === "binding-agent") task.resolvedBinding!.agentId = "other-agent";
  if (kind === "binding-generation") task.resolvedBinding!.generation += 1;
  if (kind === "binding-class") task.resolvedBinding!.independenceClass = "another-vendor";
  if (kind === "task-model") task.provider = "pi/fixture/other";
  if (kind === "authority") task.authority = "read";
  if (kind === "generation") task.generation += 1;
  if (kind === "result-generation") task.lastResultGeneration = 0;
  if (kind === "outcome") task.lastOutcome = "failed";
  if (kind === "status") task.status = "queued";
  if (kind === "completion-id") attempt.completionCommandId = "unrelated-completion";
  if (kind === "revision-overflow") attempt.goalRevision = Number.MAX_SAFE_INTEGER;
  const f = fixture(saved);
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
});

test("an unavailable completion acknowledgement retains the accepted checkpoint and never dispatches", async () => {
  const saved = acceptedCheckpoint();
  const before = JSON.stringify(saved);
  const f = fixture(saved);
  f.complete.mockRejectedValueOnce(Error("Controlled lost native completion acknowledgement"));
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(JSON.stringify(f.checkpoints.get(factoryId))).toBe(before);
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
});

test("completion recovery must be durable before a dependent station can dispatch", async () => {
  const saved = acceptedCheckpoint();
  saved.plan.stations.push({
    ...saved.plan.stations[0]!,
    stationId: "station_next",
    role: "research",
    skillId: "research",
  });
  saved.tasks.push({
    ...saved.tasks[0]!,
    id: "station_next",
    role: "research",
    skillId: "research",
    status: "queued",
    dependsOn: [saved.tasks[0]!.id],
    generation: 0,
    attempts: 0,
    lastRawText: undefined,
    lastOutcome: undefined,
    lastResultGeneration: undefined,
    resolvedBinding: undefined,
  });
  const f = fixture(saved);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const complete = f.complete.getMockImplementation()!;
  f.complete.mockImplementationOnce(async (attempt) => {
    await gate;
    return complete(attempt);
  });
  const restoring = f.engine.restore({ factoryId, epoch: 2 }, f.context);
  await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
  expect(f.requests).toHaveLength(0);
  expect(f.writes).not.toHaveBeenCalled();
  release();
  await restoring;
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]!.stationId).toBe("station_next");
    expect(
      f.writes.mock.calls.some(
        ([c]) => (c as NativeCheckpoint).managedPiAttempts![0]!.phase === "completed",
      ),
    ).toBe(true);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("an accepted completion cannot publish across a changed checkpoint", async () => {
  const saved = acceptedCheckpoint();
  const f = fixture(saved);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const complete = f.complete.getMockImplementation()!;
  f.complete.mockImplementationOnce(async (attempt) => {
    await gate;
    return complete(attempt);
  });
  const restoring = f.engine.restore({ factoryId, epoch: 2 }, f.context);
  await vi.waitFor(() => expect(f.complete).toHaveBeenCalledOnce());
  f.checkpoints.set(factoryId, { ...saved, revision: saved.revision + 1 });
  release();
  await expect(restoring).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
  expect(f.writes).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(0);
});

function runningFixture() {
  const saved = checkpoint(),
    attempt = saved.managedPiAttempts![0]!;
  const turn = {
    phase: "running" as const,
    dispatchId: "dispatch-1",
    turnId: "native-turn-1",
    promptDigest: "b".repeat(64),
  };
  attempt.turns = [turn];
  const normalized = { ...attempt, turns: [{ ...turn, phase: "settled" as const }] };
  return { ...fixture(saved), normalized };
}

test("saves the host-proven running result durably before dispatch on its original generation", async () => {
  const f = runningFixture();
  f.verify.mockResolvedValueOnce([f.normalized]);
  const run = vi.spyOn(f.context.executor, "run");
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.writes).toHaveBeenCalled();
    expect(f.writes.mock.calls[0]![0].managedPiAttempts![0].turns[0].phase).toBe("settled");
    expect(f.writes.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]!);
    expect(f.checkpoints.get(factoryId)!.managedPiAttempts![0]).toEqual(f.normalized);
    expect(f.requests[0]!.targetTaskGeneration).toBe(1);
    expect(f.saved.managedPiAttempts![0]!.turns[0]!.phase).toBe("running");
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
    await handle.dispose();
  }
});

test.each(["missing", "model", "turn", "prompt", "extra-history", "empty-list"] as const)(
  "rejects %s running-result reconciliation without dispatch",
  async (kind) => {
    const f = runningFixture(),
      normalized = structuredClone(f.normalized);
    if (kind === "model") normalized.provider = "pi/fixture/changed";
    if (kind === "turn") normalized.turns[0]!.turnId = "wrong-turn";
    if (kind === "prompt") normalized.turns[0]!.promptDigest = "c".repeat(64);
    if (kind === "extra-history")
      normalized.turns.push({ ...normalized.turns[0]!, dispatchId: "extra", turnId: "extra" });
    if (kind !== "missing")
      f.verify.mockResolvedValueOnce(kind === "empty-list" ? [] : [normalized]);
    await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
      code: "managed_pi_recovery_required",
    });
    expect(f.verify).toHaveBeenCalledOnce();
    expect(f.writes).not.toHaveBeenCalled();
    expect(f.requests).toHaveLength(0);
  },
);

test("a failed reconciliation write cannot dispatch work or replace the running checkpoint", async () => {
  const f = runningFixture();
  f.verify.mockResolvedValueOnce([f.normalized]);
  f.writes.mockImplementation(() => {
    throw Error("disk unavailable");
  });
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toThrow(
    "disk unavailable",
  );
  expect(f.requests).toHaveLength(0);
  expect(f.checkpoints.get(factoryId)).toBe(f.saved);
  expect(f.saved.managedPiAttempts![0]!.turns[0]!.phase).toBe("running");
});

function pendingFixture() {
  const f = runningFixture();
  const turn = f.saved.managedPiAttempts![0]!.turns[0]!;
  f.saved.managedPiAttempts![0]!.turns = [
    { phase: "pending", dispatchId: turn.dispatchId, promptDigest: turn.promptDigest },
  ];
  return f;
}

test("saves a host-proven pending acknowledgement before recovering the original station", async () => {
  const f = pendingFixture();
  f.verify.mockResolvedValueOnce([f.normalized]);
  const run = vi.spyOn(f.context.executor, "run");
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.checkpoints.get(factoryId)!.managedPiAttempts![0]).toEqual(f.normalized);
    expect(f.writes.mock.calls[0]![0].managedPiAttempts![0].turns[0]).toMatchObject({
      phase: "settled",
      turnId: "native-turn-1",
    });
    expect(f.writes.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]!);
    expect(f.requests[0]!.targetTaskGeneration).toBe(1);
    expect(f.saved.managedPiAttempts![0]!.turns[0]!.phase).toBe("pending");
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
    await handle.dispose();
  }
});

test.each(["missing", "prompt", "model", "extra-history", "empty-list", "incomplete"] as const)(
  "pending acknowledgement recovery rejects %s proof before writing or dispatching",
  async (kind) => {
    const f = pendingFixture(),
      normalized = structuredClone(f.normalized);
    if (kind === "prompt") normalized.turns[0]!.promptDigest = "c".repeat(64);
    if (kind === "model") normalized.provider = "pi/fixture/changed";
    if (kind === "extra-history")
      normalized.turns.push({ ...normalized.turns[0]!, dispatchId: "extra", turnId: "extra" });
    if (kind === "incomplete") f.verify.mockResolvedValueOnce([f.saved.managedPiAttempts![0]!]);
    else if (kind !== "missing")
      f.verify.mockResolvedValueOnce(kind === "empty-list" ? [] : [normalized]);
    await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
      code: "managed_pi_recovery_required",
    });
    expect(f.verify).toHaveBeenCalledOnce();
    expect(f.writes).not.toHaveBeenCalled();
    expect(f.requests).toHaveLength(0);
  },
);

function failedQuotaCheckpoint() {
  const saved = checkpoint();
  saved.managedPiAttempts![0]!.turns = [
    {
      phase: "settled",
      dispatchId: "source-dispatch",
      promptDigest: "b".repeat(64),
      turnId: "source-native-turn",
    },
  ];
  return saved;
}
const quotaHandoff = {
  failureId: "trusted-quota-failure",
  sourceRequestId: "source-message",
  targetBinding: "codex/gpt-6-luna",
  pauseCommandId: "native-quota-pause",
};
function quotaFailure(attempt: ManagedPiAttempt) {
  return {
    version: 1 as const,
    dispatchId: "source-dispatch",
    turnId: "source-native-turn",
    goalId: attempt.goalId,
    generation: attempt.providerGeneration,
    outcome: "failed" as const,
  };
}
function quotaPausedGoal(attempt: ManagedPiAttempt) {
  return {
    version: 1 as const,
    goalId: attempt.goalId,
    generation: attempt.providerGeneration,
    objectiveDigest: attempt.objectiveDigest,
    sessionId: attempt.sessionId!,
    status: "paused" as const,
    revision: 1,
    visibility: "branch-visible" as const,
  };
}
function quotaContinuation(attempt: ManagedPiAttempt) {
  return {
    sourceStopped: true as const,
    sourceSessionId: attempt.sessionId!,
    sourceGoalRevision: 1,
    agentId: attempt.agentId!,
    targetBinding: quotaHandoff.targetBinding,
    providerGeneration: attempt.providerGeneration + 1,
    requestId: "acknowledged-target-message",
  };
}

test.each(["prepared", "paused", "confirmed"])(
  "cold %s quota handoff never reopens its source or replays target startup",
  async (phase) => {
    const saved = failedQuotaCheckpoint();
    let attempt = prepareManagedPiHandoff(
      saved.managedPiAttempts![0]!,
      quotaHandoff,
      quotaFailure(saved.managedPiAttempts![0]!),
    );
    if (phase !== "prepared")
      attempt = acknowledgeManagedPiHandoffPause(attempt, quotaPausedGoal(attempt));
    if (phase === "confirmed")
      attempt = confirmManagedPiHandoff(attempt, quotaContinuation(attempt));
    saved.managedPiAttempts = [attempt];
    const root = await mkdtemp(path.join(tmpdir(), "factory-pi-quota-cold-"));
    let f: ReturnType<typeof fixture> | undefined;
    try {
      persistNativeCheckpointDurablySync(root, saved);
      const loaded = await loadNativeCheckpoint(root);
      expect(loaded?.managedPiAttempts).toEqual(saved.managedPiAttempts);
      if (!loaded) throw Error("Expected retained checkpoint");
      f = fixture(loaded);
      await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
        code: "managed_pi_recovery_required",
      });
      // An explicitly unlimited Factory may inspect an acknowledged handoff.
      // Unknown target state still cannot reopen the source or replay startup.
      if (phase === "confirmed") expect(f.verify).toHaveBeenCalledTimes(1);
      else expect(f.verify).not.toHaveBeenCalled();
      expect(f.requests).toHaveLength(0);
      expect(f.writes).not.toHaveBeenCalled();
    } finally {
      if (f) detachNativeEngineRun(f.engine, factoryId);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("serialized quota journal writes each boundary to disk without completing the product", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-pi-quota-journal-"));
  const saved = failedQuotaCheckpoint(),
    f = fixture(saved),
    source = saved.managedPiAttempts![0]!;
  f.writes.mockImplementation((next: NativeCheckpoint) =>
    persistNativeCheckpointDurablySync(root, next),
  );
  try {
    await f.engine.restore({ factoryId, epoch: 2 }, f.context);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    const journal = f.requests[0]!.managedPiJournal!;
    await journal.prepareHandoff(source.attemptId, quotaHandoff, quotaFailure(source));
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.handoff?.phase).toBe(
      "prepared",
    );
    await journal.pausedHandoff(source.attemptId, quotaPausedGoal(source));
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.handoff?.phase).toBe(
      "paused",
    );
    await journal.confirmedHandoff(source.attemptId, quotaContinuation(source));
    const loaded = await loadNativeCheckpoint(root);
    expect(loaded?.managedPiAttempts?.[0]).toMatchObject({
      phase: "handed_off",
      goalId: source.goalId,
      objectiveDigest: source.objectiveDigest,
      turns: source.turns,
      handoff: { phase: "confirmed" },
    });
    expect(loaded?.tasks[0]).toMatchObject({
      status: "started",
      generation: 1,
      attempts: 1,
      providerPin: "required",
    });
    expect(loaded?.goal).toBe(saved.goal);
    expect(f.requests).toHaveLength(1);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed quota intent write leaves the original source journal fenced", async () => {
  const f = fixture(failedQuotaCheckpoint()),
    source = f.saved.managedPiAttempts![0]!;
  try {
    await f.engine.restore({ factoryId, epoch: 2 }, f.context);
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    f.writes.mockImplementation(() => {
      throw Error("Controlled quota journal disk failure");
    });
    await expect(
      f.requests[0]!.managedPiJournal!.prepareHandoff(
        source.attemptId,
        quotaHandoff,
        quotaFailure(source),
      ),
    ).rejects.toThrow("Controlled quota journal disk failure");
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.handoff).toBeUndefined();
    expect(f.requests).toHaveLength(1);
    f.writes.mockReset();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test.each(["Stop", "detach"])(
  "%s prevents a later quota-journal acknowledgement",
  async (action) => {
    const f = fixture(failedQuotaCheckpoint()),
      source = f.saved.managedPiAttempts![0]!;
    try {
      const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
      await vi.waitFor(() => expect(f.requests).toHaveLength(1));
      const journal = f.requests[0]!.managedPiJournal!;
      await journal.prepareHandoff(source.attemptId, quotaHandoff, quotaFailure(source));
      if (action === "Stop")
        await handle.command({
          kind: "abort",
          id: "user-stop",
          expectedRevision: handle.snapshot().revision,
        });
      else detachNativeEngineRun(f.engine, factoryId);
      const writes = f.writes.mock.calls.length;
      await expect(
        journal.pausedHandoff(source.attemptId, quotaPausedGoal(source)),
      ).rejects.toMatchObject({ code: "managed_pi_unavailable" });
      expect(f.writes.mock.calls).toHaveLength(writes);
      expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.handoff?.phase).toBe("prepared");
      expect(f.requests).toHaveLength(1);
    } finally {
      detachNativeEngineRun(f.engine, factoryId);
    }
  },
);

function completedHandoffCheckpoint() {
  const saved = failedQuotaCheckpoint();
  let attempt = prepareManagedPiHandoff(
    saved.managedPiAttempts![0]!,
    quotaHandoff,
    quotaFailure(saved.managedPiAttempts![0]!),
  );
  attempt = acknowledgeManagedPiHandoffPause(attempt, quotaPausedGoal(attempt));
  attempt = confirmManagedPiHandoff(attempt, quotaContinuation(attempt));
  saved.managedPiAttempts = [attempt];
  const binding = {
    provider: quotaHandoff.targetBinding,
    independenceClass: "openai-codex",
    agentId: attempt.agentId!,
    generation: attempt.providerGeneration + 1,
  };
  Object.assign(saved.tasks[0]!, {
    status: "completed",
    lastOutcome: "completed",
    lastResultGeneration: attempt.engineGeneration,
    lastRawText: '{"ok":true}',
    resolvedBinding: binding,
  });
  return { saved, attempt, binding };
}

test("a completed station with confirmed handoff restores only after explicit host verification and never dispatches its retired source", async () => {
  const { saved, attempt, binding } = completedHandoffCheckpoint();
  const f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    expect(f.verify).toHaveBeenCalledWith([{ attempt, status: "handoff_completed", binding }]);
    expect(handle.snapshot().tasks[0]?.status).toBe("completed");
    expect(f.requests).toEqual([]);
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]).toEqual(attempt);
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]?.receiptDigest).toBeUndefined();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("a completed handoff keeps a required successor pin on another cold restore", async () => {
  const { saved, attempt } = completedHandoffCheckpoint();
  saved.tasks[0]!.provider = quotaHandoff.targetBinding;
  saved.tasks[0]!.providerPin = "required";
  const f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    expect(handle.snapshot().tasks[0]?.status).toBe("completed");
    expect(f.checkpoints.get(factoryId)?.tasks[0]?.provider).toBe(quotaHandoff.targetBinding);
    expect(f.requests).toEqual([]);
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]).toEqual(attempt);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("completed handoff recovery requires a positive verifier result and never treats a void legacy adapter as proof", async () => {
  const { saved } = completedHandoffCheckpoint();
  const f = fixture(saved);
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(f.requests).toEqual([]);
  expect(f.resume).not.toHaveBeenCalled();
  expect(f.complete).not.toHaveBeenCalled();
});

test.each([
  "generation",
  "authority",
  "provider",
  "outcome",
  "result generation",
  "missing result",
  "binding agent",
  "binding generation",
  "paused",
  "later attempt",
])("completed handoff refuses mismatched %s before host verification", async (kind) => {
  const { saved } = completedHandoffCheckpoint();
  const task = saved.tasks[0]!;
  if (kind === "generation") task.generation++;
  if (kind === "authority") task.authority = "write";
  if (kind === "provider") task.provider = "claude/haiku";
  if (kind === "outcome") task.lastOutcome = "failed";
  if (kind === "result generation") task.lastResultGeneration = 0;
  if (kind === "missing result") delete task.lastRawText;
  if (kind === "binding agent") task.resolvedBinding!.agentId = "another-agent";
  if (kind === "binding generation") task.resolvedBinding!.generation = 1;
  if (kind === "paused") task.controlState = "paused";
  if (kind === "later attempt") {
    const later = structuredClone(saved.managedPiAttempts![0]!);
    later.attemptId = "later-attempt";
    saved.managedPiAttempts!.push(later);
  }
  const f = fixture(saved);
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.requests).toEqual([]);
  expect(f.writes).not.toHaveBeenCalled();
});

function unfinishedHandoffCheckpoint() {
  const { saved, attempt } = completedHandoffCheckpoint();
  const task = saved.tasks[0]!;
  task.status = "started";
  task.providerPin = "preferred";
  saved.plan.stations[0]!.providerPin = "preferred";
  delete task.lastOutcome;
  delete task.lastResultGeneration;
  delete task.lastRawText;
  delete task.resolvedBinding;
  // This branch specifically verifies an explicit finite handoff allowance.
  Object.assign(saved.assembly.limits, {
    stationTimeoutMinutes: 1,
    maxWallTimeMinutes: 1,
    maxGenerationsPerRole: 5,
  });
  saved.recoveryDeadline = { kind: "recorded", at: Date.now() + 60000 };
  task.recoveryDeadline = saved.recoveryDeadline;
  return { saved, attempt };
}

test("an unfinished handed-off station reattaches its verified successor in the same engine generation without another attempt", async () => {
  const { saved, attempt } = unfinishedHandoffCheckpoint();
  const f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.verify).toHaveBeenCalledWith([{ attempt, status: "handoff_pending" }]);
    expect(f.requests[0]).toMatchObject({
      managedPiRecoveryAttemptId: attempt.attemptId,
      targetTaskGeneration: 1,
      recoveryParentAttempts: { used: 1 },
      recoveryDeadline: saved.tasks[0]!.recoveryDeadline,
    });
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]).toEqual(attempt);
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("a paused handed-off station waits for explicit Resume without activating the retired Pi goal", async () => {
  const { saved, attempt } = unfinishedHandoffCheckpoint();
  Object.assign(saved.tasks[0]!, { status: "waiting", controlState: "paused", pausedBy: "you" });
  const f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    expect(f.requests).toEqual([]);
    await handle.command({
      kind: "resume_station",
      id: "resume-held-result",
      stationId: attempt.stationId,
      expectedGeneration: 1,
      expectedRevision: handle.snapshot().revision,
    });
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]).toMatchObject({
      targetTaskGeneration: 1,
      managedPiRecoveryAttemptId: attempt.attemptId,
    });
    expect(f.resume).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});
test.each([
  "missing station budget",
  "missing run budget",
  "authority",
  "generation",
  "unconfirmed pause",
  "new session",
])("unfinished handoff with %s stays fenced before contacting its owner", async (kind) => {
  const { saved } = unfinishedHandoffCheckpoint(),
    task = saved.tasks[0]!;
  if (kind === "required pin") task.providerPin = "required";
  if (kind === "missing station budget") delete task.recoveryDeadline;
  if (kind === "missing run budget") delete saved.recoveryDeadline;
  if (kind === "authority") task.authority = "write";
  if (kind === "generation") task.generation++;
  if (kind === "unconfirmed pause") task.controlState = "pausing";
  if (kind === "new session") task.freshSession = true;
  const f = fixture(saved);
  await expect(f.engine.restore({ factoryId, epoch: 2 }, f.context)).rejects.toMatchObject({
    code: "managed_pi_recovery_required",
  });
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.requests).toEqual([]);
});

test("an unfinished handoff keeps its actual budget refusal instead of replacing it with a generic Pi mismatch", async () => {
  const { saved, attempt } = unfinishedHandoffCheckpoint(),
    f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  vi.spyOn(f.context.executor, "run").mockRejectedValue(
    new Error("The original station budget was reached; saved output was retained."),
  );
  const handle = await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    expect((await handle.done).managedPiFailure).toContain("original station budget");
    expect(f.checkpoints.get(factoryId)?.managedPiAttempts?.[0]).toEqual(attempt);
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});

test("requiring the verified successor keeps that current selection instead of restoring the retired source model", async () => {
  const { saved, attempt } = unfinishedHandoffCheckpoint();
  saved.tasks[0]!.provider = quotaHandoff.targetBinding;
  saved.tasks[0]!.providerPin = "required";
  const f = fixture(saved);
  f.verify.mockResolvedValue([attempt]);
  await f.engine.restore({ factoryId, epoch: 2 }, f.context);
  try {
    await vi.waitFor(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]).toMatchObject({
      provider: quotaHandoff.targetBinding,
      providerPin: "required",
      managedPiRecoveryAttemptId: attempt.attemptId,
      targetTaskGeneration: 1,
    });
    expect(f.resume).not.toHaveBeenCalled();
  } finally {
    detachNativeEngineRun(f.engine, factoryId);
  }
});
