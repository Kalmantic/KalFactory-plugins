import { expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  prepareManagedPiHandoff,
  acknowledgeManagedPiHandoffPause,
  confirmManagedPiHandoff,
  prepareManagedPiResume,
} from "../engine/managed-pi-attempt.shared";
import { managedPiAttemptId, managedPiCompletionId } from "../engine/managed-pi-attempt.server";
import type { ManagedPiAttempt, ManagedPiGoalState } from "../engine/managed-pi-attempt.shared";
import { piStationSessionGoal } from "../harness/pi-factory-session-goal.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import type { ManagedPiJournal, StationRunRequest } from "../ports.shared";
import type { AgentHost, HostedAgentSnapshot, HostedAgent } from "./agent-host.shared";
import { createManagedPiAgent } from "./managed-pi-agent.server";
import { createOpenKalsStationExecutor } from "./openkals-station.server";

function fixture() {
  const goal = piStationSessionGoal({
    factoryId: "factory_pirecovery",
    stationId: "station_discovery",
    generation: 1,
    goal: "Inspect the controlled fixture",
  });
  if (goal.scope !== "station") throw Error("Expected station goal");
  const identity = {
    factoryId: goal.factoryId,
    stationId: goal.stationId,
    engineGeneration: 1,
    providerGeneration: goal.generation,
    goalId: goal.goalId,
  };
  const attempt: ManagedPiAttempt = {
    version: 1,
    ...identity,
    attemptId: managedPiAttemptId(identity),
    provider: "pi/fixture/cheap",
    authority: "read",
    objectiveDigest: goal.objectiveDigest,
    phase: "active",
    agentId: "agent-1",
    sessionId: "session-1",
    goalRevision: 0,
    turns: [],
  };
  const state: ManagedPiGoalState = {
    version: 1,
    goalId: goal.goalId,
    generation: 1,
    objectiveDigest: goal.objectiveDigest,
    sessionId: "session-1",
    status: "active",
    revision: 0,
    visibility: "branch-visible",
  };
  const snapshot: HostedAgentSnapshot = {
    id: "agent-1",
    workspaceId: "workspace-1",
    cwd: "/tmp/private-pi-recovery",
    status: "idle",
    provider: attempt.provider,
    attentionReason: null,
    labels: {
      "openkals.factory.id": goal.factoryId,
      "openkals.factory.station": goal.stationId,
      "openkals.factory.generation": "1",
    },
  };
  const native = {
    getGoal: vi.fn(async () => state),
    transitionGoal: vi.fn(
      async (_input: Parameters<NonNullable<HostedAgent["managedPi"]>["transitionGoal"]>[0]) =>
        state,
    ),
    startTurn: vi.fn(async (_input: unknown) => ({ turnId: "turn-1" })),
    stopTurn: vi.fn(async () => ({ status: "refused" as const })),
    waitTurn: vi.fn<NonNullable<HostedAgent["managedPi"]>["waitTurn"]>(async (input) => ({
      status: "settled" as const,
      receipt: {
        version: 1 as const,
        dispatchId: input.dispatchId,
        goalId: input.goalId,
        generation: input.generation,
        turnId: input.expectedTurnId ?? "host-observed-turn",
        outcome: "completed" as const,
        resultText: '{"ok":true}',
        error: null,
      },
    })),
  };
  const agent = {
    id: "agent-1",
    managedPi: native,
    refresh: vi.fn(async () => snapshot),
    current: () => snapshot,
    send: vi.fn(),
    waitForFinish: vi.fn(),
    cancel: vi.fn(),
    archive: vi.fn(),
  };
  const host: AgentHost = {
    create: vi.fn(async () => {
      throw Error("Recovery must not create another agent");
    }),
    list: vi.fn(async () => [snapshot]),
    ref: vi.fn(() => agent),
  };
  const executor = createOpenKalsStationExecutor({
    host,
    factoryId: goal.factoryId,
    workspaceId: snapshot.workspaceId!,
    cwd: "/tmp/private-pi-recovery",
    capabilities: [],
    pool: [attempt.provider],
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    maxProviderAttempts: 1,
  });
  const journal = {
    prepareHandoff: vi.fn(),
    pausedHandoff: vi.fn(),
    confirmedHandoff: vi.fn(),
    reserve: vi.fn(),
    created: vi.fn(),
    prepareTurn: vi.fn(),
    admitted: vi.fn(),
    settled: vi.fn(),
    acceptPhase: vi.fn(),
    completedPhase: vi.fn(),
  } satisfies ManagedPiJournal;
  const request: StationRunRequest = {
    stationId: goal.stationId,
    factoryId: goal.factoryId,
    targetTaskGeneration: 1,
    authority: "read",
    skillId: "discovery",
    provider: attempt.provider,
    prompt: "Inspect",
    outputSchema: {},
  };
  return { goal, attempt, state, snapshot, native, host, executor, journal, request, agent };
}

