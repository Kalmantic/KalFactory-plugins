/**
 * A station's Goal, Plan and Progress, as the Floor shows them on a station and in its sheet.
 *
 * The plan is what the station itself recorded: the agent's latest task list from its timeline,
 * else the station's ticks on its `## Checklist` page. A station that recorded neither has no
 * plan, and the Floor says nothing about one; it never invents steps.
 */
import { z } from "zod";
import {
  splitManagedChecklist,
  type StationChecklistPage,
} from "../knowledge/station-checklist.shared";
import { jobForRole, type WatchTask } from "./watch-squads.shared";

export const StationPlanStepSchema = z
  .object({
    text: z.string().min(1),
    state: z.enum(["done", "current", "pending"]),
  })
  .strict();

export const StationPlanSchema = z
  .object({
    /** `agent`: the agent's own task list. `checklist`: its ticks on a visible docs page. */
    source: z.enum(["agent", "checklist"]),
    /** The page a checklist plan was read from, for its caption. */
    page: z.string().min(1).optional(),
    steps: z.array(StationPlanStepSchema).min(1),
    updatedAt: z.string().min(1).nullable(),
  })
  .strict();

export const StationPlanRecordSchema = z
  .object({ stationId: z.string().min(1), plan: StationPlanSchema })
  .strict();

export type StationPlanStep = z.infer<typeof StationPlanStepSchema>;
export type StationPlan = z.infer<typeof StationPlanSchema>;
export type StationPlanRecord = z.infer<typeof StationPlanRecordSchema>;

/** A long task list stays readable: the Floor keeps this many steps. */
const MAX_STEPS = 40;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function words(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed : null;
}

/**
 * One host `todo` timeline item to a plan. An item in progress is the current step, named by
 * its `activeForm` ("Writing the API tests") when the provider gives one.
 */
export function planFromTodoItems(items: unknown, updatedAt: string | null): StationPlan | null {
  if (!Array.isArray(items)) return null;
  const steps: StationPlanStep[] = [];
  for (const entry of items) {
    const item = record(entry);
    const text = words(item.text);
    if (!text) continue;
    const done = item.status === "completed" || item.completed === true;
    if (done) {
      steps.push({ text, state: "done" });
    } else if (item.status === "in_progress") {
      steps.push({ text: words(item.activeForm) ?? text, state: "current" });
    } else {
      steps.push({ text, state: "pending" });
    }
    if (steps.length >= MAX_STEPS) break;
  }
  return steps.length ? { source: "agent", steps, updatedAt } : null;
}

/** The agent's latest task list on a timeline page, newest last. */
export function latestTodoPlan(
  entries: readonly { timestamp?: unknown; item?: unknown }[],
): StationPlan | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const item = record(entry.item);
    if (item.type !== "todo") continue;
    return planFromTodoItems(
      item.items,
      typeof entry.timestamp === "string" ? entry.timestamp : null,
    );
  }
  return null;
}

/**
 * A station's rows on its checklist pages, ticked or not. Only the rows that this station's
 * role owns count, read from the page as it is on disk; a page or row not written yet is absent.
 */
export function planFromChecklist(
  expected: readonly StationChecklistPage[],
  read: (relative: string) => string | null,
): StationPlan | null {
  const steps: StationPlanStep[] = [];
  let page: string | undefined;
  for (const owned of expected) {
    const body = read(owned.relative);
    if (body === null) continue;
    const section = splitManagedChecklist(body);
    if (!section) continue;
    for (const text of owned.items) {
      const row = section.items.find((item) => words(item.text) === words(text));
      if (!row) continue;
      page ??= owned.relative;
      steps.push({ text: row.text, state: row.checked ? "done" : "pending" });
    }
  }
  return steps.length
    ? {
        source: "checklist",
        ...(page ? { page } : {}),
        steps: steps.slice(0, MAX_STEPS),
        updatedAt: null,
      }
    : null;
}

export interface StationProgressCount {
  done: number;
  total: number;
  /** The step in progress, in the agent's words; null when it named none. */
  current: string | null;
}

export interface StationProgress {
  stationId: string;
  goal: {
    /** "Implementation goal". */
    heading: string;
    /** The first sentence of the charge, in plain words. */
    summary: string;
    /** The whole charge, for its disclosure. */
    full: string;
  };
  status: WatchTask["status"];
  plan: StationPlan | null;
  progress: StationProgressCount | null;
  /** Working time across the station's rounds; null when the run recorded none. */
  elapsedMinutes: number | null;
}

/** The first sentence, capped so it reads at a glance. */
export function firstSentence(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = /[.!?](\s|$)/.exec(flat);
  const sentence = end ? flat.slice(0, end.index + 1) : flat;
  return sentence.length <= max ? sentence : `${sentence.slice(0, max - 1).trimEnd()}…`;
}

export function progressFromPlan(plan: StationPlan | null): StationProgressCount | null {
  if (!plan) return null;
  return {
    done: plan.steps.filter((step) => step.state === "done").length,
    total: plan.steps.length,
    current: plan.steps.find((step) => step.state === "current")?.text ?? null,
  };
}

/**
 * Working minutes from the run's spans. A span still open counts to `now` only while the station
 * is started; an open span on a stopped or detached station is not working time.
 */
export function stationElapsedMinutes(
  spans: readonly { stationId: string; startedAt: string; endedAt: string | null }[],
  stationId: string,
  status: WatchTask["status"],
  now: number,
): number | null {
  let total = 0;
  let counted = false;
  for (const span of spans) {
    if (span.stationId !== stationId) continue;
    const start = Date.parse(span.startedAt);
    if (!Number.isFinite(start)) continue;
    const end = span.endedAt ? Date.parse(span.endedAt) : status === "started" ? now : NaN;
    if (!Number.isFinite(end) || end < start) continue;
    total += end - start;
    counted = true;
  }
  return counted ? total / 60_000 : null;
}

export function projectStationProgress(input: {
  task: WatchTask;
  spans: readonly { stationId: string; startedAt: string; endedAt: string | null }[];
  plan: StationPlan | null | undefined;
  now: number;
}): StationProgress {
  const [heading = "", ...rest] = jobForRole(input.task).split("\n");
  const full = rest.join("\n").trim();
  // Only a live station has a step in progress; a finished one's leftover is not current.
  const live = input.task.status === "started" || input.task.status === "waiting";
  const plan =
    input.plan && !live
      ? {
          ...input.plan,
          steps: input.plan.steps.map((step) =>
            step.state === "current" ? { ...step, state: "pending" as const } : step,
          ),
        }
      : (input.plan ?? null);
  return {
    stationId: input.task.id,
    goal: { heading, summary: firstSentence(full), full },
    status: input.task.status,
    plan,
    progress: progressFromPlan(plan),
    elapsedMinutes: stationElapsedMinutes(input.spans, input.task.id, input.task.status, input.now),
  };
}

/** "3 of 7 · Writing the API tests", or null when the station has no plan. */
export function stationProgressLine(
  progress: StationProgressCount | null | undefined,
): string | null {
  if (!progress || progress.total === 0) return null;
  const count = `${String(progress.done)} of ${String(progress.total)}`;
  return progress.current ? `${count} · ${progress.current}` : count;
}
