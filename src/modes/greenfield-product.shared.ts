import type { FactoryAssemblyV1 } from "../contracts.shared";
export const GREENFIELD_MODE = "greenfield_product" as const;
export const GREENFIELD_PRIMARY_OUTCOME = "working_application" as const;

export function greenfieldLimits(): FactoryAssemblyV1["limits"] {
  return {
    maxPlanRevisions: null,
    maxGenerationsPerRole: null,
    maxStallCycles: null,
    maxConcurrentStations: 3,
    maxConcurrentWriters: 2,
    stationTimeoutMinutes: null,
    maxWallTimeMinutes: null,
  };
}