test("reattaches the host-owned goal and admits its first distinct turn without reserving or creating again", async () => {
  const f = fixture();
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  const recovered = await createManagedPiAgent({
    host: f.host,
    goal: f.goal,
    journal: f.journal,
    request: f.request,
    signal: new AbortController().signal,
    recovery: f.attempt,
    create: {
      provider: f.attempt.provider,
      cwd: "/tmp/private-pi-recovery",
      labels: f.snapshot.labels,
      openkalsTools: "none",
      autoArchive: false,
    },
  });
  await recovered.agent.send("Inspect the controlled fixture", { messageId: "first-turn" });
  expect(await recovered.agent.waitForFinish()).toMatchObject({
    status: "idle",
    lastMessage: '{"ok":true}',
  });
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.journal.reserve).not.toHaveBeenCalled();
  expect(f.journal.created).not.toHaveBeenCalled();
  expect(f.journal.prepareTurn).toHaveBeenCalledOnce();
  expect(f.journal.admitted).toHaveBeenCalledOnce();
  expect(f.journal.settled).toHaveBeenCalledOnce();
  expect(f.native.startTurn).toHaveBeenCalledOnce();
  expect(f.native.startTurn.mock.calls[0]![0]).toMatchObject({
    goalId: f.goal.goalId,
    generation: 1,
    expectedRevision: 0,
  });
});

test.each([
  "revision",
  "session",
  "goal",
  "status",
  "model",
  "workspace",
  "labels",
  "running",
  "uncertain",
])("denies mismatched %s evidence without a turn or replacement", async (kind) => {
  const f = fixture();
  if (kind === "revision") f.state.revision++;
  if (kind === "session") f.state.sessionId = "wrong-session";
  if (kind === "goal") f.state.goalId = "wrong-goal";
  if (kind === "status") f.state.status = "paused";
  if (kind === "model") f.snapshot.provider = "pi/fixture/different";
  if (kind === "workspace") f.snapshot.workspaceId = "wrong-workspace";
  if (kind === "labels") f.snapshot.labels["openkals.factory.id"] = "factory_other";
  if (kind === "running") f.snapshot.status = "running";
  if (kind === "uncertain") f.snapshot.workerCleanupUnconfirmed = true;
  await expect(
    f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]),
  ).rejects.toThrow();
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
});

test("checks the original objective again before a recovered attempt can dispatch", async () => {
  const f = fixture();
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  await expect(
    createManagedPiAgent({
      host: f.host,
      goal: { ...f.goal, objectiveDigest: "b".repeat(64) },
      journal: f.journal,
      request: f.request,
      signal: new AbortController().signal,
      recovery: f.attempt,
      create: {
        provider: f.attempt.provider,
        cwd: "/tmp/private-pi-recovery",
        labels: f.snapshot.labels,
        openkalsTools: "none",
        autoArchive: false,
      },
    }),
  ).rejects.toThrow();
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.journal.prepareTurn).not.toHaveBeenCalled();
});

