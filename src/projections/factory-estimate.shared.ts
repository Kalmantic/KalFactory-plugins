import type { StationTiming } from "../engine/native-checkpoint.shared";

export interface EstimateStation {
  id: string;
  role: string;
  dependsOn: readonly string[];
  /** A graph-expansion hint; concurrency is controlled by maxConcurrentStations. */
  parallelizable?: boolean;
}

export interface EstimateTask {
  id: string;
  status: string;
  timing?: StationTiming;
}

export interface FactoryWorkEstimate {
  /** Approximate remaining station-run time on the dependency graph, not a deadline. */
  overallMinutes: number | null;
  stations: Array<{ id: string; remainingMinutes: number | null; spentMinutes?: number }>;
  basis: "heuristic" | "observed";
}

export interface FactoryEstimateInput {
  stations: readonly EstimateStation[];
  tasks: readonly EstimateTask[];
  maxConcurrentStations: number;
  nowMs: number;
}

const ESTIMATE_STEP_MINUTES = 15;

// Planning weights, not timeout limits or observed performance claims. Completed stations
// calibrate later estimates; UI must identify an uncalibrated estimate as rough.
const ROLE_SEED_MINUTES: Readonly<Record<string, number>> = {
  discovery: 45,
  research: 30,
  design: 45,
  approach: 30,
  approachReview: 30,
  architecture: 60,
  architectureReview: 30,
  implementation: 90,
  integration: 45,
  checking: 45,
  documentation: 30,
  handoff: 30,
};

const DEFAULT_SEED_MINUTES = 45;

function seedMinutes(role: string): number {
  return ROLE_SEED_MINUTES[role] ?? DEFAULT_SEED_MINUTES;
}

function roundUpMinutes(value: number): number {
  return Math.ceil(value / ESTIMATE_STEP_MINUTES) * ESTIMATE_STEP_MINUTES;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function observedMinutes(task: EstimateTask | undefined): number | null {
  const activeMs = task?.timing?.activeMs;
  if (activeMs === undefined || !Number.isFinite(activeMs) || activeMs <= 0) {
    return null;
  }
  return activeMs / 60_000;
}

function elapsedMinutes(task: EstimateTask | undefined, nowMs: number): number {
  const timing = task?.timing;
  if (!timing) return 0;
  const accumulated = Number.isFinite(timing.activeMs) ? Math.max(0, timing.activeMs) : 0;
  const since = timing.activeSince;
  const live =
    task?.status === "started" && since !== undefined && Number.isFinite(since) && since >= 0
      ? Math.max(0, nowMs - since)
      : 0;
  return (accumulated + live) / 60_000;
}

/**
 * Estimate station-run time remaining. Engine-started intervals may include provider-internal
 * waits. Callers must present observed permission/quota blocks separately and avoid a deadline.
 */
export function estimateFactoryWork(input: FactoryEstimateInput): FactoryWorkEstimate {
  const stations = input.stations.filter(
    (station) => station.id !== "station_governor" && station.role !== "governor",
  );
  const tasksById = new Map(input.tasks.map((task) => [task.id, task]));
  const observedByRole = new Map<string, number[]>();
  const observedRatios: number[] = [];
  for (const station of stations) {
    const task = tasksById.get(station.id);
    if (task?.status !== "completed") continue;
    const actual = observedMinutes(task);
    if (actual === null) continue;
    observedByRole.set(station.role, [...(observedByRole.get(station.role) ?? []), actual]);
    observedRatios.push(actual / seedMinutes(station.role));
  }
  const basis = observedRatios.length > 0 ? "observed" : "heuristic";
  // A single unusually fast or slow role cannot multiply every other role without bound.
  const globalFactor =
    observedRatios.length > 0 ? Math.min(3, Math.max(0.5, median(observedRatios))) : 1;
  const remainingById = new Map<string, number | null>();
  for (const station of stations) {
    const task = tasksById.get(station.id);
    if (task?.status === "completed") {
      remainingById.set(station.id, 0);
      continue;
    }
    if (task?.status === "failed" || task?.status === "canceled") {
      remainingById.set(station.id, null);
      continue;
    }
    const roleObservations = observedByRole.get(station.role);
    const baseline = roleObservations
      ? median(roleObservations)
      : seedMinutes(station.role) * globalFactor;
    const elapsed = elapsedMinutes(task, input.nowMs);
    remainingById.set(station.id, roundUpMinutes(Math.max(15, baseline - elapsed)));
  }
  const result: FactoryWorkEstimate = {
    overallMinutes: null,
    stations: stations.map((station) => {
      // The station's own working time so far, so a finished Floor can say how long it took.
      const spent = elapsedMinutes(tasksById.get(station.id), input.nowMs);
      return {
        id: station.id,
        remainingMinutes: remainingById.get(station.id) ?? null,
        ...(spent > 0 ? { spentMinutes: Math.max(1, Math.round(spent)) } : {}),
      };
    }),
    basis,
  };
  if (
    stations.length === 0 ||
    !Number.isInteger(input.maxConcurrentStations) ||
    input.maxConcurrentStations < 1 ||
    new Set(stations.map((station) => station.id)).size !== stations.length ||
    stations.some((station) => remainingById.get(station.id) === null)
  ) {
    return result;
  }
  const stationIds = new Set(stations.map((station) => station.id));
  if (
    stations.some((station) =>
      station.dependsOn.some(
        (dependency) => dependency !== "station_governor" && !stationIds.has(dependency),
      ),
    )
  ) {
    return result;
  }

  // Small station graphs permit a deterministic event simulation. Completed prerequisites
  // are already satisfied; concurrent started tasks receive the first available slots.
  const done = new Set(
    stations
      .filter((station) => tasksById.get(station.id)?.status === "completed")
      .map((s) => s.id),
  );
  const running = new Map<string, number>();
  let nowMinutes = 0;
  while (done.size < stations.length) {
    const ready = stations
      .filter(
        (station) =>
          !done.has(station.id) &&
          !running.has(station.id) &&
          station.dependsOn.every(
            (dependency) => done.has(dependency) || dependency === "station_governor",
          ),
      )
      .sort((left, right) => {
        const leftStarted = tasksById.get(left.id)?.status === "started" ? 1 : 0;
        const rightStarted = tasksById.get(right.id)?.status === "started" ? 1 : 0;
        return rightStarted - leftStarted;
      });
    for (const station of ready.slice(0, input.maxConcurrentStations - running.size)) {
      running.set(station.id, nowMinutes + (remainingById.get(station.id) ?? 0));
    }
    if (running.size === 0) return result;
    nowMinutes = Math.min(...running.values());
    for (const [id, finishAt] of running) {
      if (finishAt === nowMinutes) {
        running.delete(id);
        done.add(id);
      }
    }
  }
  return { ...result, overallMinutes: roundUpMinutes(nowMinutes) };
}

/**
 * Conditional station-run work if interrupted workers are retried. Failed or canceled work is
 * budgeted from a fresh role seed because partial output may not be reusable. This is not a
 * calendar completion estimate and does not restart or mutate the run.
 */
export function estimateRemainingBuildWork(input: FactoryEstimateInput): number | null {
  const retryTasks = input.tasks.map((task) =>
    task.status === "failed" || task.status === "canceled"
      ? { id: task.id, status: "queued" }
      : task,
  );
  return estimateFactoryWork({ ...input, tasks: retryTasks }).overallMinutes;
}
