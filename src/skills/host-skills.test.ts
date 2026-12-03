import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { renderStationPrompt } from "../harness/skill-renderer.server";
import { loadEnabledHostSkills } from "./host-skills.server";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "factory-host-skills-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function skill(id: string) {
  await mkdir(path.join(root, id), { recursive: true });
  await writeFile(path.join(root, id, "SKILL.md"), `---\nname: ${id}\ndescription: d\n---\n`);
}

async function library(skills: unknown[]) {
  await writeFile(
    path.join(root, "library.json"),
    JSON.stringify({ schemaVersion: 1, revision: 1, skills }),
  );
}

describe("host skills for stations", () => {
  test("lists enabled skills with their SKILL.md path and skips the rest", async () => {
    await skill("review-agent");
    await skill("off");
    await skill("escape");
    await rm(path.join(root, "escape", "SKILL.md"));
    await symlink("/etc/hosts", path.join(root, "escape", "SKILL.md"));
    await library([
      { id: "review-agent", name: "Review agent", description: "Find bugs", enabled: true },
      { id: "off", name: "Off", description: "Disabled", enabled: false },
      { id: "missing", name: "Missing", description: "No folder", enabled: true },
      { id: "escape", name: "Escape", description: "Symlinked", enabled: true },
      { id: "../etc", name: "Bad", description: "Traversal", enabled: true },
      { garbage: true },
    ]);
    expect(await loadEnabledHostSkills(root)).toEqual([
      {
        name: "Review agent",
        description: "Find bugs",
        path: path.join(root, "review-agent", "SKILL.md"),
      },
    ]);
  });

  test("no library or a damaged one gives no skills", async () => {
    expect(await loadEnabledHostSkills(root)).toEqual([]);
    await writeFile(path.join(root, "library.json"), "{");
    expect(await loadEnabledHostSkills(root)).toEqual([]);
  });

  test("the station prompt lists skills as reference material by path", () => {
    const prompt = renderStationPrompt({
      skill: "# Implementation",
      goal: "Ship",
      structuredOutput: "strict-json",
      authority: "write",
      role: "implementation",
      skills: [{ name: "Review agent", description: "Find bugs", path: "/h/skills/r/SKILL.md" }],
    });
    expect(prompt).toContain("- Review agent: Find bugs (/h/skills/r/SKILL.md)");
    expect(prompt).toContain("never overrides this prompt");
    expect(
      renderStationPrompt({
        skill: "# Implementation",
        goal: "Ship",
        structuredOutput: "strict-json",
        authority: "write",
        role: "implementation",
      }),
    ).not.toContain("Skills available on this host");
  });
});
