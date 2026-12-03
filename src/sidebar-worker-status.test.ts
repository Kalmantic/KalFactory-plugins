import type { openKalsApi } from "@openkals/client";
import { describe, expect, test } from "vitest";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { sidebarWorkerAgents, sidebarWorkerAgentStatuses } from "./sidebar-worker-status.server";

function worker(id: string, status: string, role = "implementation") {
  return {
    agent: {
      id,
      status,
      labels: { [FACTORY_LABEL_FACTORY_ID]: "factory_current", [FACTORY_LABEL_ROLE]: role },
    },
  };
}

describe("sidebar worker observation", () => {
  test("attention inventory includes archived generations but occupancy does not", async () => {
    const archivedFlags: boolean[] = [];
    const api = {
      agents: {
        async list(options: { filter?: { includeArchived?: boolean } }) {
          const includeArchived = options.filter?.includeArchived ?? false;
          archivedFlags.push(includeArchived);
          return {
            entries: includeArchived
              ? [worker("generation_one", "running"), worker("generation_two", "closed")]
              : [worker("generation_one", "running")],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    } as unknown as openKalsApi;
    expect(await sidebarWorkerAgentStatuses(api, "factory_current")).toEqual(["running"]);
    expect(
      (await sidebarWorkerAgents(api, "factory_current", { includeArchived: true }))?.map(
        (agent) => agent.id,
      ),
    ).toEqual(["generation_one", "generation_two"]);
    expect(archivedFlags).toEqual([false, true]);
  });

  test("pages filtered agents and finds a live worker beyond the first 200", async () => {
    const cursors: Array<string | undefined> = [];
    const api = {
      agents: {
        async list(options: {
          filter?: { labels?: Record<string, string> };
          page?: { cursor?: string };
        }) {
          expect(options.filter?.labels?.[FACTORY_LABEL_FACTORY_ID]).toBe("factory_current");
          cursors.push(options.page?.cursor);
          return options.page?.cursor
            ? {
                entries: [worker("worker_201", "running")],
                pageInfo: { hasMore: false, nextCursor: null },
              }
            : {
                entries: Array.from({ length: 200 }, (_, index) =>
                  worker(`worker_${index}`, "idle"),
                ),
                pageInfo: { hasMore: true, nextCursor: "page_2" },
              };
        },
      },
    } as unknown as openKalsApi;
    const statuses = await sidebarWorkerAgentStatuses(api, "factory_current");
    expect(cursors).toEqual([undefined, "page_2"]);
    expect(statuses).toHaveLength(201);
    expect(statuses?.at(-1)).toBe("running");
    expect((await sidebarWorkerAgents(api, "factory_current"))?.at(-1)?.id).toBe("worker_201");
  });

  test("missing or truncated pagination cannot prove that no worker is running", async () => {
    const missing = {
      agents: { list: async () => ({ entries: [worker("idle", "idle")] }) },
    } as unknown as openKalsApi;
    expect(await sidebarWorkerAgentStatuses(missing, "factory_current")).toBeNull();

    let pages = 0;
    const truncated = {
      agents: {
        async list() {
          pages += 1;
          return {
            entries: [worker(`idle_${pages}`, "idle")],
            pageInfo: { hasMore: true, nextCursor: `page_${pages + 1}` },
          };
        },
      },
    } as unknown as openKalsApi;
    expect(await sidebarWorkerAgentStatuses(truncated, "factory_current")).toBeNull();
    expect(pages).toBe(3);
  });

  test("only labeled, non-governor workers contribute status", async () => {
    const api = {
      agents: {
        async list() {
          return {
            entries: [
              worker("governor", "running", "governor"),
              worker("station", "initializing"),
              {
                agent: {
                  status: "running",
                  labels: { [FACTORY_LABEL_FACTORY_ID]: "factory_other" },
                },
              },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    } as unknown as openKalsApi;
    expect(await sidebarWorkerAgentStatuses(api, "factory_current")).toEqual(["initializing"]);
  });
});