test("a lost activation acknowledgement retries the same native command without a turn", async () => {
  const f = fixture();
  f.state.status = "paused";
  f.state.revision = 1;
  f.attempt.goalRevision = 1;
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "paused" }]);
  const pending = prepareManagedPiResume(f.attempt, "saved-resume");
  f.native.transitionGoal.mockImplementationOnce(async () => {
    f.state.status = "active";
    f.state.revision = 2;
    throw Error("Controlled lost acknowledgement");
  });
  await expect(f.executor.resumeManagedPiAttempt!(pending)).rejects.toThrow(
    "Controlled lost acknowledgement",
  );
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(await f.executor.resumeManagedPiAttempt!(pending)).toMatchObject({
    status: "active",
    revision: 2,
  });
  expect(f.native.transitionGoal).toHaveBeenCalledTimes(2);
  expect(f.native.transitionGoal.mock.calls.map((call) => call[0])).toEqual([
    {
      goalId: f.goal.goalId,
      generation: 1,
      expectedRevision: 1,
      commandId: "saved-resume",
      status: "active",
    },
    {
      goalId: f.goal.goalId,
      generation: 1,
      expectedRevision: 1,
      commandId: "saved-resume",
      status: "active",
    },
  ]);
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test("a later native pause cannot be overwritten by an old Resume intent", async () => {
  const f = fixture();
  f.state.status = "paused";
  f.state.revision = 1;
  f.attempt.goalRevision = 1;
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "paused" }]);
  const pending = prepareManagedPiResume(f.attempt, "saved-resume");
  f.state.revision = 3;
  await expect(f.executor.resumeManagedPiAttempt!(pending)).rejects.toThrow();
  expect(f.native.transitionGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
});

function acceptedFixture() {
  const f = fixture();
  f.attempt.phase = "receipt_accepted";
  f.attempt.turns = [
    {
      phase: "settled",
      dispatchId: "saved-dispatch",
      promptDigest: "b".repeat(64),
      turnId: "saved-turn",
    },
  ];
  f.attempt.receiptDigest = "c".repeat(64);
  f.attempt.completionCommandId = managedPiCompletionId(f.attempt, f.attempt.receiptDigest);
  return f;
}

test.each([false, true])(
  "replays the exact accepted completion command without a prompt (already applied=%s)",
  async (alreadyApplied) => {
    const f = acceptedFixture();
    if (alreadyApplied) {
      f.state.status = "completed";
      f.state.revision = 1;
    }
    await f.executor.recoverManagedPiAttempts!([
      { attempt: f.attempt, status: "completion_pending" },
    ]);
    f.native.transitionGoal.mockImplementationOnce(async () => ({
      ...f.state,
      status: "completed",
      revision: 1,
    }));
    expect(await f.executor.completeManagedPiAttempt!(f.attempt)).toMatchObject({
      status: "completed",
      revision: 1,
    });
    expect(f.native.transitionGoal).toHaveBeenCalledExactlyOnceWith({
      goalId: f.attempt.goalId,
      generation: 1,
      expectedRevision: 0,
      commandId: f.attempt.completionCommandId,
      status: "completed",
    });
    expect(f.native.startTurn).not.toHaveBeenCalled();
    expect(f.host.create).not.toHaveBeenCalled();
  },
);

