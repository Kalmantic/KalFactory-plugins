import type { openKalsApi } from "@openkals/client";
import { occupancyAgentStatus } from "./harness/machine-instances.shared";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";

const PAGE_LIMIT = 200;
const MAX_PAGES = 3;
export type SidebarWorkerAgent = Awaited<
  ReturnType<openKalsApi["agents"]["list"]>
>["entries"][number]["agent"];

/** An incomplete agent directory cannot prove that a Factory has no live worker. */
export async function sidebarWorkerAgents(
  openkals: openKalsApi,
  factoryId: string,
  options?: { includeArchived?: boolean },
): Promise<SidebarWorkerAgent[] | null> {
  const agents: SidebarWorkerAgent[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  try {
    for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
      const page = await openkals.agents.list({
        filter: {
          includeArchived: options?.includeArchived ?? false,
          labels: { [FACTORY_LABEL_FACTORY_ID]: factoryId },
        },
        page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
      });
      for (const { agent } of page.entries) {
        if (
          agent.labels?.[FACTORY_LABEL_FACTORY_ID] === factoryId &&
          agent.labels?.[FACTORY_LABEL_ROLE] !== "governor"
        ) {
          agents.push(agent);
        }
      }
      if (!page.pageInfo || typeof page.pageInfo.hasMore !== "boolean") return null;
      if (!page.pageInfo.hasMore) return agents;
      const next = page.pageInfo.nextCursor;
      if (!next || seenCursors.has(next)) return null;
      seenCursors.add(next);
      cursor = next;
    }
  } catch {
    return null;
  }
  return null;
}

/** Occupancy uses the same complete, bounded directory read as attention routing. */
export async function sidebarWorkerAgentStatuses(
  openkals: openKalsApi,
  factoryId: string,
): Promise<string[] | null> {
  const agents = await sidebarWorkerAgents(openkals, factoryId);
  return agents?.map(occupancyAgentStatus) ?? null;
}
