import { describe, expect, test } from "vitest";
import { FactoryTemplateV1Schema } from "./templates/template.shared";
import { validatePlaybookV1, type PlaybookV1 } from "./playbooks.shared";
import { playbookTemplateFromPlaybook } from "./playbooks-template.server";

function playbook(steps: unknown[]): PlaybookV1 {
  const result = validatePlaybookV1({
    schemaVersion: 1,
    id: "translate-test.v1",
    name: "Translate test",
    steps,
  });
  if (!result.ok) throw new Error(`fixture playbook must be valid: ${result.issues.join("; ")}`);
  return result.playbook;
}

describe("playbook to Factory template translation", () => {
  test("translates a station and agent playbook into a schema-valid Factory template", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([
        { id: "build", kind: "station", role: "implementation", goal: "Build the app." },
        { id: "review", kind: "agent", goal: "Review it.", needs: ["build"] },
        { id: "verify", kind: "station", role: "checking", goal: "Check it.", needs: ["build"] },
      ]),
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const parsed = FactoryTemplateV1Schema.safeParse(result.template);
    if (!parsed.success) {
      console.log(
        parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n"),
      );
    }
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.stations).toHaveLength(3);
      // First work step becomes the core Maker; first checking step the core Checker.
      expect(parsed.data.stations.map((station) => station.id).sort()).toEqual([
        "checker",
        "maker",
        "review",
      ]);
      // Makers chain; the Checker waits for every maker and keeps its own need.
      expect(parsed.data.dependencies).toEqual([
        { from: "maker", to: "review", condition: "success" },
        { from: "review", to: "checker", condition: "success" },
      ]);
      const checker = parsed.data.stations.find((station) => station.id === "checker");
      expect(checker?.role).toBe("checker");
      expect(checker?.authority).toBe("verify");
      expect(checker?.checks).toEqual(["review"]);
      expect(checker?.binding).toEqual({ kind: "pack_role", role: "checking" });
      expect(parsed.data.executionProfile).toBe("app-maker-checker.v1");
      const maker = parsed.data.stations.find((station) => station.id === "maker");
      expect(maker?.binding).toEqual({ kind: "pack_role", role: "implementation" });
    }
  });

  test("refuses a playbook with no checking step", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([{ id: "build", kind: "station", role: "implementation", goal: "Build." }]),
    );
    expect(result.kind).toBe("needs_checker");
    if (result.kind === "needs_checker") {
      expect(result.reason).toContain("Checker");
    }
  });

  test("refuses gate, script and coworker steps with each step named", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([
        { id: "build", kind: "station", role: "implementation", goal: "Build." },
        { id: "approve", kind: "gate", prompt: "Ship it?" },
        { id: "run-check", kind: "script", run: "check.sh", goal: "Check." },
        { id: "report", kind: "coworker", coworkerId: "boris", goal: "Report." },
      ]),
    );
    expect(result.kind).toBe("unsupported");
    if (result.kind !== "unsupported") return;
    expect(result.unsupportedSteps.map((step) => step.id)).toEqual([
      "approve",
      "run-check",
      "report",
    ]);
    expect(result.unsupportedSteps[0]?.reason).toContain("gate");
  });

  test("translates kebab step ids to template-safe underscore ids and remaps needs", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([
        { id: "first-step", kind: "agent", goal: "First." },
        {
          id: "second-step",
          kind: "station",
          role: "implementation",
          goal: "Second.",
          needs: ["first-step"],
        },
        {
          id: "third-step",
          kind: "station",
          role: "checking",
          goal: "Check it.",
          needs: ["second-step"],
        },
      ]),
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.template.stations.map((station) => station.id).sort()).toEqual([
      "checker",
      "maker",
      "second_step",
    ]);
    // Original need first_step -> second_step becomes maker -> second_step; the
    // pack chains makers and routes every maker to the Checker.
    expect(result.template.dependencies).toEqual([
      { from: "maker", to: "second_step", condition: "success" },
      { from: "second_step", to: "checker", condition: "success" },
    ]);
  });

  test("maps model pins to required model choices", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([
        {
          id: "build",
          kind: "station",
          role: "implementation",
          goal: "Build.",
          model: "pi/openrouter/moonshotai/kimi-k2.7-code",
        },
        { id: "check", kind: "station", role: "checking", goal: "Check.", needs: ["build"] },
      ]),
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const pinned = result.template.stations.find((station) => station.id === "maker");
    expect(pinned?.modelChoice).toEqual({
      mode: "require",
      binding: "pi/openrouter/moonshotai/kimi-k2.7-code",
    });
  });

  test("lays stations out in dependency-depth columns", () => {
    const result = playbookTemplateFromPlaybook(
      playbook([
        { id: "a", kind: "agent", goal: "A." },
        { id: "b", kind: "agent", goal: "B.", needs: ["a"] },
        { id: "c", kind: "agent", goal: "C.", needs: ["b"] },
        { id: "d", kind: "agent", goal: "D.", needs: ["a"] },
        { id: "e", kind: "station", role: "checking", goal: "E.", needs: ["c", "d"] },
      ]),
    );
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    // The pack chains work stations in sequence, so d runs after c even though
    // the playbook only declared d after a.
    expect(result.template.layout.maker.column).toBe(0);
    expect(result.template.layout.b.column).toBe(1);
    expect(result.template.layout.c.column).toBe(2);
    expect(result.template.layout.d.column).toBe(3);
    expect(result.template.layout.checker.column).toBe(4);
  });
});
