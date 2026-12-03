import { describe, expect, test } from "vitest";
import { estimateAge, projectFloorModel } from "./floor-model.shared";

const snapshot = {
  status: "running",
  watch: {
    tasks: [
      {
        id: "station_governor",
        role: "governor",
        label: "Coordinator",
        status: "started",
        dependsOn: [],
      },
      {
        id: "station_maker",
        role: "implementation",
        label: "Maker",
        status: "completed",
        dependsOn: [],
        provider: "pi/minimax/MiniMax-M2.7",
      },
      {
        id: "station_checker",
        role: "checking",
        label: "Checker",
        status: "started",
        dependsOn: ["station_maker"],
        provider: "factory-goose/zai_coding_plan/glm-5.3",
      },
    ],
    spans: [
      { id: "s1", stationId: "station_checker", label: "Checker", startedAt: "x", endedAt: "y" },
      { id: "s2", stationId: "station_checker", label: "Checker", startedAt: "x", endedAt: null },
      { id: "s3", stationId: "station_maker", label: "Maker", startedAt: "x", endedAt: "y" },
    ],
    handoffs: [{ targetStationId: "station_checker" }],
  },
  workEstimate: {
    overallMinutes: 15,
    stations: [{ id: "station_checker", remainingMinutes: 15 }],
    calculatedAt: "2026-11-08T17:00:00.000Z",
  },
};

describe("the Floor model", () => {
  test("steps follow dependencies, and a station sent back shows its round", () => {
    const model = projectFloorModel(snapshot);
    expect(model.steps.map((step) => step.title)).toEqual(["Maker", "Checker"]);
    expect(model.steps[1]).toMatchObject({ state: "working", minutesLeft: 15 });
    expect(model.steps[1]!.stations[0]).toMatchObject({ rounds: 2, receivedContext: true });
    expect(model).toMatchObject({ done: 1, total: 2, rework: { label: "Checker", rounds: 2 } });
    // The coordinator stays out of the way until it needs the user.
    expect(model.coordinator).toBeNull();
  });

  test("anything an older run saved still opens", () => {
    for (const saved of [
      null,
      "not a snapshot",
      {},
      { watch: { tasks: "nope" } },
      { watch: { tasks: [{ id: "a" }, { id: "a" }, { role: "orphan" }, 7, null] } },
      {
        watch: {
          tasks: [
            { id: "x", dependsOn: ["y"] },
            { id: "y", dependsOn: ["x"] },
          ],
        },
      },
    ]) {
      expect(() => projectFloorModel(saved)).not.toThrow();
    }
    const cyclic = projectFloorModel({
      watch: {
        tasks: [
          { id: "x", dependsOn: ["y"] },
          { id: "y", dependsOn: ["x"] },
        ],
      },
    });
    expect(
      cyclic.steps.flatMap((step) => step.stations.map((station) => station.id)).sort(),
    ).toEqual(["x", "y"]);
  });

  test("a permission prompt reads as needing the user", () => {
    const model = projectFloorModel({
      watch: {
        tasks: [
          {
            id: "a",
            role: "checking",
            label: "Checker",
            status: "started",
            attentionReason: "permission",
            dependsOn: [],
          },
        ],
      },
    });
    expect(model.steps[0]!.stations[0]).toMatchObject({
      state: "waiting",
      stateLabel: "Needs your permission",
    });
  });

  test("a stale estimate says how old it is", () => {
    const now = Date.parse("2026-11-08T17:30:00.000Z");
    expect(estimateAge("2026-11-08T17:00:00.000Z", now)).toBe("estimated 30 min ago");
    expect(estimateAge("2026-11-08T17:28:00.000Z", now)).toBeNull();
    expect(estimateAge("garbage", now)).toBeNull();
  });
});

describe("what a finished run took", () => {
  test("each step takes its slowest station; the run takes the sum of its steps", () => {
    const finished = {
      ...snapshot,
      status: "delivered",
      watch: {
        ...snapshot.watch,
        tasks: snapshot.watch.tasks.map((task) =>
          task.role === "governor" ? task : { ...task, status: "completed" },
        ),
      },
      workEstimate: {
        overallMinutes: 0,
        stations: [
          { id: "station_maker", remainingMinutes: 0, spentMinutes: 28 },
          { id: "station_checker", remainingMinutes: 0, spentMinutes: 33 },
        ],
        calculatedAt: "2026-11-09T09:00:00.000Z",
      },
    };
    const model = projectFloorModel(finished);
    expect(model.steps.map((step) => step.minutesSpent)).toEqual([28, 33]);
    expect(model.minutesSpent).toBe(61);
  });

  test("a run that recorded no timings says nothing about time", () => {
    expect(projectFloorModel(snapshot).minutesSpent).toBeNull();
  });
});
