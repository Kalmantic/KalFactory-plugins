import type { EngineFact, FactoryStatus } from "../contracts.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { factoryStuckCause, type FactoryStuckCause } from "./factory-stuck-cause.shared";
import { displayNameForStation, taskNeedsPermission } from "./watch-squads.shared";

export type FactoryActivityKind =
  | "started"
  | "completed"
  | "handoff"
  | "failed"
  | "decision"
  | "permission";

export interface FactoryActivityTask {
  id: string;
  role: string;
  label?: string;
  status: EngineFact;
  dependsOn: readonly string[];
  needsPermission?: boolean;
}

export interface FactoryActivityFrame {
  factoryId: string;
  revision: number;
  activityRevision?: number;
  status: FactoryStatus;
  tasks: readonly FactoryActivityTask[];
  pendingDecision: { id: string; question: string; whyNow?: string } | null;
  stuckCause?: FactoryStuckCause | null;
}

export interface FactoryActivityEvent {
  id: string;
  kind: FactoryActivityKind;
  title: string;
  detail: string;
  taskIds: readonly string[];
}

export interface FactoryActivityTransition {
  events: readonly FactoryActivityEvent[];
  completedTaskIds: readonly string[];
}

const DELIVERED_ACTIVITY_STATUSES: ReadonlySet<FactoryStatus> = new Set([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
]);

export function reconcileFactoryActivityNotices<Notice extends FactoryActivityEvent>(
  notices: readonly Notice[],
  status: FactoryStatus,
): readonly Notice[] {
  return DELIVERED_ACTIVITY_STATUSES.has(status) ? [] : notices;
}

export function retainActivityEvents<Event extends Pick<FactoryActivityEvent, "kind">>(
  events: readonly Event[],
  limit: number,
): readonly Event[] {
  if (limit <= 0) {
    return [];
  }
  if (events.length <= limit) {
    return events;
  }
  return events
    .map((event, index) => ({ event, index }))
    .sort(
      (left, right) =>
        activityEventPriority(right.event.kind) - activityEventPriority(left.event.kind) ||
        right.index - left.index,
    )
    .slice(0, limit)
    .sort((left, right) => left.index - right.index)
    .map(({ event }) => event);
}

export interface CompletionPulseClaim {
  claimed: boolean;
  claims: Readonly<Record<string, string>>;
}

export function claimCompletionPulseToken(
  claims: Readonly<Record<string, string>>,
  taskId: string,
  token: string | null,
): CompletionPulseClaim {
  if (!token || claims[taskId] === token) {
    return { claimed: false, claims };
  }
  return { claimed: true, claims: { ...claims, [taskId]: token } };
}

export function retainCompletionPulseClaims(
  claims: Readonly<Record<string, string>>,
  taskIds: readonly string[],
): Readonly<Record<string, string>> {
  const activeTaskIds = new Set(taskIds);
  return Object.fromEntries(Object.entries(claims).filter(([taskId]) => activeTaskIds.has(taskId)));
}

const NO_ACTIVITY: FactoryActivityTransition = { events: [], completedTaskIds: [] };

export function factoryActivityFrame(snapshot: FactorySnapshot): FactoryActivityFrame {
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    activityRevision: snapshot.activityRevision,
    status: snapshot.status,
    tasks: snapshot.watch.tasks.map((task) => ({
      id: task.id,
      role: task.role,
      label: task.label,
      status: task.status,
      dependsOn: task.dependsOn,
      needsPermission: taskNeedsPermission(task),
    })),
    pendingDecision: snapshot.pendingDecision
      ? {
          id: snapshot.pendingDecision.id,
          question: snapshot.pendingDecision.question,
          whyNow: snapshot.pendingDecision.whyNow,
        }
      : null,
    stuckCause: factoryStuckCause(snapshot),
  };
}

