export const FACTORY_DIAG_LOG_PREFIX = "factory.diag";

export type FactoryDiagEvent =
  | "occupancy_denied"
  | "archive"
  | "archive_failed"
  | "build_now"
  | "start_new_run"
  | "status_ignored"
  /** The planner's model failed and the planner moved to another one. */
  | "planner_switched"
  /** The planner's model failed and no other model could take it. */
  | "planner_stuck"
  /** A station moved to another model after its provider failed. */
  | "station_provider_switched"
  /** A station's provider failed and every model it could move to costs more; it stayed put. */
  | "station_held_for_cost"
  /** A stalled station found no model to move to; the run waits for a provider. */
  | "station_waiting_for_provider"
  /** A station's turn gave no output past the stall limit; it was nudged or moved on. */
  | "station_stalled"
  /** A run waiting for a provider retried itself (count = which try). */
  | "automatic_retry"
  /** A running Factory found without its engine pressed Resume itself (count = which try). */
  | "automatic_reattach";

export interface FactoryDiagRecord {
  event: FactoryDiagEvent;
  op: string;
  cwdName: string;
  factoryId?: string | null;
  status?: string | null;
  code?: string | null;
  message?: string | null;
  engineAttached?: boolean;
  occupiesSlot?: boolean;
  occupying?: string;
  cap?: number;
  count?: number;
  inFlight?: number;
  agents?: string;
  plannerStatus?: string | null;
  phase?: string | null;
  hasApproval?: boolean;
  preserved?: boolean;
  /** Provider bindings (`provider/model`). Model names only, never credentials. */
  provider?: string | null;
  fromProvider?: string | null;
  toProvider?: string | null;
  stationId?: string | null;
  /** A short machine reason, e.g. `no_eligible_model`. */
  reason?: string | null;
}

export function factoryCwdName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return base.length > 0 ? base : "folder";
}

export function summarizeAgentStatuses(statuses: readonly string[]): string {
  if (statuses.length === 0) {
    return "none";
  }
  const counts = new Map<string, number>();
  for (const status of statuses) {
    const key = status.length > 0 ? status : "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([status, count]) => `${status}:${count}`)
    .join(",");
}

export function formatFactoryDiagLog(record: FactoryDiagRecord): string {
  return `${FACTORY_DIAG_LOG_PREFIX} ${JSON.stringify(record)}`;
}

export function createFactoryDiagLogger(options: { write: (line: string) => void }) {
  return {
    record(record: FactoryDiagRecord): void {
      options.write(formatFactoryDiagLog(record));
    },
  };
}
