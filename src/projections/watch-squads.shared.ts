import type { FactorySnapshot } from "./factory-snapshot.shared";
import { stationGoalHeading, GOVERNOR_GOAL } from "../harness/station-role.shared";

export type WatchTask = FactorySnapshot["watch"]["tasks"][number];
export type WatchSquadId = "control" | "shape" | "build" | "verify";

export const GOVERNOR_TASK_ID = "station_governor";

export const WATCH_SQUADS: ReadonlyArray<{ id: WatchSquadId; label: string }> = [
  { id: "control", label: "Control" },
  { id: "shape", label: "Shape" },
  { id: "build", label: "Build" },
  { id: "verify", label: "Verify" },
];

const ROLE_SQUAD: Record<string, WatchSquadId> = {
  governor: "control",
  discovery: "shape",
  research: "shape",
  design: "shape",
  approach: "shape",
  approachReview: "shape",
  architecture: "shape",
  architectureReview: "shape",
  implementation: "build",
  integration: "build",
  checking: "verify",
  documentation: "verify",
  handoff: "verify",
};

const STATION_PURPOSE: Readonly<Record<string, string>> = {
  governor: "Keeps the goal, scope, and independent review on track.",
  discovery: "Clarifies the outcome, constraints, and acceptance checks.",
  research: "Investigates alternatives and reusable components.",
  design: "Defines the experience within the product's design direction.",
  approach: "Plans a bounded path to the agreed outcome.",
  approachReview: "Reviews the plan against the agreed scope and acceptance checks.",
  architecture: "Defines the system boundaries and implementation contracts.",
  architectureReview: "Reviews architecture against the agreed constraints.",
  implementation: "Builds the agreed product scope.",
  integration: "Combines changes and runs the required checks.",
  checking: "Checks the running product against the agreed goal.",
  documentation: "Writes the run guide and project documentation.",
  handoff: "Prepares the handoff and checks readiness.",
};

/** Stable role purpose, not an inferred progress update or an abridged station charge. */
export function stationPurposeForRole(role: string, mode?: FactorySnapshot["mode"]): string {
  if (mode === "pull_request") {
    if (role === "discovery") return "Inspects the PR, its scope, and missing decisions.";
    if (role === "checking") return "Checks the diff, tests, and agreed PR scope.";
    if (role === "handoff") return "Checks readiness and prepares a PR review summary.";
  }
  return STATION_PURPOSE[role] ?? "Works within the approved station scope.";
}

export function squadForRole(role: string): WatchSquadId {
  return ROLE_SQUAD[role] ?? "build";
}

export function groupWatchTasks(tasks: readonly WatchTask[]): Record<WatchSquadId, WatchTask[]> {
  const grouped: Record<WatchSquadId, WatchTask[]> = {
    control: [],
    shape: [],
    build: [],
    verify: [],
  };
  for (const task of tasks) {
    grouped[squadForRole(task.role)].push(task);
  }
  return grouped;
}

/**
 * The Control lane (the PM who coordinates the run) appears when it needs the
 * user: a decision waiting, a provider wait, or a failure. While the run moves on
 * its own the coordinator stays out of the way; the user can still show it.
 */
export function controlLaneRequired(tasks: readonly WatchTask[]): boolean {
  return tasks.some((task) => task.status === "waiting" || task.status === "failed");
}

/** The lane board only shows teams that have an actual task in this Factory. */
export function visibleWatchSquadIds(
  grouped: Readonly<Record<WatchSquadId, readonly WatchTask[]>>,
  options: { showControl?: boolean } = {},
): WatchSquadId[] {
  const showControl = options.showControl ?? controlLaneRequired(grouped.control);
  return WATCH_SQUADS.filter(
    (squad) => grouped[squad.id].length > 0 && (squad.id !== "control" || showControl),
  ).map((squad) => squad.id);
}

export function unfinishedFloorTasks(tasks: readonly WatchTask[]): WatchTask[] {
  return tasks.filter((task) => task.status !== "completed" && task.status !== "canceled");
}

/** The coordinator routes work; it must not inflate delivery progress. */
export function workerStationTasks<T extends { role: string }>(tasks: readonly T[]): T[] {
  return tasks.filter((task) => task.role !== "governor");
}

