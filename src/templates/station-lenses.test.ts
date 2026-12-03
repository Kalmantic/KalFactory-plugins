import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { nativeStationGoalCommand, renderStationPrompt } from "../harness/skill-renderer.server";
import { jobForRole } from "../projections/watch-squads.shared";
import type { WatchTask } from "../projections/watch-squads.shared";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  BLANK_TEMPLATE,
  BUILTIN_FACTORY_TEMPLATES,
  MARKETING_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "./catalog.shared";
import { BUILTIN_STATION_LENSES, withBuiltinStationLens } from "./station-lenses.shared";

describe("built-in Station Goal lenses", () => {
  test("covers every commissioned pack role in the affected built-in templates", () => {
    const changedTemplates = BUILTIN_FACTORY_TEMPLATES.filter(
      (template) => template !== BLANK_TEMPLATE && template !== MARKETING_TEMPLATE,
    );
    for (const template of changedTemplates) {
      expect(template.revision).toBe(3);
      for (const station of template.stations) {
        if (station.binding.kind !== "pack_role") throw new Error("Expected pack role");
        const lens =
          BUILTIN_STATION_LENSES[station.binding.role as keyof typeof BUILTIN_STATION_LENSES];
        expect(lens, `${template.id}/${station.id}`).toBeTruthy();
        expect(station.instructions, `${template.id}/${station.id}`).toContain(lens);
        expect(station.instructions).not.toContain("Act as ");
      }
    }
    expect(MARKETING_TEMPLATE.revision).toBe(1);
    expect(BLANK_TEMPLATE.revision).toBe(1);
    expect(BLANK_TEMPLATE.stations[0]?.instructions).toBe(
      "Produce the requested outcome and evidence.",
    );
  });

  test("gives PM discovery SLC without changing the Factory Goal or the prompt contract", () => {
    const station = SOFTWARE_APPLICATION_TEMPLATE.stations.find(
      (entry) => entry.id === "discovery",
    );
    if (!station) throw new Error("Missing discovery station");
    const skill = readFileSync(
      new URL("../packs/software-application.v1/skills/product-discovery.md", import.meta.url),
      "utf8",
    );
    const factoryGoal = "A pantry tracker for neighbors";
    const prompt = renderStationPrompt({
      skill,
      goal: factoryGoal,
      structuredOutput: "native",
      authority: station.authority,
      role: "discovery",
      instructions: station.instructions,
    });
    expect(prompt).toContain("Jason Cohen's Simple, Lovable, Complete (SLC)");
    expect(prompt).toContain("Teresa Torres");
    expect(prompt).toContain("Marty Cagan");
    expect(prompt).toContain(`Factory goal: ${factoryGoal}`);
    expect(prompt).toContain("\n\nDiscovery goal:\n\n");
    expect(prompt.indexOf(`Factory goal: ${factoryGoal}`)).toBeLessThan(
      prompt.indexOf("Discovery goal:"),
    );
    expect(prompt).not.toContain("\nGoal: ");
    expect(
      nativeStationGoalCommand({
        provider: "codex/default",
        goal: factoryGoal,
        role: "discovery",
        instructions: station.instructions,
      }),
    ).toContain("Jason Cohen's Simple, Lovable, Complete (SLC)");
  });

  test("Watch uses the persisted Station Goal and strips only the checklist suffix", () => {
    const station = APP_MAKER_CHECKER_TEMPLATE.stations.find((entry) => entry.id === "maker");
    if (!station) throw new Error("Missing maker station");
    const card: WatchTask = {
      id: "station_maker",
      role: "implementation",
      label: "Maker",
      status: "queued",
      dependsOn: [],
      instructions: station.instructions,
    };
    const visibleGoal = jobForRole(card);
    expect(visibleGoal).toContain("Kent Beck");
    expect(visibleGoal).not.toContain("Tick the ## Checklist");
    expect(station.instructions).toMatch(/Tick the ## Checklist on .* as items land\.$/);

    const oldRun = { ...card, instructions: "Legacy saved run charge." };
    expect(jobForRole(oldRun)).toBe("Implementation goal\nLegacy saved run charge.");
  });

  test("custom and unknown-role instructions are not silently rewritten", () => {
    const custom = "User-authored Station Goal.";
    expect(withBuiltinStationLens(custom)).toBe(custom);
    expect(withBuiltinStationLens(custom, "customRole")).toBe(custom);
    const prompt = renderStationPrompt({
      skill: "User-owned skill",
      goal: "User product",
      structuredOutput: "native",
      authority: "read",
      role: "discovery",
      instructions: custom,
    });
    expect(prompt).toContain(custom);
    expect(prompt).not.toContain("Jason Cohen");
  });
});
