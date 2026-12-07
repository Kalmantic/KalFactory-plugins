import type { FactoryAssemblyV1 } from "./contracts.shared";

/** Concurrency remains a capacity constraint; elapsed time and repair counts are opt-in. */
export function executionLimits(assembly: FactoryAssemblyV1): FactoryAssemblyV1["limits"] {
  if (assembly.executionPolicyVersion === 1) return assembly.limits;
  // COMPAT(automaticFactoryBudgets): added in v2.8.5, remove after 2027-06-07 once legacy checkpoints are migrated.
  // Older numbers were generated defaults, without evidence of a user-selected budget.
  return {
    ...assembly.limits,
    maxPlanRevisions: null,
    maxGenerationsPerRole: null,
    maxStallCycles: null,
    stationTimeoutMinutes: null,
    maxWallTimeMinutes: null,
  };
}

export function limitReached(used: number, limit: number | null): boolean {
  return limit !== null && used >= limit;
}
