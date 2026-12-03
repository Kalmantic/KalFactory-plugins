import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { readStationPlans, type StationTimelineHost } from "./station-plan.server";
import type { WatchTask } from "./watch-squads.shared";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "station-plan-"));
  dirs.push(dir);
  return dir;
}

function hostWith(
  timelines: Record<string, { cwd?: string; entries: { timestamp: string; item: unknown }[] }>,
): StationTimelineHost {
  return {
    agents: {
      ref: (id) => ({
        timeline: {
          refetch: async () => {
            const found = timelines[id];
            if (!found) throw new Error("no agent");
            return { agent: { cwd: found.cwd ?? null }, entries: found.entries };
          },
        },
      }),
    },
  };
}

const discovery: WatchTask = {
  id: "station_discovery",
  role: "discovery",
  label: "Discovery",
  status: "started",
  dependsOn: [],
  agentId: "agent_discovery",
};
const maker: WatchTask = {
  id: "station_maker",
  role: "implementation",
  label: "Maker",
  status: "started",
  dependsOn: ["station_discovery"],
  agentId: "agent_maker",
};

describe("readStationPlans", () => {
  test("the agent's task list wins; without one, the station's ticks in its own tree", async () => {
    const factory = await folder();
    const tree = await folder();
    await mkdir(path.join(tree, "docs"), { recursive: true });
    await writeFile(
      path.join(tree, "docs/requirements.md"),
      "# Requirements\n\n## Checklist\n\n- [x] Name audience, jobs, constraints, and outcomes for the Factory goal\n- [ ] Keep attached start-file jobs if they already exist\n",
    );
    const plans = await readStationPlans({
      cwd: factory,
      tasks: [discovery, maker],
      host: hostWith({
        agent_discovery: {
          cwd: tree,
          entries: [{ timestamp: "t1", item: { type: "assistant_message", text: "On it" } }],
        },
        agent_maker: {
          entries: [
            {
              timestamp: "t2",
              item: {
                type: "todo",
                items: [{ text: "Build", completed: false, status: "in_progress" }],
              },
            },
          ],
        },
      }),
    });
    expect(plans).toEqual([
      {
        stationId: "station_discovery",
        plan: {
          source: "checklist",
          page: "docs/requirements.md",
          steps: [
            {
              text: "Name audience, jobs, constraints, and outcomes for the Factory goal",
              state: "done",
            },
            { text: "Keep attached start-file jobs if they already exist", state: "pending" },
          ],
          updatedAt: null,
        },
      },
      {
        stationId: "station_maker",
        plan: {
          source: "agent",
          steps: [{ text: "Build", state: "current" }],
          updatedAt: "t2",
        },
      },
    ]);
  });

  test("an unreadable agent and no page on disk is no plan, not an error", async () => {
    const plans = await readStationPlans({
      cwd: await folder(),
      tasks: [maker, { ...discovery, agentId: undefined }],
      host: hostWith({}),
    });
    expect(plans).toEqual([]);
  });
});