test.each([
  "paused",
  "blocked",
  "active-later",
  "completed-old",
  "completed-later",
  "foreign-goal",
  "foreign-session",
  "worker-fence",
  "permission",
  "running",
  "model",
])("completion preflight refuses %s before sending the native command", async (kind) => {
  const f = acceptedFixture();
  if (kind === "paused") f.state.status = "paused";
  if (kind === "blocked") f.state.status = "blocked";
  if (kind === "active-later") f.state.revision = 1;
  if (kind === "completed-old") f.state.status = "completed";
  if (kind === "completed-later") {
    f.state.status = "completed";
    f.state.revision = 2;
  }
  if (kind === "foreign-goal") f.state.goalId = "foreign-goal";
  if (kind === "foreign-session") f.state.sessionId = "foreign-session";
  if (kind === "worker-fence") f.snapshot.workerCleanupUnconfirmed = true;
  if (kind === "permission") f.snapshot.attentionReason = "permission";
  if (kind === "running") f.snapshot.status = "running";
  if (kind === "model") f.snapshot.provider = "pi/fixture/other";
  await expect(
    f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "completion_pending" }]),
  ).rejects.toThrow();
  expect(f.native.transitionGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test("a lost completion acknowledgement retries its saved command against the same completed goal", async () => {
  const f = acceptedFixture();
  await f.executor.recoverManagedPiAttempts!([
    { attempt: f.attempt, status: "completion_pending" },
  ]);
  f.native.transitionGoal.mockImplementationOnce(async () => {
    f.state.status = "completed";
    f.state.revision = 1;
    throw Error("Controlled lost completion acknowledgement");
  });
  await expect(f.executor.completeManagedPiAttempt!(f.attempt)).rejects.toThrow(
    "Controlled lost completion acknowledgement",
  );
  expect(await f.executor.completeManagedPiAttempt!(f.attempt)).toMatchObject({
    status: "completed",
    revision: 1,
  });
  expect(f.native.transitionGoal.mock.calls.map(([input]) => input.commandId)).toEqual([
    f.attempt.completionCommandId,
    f.attempt.completionCommandId,
  ]);
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test("a changed owner snapshot after completion preflight cannot finalize the old goal", async () => {
  const f = acceptedFixture();
  await f.executor.recoverManagedPiAttempts!([
    { attempt: f.attempt, status: "completion_pending" },
  ]);
  f.snapshot.workspaceId = "another-workspace";
  await expect(f.executor.completeManagedPiAttempt!(f.attempt)).rejects.toThrow();
  expect(f.native.transitionGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
});

test("reattaches an unaccepted settled result without sending another native prompt", async () => {
  const f = fixture();
  const text = "Inspect the controlled fixture",
    messageId = "first-turn";
  const dispatchId = `factory-turn-${createHash("sha256")
    .update(JSON.stringify([f.attempt.attemptId, messageId]))
    .digest("hex")}`;
  f.attempt.turns = [
    {
      phase: "settled",
      dispatchId,
      turnId: "turn-1",
      promptDigest: createHash("sha256").update(text).digest("hex"),
    },
  ];
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  const recovered = await createManagedPiAgent({
    host: f.host,
    goal: f.goal,
    journal: f.journal,
    request: f.request,
    signal: new AbortController().signal,
    recovery: f.attempt,
    create: {
      provider: f.attempt.provider,
      cwd: "/tmp/private-pi-recovery",
      labels: f.snapshot.labels,
      openkalsTools: "none",
      autoArchive: false,
    },
  });
  await recovered.agent.send(text, { messageId });
  expect(await recovered.agent.waitForFinish()).toMatchObject({
    status: "idle",
    lastMessage: '{"ok":true}',
  });
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.journal.prepareTurn).not.toHaveBeenCalled();
  expect(f.journal.admitted).not.toHaveBeenCalled();
  expect(f.journal.settled).not.toHaveBeenCalled();
  expect(f.native.waitTurn).toHaveBeenCalledWith(
    expect.objectContaining({ dispatchId, expectedTurnId: "turn-1" }),
  );
});

test("recovers a pending dispatch from exact terminal evidence without starting a turn", async () => {
  const f = fixture();
  f.attempt.turns = [{ phase: "pending", dispatchId: "lost-ack", promptDigest: "a".repeat(64) }];
  f.native.waitTurn.mockResolvedValueOnce({
    status: "settled",
    receipt: {
      version: 1,
      dispatchId: "lost-ack",
      goalId: f.goal.goalId,
      generation: 1,
      turnId: "host-observed-turn",
      outcome: "completed",
      resultText: '{"ok":true}',
      error: null,
    },
  });
  const verified = await f.executor.recoverManagedPiAttempts!([
    { attempt: f.attempt, status: "active" },
  ]);
  expect(verified).toEqual([
    {
      ...f.attempt,
      turns: [{ ...f.attempt.turns[0], phase: "settled", turnId: "host-observed-turn" }],
    },
  ]);
  expect(f.attempt.turns[0]!.phase).toBe("pending");
  expect(f.native.waitTurn).toHaveBeenCalledWith({
    version: 1,
    dispatchId: "lost-ack",
    goalId: f.goal.goalId,
    generation: 1,
    expectedPromptDigest: "a".repeat(64),
    timeoutMs: 1000,
  });
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test.each(["pending", "missing", "foreign-dispatch", "empty-turn"])(
  "pending dispatch recovery withholds %s evidence",
  async (kind) => {
    const f = fixture();
    f.attempt.turns = [{ phase: "pending", dispatchId: "lost-ack", promptDigest: "a".repeat(64) }];
    if (kind === "pending") f.native.waitTurn.mockResolvedValueOnce({ status: "pending" });
    else if (kind === "missing")
      f.native.waitTurn.mockRejectedValueOnce(new Error("Prompt evidence is unavailable"));
    else
      f.native.waitTurn.mockResolvedValueOnce({
        status: "settled",
        receipt: {
          version: 1,
          dispatchId: kind === "foreign-dispatch" ? "foreign" : "lost-ack",
          goalId: f.goal.goalId,
          generation: 1,
          turnId: kind === "empty-turn" ? "" : "host-observed-turn",
          outcome: "completed",
          resultText: '{"ok":true}',
          error: null,
        },
      });
    await expect(
      f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]),
    ).rejects.toThrow();
    expect(f.native.startTurn).not.toHaveBeenCalled();
    expect(f.host.create).not.toHaveBeenCalled();
    expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBeNull();
  },
);

function recordedFixture() {
  const f = fixture();
  const messages = [
    { messageId: "first-turn", text: "Initial inspection" },
    { messageId: "correction-turn", text: "Correct the receipt" },
  ];
  f.attempt.turns = messages.map((message, index) => ({
    phase: "settled" as const,
    dispatchId: `factory-turn-${createHash("sha256")
      .update(JSON.stringify([f.attempt.attemptId, message.messageId]))
      .digest("hex")}`,
    turnId: `recorded-${index}`,
    promptDigest: createHash("sha256").update(message.text).digest("hex"),
  }));
  const restore = (signal = new AbortController().signal) =>
    createManagedPiAgent({
      host: f.host,
      goal: f.goal,
      journal: f.journal,
      request: f.request,
      signal,
      recovery: f.attempt,
      create: {
        provider: f.attempt.provider,
        cwd: "/tmp/private-pi-recovery",
        labels: f.snapshot.labels,
        openkalsTools: "none",
        autoArchive: false,
      },
    });
  return { ...f, messages, restore };
}

test("consumes the complete recorded correction history before accepting a result", async () => {
  const f = recordedFixture();
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  const recovered = await f.restore();
  await recovered.agent.send(f.messages[0]!.text, { messageId: f.messages[0]!.messageId });
  await recovered.agent.waitForFinish();
  expect(() => recovered.completion.assertResultReady!()).toThrow(/could not be confirmed/);
  await recovered.agent.send(f.messages[1]!.text, { messageId: f.messages[1]!.messageId });
  await recovered.agent.waitForFinish();
  expect(() => recovered.completion.assertResultReady!()).not.toThrow();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.journal.settled).not.toHaveBeenCalled();
  expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBe(
    "/tmp/private-pi-recovery",
  );
});

test("changed prompt bytes cannot stand in for a saved result", async () => {
  const f = recordedFixture();
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  const recovered = await f.restore();
  await expect(
    recovered.agent.send("Different instructions", { messageId: f.messages[0]!.messageId }),
  ).rejects.toThrow(/could not be confirmed/);
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.journal.prepareTurn).not.toHaveBeenCalled();
});

test.each(["pending", "missing", "wrong-turn"] as const)(
  "%s host evidence withholds the saved-result path",
  async (kind) => {
    const f = recordedFixture();
    // Exercise the host proof gate for an admitted turn whose settled write was lost.
    f.attempt.turns[f.attempt.turns.length - 1]!.phase = "running";
    if (kind === "pending") f.native.waitTurn.mockResolvedValueOnce({ status: "pending" });
    if (kind === "missing") f.native.waitTurn.mockRejectedValueOnce(Error("Result not recorded"));
    if (kind === "wrong-turn")
      f.native.waitTurn.mockImplementationOnce(async (input) => ({
        status: "settled",
        receipt: {
          version: 1,
          dispatchId: input.dispatchId,
          goalId: input.goalId,
          generation: input.generation,
          turnId: "different-turn",
          outcome: "completed",
          resultText: '{"ok":true}',
          error: null,
        },
      }));
    await expect(
      f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]),
    ).rejects.toThrow();
    expect(f.native.startTurn).not.toHaveBeenCalled();
    expect(f.host.create).not.toHaveBeenCalled();
    expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBeNull();
  },
);

