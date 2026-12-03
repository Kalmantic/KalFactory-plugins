import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { renderStationPrompt } from "../harness/skill-renderer.server";
import { bundledPackRoot } from "./pack-io.server";

type StationAuthority = "read" | "network_read" | "write" | "verify";

function renderedSkill(input: {
  packId: "software-application.v1" | "app-maker-checker.v1" | "pull-request.v1";
  skillId: string;
  authority: StationAuthority;
  role: string;
}): string {
  const skill = readFileSync(
    path.join(bundledPackRoot(input.packId), "skills", `${input.skillId}.md`),
    "utf8",
  );
  return renderStationPrompt({
    skill,
    goal: "Create a scheduling product for independent music teachers",
    structuredOutput: "native",
    authority: input.authority,
    role: input.role,
  });
}

function hasClause(prompt: string, patterns: RegExp[]): boolean {
  return prompt
    .split(/\n+|[.!?]\s+/)
    .some((clause) => patterns.every((pattern) => pattern.test(clause)));
}

describe("generated-product design boundary", () => {
  test("makes product research proportionate and grounds users, problem, and market in sources", () => {
    const prompt = renderedSkill({
      packId: "software-application.v1",
      skillId: "component-research",
      authority: "network_read",
      role: "research",
    });

    expect(prompt).toMatch(/\b(?:proportionate|proportional)\b|\bin proportion to\b/i);
    expect(prompt).toMatch(/\busers?\b/i);
    expect(prompt).toMatch(/\bproblem\b/i);
    expect(prompt).toMatch(/\bmarket\b/i);
    expect(hasClause(prompt, [/sources?|citations?/i, /assumptions?/i])).toBe(true);
  });

  test.each([
    ["product-discovery", "read", "discovery"],
    ["experience-design", "read", "design"],
  ] as const)("keeps sources separate from assumptions in %s", (skillId, authority, role) => {
    const prompt = renderedSkill({
      packId: "software-application.v1",
      skillId,
      authority,
      role,
    });

    expect(hasClause(prompt, [/sources?|user statements?/i, /assumptions?/i])).toBe(true);
  });

  test("keeps PR Design inside its evidence and product-source boundary", () => {
    const prompt = renderedSkill({
      packId: "pull-request.v1",
      skillId: "experience-design",
      authority: "read",
      role: "design",
    });

    expect(prompt).toContain("docs/design.md");
    expect(prompt).toContain(".openfactory/experience-receipt.v1.json");
    expect(prompt).toMatch(/evidence/i);
    expect(prompt).toMatch(/assumptions/i);
    expect(prompt).toMatch(/gaps/i);
    expect(prompt).toMatch(/preserve[^.]{0,160}(?:existing|current)[^.]{0,80}(?:brand|identity)/i);
    expect(prompt).toMatch(/do not (?:write|modify)[^.]{0,80}(?:product|application) source/i);
    expect(
      hasClause(prompt, [
        /Factory|OpenFactory/i,
        /theme|styling|Lemon|Tangerine|Young Serif|square geometry|layout patterns/i,
        /inherit|copy|default/i,
        /\bnot\b|never|must not/i,
      ]),
    ).toBe(true);
  });

  test.each([
    ["software-application.v1", "experience-design", "read", "design"],
    ["software-application.v1", "implementation", "write", "implementation"],
    ["app-maker-checker.v1", "app-maker", "write", "implementation"],
  ] as const)(
    "%s %s preserves brand and creates a product-specific design system without Factory inheritance",
    (packId, skillId, authority, role) => {
      const prompt = renderedSkill({ packId, skillId, authority, role });

      expect(prompt).toMatch(
        /preserve[^.]{0,160}(?:existing|user(?:'s)?|user-supplied)[^.]{0,80}brand/i,
      );
      expect(prompt).toMatch(/product[- ]specific design system/i);
      expect(
        hasClause(prompt, [
          /Factory|OpenFactory/i,
          /quiet[- ]factory|styling|orchestration UI|names|marks|Lemon|Tangerine|Young Serif|square geometry|layout patterns/i,
          /default|inherit|copy/i,
          /\bnot\b|never|must not|rather than/i,
        ]),
      ).toBe(true);
    },
  );

  test.each([
    ["software-application.v1", "product-checker"],
    ["app-maker-checker.v1", "app-checker"],
  ] as const)(
    "%s Checker rejects ungrounded Factory-theme or template leakage",
    (packId, skillId) => {
      const prompt = renderedSkill({
        packId,
        skillId,
        authority: "verify",
        role: "checking",
      });

      expect(
        hasClause(prompt, [
          /reject/i,
          /Factory|OpenFactory/i,
          /theme|template|quiet[- ]factory/i,
          /leak|inherit|copy/i,
          /ground|brief|brand|research/i,
        ]),
      ).toBe(true);
    },
  );
});
