import { describe, expect, it } from "vitest";
import {
  acknowledgeManagedPiCompletion,
  assertRecoveredManagedPiGoal,
  prepareManagedPiHandoff,
  acknowledgeManagedPiHandoffPause,
  confirmManagedPiHandoff,
  acknowledgeManagedPiCreation,
  acknowledgeManagedPiDispatch,
  acceptManagedPiReceipt,
  ManagedPiAttemptSchema,
  managedPiRecovery,
  markManagedPiUncertain,
  prepareManagedPiDispatch,
  reserveManagedPiAttempt,
  settleManagedPiTurn,
} from "./managed-pi-attempt.shared";
import { managedPiAttemptId } from "./managed-pi-attempt.server";

const hash = "a".repeat(64);
const oid = "b".repeat(40);
const reservation = {
  version: 1 as const,
  factoryId: "factory_abc",
  stationId: "station_maker",
  engineGeneration: 4,
  providerGeneration: 9,
  provider: "pi/model",
  authority: "write" as const,
  attemptId: "attempt-1",
  goalId: "goal-1",
  objectiveDigest: hash,
};
const goal = {
  version: 1 as const,
  goalId: "goal-1",
  generation: 9,
  objectiveDigest: hash,
  sessionId: "session-1",
  status: "active" as const,
  revision: 0,
  visibility: "branch-visible" as const,
};
const receipt = {
  receiptDigest: hash,
  artifactCommit: oid,
  artifactDigest: oid,
  completionCommandId: "complete-1",
};
function created() {
  return acknowledgeManagedPiCreation(reserveManagedPiAttempt(reservation), "agent-1", goal);
}
function pending() {
  return prepareManagedPiDispatch(created(), "dispatch-1", hash);
}
function running() {
  return acknowledgeManagedPiDispatch(pending(), "dispatch-1", "turn-1");
}
function settled() {
  return settleManagedPiTurn(running(), "dispatch-1", "turn-1");
}