test("a canceled result read cannot authorize later acceptance", async () => {
  const f = recordedFixture(),
    controller = new AbortController();
  await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "active" }]);
  const recovered = await f.restore(controller.signal);
  const wait = f.native.waitTurn.getMockImplementation()!;
  f.native.waitTurn.mockImplementationOnce(async (...args) => {
    const result = await wait(...args);
    controller.abort();
    return result;
  });
  await recovered.agent.send(f.messages[0]!.text, { messageId: f.messages[0]!.messageId });
  await expect(recovered.agent.waitForFinish()).rejects.toThrow(/could not be confirmed/);
  expect(() => recovered.completion.assertResultReady!()).toThrow(/could not be confirmed/);
  expect(f.native.startTurn).not.toHaveBeenCalled();
});

test("reconciles a finished host turn when the Factory journal still says running", async () => {
  const f = fixture();
  f.attempt.turns = [
    {
      phase: "running",
      dispatchId: "saved-dispatch",
      turnId: "native-turn",
      promptDigest: "a".repeat(64),
    },
  ];
  const reconciled = await f.executor.recoverManagedPiAttempts!([
    { attempt: f.attempt, status: "active" },
  ]);
  expect(reconciled).toEqual([
    { ...f.attempt, turns: [{ ...f.attempt.turns[0]!, phase: "settled" }] },
  ]);
  expect(f.attempt.turns[0]!.phase).toBe("running");
  expect(f.native.waitTurn).toHaveBeenCalledOnce();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

function handoffFixture() {
  const f = fixture();
  f.attempt.turns = [
    {
      phase: "settled",
      dispatchId: "source-dispatch",
      promptDigest: "b".repeat(64),
      turnId: "failed-turn",
    },
  ];
  let attempt = prepareManagedPiHandoff(
    f.attempt,
    {
      failureId: "quota-failure",
      sourceRequestId: "source-message",
      targetBinding: "codex/gpt-6-luna",
      pauseCommandId: "source-pause",
    },
    {
      version: 1,
      dispatchId: "source-dispatch",
      goalId: f.attempt.goalId,
      generation: 1,
      turnId: "failed-turn",
      outcome: "failed",
    },
  );
  attempt = acknowledgeManagedPiHandoffPause(attempt, {
    ...f.state,
    status: "paused",
    revision: 1,
  });
  attempt = confirmManagedPiHandoff(attempt, {
    sourceStopped: true,
    sourceSessionId: attempt.sessionId!,
    sourceGoalRevision: 1,
    agentId: attempt.agentId!,
    targetBinding: "codex/gpt-6-luna",
    providerGeneration: 2,
    requestId: "target-message",
  });
  const binding = {
    provider: "codex/gpt-6-luna",
    independenceClass: "openai-codex",
    agentId: attempt.agentId!,
    generation: 2,
  };
  type Evidence = Awaited<ReturnType<NonNullable<HostedAgent["inspectRecoveryHandoff"]>>>;
  const receipt: Extract<Evidence, { kind: "recorded" }>["receipts"][number] = {
    version: 1,
    agentId: attempt.agentId!,
    requestId: "target-message",
    scopeKey: `factory:${attempt.factoryId}:${attempt.stationId}`,
    taskId: "captured-task",
    failureId: "quota-failure",
    cwd: "/tmp/sealed-original-directory",
    workspaceId: "workspace-1",
    owner: {
      kind: "factory",
      pluginId: "software-factory",
      ownerId: createHash("sha256")
        .update(JSON.stringify([attempt.factoryId, attempt.stationId]))
        .digest("hex"),
      factoryId: attempt.factoryId,
      stationId: attempt.stationId,
    },
    source: {
      binding: attempt.provider,
      nativeProvider: "pi",
      nativeSessionId: attempt.sessionId!,
      requestId: "source-message",
      turnId: "failed-turn",
      generation: 1,
      stopped: true,
      nativeIntegrationPolicy: "explicit-only",
      factoryGoal: {
        goalId: attempt.goalId,
        generation: 1,
        pausedRevision: 1,
        pauseCommandId: "source-pause",
      },
    },
    target: {
      binding: binding.provider,
      nativeProvider: "codex",
      nativeSessionId: "target-session",
      turnId: "target-turn",
      generation: 2,
      independenceClass: binding.independenceClass,
      acknowledged: true,
      nativeIntegrationPolicy: "explicit-only",
    },
    goal: {
      id: "canonical-goal",
      revision: "original-revision",
      objectiveDigest: attempt.objectiveDigest,
      tokenBudget: 1000,
      tokensUsed: 123,
      timeUsedSeconds: 1,
      nativeTokenBudget: 877,
    },
  };
  const evidence: Evidence = { kind: "recorded", receipts: [receipt] };
  const inspect = vi.fn<NonNullable<HostedAgent["inspectRecoveryHandoff"]>>(async () => evidence);
  const retained = {
    kind: "retained" as const,
    observedAt: 1000,
    receipt: {
      version: 1 as const,
      agentId: attempt.agentId!,
      requestId: "target-message",
      nativeProvider: "codex",
      nativeSessionId: "target-session",
      turnId: "target-turn",
      outcome: "completed" as const,
      resultText: '{"ok":true}',
      error: null,
    },
    binding: binding.provider,
    generation: 2,
    independenceClass: binding.independenceClass,
    cwd: receipt.cwd,
    workspaceId: "workspace-1",
    goal: {
      kind: "completed" as const,
      id: receipt.goal!.id,
      revision: receipt.goal!.revision,
      objectiveDigest: attempt.objectiveDigest,
      tokenBudget: 1000,
      tokensUsed: 123,
      timeUsedSeconds: 1,
    },
  };
  const inspectRetained = vi.fn<NonNullable<HostedAgent["inspectRetainedRecoveryTurn"]>>(
    async () => retained,
  );
  Object.assign(f.agent, {
    inspectRecoveryHandoff: inspect,
    inspectRetainedRecoveryTurn: inspectRetained,
  });
  return { ...f, attempt, binding, receipt, evidence, inspect, retained, inspectRetained };
}
test("completed handoff recovery reads sealed host proof without native goal inspection or snapshot refresh", async () => {
  const f = handoffFixture();
  expect(
    await f.executor.recoverManagedPiAttempts!([
      { attempt: f.attempt, status: "handoff_completed", binding: f.binding },
    ]),
  ).toEqual([f.attempt]);
  expect(f.inspect).toHaveBeenCalledExactlyOnceWith({ requestId: "target-message" });
  expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBe(f.receipt.cwd);
  expect(f.native.getGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.native.transitionGoal).not.toHaveBeenCalled();
  expect(f.agent.refresh).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.agent.send).not.toHaveBeenCalled();
});
test.each([
  "missing",
  "owner",
  "workspace",
  "factory",
  "scope",
  "failure",
  "source provider",
  "source session",
  "source request",
  "source turn",
  "source generation",
  "pause",
  "goal",
  "request",
  "target binding",
  "target generation",
  "target class",
  "integration policy",
])("completed handoff refuses mismatched %s evidence without native effects", async (kind) => {
  const f = handoffFixture();
  const row = f.receipt;
  if (kind === "missing")
    f.inspect.mockResolvedValue({ kind: "not_recorded", reason: "missing_receipt" });
  if (kind === "owner") row.owner!.ownerId = "another-owner";
  if (kind === "workspace") row.workspaceId = "another-workspace";
  if (kind === "factory" && row.owner?.kind === "factory") row.owner.factoryId = "another-factory";
  if (kind === "scope") row.scopeKey = "another-scope";
  if (kind === "failure") row.failureId = "another-failure";
  if (kind === "source provider") row.source.nativeProvider = "claude";
  if (kind === "source session") row.source.nativeSessionId = "another-session";
  if (kind === "source request") row.source.requestId = "another-request";
  if (kind === "source turn") row.source.turnId = "another-turn";
  if (kind === "source generation") row.source.generation = 10;
  if (kind === "pause") row.source.factoryGoal!.pauseCommandId = "another-pause";
  if (kind === "goal") row.goal!.objectiveDigest = "f".repeat(64);
  if (kind === "request") row.requestId = "another-message";
  if (kind === "target binding") row.target.binding = "claude/haiku";
  if (kind === "target generation") row.target.generation = 3;
  if (kind === "target class") row.target.independenceClass = "same-source";
  if (kind === "integration policy") delete row.target.nativeIntegrationPolicy;
  await expect(
    f.executor.recoverManagedPiAttempts!([
      { attempt: f.attempt, status: "handoff_completed", binding: f.binding },
    ]),
  ).rejects.toMatchObject({ name: "ManagedPiUncertainError" });
  expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBeNull();
  expect(f.native.getGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test("unfinished handoff preflight reads exact closed successor proof without native Pi inspection", async () => {
  const f = handoffFixture();
  expect(
    await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]),
  ).toEqual([f.attempt]);
  expect(f.inspectRetained).toHaveBeenCalledExactlyOnceWith({ requestId: "target-message" });
  expect(f.native.getGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
  expect(f.agent.refresh).not.toHaveBeenCalled();
});
test.each([
  "Stop",
  "goal revision",
  "native session",
  "native turn",
  "request",
  "class",
  "directory",
])(
  "unfinished handoff with changed %s cannot dispatch or reactivate either session",
  async (kind) => {
    const f = handoffFixture();
    if (kind === "Stop")
      f.inspectRetained.mockResolvedValue({ kind: "not_recorded", reason: "ownership_changed" });
    if (kind === "goal revision") f.retained.goal.revision = "newer-goal";
    if (kind === "native session") f.retained.receipt.nativeSessionId = "another-session";
    if (kind === "native turn") f.retained.receipt.turnId = "another-turn";
    if (kind === "request") f.retained.receipt.requestId = "another-request";
    if (kind === "class") f.retained.independenceClass = "changed-class";
    if (kind === "directory") f.retained.cwd = "/tmp/another-directory";
    await expect(
      f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]),
    ).rejects.toMatchObject({ name: "ManagedPiUncertainError" });
    expect(f.executor.managedPiRecoveryDirectory!(f.attempt.attemptId)).toBeNull();
    expect(f.native.getGoal).not.toHaveBeenCalled();
    expect(f.native.startTurn).not.toHaveBeenCalled();
    expect(f.host.create).not.toHaveBeenCalled();
    expect(f.agent.send).not.toHaveBeenCalled();
  },
);

test("missing successor output is reconciled from its exact native result without another worker", async () => {
  const f = handoffFixture();
  f.inspectRetained.mockResolvedValue({ kind: "not_recorded", reason: "missing_receipt" });
  const reconcile = vi.fn(async () => f.retained);
  Object.assign(f.agent, { reconcileRecoveryResult: reconcile });
  expect(
    await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]),
  ).toEqual([f.attempt]);
  expect(reconcile).toHaveBeenCalledExactlyOnceWith({ requestId: "target-message" });
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.native.transitionGoal).not.toHaveBeenCalled();
  expect(f.agent.send).not.toHaveBeenCalled();
  expect(f.host.create).not.toHaveBeenCalled();
});

test("paused successor preflight retains its completion candidate without issuing native controls", async () => {
  const f = handoffFixture();
  f.inspectRetained.mockResolvedValue({ kind: "not_recorded", reason: "goal_not_completed" });
  const pending = {
    ...f.retained,
    kind: "settlement_pending" as const,
    fence: "a".repeat(64),
    goal: { ...f.retained.goal, kind: "paused" as const },
  };
  const inspect = vi.fn(async () => pending),
    complete = vi.fn();
  Object.assign(f.agent, {
    inspectRecoveryGoalSettlement: inspect,
    completeRecoveryGoal: complete,
  });
  expect(
    await f.executor.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]),
  ).toEqual([f.attempt]);
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ requestId: "target-message" });
  expect(complete).not.toHaveBeenCalled();
  expect(f.native.getGoal).not.toHaveBeenCalled();
  expect(f.native.startTurn).not.toHaveBeenCalled();
  expect(f.agent.send).not.toHaveBeenCalled();
});
