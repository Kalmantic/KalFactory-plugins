import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import type { RolePromptSnapshot } from "../role-prompts/contracts.shared";
import { plannerSystemPrompt } from "../intake/service.server";
import { renderStationPrompt, nativeStationGoalCommand } from "../harness/skill-renderer.server";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
  BLANK_TEMPLATE,
} from "./catalog.shared";
import { FactoryTemplateV1Schema } from "./template.shared";
import { applyRolePromptsToTemplate, configuredGovernorGoal } from "./role-prompts.shared";
import { BUILTIN_STATION_LENSES } from "./station-lenses.shared";
import { templateDigest } from "./store.server";
import { pinTemplate, PinnedFactoryTemplateSchema } from "./snapshot.server";

function snapshot(): RolePromptSnapshot {
  const profiles = defaultRolePromptConfiguration().profiles;
  return {
    schemaVersion: 1,
    revision: 12,
    profiles: profiles.map((profile) => ({
      ...profile,
      inspiration: "",
      prompt: `Configured ${profile.role}: validate the smallest outcome first.`,
    })),
  };
}

describe("frozen role prompt commissioning", () => {
  test.each([SOFTWARE_APPLICATION_TEMPLATE, PULL_REQUEST_TEMPLATE, APP_MAKER_CHECKER_TEMPLATE])(
    "uses configured guidance in $name without replacing station duties or contracts",
    (source) => {
      const configured = applyRolePromptsToTemplate(source, snapshot());
      expect(FactoryTemplateV1Schema.parse(configured)).toEqual(configured);
      expect(configured.dependencies).toEqual(source.dependencies);
      for (const station of configured.stations) {
        if (station.binding.kind !== "pack_role") throw new Error("pack station expected");
        const original = source.stations.find((s) => s.id === station.id)!;
        const role = station.binding.role as keyof typeof BUILTIN_STATION_LENSES;
        expect(station.instructions).toContain(`Configured ${role}:`);
        expect(station.instructions).not.toContain(BUILTIN_STATION_LENSES[role]);
        expect(station.authority).toBe(original.authority);
        expect(station.checks).toEqual(original.checks);
        if (original.instructions.includes("Tick the ## Checklist"))
          expect(station.instructions).toMatch(/Tick the ## Checklist on .* as items land\.$/);
        expect(
          nativeStationGoalCommand({
            provider: "codex/default",
            goal: "User's actual product",
            role,
            instructions: station.instructions,
          }),
        ).toContain(`Configured ${role}:`);
      }
      const maker = configured.stations.find(
        (s) => s.binding.kind === "pack_role" && s.binding.role === "implementation",
      )!;
      const skill = readFileSync(
        new URL("../packs/software-application.v1/skills/implementation.md", import.meta.url),
        "utf8",
      );
      const rendered = renderStationPrompt({
        skill,
        goal: "User's actual product",
        role: "implementation",
        instructions: maker.instructions,
        structuredOutput: "native",
        authority: maker.authority,
      });
      expect(rendered).toContain("Factory goal: User's actual product");
      expect(rendered).toContain("Configured implementation:");
      expect(rendered).toContain('{"ok":true}');
      expect(rendered).toContain(skill.trim());
    },
  );

  test("template digest binds guidance and old snapshots remain unchanged after settings edits", () => {
    const configuration = snapshot();
    const frozen = applyRolePromptsToTemplate(SOFTWARE_APPLICATION_TEMPLATE, configuration);
    const pinned = pinTemplate(frozen);
    const before = templateDigest(frozen);
    configuration.profiles[0]!.prompt = "Latest PM changes must not leak into existing runs";
    const recovered = PinnedFactoryTemplateSchema.parse(JSON.parse(JSON.stringify(pinned)));
    expect(templateDigest(recovered.template)).toBe(before);
    expect(configuredGovernorGoal(recovered.template.rolePromptSnapshot)).toContain(
      "Configured pm:",
    );
    expect(configuredGovernorGoal(recovered.template.rolePromptSnapshot)).not.toContain(
      "Latest PM",
    );
    expect(applyRolePromptsToTemplate(recovered.template, configuration)).toEqual(
      recovered.template,
    );
    const freshIntake = applyRolePromptsToTemplate(recovered.template, configuration, {
      newIntake: true,
    });
    expect(configuredGovernorGoal(freshIntake.rolePromptSnapshot)).toContain("Latest PM changes");
    expect(freshIntake.stations[0]!.instructions.match(/Role guidance:/g)).toHaveLength(1);
    expect(
      templateDigest(applyRolePromptsToTemplate(SOFTWARE_APPLICATION_TEMPLATE, configuration)),
    ).not.toBe(before);
  });

  test.each(["new", "pull_request"] as const)(
    "PM guidance changes %s planning but mandatory boundaries remain",
    (kind) => {
      const prompt = plannerSystemPrompt("brief.md", "team.json", kind, "pr-source.md", snapshot());
      expect(prompt).toContain("Configured pm:");
      expect(prompt).not.toContain("Boris Cherny-inspired");
      expect(prompt).toContain("Do not build the app");
      expect(prompt).toContain("Only the separate Start Factory action can do that");
      if (kind === "pull_request") expect(prompt).toContain("not a new product intake");
    },
  );

  test("custom template text remains and unbound general stations stay unchanged", () => {
    const custom = {
      ...SOFTWARE_APPLICATION_TEMPLATE,
      origin: { kind: "user" as const },
      stations: SOFTWARE_APPLICATION_TEMPLATE.stations.map((s) => ({
        ...s,
        instructions: `My exact task for ${s.id}.`,
      })),
    };
    const configured = applyRolePromptsToTemplate(custom, snapshot());
    expect(configured.stations[0]!.instructions).toContain("My exact task for discovery.");
    const userLensText = { ...SOFTWARE_APPLICATION_TEMPLATE, origin: { kind: "user" as const } };
    expect(
      applyRolePromptsToTemplate(userLensText, snapshot()).stations[0]!.instructions,
    ).toContain(BUILTIN_STATION_LENSES.discovery);
    expect(applyRolePromptsToTemplate(BLANK_TEMPLATE, snapshot()).stations).toEqual(
      BLANK_TEMPLATE.stations,
    );
    expect(plannerSystemPrompt("brief.md")).toContain("Boris Cherny-inspired");
    expect(configuredGovernorGoal()).toContain("Boris Cherny-inspired");
  });
});
