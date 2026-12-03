import { describe, expect, test } from "vitest";
import type { FactoryPlan } from "../contracts.shared";
import {
  customDependenciesByStation,
  normalizeCustomEdges,
  planFingerprint,
  withoutSystemEdges,
} from "./graph.shared";

const plan = (provider = "codex/gpt-5.4"): FactoryPlan => ({
  revision: 9,
  resolvedAssurance: "independent",
  stations: [
    {
      stationId: "station_design",
      role: "design",
      skillId: "design",
      authority: "read",
      provider,
      independenceClass: "openai",
      providerPin: "preferred",
      parallelizable: false,
      reviewsOutput: null,
    },
    {
      stationId: "station_build",
      role: "build",
      skillId: "build",
      authority: "write",
      provider,
      independenceClass: "openai",
      providerPin: "preferred",
      parallelizable: true,
      reviewsOutput: null,
    },
  ],
});

describe("Factory Builder graph", () => {
  test("fingerprint ignores provider, order, and plan revision", () => {
    const first = plan();
    const second = {
      ...plan("claude/sonnet"),
      revision: 10,
      stations: [...plan().stations].reverse(),
    };
    expect(planFingerprint("pack", first)).toBe(planFingerprint("pack", second));
  });

  test("normalizes additive edges and groups them by dependent station", () => {
    const nodes = plan().stations.map((station) => ({
      id: station.stationId,
      role: station.role,
      provider: station.provider,
      authority: station.authority,
    }));
    const edges = normalizeCustomEdges(nodes, [
      { from: "station_design", to: "station_build" },
      { from: "station_design", to: "station_build" },
    ]);
    expect(edges).toEqual([{ from: "station_design", to: "station_build" }]);
    expect(customDependenciesByStation(edges)).toEqual({ station_build: ["station_design"] });
  });

  test("does not persist a duplicate of a locked system edge", () => {
    expect(
      withoutSystemEdges(
        [{ from: "station_design", to: "station_build" }],
        [{ from: "station_design", to: "station_build" }],
      ),
    ).toEqual([]);
  });
});