describe("Factory-managed Pi attempt contract", () => {
  it("binds deterministic attempt identity to both engine and provider generations", () => {
    const id = managedPiAttemptId(reservation);
    expect(managedPiAttemptId({ ...reservation })).toBe(id);
    expect(managedPiAttemptId({ ...reservation, engineGeneration: 5 })).not.toBe(id);
    expect(managedPiAttemptId({ ...reservation, providerGeneration: 10 })).not.toBe(id);
  });
  it("records multiple correction and receipt turns under one goal without persisting prompts", () => {
    let attempt = settled();
    for (const id of ["correction", "receipt-continuation"]) {
      attempt = prepareManagedPiDispatch(attempt, id, hash);
      attempt = acknowledgeManagedPiDispatch(attempt, id, `turn-${id}`);
      attempt = settleManagedPiTurn(attempt, id, `turn-${id}`);
    }
    const accepted = acceptManagedPiReceipt(attempt, receipt);
    expect(managedPiRecovery(accepted)).toBe("needs_attention");
    const completed = acknowledgeManagedPiCompletion(accepted, {
      ...goal,
      status: "completed",
      revision: 1,
    });
    expect(ManagedPiAttemptSchema.parse(JSON.parse(JSON.stringify(completed)))).toEqual(completed);
    expect(completed.turns.map((turn) => turn.dispatchId)).toEqual([
      "dispatch-1",
      "correction",
      "receipt-continuation",
    ]);
    expect(managedPiRecovery(completed)).toBe("needs_attention");
  });

  it("rejects acknowledgements for another goal, session or generation", () => {
    expect(() =>
      acknowledgeManagedPiCreation(reserveManagedPiAttempt(reservation), "agent-1", {
        ...goal,
        generation: 4,
      }),
    ).toThrow();
    const accepted = acceptManagedPiReceipt(settled(), receipt);
    expect(() =>
      acknowledgeManagedPiCompletion(accepted, {
        ...goal,
        sessionId: "other",
        status: "completed",
        revision: 1,
      }),
    ).toThrow();
    expect(() =>
      acknowledgeManagedPiCompletion(accepted, { ...goal, status: "completed", revision: 0 }),
    ).toThrow();
    expect(() =>
      acknowledgeManagedPiCompletion(accepted, { ...goal, status: "completed", revision: 2 }),
    ).toThrow();
  });

  it("requires a settled turn and captured artifact for accepted writer results", () => {
    expect(() => acceptManagedPiReceipt(running(), receipt)).toThrow();
    expect(() =>
      acceptManagedPiReceipt(settled(), { receiptDigest: hash, completionCommandId: "complete-1" }),
    ).toThrow();
    expect(() =>
      acceptManagedPiReceipt(settled(), {
        receiptDigest: hash,
        artifactCommit: oid,
        completionCommandId: "complete-1",
      }),
    ).toThrow();
  });

  it("rejects duplicate IDs and mismatched acknowledgements rather than guessing", () => {
    expect(() => prepareManagedPiDispatch(settled(), "dispatch-1", hash)).toThrow();
    expect(() => prepareManagedPiDispatch(running(), "dispatch-2", hash)).toThrow();
    expect(() => acknowledgeManagedPiDispatch(pending(), "other", "turn-1")).toThrow();
    expect(acknowledgeManagedPiDispatch(running(), "dispatch-1", "turn-1")).toEqual(running());
    expect(() => acknowledgeManagedPiDispatch(running(), "dispatch-1", "different")).toThrow();
    expect(settleManagedPiTurn(settled(), "dispatch-1", "turn-1")).toEqual(settled());
    expect(() => settleManagedPiTurn(running(), "dispatch-1", "other")).toThrow();
    const second = prepareManagedPiDispatch(settled(), "dispatch-2", hash);
    expect(() => acknowledgeManagedPiDispatch(second, "dispatch-2", "turn-1")).toThrow();
  });

  it("requires attention after restart at every unfinished boundary, including lost acknowledgements", () => {
    const accepted = acceptManagedPiReceipt(settled(), receipt);
    for (const attempt of [
      reserveManagedPiAttempt(reservation),
      created(),
      pending(),
      running(),
      settled(),
      accepted,
    ]) {
      expect(managedPiRecovery(attempt)).toBe("needs_attention");
      const uncertain = markManagedPiUncertain(attempt);
      expect(uncertain.previousPhase).toBe(attempt.phase);
      expect(ManagedPiAttemptSchema.parse(JSON.parse(JSON.stringify(uncertain)))).toEqual(
        uncertain,
      );
      expect(markManagedPiUncertain(uncertain)).toEqual(uncertain);
    }
  });

  it("rejects incomplete or impossible persisted state", () => {
    expect(ManagedPiAttemptSchema.safeParse({ ...created(), agentId: undefined }).success).toBe(
      false,
    );
    expect(
      ManagedPiAttemptSchema.safeParse({
        ...reserveManagedPiAttempt(reservation),
        agentId: "injected",
      }).success,
    ).toBe(false);
    expect(ManagedPiAttemptSchema.safeParse({ ...running(), phase: "uncertain" }).success).toBe(
      false,
    );
    expect(
      ManagedPiAttemptSchema.safeParse({
        ...settled(),
        turns: [pending().turns[0], ...settled().turns],
      }).success,
    ).toBe(false);
  });
});

const handoffInput = {
  failureId: "quota-failure-1",
  sourceRequestId: "source-message",
  targetBinding: "codex/gpt-6-luna",
  pauseCommandId: "quota-pause-1",
};
const failedNativeTurn = {
  version: 1 as const,
  dispatchId: "dispatch-1",
  goalId: "goal-1",
  generation: 9,
  turnId: "turn-1",
  outcome: "failed" as const,
};

