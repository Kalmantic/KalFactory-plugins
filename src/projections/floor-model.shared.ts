/**
 * The Floor's model: steps for time (the stack) and for status and plan (the
 * ribbon), read from whatever a run saved.
 *
 * Runs written by older versions, half-written snapshots and unknown fields
 * all have to open. Every read here is optional with a default, nothing
 * throws, and a station the Floor cannot place still shows up in a step of its
 * own. A Floor that cannot be read is an empty Floor, never a crash.
 */

import type { StationProgressCount } from "./station-plan.shared";

export type FloorStationState = "pending" | "working" | "waiting" | "done" | "failed";

export interface FloorStation {
  id: string;
  /** Who: the team member's name when the template gives one, else the station label. */
  name: string;
  label: string;
  role: string;
  state: FloorStationState;
  /** The words the Floor shows for this state, e.g. "Working", "Needs you". */
  stateLabel: string;
  provider: string | null;
  /** How many times this station has run; above 1 means it was sent back. */
  rounds: number;
  minutesLeft: number | null;
  /** Working time spent so far; null when the run recorded none. */
  minutesSpent: number | null;
  receivedContext: boolean;
  /** The station's recorded plan, counted: "3 of 7", and the step in progress. */
  progress?: StationProgressCount;
  /** The station's raw task, handed back when the user opens it. */
  source: unknown;
}

export interface FloorStep {
  index: number;
  title: string;
  state: FloorStationState;
  stations: FloorStation[];
  /** Remaining minutes for this step: its slowest station. */
  minutesLeft: number | null;
  /** The longest station's working time: stations in one step work side by side. */
  minutesSpent: number | null;
}

export interface FloorModel {
  steps: FloorStep[];
  /** The coordinator, shown only when it needs the user. */
  coordinator: FloorStation | null;
  done: number;
  total: number;
  minutesLeft: number | null;
  /** Steps run one after another, so the run took the sum of its steps. Null when unknown. */
  minutesSpent: number | null;
  /** When the estimate was made, so a stale one is said to be stale. */
  estimatedAt: string | null;
  /** The station whose work is being redone, if any: "round 3 of Checker". */
  rework: { label: string; rounds: number } | null;
}

export interface FloorPresentation {
  /** Status words the Floor already computes for a task (keeps one source of truth). */
  stateLabel: string;
  tone: "success" | "warning" | "danger" | "neutral";
  /** A state the screen knows better than the task status, e.g. a station held by Pause. */
  state?: FloorStationState;
  /** The station's recorded plan, counted; absent when it recorded none. */
  progress?: StationProgressCount | null;
}

