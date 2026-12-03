import { describe, expect, test } from "vitest";
import { knowledgeGapDecision, waitingForProviderDecision } from "../governor/decisions.shared";
import { emptyReceipts } from "./floor-overlay.shared";
import { governorControlLabel, seatsFromSnapshot } from "./factory-seats.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";

function snapshot(overrides: Partial<FactorySnapshot> = {}): FactorySnapshot {
  return {
    factoryId: "factory_seats01",
    revision: 1,
    status: "needs_attention",
    plane: "input",
    goal: "Build a small HTTP app",
    mode: "greenfield_product",
    deliveryLabel: null,
    pendingDecision: knowledgeGapDecision(),
    receipts: { ...emptyReceipts(), runnable: true },
    runnable: null,
    previewUrl: null,
    error: null,
    activeStationId: null,
    steerTarget: null,
    watch: {
      routing: { decidedTeam: [], why: "test", ran: [] },
      tasks: [
        {
          id: "station_governor",
          role: "governor",
          label: "Governor",
          status: "waiting",
          dependsOn: [],
          agentId: "agent_maya",
        },
        {
          id: "station_design",
          role: "design",
          label: "Designer",
          status: "completed",
          dependsOn: [],
          agentId: "agent_leah",
        },
        {
          id: "station_architecture",
          role: "architecture",
          label: "CTO",
          status: "completed",
          dependsOn: [],
        },
      ],
      spans: [],
    },
    ...overrides,
  };
}

describe("factory seats", () => {
  test.each([
    ["running", "running"],
    ["idle", "Awaiting result"],
    ["closed", "Not running"],
    ["missing", "Not running"],
    ["unavailable", "Status unavailable"],
  ] as const)(
    "Governor reports observed %s activity as engine-control %s",
    (agentActivity, label) => {
      const before = snapshot();
      before.watch.tasks[0] = { ...before.watch.tasks[0]!, status: "started", agentActivity };
      expect(seatsFromSnapshot(before)[0]?.doing).toBe(label);
    },
  );

  test("Governor uses engine-control labels for running, waiting, stopped, and completed", () => {
    expect(governorControlLabel("working")).toBe("running");
    expect(governorControlLabel("done")).toBe("completed");
    expect(governorControlLabel("waiting")).toBe("waiting");
    expect(governorControlLabel("stopped")).toBe("stopped");

    const running = snapshot();
    running.watch.tasks[0] = {
      ...running.watch.tasks[0]!,
      status: "started",
      agentActivity: "running",
    };
    expect(seatsFromSnapshot(running)[0]?.doing).toBe("running");

    const waiting = snapshot();
    waiting.watch.tasks[0] = { ...waiting.watch.tasks[0]!, status: "waiting" };
    expect(seatsFromSnapshot(waiting)[0]?.doing).toBe("waiting");

    const stopped = snapshot();
    stopped.watch.tasks[0] = { ...stopped.watch.tasks[0]!, status: "canceled" };
    expect(seatsFromSnapshot(stopped)[0]?.doing).toBe("stopped");

    const completed = snapshot();
    completed.watch.tasks[0] = { ...completed.watch.tasks[0]!, status: "completed" };
    expect(seatsFromSnapshot(completed)[0]?.doing).toBe("completed");
  });

  test("sidebar preserves paused checkpoint presentation", () => {
    const before = snapshot();
    before.pendingDecision = { ...knowledgeGapDecision(), id: "archived_restart" };
    before.watch.tasks[0] = {
      ...before.watch.tasks[0]!,
      status: "started",
      agentActivity: "running",
    };
    expect(seatsFromSnapshot(before)[0]?.doing).toBe("paused");
  });

  test("uses engine facts, not host idle, and Maya names the pending decision", () => {
    const seats = seatsFromSnapshot(snapshot());
    expect(seats.map((seat) => [seat.role, seat.doing, seat.block])).toEqual([
      [
        "governor",
        "waiting",
        `${knowledgeGapDecision().question} ${knowledgeGapDecision().whyNow}`,
      ],
      ["design", "done", null],
      ["architecture", "done", null],
    ]);
    expect(seats[0]?.label).toBe("PM Maya");
    expect(seats[1]?.label).toBe("Designer Leah");
    expect(seats[2]?.label).toBe("CTO Owen");
  });

  test("waiting_for_provider gives Maya the generic provider setup path", () => {
    const decision = waitingForProviderDecision();
    const seats = seatsFromSnapshot(
      snapshot({
        status: "waiting_for_provider",
        pendingDecision: decision,
      }),
    );
    expect(seats[0]?.block).toContain("Settings → Providers");
    expect(seats[0]?.block).toContain("Retry");
    expect(seats[0]?.block).toBe(`${decision.question} ${decision.whyNow}`);
  });
});