it("keeps quota handoff separate from product completion and preserves its exact source", () => {
  const original = settled();
  const prepared = prepareManagedPiHandoff(original, handoffInput, failedNativeTurn);
  expect(prepared.phase).toBe("active");
  expect(prepared.handoff).toEqual({
    ...handoffInput,
    phase: "prepared",
    sourceDispatchId: "dispatch-1",
    sourceTurnId: "turn-1",
    sourceGoalRevision: 0,
  });
  expect(ManagedPiAttemptSchema.parse(JSON.parse(JSON.stringify(prepared)))).toEqual(prepared);
  expect(prepareManagedPiHandoff(prepared, handoffInput, failedNativeTurn)).toEqual(prepared);
  const paused = acknowledgeManagedPiHandoffPause(prepared, {
    ...goal,
    status: "paused",
    revision: 1,
  });
  const acknowledged = {
    sourceStopped: true as const,
    sourceSessionId: "session-1",
    sourceGoalRevision: 1,
    agentId: "agent-1",
    targetBinding: "codex/gpt-6-luna",
    providerGeneration: 10,
    requestId: "continuation-message",
  };
  const handedOff = confirmManagedPiHandoff(paused, acknowledged);
  expect(handedOff.phase).toBe("handed_off");
  expect(handedOff.goalRevision).toBe(1);
  expect(handedOff.receiptDigest).toBeUndefined();
  expect(handedOff.completionCommandId).toBeUndefined();
  expect(handedOff.turns).toEqual(original.turns);
  expect(handedOff.objectiveDigest).toBe(original.objectiveDigest);
  expect(handedOff.handoff).toEqual({
    ...prepared.handoff,
    phase: "confirmed",
    continuation: acknowledged,
  });
  expect(ManagedPiAttemptSchema.parse(JSON.parse(JSON.stringify(handedOff)))).toEqual(handedOff);
  expect(confirmManagedPiHandoff(handedOff, acknowledged)).toEqual(handedOff);
});

it.each(["prepared", "paused"] as const)(
  "a %s quota handoff withholds work, acceptance and ordinary resume",
  (phase) => {
    let attempt = prepareManagedPiHandoff(settled(), handoffInput, failedNativeTurn);
    if (phase === "paused")
      attempt = acknowledgeManagedPiHandoffPause(attempt, {
        ...goal,
        status: "paused",
        revision: 1,
      });
    expect(() => prepareManagedPiDispatch(attempt, "another-dispatch", hash)).toThrow();
    expect(() => acceptManagedPiReceipt(attempt, receipt)).toThrow();
    expect(() =>
      assertRecoveredManagedPiGoal(
        attempt,
        {
          ...goal,
          status: phase === "prepared" ? "active" : "paused",
          revision: attempt.goalRevision!,
        },
        phase === "prepared" ? "active" : "paused",
      ),
    ).toThrow();
    const uncertain = markManagedPiUncertain(attempt);
    expect(uncertain.handoff).toEqual(attempt.handoff);
    expect(ManagedPiAttemptSchema.parse(JSON.parse(JSON.stringify(uncertain)))).toEqual(uncertain);
  },
);

it.each(["completed", "canceled"] as const)(
  "%s native work cannot authorize quota retirement",
  (outcome) => {
    expect(() =>
      prepareManagedPiHandoff(settled(), handoffInput, { ...failedNativeTurn, outcome }),
    ).toThrow();
  },
);

it.each(["goal", "generation", "dispatch", "turn", "unsettled", "empty", "accepted"])(
  "rejects a mismatched %s quota source",
  (kind) => {
    const attempt =
      kind === "unsettled"
        ? running()
        : kind === "empty"
          ? created()
          : kind === "accepted"
            ? acceptManagedPiReceipt(settled(), receipt)
            : settled();
    const failed = { ...failedNativeTurn };
    if (kind === "goal") failed.goalId = "other";
    if (kind === "generation") failed.generation = 99;
    if (kind === "dispatch") failed.dispatchId = "other";
    if (kind === "turn") failed.turnId = "other";
    expect(() => prepareManagedPiHandoff(attempt, handoffInput, failed)).toThrow();
  },
);

