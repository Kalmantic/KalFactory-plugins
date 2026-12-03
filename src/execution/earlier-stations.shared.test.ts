import { describe, expect, test } from "vitest";
import { formatEarlierStations, receiptFacts, stationLeaves } from "./earlier-stations.shared";

describe("earlier stations", () => {
  test("reads a receipt into a verdict, a first finding, or a failure reason", () => {
    expect(receiptFacts('{"ok":true}')).toEqual({ verdict: "ok" });
    expect(
      receiptFacts(
        JSON.stringify({ verdict: "reject", blocking: [{ issue: "No CSV export" }, "Slow"] }),
      ),
    ).toEqual({ verdict: "reject", summary: "No CSV export (+1 more)" });
    expect(
      receiptFacts(JSON.stringify({ ok: false, code: "stale_contract", message: "Rewrite it" })),
    ).toEqual({ reason: "Rewrite it" });
    expect(receiptFacts('Kept the store in one file.\n{"ok":true}')).toEqual({
      verdict: "ok",
      summary: "Kept the store in one file.",
    });
    expect(receiptFacts('{"revision":1,"outcomes":[]}')).toEqual({ verdict: "contract" });
    expect(receiptFacts("I'll check the current state")).toEqual({
      summary: "I'll check the current state",
    });
    expect(receiptFacts(undefined)).toEqual({});
  });

  test("a role leaves its contract file first, then its docs pages", () => {
    expect(stationLeaves("research")).toEqual([
      ".openfactory/component-research.v1.json",
      "docs/research.md",
    ]);
    expect(stationLeaves("approach")).toEqual([".openfactory/approach.v1.json", "docs/plan.md"]);
    expect(stationLeaves("implementation")).toEqual([]);
  });

  test("says when nothing is known instead of skipping a station", () => {
    expect(formatEarlierStations([])).toBeNull();
    expect(
      formatEarlierStations([
        { stationId: "station_implementation", role: "implementation", state: "finished" },
        { stationId: "station_frontend", role: "implementation", state: "running" },
      ]),
    ).toBe(
      [
        "Earlier stations (read what they left; do not wait for any of them):",
        "- implementation (station_implementation): finished — do not wait for it or redo it. Nothing else is recorded for it.",
        "- implementation (station_frontend): still running beside you — do not wait for it.",
      ].join("\n"),
    );
  });
});
