import { describe, expect, test } from "vitest";
import { StationTimingSchema } from "../engine/native-checkpoint.shared";
import {
  estimateFactoryWork,
  estimateRemainingBuildWork,
  type EstimateStation,
} from "./factory-estimate.shared";

const NOW = 1_800_000_000_000;

function station(id: string, role: string, dependsOn: string[] = []): EstimateStation {
  return { id, role, dependsOn };
}

describe("factory active-work estimates", () => {
  test("sums a serial dependency path and respects parallel capacity", () => {
    const stations = [
      station("a", "discovery"),
      station("b", "research", ["a"]),
      station("c", "design", ["a"]),
      station("d", "checking", ["b", "c"]),
    ];
    const input = { stations, tasks: [], nowMs: NOW };
    expect(estimateFactoryWork({ ...input, maxConcurrentStations: 1 })).toMatchObject({
      overallMinutes: 165,
      basis: "heuristic",
    });
    expect(estimateFactoryWork({ ...input, maxConcurrentStations: 2 })).toMatchObject({
      overallMinutes: 135,
      basis: "heuristic",
      stations: [
        { id: "a", remainingMinutes: 45 },
        { id: "b", remainingMinutes: 30 },
        { id: "c", remainingMinutes: 45 },
        { id: "d", remainingMinutes: 45 },
      ],
    });
  });

  test("calibrates from completed active time and reduces the path after completion", () => {
    const stations = [station("a", "discovery"), station("b", "design", ["a"])];
    const before = estimateFactoryWork({
      stations,
      tasks: [],
      maxConcurrentStations: 1,
      nowMs: NOW,
    });
    const after = estimateFactoryWork({
      stations,
      tasks: [{ id: "a", status: "completed", timing: { activeMs: 90 * 60_000 } }],
      maxConcurrentStations: 1,
      nowMs: NOW,
    });
    expect(before.overallMinutes).toBe(90);
    expect(after).toMatchObject({
      overallMinutes: 90,
      basis: "observed",
      stations: [
        { id: "a", remainingMinutes: 0 },
        { id: "b", remainingMinutes: 90 },
      ],
    });
  });

  test("subtracts only active elapsed work and retains a waiting station's work estimate", () => {
    const stations = [station("a", "implementation")];
    expect(
      estimateFactoryWork({
        stations,
        tasks: [
          {
            id: "a",
            status: "started",
            timing: { activeMs: 15 * 60_000, activeSince: NOW - 20 * 60_000 },
          },
        ],
        maxConcurrentStations: 1,
        nowMs: NOW,
      }).overallMinutes,
    ).toBe(60);
    expect(
      estimateFactoryWork({
        stations,
        tasks: [{ id: "a", status: "waiting", timing: { activeMs: 35 * 60_000 } }],
        maxConcurrentStations: 1,
        nowMs: NOW + 10 * 60_000,
      }).overallMinutes,
    ).toBe(60);
  });

  test("excludes governor and returns unknown overall for failed or invalid graphs", () => {
    const stations = [station("station_governor", "governor"), station("a", "checking")];
    expect(
      estimateFactoryWork({ stations, tasks: [], maxConcurrentStations: 2, nowMs: NOW }),
    ).toMatchObject({ overallMinutes: 45, stations: [{ id: "a" }] });
    expect(
      estimateFactoryWork({
        stations,
        tasks: [{ id: "a", status: "failed" }],
        maxConcurrentStations: 2,
        nowMs: NOW,
      }).overallMinutes,
    ).toBeNull();
    expect(
      estimateFactoryWork({
        stations: [station("a", "checking", ["missing"])],
        tasks: [],
        maxConcurrentStations: 2,
        nowMs: NOW,
      }).overallMinutes,
    ).toBeNull();
    expect(
      estimateFactoryWork({
        stations: [station("a", "checking", ["b"]), station("b", "design", ["a"])],
        tasks: [],
        maxConcurrentStations: 2,
        nowMs: NOW,
      }).overallMinutes,
    ).toBeNull();
  });

  test("conditionally estimates a retry from the failed station without counting completed work again", () => {
    const stations = [
      station("discovery", "discovery"),
      station("implementation", "implementation", ["discovery"]),
      station("checking", "checking", ["implementation"]),
    ];
    const input = {
      stations,
      tasks: [
        { id: "discovery", status: "completed", timing: { activeMs: 45 * 60_000 } },
        { id: "implementation", status: "failed", timing: { activeMs: 60 * 60_000 } },
        { id: "checking", status: "queued" },
      ],
      maxConcurrentStations: 2,
      nowMs: NOW,
    };
    expect(estimateFactoryWork(input).overallMinutes).toBeNull();
    expect(estimateRemainingBuildWork(input)).toBe(135);
  });

  test("refuses conditional build work for an invalid graph", () => {
    expect(
      estimateRemainingBuildWork({
        stations: [station("implementation", "implementation", ["missing"])],
        tasks: [{ id: "implementation", status: "failed" }],
        maxConcurrentStations: 2,
        nowMs: NOW,
      }),
    ).toBeNull();
  });

  test("accepts legacy timing absence and rejects invalid persisted timing", () => {
    expect(StationTimingSchema.safeParse({ activeMs: 0 }).success).toBe(true);
    expect(StationTimingSchema.safeParse({ activeMs: -1 }).success).toBe(false);
    expect(StationTimingSchema.safeParse({ activeMs: Number.NaN }).success).toBe(false);
    expect(StationTimingSchema.safeParse({ activeMs: 0, activeSince: -1 }).success).toBe(false);
    expect(
      estimateFactoryWork({
        stations: [station("a", "research")],
        tasks: [{ id: "a", status: "queued" }],
        maxConcurrentStations: 1,
        nowMs: NOW,
      }).overallMinutes,
    ).toBe(30);
  });
});
