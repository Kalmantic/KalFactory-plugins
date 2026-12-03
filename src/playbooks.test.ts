import { describe, expect, test } from "vitest";
import { PLAYBOOK_V1_EXAMPLE, validatePlaybookV1, type PlaybookV1 } from "./playbooks.shared";

function validPlaybook(): unknown {
  return JSON.parse(JSON.stringify(PLAYBOOK_V1_EXAMPLE));
}

describe("playbook v1 validation", () => {
  test("accepts the canonical example", () => {
    const result = validatePlaybookV1(validPlaybook());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.playbook.steps).toHaveLength(3);
      expect(result.playbook.steps[0]?.kind).toBe("station");
    }
  });

  test("rejects an unknown schema version", () => {
    const playbook = validPlaybook() as Record<string, unknown>;
    playbook.schemaVersion = 2;
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/schema version/i);
  });

  test("rejects duplicate step ids", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    playbook.steps[1].id = playbook.steps[0].id;
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/duplicate step id/i);
  });

  test("rejects needs that reference an unknown step", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    playbook.steps[1].needs = ["does-not-exist"];
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/unknown step/i);
  });

  test("rejects dependency cycles", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    playbook.steps[0].needs = ["approve"];
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/cycle/i);
  });

  test("rejects a gate without a prompt and a work step without a goal", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    delete playbook.steps[2].prompt;
    playbook.steps.push({ id: "extra", kind: "agent" });
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.join(" ")).toMatch(/steps.2.prompt/i);
      expect(result.issues.join(" ")).toMatch(/goal/i);
    }
  });

  test("rejects retry limits above two", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    playbook.steps[0].retry = { limit: 3 };
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/retry/i);
  });

  test("rejects self-dependencies", () => {
    const playbook = validPlaybook() as { steps: Array<Record<string, unknown>> };
    playbook.steps[1].needs = ["review"];
    const result = validatePlaybookV1(playbook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toMatch(/needs itself/i);
  });

  test("typing helper: the example is a PlaybookV1", () => {
    const playbook: PlaybookV1 = PLAYBOOK_V1_EXAMPLE;
    expect(playbook.schemaVersion).toBe(1);
  });
});
