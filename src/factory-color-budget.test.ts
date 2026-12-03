import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname);
const ACCENT_FILL_OWNERS = new Set([
  "factory-builder.client.tsx",
  "factory-floor-kit.client.tsx",
  "intake/panel.client.tsx",
  // The proposal overlay owns the one filled accent on its screen, and only
  // while its start action can run.
  "intake/proposal.client.tsx",
]);
// The Floor draws its first lane and boot slab in Lemon, as the prototype does. That is art,
// not an action: it may take the accent anywhere except text and thin lines.
const ACCENT_ART_OWNERS = new Set(["factory-floor.client.tsx"]);
const ACCENT_ROLE = /theme\.colors\.accent\b/;
const ACCENT_TEXT_OR_LINE = /(color|borderColor):\s*theme\.colors\.accent\b/;
const RAW_BRAND_COLOR = /#(?:f5c518|ff5a1f)\b/i;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    // A test fixture that stands in for the host carries the host's palette
    // values. It is not product UI.
    if (entry.isDirectory()) {
      return entry.name === "test-fixtures" ? [] : sourceFiles(entryPath);
    }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [entryPath];
  });
}

function linesMatching(filePath: string, pattern: RegExp): string[] {
  const relative = path.relative(SOURCE_ROOT, filePath);
  return readFileSync(filePath, "utf8")
    .split("\n")
    .flatMap((line, index) =>
      pattern.test(line) ? [`${relative}:${index + 1} ${line.trim()}`] : [],
    );
}

describe("Factory color budget", () => {
  it("keeps Lemon out of text and thin-line roles", () => {
    const violations = sourceFiles(SOURCE_ROOT).flatMap((filePath) =>
      linesMatching(filePath, ACCENT_TEXT_OR_LINE),
    );
    expect(violations).toEqual([]);
  });

  it("limits Lemon fills to reviewed primary-action owners", () => {
    const violations = sourceFiles(SOURCE_ROOT).flatMap((filePath) => {
      const hits = linesMatching(filePath, ACCENT_ROLE);
      if (hits.length === 0) return [];
      const relative = path.relative(SOURCE_ROOT, filePath);
      if (ACCENT_ART_OWNERS.has(relative)) return [];
      if (!ACCENT_FILL_OWNERS.has(relative)) return hits;
      return hits.filter((hit) => !hit.includes("backgroundColor:"));
    });
    expect(violations).toEqual([]);
  });

  it("does not duplicate Lemon or Tangerine as raw source colors", () => {
    const violations = sourceFiles(SOURCE_ROOT).flatMap((filePath) =>
      linesMatching(filePath, RAW_BRAND_COLOR),
    );
    expect(violations).toEqual([]);
  });
});
