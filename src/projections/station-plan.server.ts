/**
 * Reads each station's plan for the Floor: the agent's latest task list from its host timeline,
 * else the station's rows on its visible `## Checklist` page. Read-only; a station whose agent
 * or page cannot be read simply has no plan.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  stationChecklistPages,
  type StationChecklistOutcome,
} from "../knowledge/station-checklist.shared";
import {
  latestTodoPlan,
  planFromChecklist,
  type StationPlan,
  type StationPlanRecord,
} from "./station-plan.shared";
import type { WatchTask } from "./watch-squads.shared";

/** The slice of the host API this reader uses. */
export interface StationTimelineHost {
  agents: {
    ref(id: string): {
      timeline?: {
        refetch(options?: { direction?: "tail" | "before" | "after"; limit?: number }): Promise<{
          agent?: { cwd?: string | null } | null;
          entries: readonly { timestamp?: unknown; item?: unknown }[];
        }>;
      };
    };
  };
}

/** One slow agent cannot hold the Floor's plan read past this. */
const TIMELINE_TIMEOUT_MS = 4_000;
/** Projected entries: tool calls collapse, so the latest task list is almost always in here. */
const TIMELINE_LIMIT = 200;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function readPages(root: string, relatives: readonly string[]): Promise<Map<string, string>> {
  const pages = new Map<string, string>();
  for (const relative of new Set(relatives)) {
    try {
      pages.set(relative, await readFile(path.join(root, relative), "utf8"));
    } catch {
      // Not written yet.
    }
  }
  return pages;
}

async function checklistPlan(
  task: WatchTask,
  roots: readonly string[],
  packId: string | undefined,
  outcomes: StationChecklistOutcome[] | undefined,
): Promise<StationPlan | null> {
  const expected = stationChecklistPages({ role: task.role, stationId: task.id, packId, outcomes });
  if (expected.length === 0) return null;
  // The station ticks its rows in its own tree; the Factory folder may hold only the seeded
  // copy. The copy with the most ticks is the one the station worked in.
  let best: StationPlan | null = null;
  const ticks = (plan: StationPlan) => plan.steps.filter((step) => step.state === "done").length;
  for (const root of roots) {
    const pages = await readPages(
      root,
      expected.map((page) => page.relative),
    );
    const plan = planFromChecklist(expected, (relative) => pages.get(relative) ?? null);
    if (plan && (!best || ticks(plan) > ticks(best))) best = plan;
  }
  return best;
}

export async function readStationPlans(input: {
  host: StationTimelineHost | null | undefined;
  cwd: string;
  tasks: readonly WatchTask[];
  packId?: string;
  outcomes?: StationChecklistOutcome[];
  timeoutMs?: number;
}): Promise<StationPlanRecord[]> {
  const timeoutMs = input.timeoutMs ?? TIMELINE_TIMEOUT_MS;
  const plans = await Promise.all(
    input.tasks.map(async (task): Promise<StationPlanRecord | null> => {
      let agentCwd: string | null = null;
      if (task.agentId && input.host) {
        const timeline = input.host.agents.ref(task.agentId).timeline;
        const page = timeline
          ? await withTimeout(
              timeline.refetch({ direction: "tail", limit: TIMELINE_LIMIT }),
              timeoutMs,
            )
          : null;
        const todo = page ? latestTodoPlan(page.entries) : null;
        if (todo) return { stationId: task.id, plan: todo };
        agentCwd = typeof page?.agent?.cwd === "string" && page.agent.cwd ? page.agent.cwd : null;
      }
      const roots = [
        ...new Set([agentCwd, input.cwd].filter((root): root is string => Boolean(root))),
      ];
      const plan = await checklistPlan(task, roots, input.packId, input.outcomes);
      return plan ? { stationId: task.id, plan } : null;
    }),
  );
  return plans.filter((plan): plan is StationPlanRecord => plan !== null);
}
