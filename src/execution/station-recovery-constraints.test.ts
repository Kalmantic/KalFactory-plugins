import { expect, test } from "vitest";
import { RecoveryConstraintsSchema } from "@openkals/plugin/server";
import type { StationRunRequest } from "../ports.shared";
import {
  assertStationRecoveryAdmission,
  assertStationRecoveryDeadline,
  captureStationRecoveryConstraints,
} from "./station-recovery-constraints.server";

const providers = [
  "claude/claude-haiku-4-5",
  "codex/gpt-6-luna",
  "pi/minimax/flash",
  "opencode/configured-model",
  "copilot/configured-model",
  "agy/configured-model",
  "factory-goose/qualified/configured-model",
];
function fixture(provider = providers[0]!) {
  const request: StationRunRequest = {
    stationId: "station_checker",
    skillId: "product-checker",
    factoryId: "factory_unlimitedpolicy",
    provider,
    providerPin: "required",
    prompt: "Review retained work",
    goal: "Finish the approved goal",
    outputSchema: { type: "object" },
    recoveryDeadline: { kind: "unbounded" },
    recoveryParentAttempts: { kind: "unbounded" },
  };
  return {
    request,
    pool: [provider],
    binding: provider,
    independenceClass: "reviewer-family",
    deadline: Infinity,
    attemptsUsed: 12,
    maxAttempts: 1,
    now: Date.now(),
  };
}

test.each(providers)("until-complete admission is shared by %s", (provider) => {
  const input = fixture(provider);
  expect(() => assertStationRecoveryAdmission(input)).not.toThrow();
  const constraints = captureStationRecoveryConstraints(input);
  expect(constraints.attempts).toEqual({ kind: "unbounded" });
  expect(constraints.deadline).toEqual({ kind: "unbounded" });
  expect(RecoveryConstraintsSchema.parse(JSON.parse(JSON.stringify(constraints)))).toEqual(
    constraints,
  );
});

test("an unlimited Factory cannot substitute a different required model", () => {
  expect(() => assertStationRecoveryAdmission({ ...fixture(), binding: providers[1]! })).toThrow(
    /required model/i,
  );
});

test("independent Checker constraints remain authoritative without time or attempt caps", () => {
  const input = fixture();
  input.request.reviewIndependence = "require_different";
  input.request.authorIndependenceClass = input.independenceClass;
  expect(() => assertStationRecoveryAdmission(input)).toThrow(/independent Checker/i);
});

test("a chosen finite deadline or attempt allowance is still enforced", () => {
  const input = fixture();
  input.request.recoveryDeadline = { kind: "recorded", at: input.now - 1 };
  expect(() => assertStationRecoveryDeadline(input.request, input.now)).toThrow(
    /deadline was reached/i,
  );
  input.request.recoveryDeadline = { kind: "unbounded" };
  input.request.recoveryParentAttempts = { limit: 2, used: 3 };
  expect(() => assertStationRecoveryAdmission(input)).toThrow(/budget, deadline or attempt limit/i);
});

test("a finite test/operation deadline cannot become unlimited through a Factory grant", () => {
  expect(captureStationRecoveryConstraints({ ...fixture(), deadline: 123 }).deadline).toEqual({
    kind: "recorded",
    at: 123,
  });
});

test("an explicitly captured exhausted spend budget still blocks admission", () => {
  const input = fixture();
  input.request.recoveryConstraints = {
    ...captureStationRecoveryConstraints(input),
    spendMicros: { kind: "recorded", limit: 100, used: 100 },
  };
  expect(() => assertStationRecoveryAdmission(input)).toThrow(/budget, deadline or attempt limit/i);
});

test("unknown deadline or attempt evidence remains different from explicitly unlimited", () => {
  const input = fixture();
  input.request.recoveryDeadline = { kind: "not_recorded" };
  expect(() => assertStationRecoveryDeadline(input.request, input.now)).toThrow(/not recorded/i);
  input.request.recoveryDeadline = { kind: "unbounded" };
  delete input.request.recoveryParentAttempts;
  expect(() => assertStationRecoveryAdmission(input)).toThrow(/not recorded/i);
});