it("a changed intent cannot replace the persisted handoff", () => {
  const attempt = prepareManagedPiHandoff(settled(), handoffInput, failedNativeTurn);
  for (const changed of [
    { ...handoffInput, failureId: "new-failure" },
    { ...handoffInput, sourceRequestId: "new-user-message" },
    { ...handoffInput, targetBinding: "claude/haiku" },
    { ...handoffInput, pauseCommandId: "another-pause" },
  ])
    expect(() => prepareManagedPiHandoff(attempt, changed, failedNativeTurn)).toThrow();
});

it.each(["active", "completed", "blocked", "session", "revision", "goal"])(
  "rejects a %s pause acknowledgement",
  (kind) => {
    const attempt = prepareManagedPiHandoff(settled(), handoffInput, failedNativeTurn);
    const state = { ...goal, status: "paused" as const, revision: 1 };
    const changed =
      kind === "active"
        ? { ...state, status: "active" as const }
        : kind === "completed"
          ? { ...state, status: "completed" as const }
          : kind === "blocked"
            ? { ...state, status: "blocked" as const }
            : kind === "session"
              ? { ...state, sessionId: "other" }
              : kind === "goal"
                ? { ...state, goalId: "other" }
                : { ...state, revision: 2 };
    expect(() => acknowledgeManagedPiHandoffPause(attempt, changed)).toThrow();
  },
);

it("requires the exact stopped source and next-generation target ACK without replay", () => {
  const prepared = prepareManagedPiHandoff(settled(), handoffInput, failedNativeTurn);
  const paused = acknowledgeManagedPiHandoffPause(prepared, {
    ...goal,
    status: "paused",
    revision: 1,
  });
  const ack = {
    sourceStopped: true as const,
    sourceSessionId: "session-1",
    sourceGoalRevision: 1,
    agentId: "agent-1",
    targetBinding: handoffInput.targetBinding,
    providerGeneration: 10,
    requestId: "next-message",
  };
  expect(() => confirmManagedPiHandoff(prepared, ack)).toThrow();
  for (const changed of [
    { ...ack, sourceSessionId: "other" },
    { ...ack, sourceGoalRevision: 2 },
    { ...ack, agentId: "another-chat" },
    { ...ack, targetBinding: "claude/haiku" },
    { ...ack, providerGeneration: 11 },
    { ...ack, requestId: handoffInput.sourceRequestId },
  ])
    expect(() => confirmManagedPiHandoff(paused, changed)).toThrow();
  expect(ManagedPiAttemptSchema.safeParse({ ...paused, phase: "handed_off" }).success).toBe(false);
  const handedOff = confirmManagedPiHandoff(paused, ack);
  expect(() =>
    confirmManagedPiHandoff(handedOff, { ...ack, requestId: "duplicate-target" }),
  ).toThrow();
  expect(() => markManagedPiUncertain(handedOff)).toThrow();
});

it("a persisted handoff cannot impersonate source shutdown or product acceptance", () => {
  const prepared = prepareManagedPiHandoff(settled(), handoffInput, failedNativeTurn);
  const paused = acknowledgeManagedPiHandoffPause(prepared, {
    ...goal,
    status: "paused",
    revision: 1,
  });
  const handedOff = confirmManagedPiHandoff(paused, {
    sourceStopped: true,
    sourceSessionId: "session-1",
    sourceGoalRevision: 1,
    agentId: "agent-1",
    targetBinding: handoffInput.targetBinding,
    providerGeneration: 10,
    requestId: "next-message",
  });
  if (handedOff.handoff?.phase !== "confirmed") throw Error("Expected confirmed handoff");
  expect(
    ManagedPiAttemptSchema.safeParse({
      ...handedOff,
      handoff: {
        ...handedOff.handoff,
        continuation: { ...handedOff.handoff.continuation, sourceStopped: false },
      },
    }).success,
  ).toBe(false);
  expect(ManagedPiAttemptSchema.safeParse({ ...handedOff, ...receipt }).success).toBe(false);
  expect(ManagedPiAttemptSchema.safeParse({ ...handedOff, phase: "completed" }).success).toBe(
    false,
  );
});
