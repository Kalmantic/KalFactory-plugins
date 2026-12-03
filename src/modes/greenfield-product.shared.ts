export const GREENFIELD_MODE = "greenfield_product" as const;
export const GREENFIELD_PRIMARY_OUTCOME = "working_application" as const;

export function greenfieldLimits() {
  return {
    maxPlanRevisions: 4,
    maxGenerationsPerRole: 5,
    maxStallCycles: 2,
    maxConcurrentStations: 3,
    maxConcurrentWriters: 2,
    stationTimeoutMinutes: 45,
    maxWallTimeMinutes: 180,
  };
}
