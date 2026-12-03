import { describe, expect, test } from "vitest";
import { stationIdentityWithLayers } from "../station-identity.shared";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { applyStationEdits, mergeStationEdits } from "./station-edit.shared";

function template(): FactoryTemplateV1 {
  const maker = {
    id: "maker",
    name: "Kai",
    role: "maker" as const,
    instructions: "Pack lens text.",
    identity: stationIdentityWithLayers({
      name: "Kai",
      layers: [
        { origin: "pack_lens" as const, text: "Pack lens text." },
        { origin: "role_library" as const, text: "Role library text." },
        { origin: "goal_responsibility" as const, text: "Goal responsibility text." },
      ],
    }),
    authority: "write" as const,
    binding: { kind: "pack_role" as const, role: "implementation" },
    checks: [],
  };
  const checker = {
    ...maker,
    id: "checker",
    name: "Noor",
    role: "checker" as const,
    instructions: "Checker lens text.",
    authority: "verify" as const,
    checks: ["maker"],
  };
  return {
    schemaVersion: 1,
    id: "intake-recommended.v1",
    revision: 0,
    name: "Recommended Factory team",
    description: "",
    origin: { kind: "user", basedOn: "app-maker-checker.v1" },
    executionProfile: "software-delivery.v1",
    target: "existing_workspace",
    defaultModelChoice: { mode: "auto" },
    stations: [maker, checker],
    dependencies: [{ from: "maker", to: "checker", condition: "success" }],
    layout: { maker: { column: 0, order: 0 }, checker: { column: 1, order: 0 } },
    limits: { maxConcurrentStations: 1, stationTimeoutMinutes: 60 },
  };
}

describe("per-run station edits", () => {
  test("a charge edit adds a user_edit layer that wins and keeps the layers below", () => {
    const edited = applyStationEdits(template(), [
      { stationId: "maker", charge: "Build the integrated path." },
    ]);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const station = edited.template.stations[0]!;
    expect(station.instructions).toBe("Build the integrated path.");
    expect(station.identity?.charge.layers.map((layer) => layer.origin)).toEqual([
      "pack_lens",
      "role_library",
      "goal_responsibility",
      "user_edit",
    ]);
    expect(station.identity?.charge.merged).toBe("Build the integrated path.");
  });

  test("a second charge edit replaces the first user edit instead of stacking two", () => {
    const first = mergeStationEdits([], {
      stationId: "maker",
      charge: "First edit.",
    });
    const second = mergeStationEdits(first, { stationId: "maker", charge: "Second edit." });
    const edited = applyStationEdits(template(), second);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const layers = edited.template.stations[0]!.identity?.charge.layers ?? [];
    expect(layers.filter((layer) => layer.origin === "user_edit")).toHaveLength(1);
    expect(layers.at(-1)?.text).toBe("Second edit.");
  });

  test("name, authority and binding edits apply without touching the other stations", () => {
    const edited = applyStationEdits(template(), [
      {
        stationId: "checker",
        name: "Reviewer Noor",
        authority: "read",
        modelChoice: { mode: "prefer", binding: "codex/gpt-6-astra" },
      },
    ]);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const checker = edited.template.stations[1]!;
    expect(checker.name).toBe("Reviewer Noor");
    expect(checker.identity?.name).toBe("Reviewer Noor");
    expect(checker.authority).toBe("read");
    expect(checker.modelChoice).toEqual({ mode: "prefer", binding: "codex/gpt-6-astra" });
    expect(edited.template.stations[0]!.instructions).toBe("Pack lens text.");
  });

  test("an edit for a station that is not in the team is refused", () => {
    const edited = applyStationEdits(template(), [{ stationId: "ghost", name: "Ghost" }]);
    expect(edited.ok).toBe(false);
    if (edited.ok) return;
    expect(edited.code).toBe("intake_station_unknown");
  });

  test("an empty edit is not kept as a run edit", () => {
    expect(mergeStationEdits([], { stationId: "maker" })).toEqual([]);
  });
});