export function deriveFactoryActivityTransition(
  previous: FactoryActivityFrame | null,
  next: FactoryActivityFrame,
): FactoryActivityTransition {
  if (
    !previous ||
    previous.factoryId !== next.factoryId ||
    !isNewFactoryActivityFrame(previous, next)
  ) {
    return NO_ACTIVITY;
  }

  const previousTasks = new Map(previous.tasks.map((task) => [task.id, task]));
  const completed = next.tasks.filter(
    (task) => task.status === "completed" && previousTasks.get(task.id)?.status !== "completed",
  );
  const started = next.tasks.filter(
    (task) => task.status === "started" && previousTasks.get(task.id)?.status !== "started",
  );
  const failed = next.tasks.filter(
    (task) => task.status === "failed" && previousTasks.get(task.id)?.status !== "failed",
  );
  const permission = next.tasks.filter(
    (task) => task.needsPermission && !previousTasks.get(task.id)?.needsPermission,
  );

  const events: FactoryActivityEvent[] = [];
  const claimedCompleted = new Set<string>();
  const claimedStarted = new Set<string>();

  for (const nextTask of started) {
    const upstream = completed.find(
      (task) => !claimedCompleted.has(task.id) && nextTask.dependsOn.includes(task.id),
    );
    if (!upstream) {
      continue;
    }
    claimedCompleted.add(upstream.id);
    claimedStarted.add(nextTask.id);
    const from = activityTaskName(upstream);
    const to = activityTaskName(nextTask);
    events.push({
      id: eventId(next, "handoff", `${upstream.id}:${nextTask.id}`),
      kind: "handoff",
      title: `${from} → ${to}`,
      detail: `${to} picked up what ${from} handed over.`,
      taskIds: [upstream.id, nextTask.id],
    });
  }

  for (const task of completed) {
    if (claimedCompleted.has(task.id)) {
      continue;
    }
    const name = activityTaskName(task);
    events.push({
      id: eventId(next, "completed", task.id),
      kind: "completed",
      title: `${name} completed`,
      detail: "",
      taskIds: [task.id],
    });
  }

  for (const task of started) {
    if (claimedStarted.has(task.id)) {
      continue;
    }
    const name = activityTaskName(task);
    events.push({
      id: eventId(next, "started", task.id),
      kind: "started",
      title: `${name} started`,
      detail: "",
      taskIds: [task.id],
    });
  }

  for (const task of failed) {
    const name = activityTaskName(task);
    events.push({
      id: eventId(next, "failed", task.id),
      kind: "failed",
      title: `${name} needs attention`,
      detail:
        next.stuckCause?.source === "failure" && next.stuckCause.title.startsWith(name)
          ? next.stuckCause.detail
          : "It stopped before finishing; open the station to see why.",
      taskIds: [task.id],
    });
  }

  for (const task of permission) {
    const name = activityTaskName(task);
    events.push({
      id: eventId(next, "permission", task.id),
      kind: "permission",
      title: `${name} needs permission`,
      detail: "It is waiting for you to allow a command.",
      taskIds: [task.id],
    });
  }

  const previousDecision = previous.pendingDecision;
  const nextDecision = next.pendingDecision;
  if (
    nextDecision &&
    (previousDecision?.id !== nextDecision.id ||
      previousDecision.question !== nextDecision.question ||
      previousDecision.whyNow !== nextDecision.whyNow)
  ) {
    events.push({
      id: eventId(next, "decision", nextDecision.id),
      kind: "decision",
      title: "Factory needs your decision",
      detail: clip(
        nextDecision.whyNow
          ? `${nextDecision.question} ${nextDecision.whyNow}`
          : nextDecision.question,
        180,
      ),
      taskIds: [],
    });
  }

  return { events, completedTaskIds: completed.map((task) => task.id) };
}

function eventId(frame: FactoryActivityFrame, kind: FactoryActivityKind, subject: string): string {
  return `${factoryActivityToken(frame)}:${kind}:${subject}`;
}

// Commands and engine progress have independent revisions. A handoff does not
// accept a user command, so its engine revision must also participate here.
export function isNewFactoryActivityFrame(
  previous: FactoryActivityFrame,
  next: FactoryActivityFrame,
): boolean {
  return (
    next.revision > previous.revision ||
    (next.revision === previous.revision &&
      (next.activityRevision ?? 0) > (previous.activityRevision ?? 0))
  );
}

export function factoryActivityToken(frame: FactoryActivityFrame): string {
  const engine =
    frame.activityRevision === undefined ? "" : `:engine${String(frame.activityRevision)}`;
  return `${frame.factoryId}:${String(frame.revision)}${engine}`;
}

function activityTaskName(task: FactoryActivityTask): string {
  return task.label?.trim() || displayNameForStation(task.role, task.id);
}

function clip(value: string, max: number): string {
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function activityEventPriority(kind: FactoryActivityKind): number {
  if (kind === "failed" || kind === "decision" || kind === "permission") {
    return 3;
  }
  if (kind === "handoff") {
    return 2;
  }
  if (kind === "completed") {
    return 1;
  }
  return 0;
}