export function workerStationsComplete(
  tasks: readonly { role: string; status: string }[],
): boolean {
  const workers = workerStationTasks(tasks);
  if (workers.length === 0) {
    return false;
  }
  return workers.every((task) => task.status === "completed");
}

type SeatLoop = "governor" | "creator" | "reviewer" | "support";

interface Seat {
  name: string;
  role: string;
  job: string;
  loop: SeatLoop;
}

const SEATS: Record<string, Seat> = {
  governor: {
    name: "PM Maya",
    role: "Governor",
    job: "Governor. Routes creators and reviewers.",
    loop: "governor",
  },
  discovery: {
    name: "Product Sam",
    role: "Product",
    job: "Creator. Writes the intent contract.",
    loop: "creator",
  },
  research: {
    name: "Researcher Jules",
    role: "Research",
    job: "Creator. Chooses components.",
    loop: "creator",
  },
  design: {
    name: "Designer Leah",
    role: "Designer",
    job: "Creator. Writes the experience.",
    loop: "creator",
  },
  approach: {
    name: "Approach Ren",
    role: "Approach",
    job: "Creator. Writes the plan.",
    loop: "creator",
  },
  approachReview: {
    name: "Reviewer Ari",
    role: "Approach review",
    job: "Reviewer. Sends the plan back to the creator until the quality bar is met.",
    loop: "reviewer",
  },
  architecture: {
    name: "CTO Owen",
    role: "CTO",
    job: "Creator. Writes the architecture contract.",
    loop: "creator",
  },
  architectureReview: {
    name: "Reviewer Quinn",
    role: "Architecture review",
    job: "Reviewer. Sends the contract back to the creator until the quality bar is met.",
    loop: "reviewer",
  },
  implementation: {
    name: "Creator Kai",
    role: "Implement",
    job: "Creator. Writes the product. Reviewer sends it back until quality holds.",
    loop: "creator",
  },
  integration: {
    name: "Integrator Kim",
    role: "Integrate",
    job: "Creator. Joins checked modules.",
    loop: "creator",
  },
  checking: {
    name: "Reviewer Noor",
    role: "Independent review",
    job: "Reviewer. Checks the creator. Below the bar, work goes back.",
    loop: "reviewer",
  },
  documentation: {
    name: "Writer Eden",
    role: "Documentation",
    job: "Creator. Writes OpenWiki pages.",
    loop: "creator",
  },
  handoff: {
    name: "Handoff Rio",
    role: "Handoff",
    job: "Working actions for the user.",
    loop: "support",
  },
};

export const WATCH_LOOP_LEAD =
  "PM Maya governs. Creators write. Reviewers check. Below the quality bar, work goes back to the creator.";

export function watchLead(
  preview: boolean,
  decision?: { question: string; whyNow?: string; id?: string } | null,
): string {
  if (preview) {
    return `Approve the team, then this Agent Squad runs. ${WATCH_LOOP_LEAD}`;
  }
  // FloorActionStrip / ApprovalBar under the Floor tabs owns pendingDecision copy.
  // Echoing it here (and again on the governor card) stacked the same Restart/Stop choice three times.
  if (decision?.id) {
    return WATCH_LOOP_LEAD;
  }
  if (decision) {
    return decision.whyNow
      ? `PM Maya: ${decision.question} ${decision.whyNow}`
      : `PM Maya: ${decision.question}`;
  }
  return WATCH_LOOP_LEAD;
}

export function labelForRole(role: string): string {
  return SEATS[role]?.role ?? role;
}

export function loopForRole(role: string): SeatLoop {
  return SEATS[role]?.loop ?? "support";
}

export function implementationModule(stationId: string): string | null {
  const prefix = "station_implementation_";
  if (!stationId.startsWith(prefix)) {
    return null;
  }
  const rest = stationId.slice(prefix.length).trim();
  if (!rest) {
    return null;
  }
  return rest.replace(/_/g, " ");
}

function titleModule(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "api") {
    return "API";
  }
  if (lower === "ui") {
    return "UI";
  }
  return name.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function seatForRole(role: string): Seat | null {
  return SEATS[role] ?? null;
}

