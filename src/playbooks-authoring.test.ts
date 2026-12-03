import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";

describe("playbook authoring skill", () => {
  test("ships a distributable SKILL.md that matches the v1 surface", async () => {
    const text = await readFile(
      path.resolve(__dirname, "../skills/playbook-authoring/SKILL.md"),
      "utf8",
    );
    expect(text).toMatch(/^---\nname: playbook-authoring\ndescription: /m);
    // The drafting loop names the real RPCs in the right order.
    expect(text).toContain("playbook.validate");
    expect(text).toContain("playbook.save");
    expect(text.indexOf("playbook.validate")).toBeLessThan(text.indexOf("playbook.save"));
    // The schema guidance matches the pinned v1 schema.
    expect(text).toContain("schemaVersion: 1");
    expect(text).toMatch(/# station \| agent \| coworker \| gate \| script/);
    // The checker requirement and the validate-before-save discipline are stated.
    expect(text).toMatch(/at least one .{0,40}station.{0,40}role: checking/);
    expect(text).toContain("Never save invalid YAML");
  });
});
