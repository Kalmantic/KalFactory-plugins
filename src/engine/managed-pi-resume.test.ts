import { expect, test } from "vitest";
import {
  ManagedPiAttemptSchema,
  prepareManagedPiResume,
  acknowledgeManagedPiResume,
  assertManagedPiResumeObservation,
  type ManagedPiAttempt,
  type ManagedPiGoalState,
} from "./managed-pi-attempt.shared";

function attempt(): ManagedPiAttempt {
  return {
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
  };
}
function active(): ManagedPiGoalState {
  return {
    version: 1,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "a".repeat(64),
    sessionId: "session-1",
    status: "active",
    revision: 2,
    visibility: "branch-visible",
  };
}

test("a pending resume retains its opaque identity across transport retries", () => {
  const saved = prepareManagedPiResume(attempt(), " opaque-id ");
  expect(saved.resume).toEqual({ commandId: " opaque-id ", goalRevision: 1 });
  expect(prepareManagedPiResume(saved, "different-request-id")).toEqual(saved);
  const resumed = acknowledgeManagedPiResume(saved, active());
  expect(resumed.goalRevision).toBe(2);
  expect(resumed.resume).toBeUndefined();
  expect(resumed.agentId).toBe(saved.agentId);
  expect(resumed.provider).toBe(saved.provider);
  expect(resumed.turns).toEqual([]);
});

test.each(["paused", "already-active"])(
  "a %s observation requires the saved command acknowledgement",
  (kind) => {
    const saved = prepareManagedPiResume(attempt(), "resume-1");
    const observed =
      kind === "paused" ? { ...active(), status: "paused" as const, revision: 1 } : active();
    expect(() => assertManagedPiResumeObservation(saved, observed)).not.toThrow();
    if (kind === "paused") expect(() => acknowledgeManagedPiResume(saved, observed)).toThrow();
  },
);

test.each(["goal", "generation", "session", "digest", "revision", "status"])(
  "a mismatched %s acknowledgement cannot clear intent",
  (kind) => {
    const saved = prepareManagedPiResume(attempt(), "resume-1");
    const state = active();
    if (kind === "goal") state.goalId = "other";
    if (kind === "generation") state.generation++;
    if (kind === "session") state.sessionId = "other";
    if (kind === "digest") state.objectiveDigest = "b".repeat(64);
    if (kind === "revision") state.revision++;
    if (kind === "status") state.status = "completed";
    expect(() => acknowledgeManagedPiResume(saved, state)).toThrow();
    expect(saved.resume?.commandId).toBe("resume-1");
  },
);

test.each(["turn", "revision", "exhausted", "phase"])(
  "invalid %s evidence cannot become a pending resume",
  (kind) => {
    const saved = attempt();
    if (kind === "turn")
      saved.turns.push({
        phase: "pending",
        dispatchId: "dispatch-1",
        promptDigest: "b".repeat(64),
      });
    if (kind === "exhausted") saved.goalRevision = Number.MAX_SAFE_INTEGER;
    if (kind === "phase") {
      saved.phase = "uncertain";
      saved.previousPhase = "active";
    }
    if (kind === "revision") saved.resume = { commandId: "resume-1", goalRevision: 0 };
    expect(() => prepareManagedPiResume(saved, "resume-1")).toThrow();
  },
);

test("an accepted goal cannot retain a pending resume", () => {
  const saved = prepareManagedPiResume(attempt(), "resume-1");
  const accepted = {
    ...saved,
    phase: "receipt_accepted",
    turns: [
      {
        phase: "settled",
        dispatchId: "dispatch-1",
        promptDigest: "b".repeat(64),
        turnId: "turn-1",
      },
    ],
    receiptDigest: "c".repeat(64),
    completionCommandId: "complete-1",
  };
  expect(ManagedPiAttemptSchema.safeParse(accepted).success).toBe(false);
});