const COORDINATOR_ROLES = new Set(["governor"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stateFor(
  rawStatus: string | null,
  presentation: FloorPresentation | undefined,
): FloorStationState {
  if (rawStatus === "completed") return "done";
  // A canceled station was stopped on purpose (Stop, a restart): calm, not a failure to act on.
  if (rawStatus === "canceled") return "pending";
  if (presentation?.tone === "danger" || rawStatus === "failed") return "failed";
  if (presentation?.tone === "warning") return "waiting";
  if (rawStatus === "started" || rawStatus === "waiting" || presentation?.tone === "success")
    return "working";
  return "pending";
}

const DEFAULT_LABEL: Record<FloorStationState, string> = {
  pending: "Queued",
  working: "Working",
  waiting: "Needs you",
  done: "Done",
  failed: "Stopped",
};

function stepState(stations: readonly FloorStation[]): FloorStationState {
  if (stations.some((station) => station.state === "failed")) return "failed";
  if (stations.some((station) => station.state === "waiting")) return "waiting";
  if (stations.some((station) => station.state === "working")) return "working";
  if (stations.length > 0 && stations.every((station) => station.state === "done")) return "done";
  return "pending";
}

/**
 * @param snapshot a Factory snapshot of any version (or anything at all)
 * @param presentations status words per station id, from the Floor's existing presentation
 */
export function projectFloorModel(
  snapshot: unknown,
  presentations: ReadonlyMap<string, FloorPresentation> = new Map(),
): FloorModel {
  const root = record(snapshot);
  const watch = record(root.watch);
  const estimate = record(root.workEstimate);
  const remaining = new Map<string, number | null>();
  const spent = new Map<string, number>();
  for (const entry of list(estimate.stations)) {
    const row = record(entry);
    const id = text(row.id);
    if (!id) continue;
    remaining.set(id, typeof row.remainingMinutes === "number" ? row.remainingMinutes : null);
    if (typeof row.spentMinutes === "number") spent.set(id, row.spentMinutes);
  }
  const rounds = new Map<string, number>();
  for (const span of list(watch.spans)) {
    const id = text(record(span).stationId);
    if (id) rounds.set(id, (rounds.get(id) ?? 0) + 1);
  }
  const received = new Set<string>();
  for (const handoff of list(watch.handoffs)) {
    const id = text(record(handoff).targetStationId);
    if (id) received.add(id);
  }

  const seen = new Set<string>();
  const stations: Array<FloorStation & { dependsOn: string[] }> = [];
  for (const entry of list(watch.tasks)) {
    const task = record(entry);
    const id = text(task.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const role = text(task.role) ?? "station";
    const rawStatus = text(task.status);
    const presentation = presentations.get(id);
    const permission = task.attentionReason === "permission" || task.agentActivity === "permission";
    const state = permission
      ? "waiting"
      : rawStatus === "completed"
        ? "done"
        : (presentation?.state ?? stateFor(rawStatus, presentation));
    const label = text(task.label) ?? role;
    stations.push({
      id,
      name: text(record(task.identity).name) ?? label,
      label,
      role,
      state,
      stateLabel: permission
        ? "Needs your permission"
        : (presentation?.stateLabel ?? DEFAULT_LABEL[state]),
      provider: text(task.provider),
      rounds: Math.max(1, rounds.get(id) ?? 1),
      minutesLeft: state === "done" ? 0 : (remaining.get(id) ?? null),
      minutesSpent: spent.get(id) ?? null,
      receivedContext: received.has(id),
      ...(presentation?.progress ? { progress: presentation.progress } : {}),
      source: entry,
      dependsOn: list(task.dependsOn).filter((value): value is string => typeof value === "string"),
    });
  }

  const coordinatorStation =
    stations.find((station) => COORDINATOR_ROLES.has(station.role)) ?? null;
  const workers = stations.filter((station) => !COORDINATOR_ROLES.has(station.role));
  const byId = new Map(workers.map((station) => [station.id, station]));

  // A station's step is its dependency depth among workers. Cycles and unknown
  // dependencies cannot break it: a station already on the path counts as depth 0.
  const depth = new Map<string, number>();
  const depthOf = (station: (typeof workers)[number], path: Set<string>): number => {
    const known = depth.get(station.id);
    if (known !== undefined) return known;
    if (path.has(station.id)) return 0;
    path.add(station.id);
    const parents = station.dependsOn
      .map((id) => byId.get(id))
      .filter((parent) => parent !== undefined);
    const value = parents.length
      ? 1 + Math.max(...parents.map((parent) => depthOf(parent, path)))
      : 0;
    path.delete(station.id);
    depth.set(station.id, value);
    return value;
  };
  const grouped = new Map<number, FloorStation[]>();
  for (const station of workers) {
    const level = depthOf(station, new Set());
    const { dependsOn: _dependsOn, ...floorStation } = station;
    grouped.set(level, [...(grouped.get(level) ?? []), floorStation]);
  }

  const steps = [...grouped.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, members], index): FloorStep => {
      const known = members
        .map((station) => station.minutesLeft)
        .filter((value): value is number => value !== null);
      const spentKnown = members
        .map((station) => station.minutesSpent)
        .filter((value): value is number => value !== null);
      return {
        index,
        title: stepTitle(members),
        state: stepState(members),
        stations: members,
        minutesLeft: known.length ? Math.max(...known) : null,
        minutesSpent: spentKnown.length ? Math.max(...spentKnown) : null,
      };
    });

  const reworked = workers
    .filter((station) => station.rounds > 1 && station.state !== "done")
    .sort((left, right) => right.rounds - left.rounds)[0];
  const coordinator =
    coordinatorStation &&
    (coordinatorStation.state === "waiting" || coordinatorStation.state === "failed")
      ? (({ dependsOn: _dependsOn, ...rest }) => rest)(coordinatorStation)
      : null;

  return {
    steps,
    coordinator,
    done: workers.filter((station) => station.state === "done").length,
    total: workers.length,
    // A stopped or detached run has no live estimate, only what is left if it resumes.
    minutesLeft:
      typeof estimate.overallMinutes === "number"
        ? estimate.overallMinutes
        : typeof estimate.remainingIfResumedMinutes === "number"
          ? estimate.remainingIfResumedMinutes
          : null,
    minutesSpent: steps.some((step) => step.minutesSpent !== null)
      ? steps.reduce((sum, step) => sum + (step.minutesSpent ?? 0), 0)
      : null,
    estimatedAt: text(estimate.calculatedAt),
    rework: reworked ? { label: reworked.label, rounds: reworked.rounds } : null,
  };
}

/** One station: its label. Several of one kind ("Checker 1", "Checker 2"): that kind. Else a count. */
function stepTitle(members: readonly FloorStation[]): string {
  if (members.length === 1) return members[0]!.label;
  const kinds = new Set(members.map((station) => station.label.replace(/\s+\d+$/, "")));
  return kinds.size === 1 ? [...kinds][0]! : `${String(members.length)} stations`;
}

/** "estimated 12 min ago" once an estimate is older than five minutes. */
export function estimateAge(estimatedAt: string | null, now: number = Date.now()): string | null {
  if (!estimatedAt) return null;
  const at = Date.parse(estimatedAt);
  if (Number.isNaN(at)) return null;
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 5) return null;
  return minutes < 90
    ? `estimated ${minutes} min ago`
    : `estimated ${Math.round(minutes / 60)} h ago`;
}
