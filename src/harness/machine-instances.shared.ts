import type { FactoryStatus } from "../contracts.shared";
import type { ProviderModelRef } from "../ids.shared";
import {
  bindingProvider,
  compareFactoryMakerBindings,
  selectLiveMaker,
} from "./factory-pool.shared";
import { customerGoal } from "../projections/factory-knowledge.shared";
import { GOVERNOR_TASK_ID, workerStationsComplete } from "../projections/watch-squads.shared";

export const MAX_PARALLEL_FACTORY_INSTANCES = 4;
export const DEFAULT_PARALLEL_FACTORY_INSTANCES = 1;

export const PARALLEL_INSTANCE_LIMIT_MESSAGE =
  "This machine already has the maximum number of Factories running. Raise the limit in Settings → Factory, or wait for one to finish.";

const FACTORY_SLUG_RE = /^factory-\d{8}-\d{4}-[a-z0-9]+$/;
// A pull-request run works in `owned-review-workspaces/<digest>/tree`; "tree" names nothing.
const OWNED_REVIEW_TREE_RE = /[\\/]owned-review-workspaces[\\/][^\\/]+[\\/]tree$/;
const OCCUPYING_LABEL_MAX = 48;

export function occupyingFactoryLabel(input: { cwd: string; goal: string }): string {
  const trimmed = input.cwd.replace(/[\\/]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  if (base.length > 0 && !FACTORY_SLUG_RE.test(base) && !OWNED_REVIEW_TREE_RE.test(trimmed)) {
    return base;
  }
  const goal = customerGoal(input.goal).split("\n")[0]?.trim() ?? "";
  if (goal.length === 0) {
    return "Factory";
  }
  if (goal.length <= OCCUPYING_LABEL_MAX) {
    return goal;
  }
  return `${goal.slice(0, OCCUPYING_LABEL_MAX - 1)}…`;
}

export function parallelInstanceLimitMessage(names: readonly string[]): string {
  // Runs in one project share its name: three of them read "3 Test runs", not "Test".
  const counts = new Map<string, number>();
  for (const name of names) {
    if (name.trim().length > 0) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) {
    return PARALLEL_INSTANCE_LIMIT_MESSAGE;
  }
  const listed = joinOccupyingNames(
    [...counts].map(([name, count]) => (count > 1 ? `${String(count)} ${name} runs` : name)),
  );
  if (counts.size === 1 && counts.values().next().value === 1) {
    return `${listed} is running. Stop it, or raise the limit in Settings → Factory.`;
  }
  return `${listed} are running. Stop one, or raise the limit in Settings → Factory.`;
}

function joinOccupyingNames(names: readonly string[]): string {
  if (names.length === 1) {
    return names[0] ?? "Factory";
  }
  if (names.length === 2) {
    return `${names[0]} and ${names[1]}`;
  }
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export interface OccupyingFactory {
  factoryId: string;
  workspaceId: string | null;
  cwd: string;
  status: FactoryStatus;
  name: string;
  maker: ProviderModelRef | null;
  occupiesSlot: boolean;
}

export interface FactorySlot {
  makerProvider: ProviderModelRef | null;
  checkerProvider: ProviderModelRef | null;
}

/**
 * How much Factory agents may do without asking. `full` (the default) runs each
 * provider in its no-prompt mode; `scoped` approves file work inside the run's
 * folder and asks for shell, network and anything outside it.
 */
export type FactoryAgentAccess = "full" | "scoped";
/** The thinking level every Factory agent starts with, unless a run picks its own. */
export type FactoryThinkingDefault = "medium" | "high" | "max";

export const FACTORY_AGENT_ACCESS_VALUES: readonly FactoryAgentAccess[] = ["full", "scoped"];
export const FACTORY_THINKING_VALUES: readonly FactoryThinkingDefault[] = ["medium", "high", "max"];

/** What slot assignment reads; the access and thinking defaults do not affect it. */
export type MachineSlotSettings = Pick<MachineSettings, "maxParallelInstances" | "slots">;

export interface MachineSettings {
  maxParallelInstances: number;
  slots: FactorySlot[];
  agentAccess: FactoryAgentAccess;
  thinking: FactoryThinkingDefault;
  /** The user has been told what full access means; the notice is not shown again. */
  accessNoticeSeen: boolean;
}

export interface LiveFactoryBinding {
  provider: ProviderModelRef;
  independenceClass: string;
}

export interface OccupancyTask {
  id?: string;
  role?: string;
  status: string;
  controlState?: string | null;
}

const OCCUPYING_STATUSES = new Set([
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
]);

const RELEASED_STATUSES = new Set([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
  "failed",
  "archived",
]);

export function defaultMachineSettings(): MachineSettings {
  return {
    maxParallelInstances: DEFAULT_PARALLEL_FACTORY_INSTANCES,
    slots: [emptySlot()],
    agentAccess: "full",
    thinking: "high",
    accessNoticeSeen: false,
  };
}

export function emptySlot(): FactorySlot {
  return { makerProvider: null, checkerProvider: null };
}

export function clampParallelInstances(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_PARALLEL_FACTORY_INSTANCES;
  }
  return Math.min(
    MAX_PARALLEL_FACTORY_INSTANCES,
    Math.max(DEFAULT_PARALLEL_FACTORY_INSTANCES, Math.trunc(value)),
  );
}

export function normalizeMachineSettings(input: unknown): MachineSettings {
  const record = asRecord(input);
  const max = clampParallelInstances(
    typeof record?.maxParallelInstances === "number"
      ? record.maxParallelInstances
      : DEFAULT_PARALLEL_FACTORY_INSTANCES,
  );
  const rawSlots = Array.isArray(record?.slots) ? record.slots : [];
  const slots: FactorySlot[] = [];
  for (let index = 0; index < max; index += 1) {
    slots.push(normalizeSlot(rawSlots[index]));
  }
  return {
    maxParallelInstances: max,
    slots,
    agentAccess: FACTORY_AGENT_ACCESS_VALUES.includes(record?.agentAccess as FactoryAgentAccess)
      ? (record?.agentAccess as FactoryAgentAccess)
      : "full",
    thinking: FACTORY_THINKING_VALUES.includes(record?.thinking as FactoryThinkingDefault)
      ? (record?.thinking as FactoryThinkingDefault)
      : "high",
    accessNoticeSeen: record?.accessNoticeSeen === true,
  };
}

export function occupancyRole(task: OccupancyTask): string {
  if (task.role && task.role.length > 0) {
    return task.role;
  }
  if (task.id === GOVERNOR_TASK_ID) {
    return "governor";
  }
  return "implementation";
}

export function occupancyWorkerIsActive(task: OccupancyTask): boolean {
  if (occupancyRole(task) === "governor") {
    return false;
  }
  if (
    task.status === "completed" ||
    task.status === "canceled" ||
    task.status === "failed" ||
    task.status === "paused"
  ) {
    return false;
  }
  if (task.controlState === "paused" || task.controlState === "pausing") {
    return false;
  }
  return (
    task.status === "started" ||
    task.status === "queued" ||
    task.status === "waiting" ||
    task.status === "accepted"
  );
}

export function occupiesParallelSlot(input: {
  status: string;
  tasks?: readonly OccupancyTask[];
}): boolean {
  if (input.status !== "running") {
    return false;
  }
  const tasks = input.tasks ?? [];
  if (tasks.length === 0) {
    return false;
  }
  if (
    workerStationsComplete(
      tasks.map((task) => ({ role: occupancyRole(task), status: task.status })),
    )
  ) {
    return false;
  }
  return tasks.some((task) => occupancyWorkerIsActive(task));
}

/** A parallel slot is only occupied by an attached running engine. */
export function occupiesAttachedSlot(input: {
  status: string;
  tasks?: readonly OccupancyTask[];
  engineAttached: boolean;
}): boolean {
  return input.engineAttached && occupiesParallelSlot(input);
}

const LIVE_WORKER_AGENT_STATUSES = new Set(["running", "initializing"]);

/** Host `running` plus a pending permission is a wait, not a live worker. */
export function occupancyAgentStatus(agent: {
  status?: string | null;
  attentionReason?: string | null;
  pendingPermissions?: unknown;
}): string {
  if (agent.attentionReason === "permission") {
    return "permission";
  }
  if (Array.isArray(agent.pendingPermissions) && agent.pendingPermissions.length > 0) {
    return "permission";
  }
  return typeof agent.status === "string" && agent.status.length > 0 ? agent.status : "idle";
}

/** Overlay started-tasks are not enough when the host workers are idle or closed. */
export function occupiesLiveWorkerSlot(input: {
  status: string;
  tasks?: readonly OccupancyTask[];
  engineAttached: boolean;
  agentStatuses?: readonly string[] | null;
}): boolean {
  if (!occupiesAttachedSlot(input)) {
    return false;
  }
  if (input.agentStatuses == null) {
    return true;
  }
  return input.agentStatuses.some((status) => LIVE_WORKER_AGENT_STATUSES.has(status));
}

/** Live Floors the sidebar can group. Slot occupancy is `occupiesAttachedSlot` only. */
export function listsLiveFactory(input: {
  status: string;
  tasks?: readonly OccupancyTask[];
}): boolean {
  if (RELEASED_STATUSES.has(input.status) || !OCCUPYING_STATUSES.has(input.status)) {
    return false;
  }
  if (input.status === "running") {
    const tasks = input.tasks ?? [];
    if (tasks.length === 0) {
      return true;
    }
    return !workerStationsComplete(
      tasks.map((task) => ({ role: occupancyRole(task), status: task.status })),
    );
  }
  return true;
}

export function suggestFactorySlots(input: {
  max: number;
  existing: readonly FactorySlot[];
  live: readonly LiveFactoryBinding[];
}): FactorySlot[] {
  const max = clampParallelInstances(input.max);
  const slots: FactorySlot[] = [];
  const usedClasses: string[] = [];
  for (let index = 0; index < max; index += 1) {
    const existing = input.existing[index];
    if (existing) {
      slots.push({
        makerProvider: existing.makerProvider,
        checkerProvider: existing.checkerProvider,
      });
      const makerClass = classFor(existing.makerProvider, input.live);
      if (makerClass) {
        usedClasses.push(makerClass);
      }
      continue;
    }
    const maker = firstUnusedClassBinding(input.live, usedClasses);
    const makerClass = maker ? maker.independenceClass : null;
    if (makerClass) {
      usedClasses.push(makerClass);
    }
    const checker = makerClass ? otherClassBinding(input.live, makerClass) : null;
    slots.push({
      makerProvider: maker?.provider ?? null,
      checkerProvider: checker?.provider ?? null,
    });
  }
  return slots;
}

export const PINNED_INDEPENDENT_CHECKER_UNAVAILABLE_MESSAGE =
  "The pinned Checker is not available as an independent provider.";

export function independentPinnedCheckerMissing(input: {
  settings: MachineSlotSettings;
  assignedChecker: ProviderModelRef | null;
}): boolean {
  const settings = normalizeMachineSettings(input.settings);
  return settings.slots.some((slot) => Boolean(slot.checkerProvider)) && !input.assignedChecker;
}

export function assignInstanceBindings(input: {
  settings: MachineSlotSettings;
  automatic: readonly LiveFactoryBinding[];
  eligible: readonly LiveFactoryBinding[];
  occupyingMakers: readonly ProviderModelRef[];
  requestedMaker?: ProviderModelRef | null;
  requestedChecker?: ProviderModelRef | null;
}): { maker: ProviderModelRef | null; checker: ProviderModelRef | null } {
  const settings = normalizeMachineSettings(input.settings);
  const all = [
    ...input.eligible,
    ...input.automatic.filter(
      (candidate) => !input.eligible.some((row) => row.provider === candidate.provider),
    ),
  ];
  const occupyingClasses = new Set(
    input.occupyingMakers
      .map((maker) => classFor(maker, all) ?? bindingProvider(maker))
      .filter((value) => value.length > 0),
  );
  const slot = pickSlot(settings, input.occupyingMakers, input.eligible);
  const pinnedMaker = input.requestedMaker ?? slot?.makerProvider;
  const exactMaker = healthyBinding(pinnedMaker, input.eligible)?.provider ?? null;
  const maker = pinnedMaker
    ? exactMaker
    : (unusedClassMaker(input.automatic, occupyingClasses) ??
      selectLiveMaker(input.automatic.map((binding) => binding.provider)));
  const makerClass = classFor(maker, all);
  const requestedChecker = healthyBinding(input.requestedChecker, input.eligible);
  const slotChecker = healthyBinding(slot?.checkerProvider, input.eligible);
  const pinMissingFromLive =
    Boolean(input.requestedChecker ?? slot?.checkerProvider) && !requestedChecker && !slotChecker;
  const checker = pinMissingFromLive
    ? null
    : (checkerIfIndependent(requestedChecker, makerClass) ??
      checkerIfIndependent(slotChecker, makerClass) ??
      (makerClass ? (otherClassBinding(input.automatic, makerClass)?.provider ?? null) : null));
  return { maker, checker };
}

function pickSlot(
  settings: MachineSettings,
  occupyingMakers: readonly ProviderModelRef[],
  live: readonly LiveFactoryBinding[],
): FactorySlot | null {
  const occupied = new Set(occupyingMakers);
  const unused = settings.slots.find((slot) => {
    if (!slot.makerProvider) {
      return true;
    }
    if (!occupied.has(slot.makerProvider) && healthyBinding(slot.makerProvider, live)) {
      return true;
    }
    return false;
  });
  if (unused) {
    return unused;
  }
  return (
    settings.slots[occupyingMakers.length % settings.slots.length] ?? settings.slots[0] ?? null
  );
}

function unusedClassMaker(
  live: readonly LiveFactoryBinding[],
  occupyingClasses: ReadonlySet<string>,
): ProviderModelRef | null {
  const unused = live.filter((binding) => !occupyingClasses.has(binding.independenceClass));
  if (unused.length === 0) {
    return null;
  }
  return selectLiveMaker(unused.map((binding) => binding.provider));
}

function checkerIfIndependent(
  binding: LiveFactoryBinding | null | undefined,
  makerClass: string | null,
): ProviderModelRef | null {
  if (!binding) {
    return null;
  }
  if (makerClass && binding.independenceClass === makerClass) {
    return null;
  }
  return binding.provider;
}

function firstUnusedClassBinding(
  live: readonly LiveFactoryBinding[],
  usedClasses: readonly string[],
): LiveFactoryBinding | null {
  const used = new Set(usedClasses);
  const unused = live
    .filter((binding) => !used.has(binding.independenceClass))
    .slice()
    .sort((left, right) => compareFactoryMakerBindings(left.provider, right.provider));
  return (
    unused[0] ??
    live
      .slice()
      .sort((left, right) => compareFactoryMakerBindings(left.provider, right.provider))[0] ??
    null
  );
}

function otherClassBinding(
  live: readonly LiveFactoryBinding[],
  authorClass: string,
): LiveFactoryBinding | null {
  const candidates = live
    .filter((binding) => binding.independenceClass !== authorClass)
    .slice()
    .sort((left, right) => compareFactoryMakerBindings(left.provider, right.provider));
  return candidates[0] ?? null;
}

function healthyBinding(
  provider: ProviderModelRef | null | undefined,
  live: readonly LiveFactoryBinding[],
): LiveFactoryBinding | null {
  if (!provider) {
    return null;
  }
  return live.find((binding) => binding.provider === provider) ?? null;
}

function classFor(
  provider: ProviderModelRef | null | undefined,
  live: readonly LiveFactoryBinding[],
): string | null {
  if (!provider) {
    return null;
  }
  return live.find((binding) => binding.provider === provider)?.independenceClass ?? null;
}

function normalizeSlot(input: unknown): FactorySlot {
  const record = asRecord(input);
  return {
    makerProvider: nullableProvider(record?.makerProvider),
    checkerProvider: nullableProvider(record?.checkerProvider),
  };
}

function nullableProvider(value: unknown): ProviderModelRef | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  return value.includes("/") ? (value as ProviderModelRef) : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  return value as Record<string, unknown>;
}
