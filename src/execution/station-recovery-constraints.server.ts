import {
  evaluateRecoveryAdmission,
  evaluateRecordedResultAcceptance,
  recoveryConstraintMessages,
  type RecoveryConstraints,
} from "@openkals/plugin/server";
import type { StationRunRequest } from "../ports.shared";
import { StationExecutorError } from "./openkals-station.server";

/** This host-owned clock check also protects first launch and older checkpoints. */
export function assertStationRecoveryDeadline(request: StationRunRequest, now: number): void {
  if (request.recoveryDeadline?.kind === "not_recorded")
    throw new StationExecutorError(
      "station_recovery_budget_not_recorded",
      "The original station deadline was not recorded. The saved run and partial work are preserved; a new time budget needs your approval.",
    );
  if (request.recoveryDeadline?.kind === "recorded" && now >= request.recoveryDeadline.at)
    throw new StationExecutorError(
      "station_recovery_budget_exhausted",
      "The original station deadline was reached. The saved run and partial work are preserved; recovery did not start another worker.",
    );
}

export interface StationRecoveryBudgetInput {
  request: StationRunRequest;
  pool: readonly string[];
  deadline: number;
  attemptsUsed: number;
  maxAttempts: number;
}
export function captureStationRecoveryConstraints(
  input: StationRecoveryBudgetInput,
): RecoveryConstraints {
  const { request } = input;
  return {
    goal: request.goal
      ? {
          kind: "recorded",
          id: `${request.factoryId}/${request.stationId}`,
          revision: "1",
          objective: request.goal,
          status: "active",
        }
      : { kind: "none" },
    tokens: { kind: "unbounded" },
    spendMicros: { kind: "unbounded" },
    // Unused provider slots from earlier engine generations stay consumed. This
    // monotone upper bound survives retry/restore without replenishing attempts.
    attempts:
      request.recoveryParentAttempts && "kind" in request.recoveryParentAttempts
        ? { kind: "unbounded" }
        : request.recoveryParentAttempts
          ? {
              kind: "recorded",
              limit: request.recoveryParentAttempts.limit * input.maxAttempts,
              used:
                Math.max(0, request.recoveryParentAttempts.used - 1) * input.maxAttempts +
                input.attemptsUsed,
            }
          : { kind: "not_recorded" },
    deadline:
      request.recoveryDeadline?.kind === "not_recorded"
        ? request.recoveryDeadline
        : Number.isFinite(input.deadline)
          ? { kind: "recorded", at: input.deadline }
          : (request.recoveryDeadline ?? { kind: "unbounded" }),
    pin: { kind: request.providerPin ?? "preferred", binding: request.provider },
    allowedModels: [...new Set([request.provider, ...input.pool])],
    independentReview: {
      required: request.reviewIndependence === "require_different",
      authorClass: request.authorIndependenceClass ?? null,
    },
  };
}

/** Factory owns its goal, deadline and attempt count; native token/spend limits need separate evidence. */
export function assertStationRecoveryAdmission(input: {
  request: StationRunRequest;
  binding: string;
  independenceClass: string;
  pool: readonly string[];
  deadline: number;
  attemptsUsed: number;
  maxAttempts: number;
  now: number;
}): void {
  // COMPAT(recoveryConstraints): added in v2.6.27; remove after 2027-05-18 once host floor >= v2.6.27.
  if (typeof evaluateRecoveryAdmission !== "function")
    throw new StationExecutorError(
      "host_update_required",
      "Update the host to preserve recovery goals, budgets and pins.",
    );
  const constraints = captureStationRecoveryConstraints(input);
  const target = {
    binding: input.binding,
    independenceClass: input.independenceClass,
    goal: true,
    deadline: true,
    attempts: true,
    tokens: false,
    spendMicros: false,
  };
  for (const captured of [constraints, input.request.recoveryConstraints]) {
    if (!captured) continue;
    const result = evaluateRecoveryAdmission(captured, target, input.now);
    if (result.kind === "blocked")
      throw new StationExecutorError(
        `station_recovery_${result.reason}`,
        recoveryConstraintMessages[result.reason],
      );
  }
}

/** Read-only acceptance does not replenish or spend any limit, and never admits another native turn. */
export function assertRecordedStationResult(
  input: StationRecoveryBudgetInput & {
    binding: string;
    independenceClass: string;
    observedAt: number;
    now: number;
  },
): void {
  const constraints = captureStationRecoveryConstraints(input);
  const target = {
    binding: input.binding,
    independenceClass: input.independenceClass,
    goal: false,
    tokens: false,
    spendMicros: false,
    attempts: false,
    deadline: false,
  };
  for (const captured of [constraints, input.request.recoveryConstraints]) {
    if (!captured) continue;
    const result = evaluateRecordedResultAcceptance(captured, target, input.observedAt, input.now);
    if (result.kind === "blocked")
      throw new StationExecutorError(
        `station_recovery_${result.reason}`,
        result.reason === "pin_required"
          ? "The saved result used a different model than the station's required pin. Its output was preserved; no worker was started."
          : recoveryConstraintMessages[result.reason],
      );
  }
}
