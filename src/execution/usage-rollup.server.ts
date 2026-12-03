export interface StationUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export function createUsageRollup() {
  const byStation = new Map<string, StationUsage>();

  return {
    record(stationId: string, usage: StationUsage | null): void {
      if (!usage) {
        if (!byStation.has(stationId)) {
          byStation.set(stationId, { inputTokens: null, outputTokens: null });
        }
        return;
      }
      byStation.set(stationId, usage);
    },
    snapshot(): Record<string, StationUsage> {
      return Object.fromEntries(byStation);
    },
  };
}