// Names for a station whose role lists no one unused under "Inspired by", after the seat's
// own person.
const EXTRA_PERSON_NAMES = [
  "Ana",
  "Peter",
  "Lisa",
  "Ravi",
  "Mei",
  "Omar",
  "Sofia",
  "Dana",
  "Julie",
  "Leo",
  "Nora",
  "Iris",
  "Theo",
  "Mira",
  "Ivan",
  "Zoe",
  "Hugo",
  "Lena",
  "Amir",
  "Ines",
  "Noah",
  "Yuki",
  "Sara",
  "Tom",
  "Elif",
  "Paul",
  "Rosa",
  "Ben",
  "Asha",
  "Finn",
];

/** First names from a role's "Inspired by" line ("Kent Beck · Martin Fowler" → Kent, Martin). */
export function inspirationFirstNames(inspiration: string | null | undefined): string[] {
  return (inspiration ?? "")
    .split(/[·,;]/)
    .map((person) => person.trim().split(/\s+/)[0] ?? "")
    .filter((name) => /^\p{L}[\p{L}'-]*$/u.test(name));
}

/**
 * A person's name for each station, in plan order. A name already given (by the team or the
 * user) is kept and reserved. Otherwise a station takes the first unused first name from its
 * role's "Inspired by" line (Settings → Role prompts), so three Makers inspired by Kent Beck,
 * Martin Fowler and Jez Humble are Kent, Martin and Jez. A role with no one left falls back to
 * its seat's person (Creator Kai is Kai), then the next unused name. Stable for the same plan.
 * The name is a label on the Floor and the tab; it never enters the station's prompt.
 */
export function stationPersonNames(
  stations: readonly { role: string; givenName?: string | null; inspiration?: string | null }[],
): string[] {
  const used = new Set(
    stations.map((station) => station.givenName?.trim()).filter((name): name is string => !!name),
  );
  const seatTaken = new Set<string>();
  let pool = 0;
  const next = (): string => {
    while (pool < EXTRA_PERSON_NAMES.length && used.has(EXTRA_PERSON_NAMES[pool]!)) pool += 1;
    const name = EXTRA_PERSON_NAMES[pool] ?? `Station ${String(pool + 1)}`;
    pool += 1;
    used.add(name);
    return name;
  };
  return stations.map((station) => {
    const given = station.givenName?.trim();
    if (given) return given;
    const inspired = inspirationFirstNames(station.inspiration).find((name) => !used.has(name));
    if (inspired) {
      used.add(inspired);
      return inspired;
    }
    const seatPerson = seatForRole(station.role)?.name.split(" ").at(-1);
    if (seatPerson && !seatTaken.has(station.role) && !used.has(seatPerson)) {
      seatTaken.add(station.role);
      used.add(seatPerson);
      return seatPerson;
    }
    return next();
  });
}

/** An agent's tab title: the station's person, then its role ("Kai · Maker"). */
export function stationAgentTitle(personName: string | undefined, roleName: string): string {
  const person = personName?.trim();
  return person && person !== roleName ? `${person} · ${roleName}` : roleName;
}

export function displayNameForStation(role: string, stationId: string): string {
  const seat = seatForRole(role);
  const base = seat?.name ?? labelForRole(role);
  const moduleName = implementationModule(stationId);
  if (role === "implementation" && moduleName) {
    return `${base} · ${titleModule(moduleName)}`;
  }
  return base;
}

export function displayNameForTask(task: WatchTask): string {
  const seat = seatForRole(task.role);
  const label = task.label.trim();
  // Ledgers often store the role title ("Governor") as label — prefer the seat name (PM Maya).
  if (seat && (label === "" || label === task.role || label === seat.role)) {
    return displayNameForStation(task.role, task.id);
  }
  if (label && label !== task.role) {
    return label;
  }
  return displayNameForStation(task.role, task.id);
}

export function roleLineForTask(task: WatchTask): string {
  return stationGoalHeading(task.role, task.id)?.replace(/ goal$/, "") ?? labelForRole(task.role);
}

export function floorChargeBody(instructions: string): string {
  return instructions.replace(/\s*Tick the ## Checklist on .* as items land\.?\s*$/i, "").trim();
}

export function jobForRole(task: WatchTask): string {
  const heading = stationGoalHeading(task.role, task.id) ?? `${labelForRole(task.role)} goal`;
  const body = task.instructions?.trim()
    ? floorChargeBody(task.instructions)
    : task.role === "governor"
      ? GOVERNOR_GOAL
      : fallbackJobForRole(task);
  return `${heading}\n${body}`;
}

function fallbackJobForRole(task: WatchTask): string {
  const moduleName = implementationModule(task.id);
  const seat = seatForRole(task.role);
  if (task.role === "implementation" && moduleName) {
    const lower = moduleName.toLowerCase();
    if (lower === "api") {
      return "Creator. Writes the API. Reviewer sends it back until quality holds.";
    }
    if (lower === "ui") {
      return "Creator. Writes the UI. Reviewer sends it back until quality holds.";
    }
    return `Creator. Writes ${moduleName}. Reviewer sends it back until quality holds.`;
  }
  return seat?.job ?? displayNameForTask(task);
}

export function providerVendor(provider: string | undefined): string {
  if (!provider) {
    return "unassigned";
  }
  const slash = provider.indexOf("/");
  return slash === -1 ? provider : provider.slice(0, slash);
}

export function hostLabel(provider: string | undefined): string {
  const vendor = providerVendor(provider);
  if (vendor === "claude") {
    return "Claude";
  }
  if (vendor === "codex") {
    return "Codex";
  }
  if (vendor === "cursor") {
    return "Cursor";
  }
  if (vendor === "opencode") {
    return "OpenCode";
  }
  return vendor;
}

export function modelLine(provider: string | undefined): string {
  if (!provider || provider === "unassigned") {
    return "unassigned";
  }
  const slash = provider.indexOf("/");
  const host = hostLabel(provider);
  if (slash === -1) {
    return host;
  }
  const model = provider.slice(slash + 1).trim();
  if (!model) {
    return host;
  }
  return `${host} ${model}`;
}

export function makerHostLabel(provider: string | undefined): string {
  const label = hostLabel(provider);
  if (label === "Claude" || label === "Codex" || label === "Cursor") {
    return label;
  }
  return "Maker";
}

export function providerLine(provider: string | undefined): string {
  return hostLabel(provider);
}

export function watchTaskProviderLabel(task: WatchTask): string {
  if (task.role === "governor" && !task.agentId) {
    return "Factory control";
  }
  return hostLabel(task.provider);
}

export function labelForFact(status: WatchTask["status"]): string {
  switch (status) {
    case "accepted":
      return "planned";
    case "queued":
      return "queued";
    case "started":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    case "checkpointed":
      return "checkpointed";
  }
}

export function verificationLabelForTask(status: WatchTask["status"]): "verified" | "not verified" {
  return status === "completed" ? "verified" : "not verified";
}

export function termForTask(task: WatchTask): string {
  if (taskNeedsPermission(task)) {
    return "Needs permission";
  }
  if (task.status === "started") {
    switch (task.agentActivity) {
      case "running":
        return "live";
      case "initializing":
        return "Starting";
      case "idle":
      case "finished":
        return "No agent turn running";
      case "closed":
        return "Agent closed";
      case "missing":
        return "No active agent";
      case "error":
        return "Agent error";
      default:
        return "Status unavailable";
    }
  }
  if (task.status === "completed") {
    return "done";
  }
  return labelForFact(task.status);
}

/** Governor chrome uses engine-control verbs, not Maker/Checker worker labels. */
export function governorControlLabel(statusLabel: string): string {
  if (statusLabel === "working") return "running";
  if (statusLabel === "done") return "completed";
  return statusLabel;
}

export function terminalStatusForTask(task: WatchTask, preview: boolean): string {
  if (preview) {
    return "planned";
  }
  if (taskNeedsPermission(task)) {
    return "needs permission";
  }
  if (isWorkingTask(task)) {
    return "working";
  }
  if (task.status === "started") {
    switch (task.agentActivity) {
      case "initializing":
        return "Starting";
      case "idle":
      case "finished":
        return "Awaiting result";
      case "closed":
      case "missing":
        return "Not running";
      case "error":
        return "Agent error";
      default:
        return "Status unavailable";
    }
  }
  return labelForFact(task.status);
}

export type WatchTaskControlState = "pausing" | "paused" | null | undefined;

export interface WatchTaskPresentation {
  statusLabel: string;
  footerLabel: string;
  live: boolean;
}

export interface WatchPresentationContext {
  providerStalled?: boolean;
}

function controlStateClearsLive(controlState: WatchTaskControlState): boolean {
  return controlState === "pausing" || controlState === "paused";
}

export function watchTaskPresentation(
  task: WatchTask,
  preview: boolean,
  restartCheckpoint: boolean,
  engineAttached = true,
  controlState: WatchTaskControlState = undefined,
  context: WatchPresentationContext = {},
): WatchTaskPresentation {
  if (preview) {
    return { statusLabel: "planned", footerLabel: "planned", live: false };
  }
  if (engineAttached === false) {
    if (
      context.providerStalled &&
      task.id === GOVERNOR_TASK_ID &&
      task.role === "governor" &&
      task.status === "waiting"
    ) {
      return { statusLabel: "waiting", footerLabel: termForTask(task), live: false };
    }
    // Without a station agent, queued work has no owner to detach from.
    if (
      task.role !== "governor" &&
      !task.agentId &&
      (task.status === "accepted" || task.status === "queued" || task.status === "waiting")
    ) {
      const label = labelForFact(task.status);
      return { statusLabel: label, footerLabel: label, live: false };
    }
    // Detached running Floor: never paint WORKING/live — sidebar is Paused.
    // Toolbar owns Resume Factory; card footers stay quiet (no CTA echo).
    if (
      task.status === "started" ||
      task.status === "waiting" ||
      task.status === "queued" ||
      task.status === "accepted"
    ) {
      return { statusLabel: "detached", footerLabel: "not attached", live: false };
    }
  }
  if (restartCheckpoint && task.status === "started") {
    return { statusLabel: "paused", footerLabel: "ready to resume", live: false };
  }
  // Align with occupiesLiveWorkerSlot: pause clears the parallel slot, so Floor
  // must not keep painting WORKING while the sidebar is already under Paused.
  if (controlStateClearsLive(controlState) && task.status === "started") {
    return {
      statusLabel: controlState === "pausing" ? "pausing" : "paused",
      footerLabel: controlState === "pausing" ? "pausing" : "ready to resume",
      live: false,
    };
  }
  if (task.status === "canceled") {
    return { statusLabel: "stopped", footerLabel: "Stopped", live: false };
  }
  const statusLabel = terminalStatusForTask(task, false);
  return {
    statusLabel: task.role === "governor" ? governorControlLabel(statusLabel) : statusLabel,
    footerLabel: termForTask(task),
    live: isWorkingTask(task, controlState),
  };
}

export interface WatchHeaderPresentation {
  count: number;
  label: string;
  live: boolean;
}

export type WatchControlStateByStation = ReadonlyMap<string, WatchTaskControlState>;

export function watchHeaderPresentation(
  tasks: readonly WatchTask[],
  restartCheckpoint: boolean,
  activeStationId?: string | null,
  engineAttached = true,
  controlStates?: WatchControlStateByStation,
  context: WatchPresentationContext = {},
): WatchHeaderPresentation {
  const controlFor = (task: WatchTask): WatchTaskControlState => controlStates?.get(task.id);
  if (context.providerStalled && !restartCheckpoint) {
    const stations = workerStationTasks(tasks);
    const completed = stations.filter((task) => task.status === "completed").length;
    return {
      count: 0,
      label:
        stations.length === 0
          ? "No worker stations planned"
          : `${String(completed)} of ${String(stations.length)} stations done`,
      live: false,
    };
  }
  if (engineAttached === false && !restartCheckpoint) {
    const stations = workerStationTasks(tasks);
    const completed = stations.filter((task) => task.status === "completed").length;
    const allWorkersDone = stations.length > 0 && completed === stations.length;
    let progress = `${String(completed)} of ${String(stations.length)} stations done · detached`;
    if (stations.length === 0) {
      progress = "Workers are not attached";
    } else if (allWorkersDone) {
      progress = `${String(completed)} of ${String(stations.length)} stations done`;
    }
    return {
      count: 0,
      // Toolbar owns Resume Factory — header stays progress-only (same pattern as Stopped strip).
      label: progress,
      live: false,
    };
  }
  const count = restartCheckpoint
    ? workerStationTasks(tasks).filter((task) => task.status === "started").length
    : workingTaskCount(tasks, controlStates);
  if (restartCheckpoint) {
    if (count === 0) {
      // FloorActionStrip owns the Restart CTA — Watch toolbar stays progress-only.
      return { count, label: "Factory stopped", live: false };
    }
    return {
      count,
      label:
        count === 1 ? "1 station ready to resume" : `${String(count)} stations ready to resume`,
      live: false,
    };
  }

  const stations = workerStationTasks(tasks);
  if (stations.length === 0) {
    return { count, label: "No worker stations planned", live: false };
  }
  const completed = stations.filter((task) => task.status === "completed").length;
  const progress = `${String(completed)} of ${String(stations.length)} stations done`;
  const needsPermission = tasks.find(taskNeedsPermission);
  if (needsPermission) {
    const working = count > 0 ? ` · ${String(count)} working` : "";
    return {
      count,
      label: `${progress} · ${displayNameForTask(needsPermission)} needs permission${working}`,
      live: false,
    };
  }
  const active =
    stations.find((task) => task.id === activeStationId && isWorkingTask(task, controlFor(task))) ??
    stations.find((task) => isWorkingTask(task, controlFor(task)));
  if (active) {
    const extra = count > 1 ? ` + ${String(count - 1)} more` : "";
    return {
      count,
      label: `${progress} · ${displayNameForTask(active)} working${extra}`,
      live: true,
    };
  }
  const pausedLive =
    stations.find(
      (task) =>
        task.status === "started" &&
        controlStateClearsLive(controlFor(task)) &&
        !taskNeedsPermission(task),
    ) ?? null;
  if (pausedLive) {
    const state = controlFor(pausedLive);
    return {
      count: 0,
      label: `${progress} · ${displayNameForTask(pausedLive)} ${state === "pausing" ? "pausing" : "paused"}`,
      live: false,
    };
  }
  const waiting = stations.find((task) => task.status === "waiting");
  if (waiting) {
    const governor = tasks.find((task) => task.role === "governor");
    const why =
      governor &&
      (governor.agentActivity === "idle" ||
        governor.agentActivity === "finished" ||
        governor.agentActivity === "missing")
        ? "waiting on Governor — Inspect Sam or send a message"
        : "waiting — Inspect the station or Resume if detached";
    return {
      count,
      label: `${progress} · ${displayNameForTask(waiting)} ${why}`,
      live: false,
    };
  }
  const unresolved =
    stations.find((task) => task.status === "started") ??
    stations.find((task) => task.status === "failed") ??
    stations.find((task) => task.status === "queued") ??
    stations.find((task) => task.status === "accepted") ??
    stations.find((task) => task.status === "canceled");
  return {
    count,
    label: unresolved
      ? `${progress} · ${displayNameForTask(unresolved)} ${terminalStatusForTask(unresolved, false)}`
      : progress,
    live: false,
  };
}

export function workingTaskCount(
  tasks: readonly WatchTask[],
  controlStates?: WatchControlStateByStation,
): number {
  return tasks.filter(
    (task) => task.role !== "governor" && isWorkingTask(task, controlStates?.get(task.id)),
  ).length;
}

export function workingCountLabel(tasks: readonly WatchTask[]): string {
  return watchHeaderPresentation(tasks, false).label;
}

export function handoffForTask(task: WatchTask, tasks: readonly WatchTask[]): string {
  const self = displayNameForTask(task);
  if (task.dependsOn.length === 0) {
    return self;
  }
  const upstream = task.dependsOn.map((id) => {
    const found = tasks.find((item) => item.id === id);
    if (!found) {
      return id;
    }
    return displayNameForTask(found);
  });
  return `${upstream.join(" → ")} → ${self}`;
}

export function isWorkingTask(
  task: WatchTask,
  controlState: WatchTaskControlState = undefined,
): boolean {
  if (controlStateClearsLive(controlState)) {
    return false;
  }
  return (
    task.status === "started" && task.agentActivity === "running" && !taskNeedsPermission(task)
  );
}

export function taskNeedsPermission(task: WatchTask): boolean {
  return (
    task.status === "started" &&
    (task.agentActivity === "permission" || task.attentionReason === "permission")
  );
}

export function isWaitingTask(task: WatchTask): boolean {
  return task.status === "waiting" || task.status === "accepted" || task.status === "queued";
}
