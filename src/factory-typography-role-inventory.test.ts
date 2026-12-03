import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname);
function clientFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return clientFiles(absolute);
    if (!/\.client\.tsx?$/.test(entry.name)) return [];
    return [path.relative(SOURCE_ROOT, absolute)];
  });
}

const CLIENT_FILES = clientFiles(SOURCE_ROOT).sort();

type TypographyRole = "data" | "display";

function assignedStyles(file: string, role: TypographyRole): string[] {
  const lines = readFileSync(path.join(SOURCE_ROOT, file), "utf8").split("\n");
  return lines.flatMap((line, index) => {
    if (!line.includes(`...typography.${role}`)) return [];
    const inline = line.match(/^\s*([A-Za-z][A-Za-z0-9]*):.*\.\.\.typography\./)?.[1];
    if (inline) return [`${file}:${inline}`];
    for (let cursor = index - 1; cursor >= Math.max(0, index - 3); cursor -= 1) {
      const property = lines[cursor]!.match(/^\s*([A-Za-z][A-Za-z0-9]*):\s*\{\s*$/)?.[1];
      if (property) return [`${file}:${property}`];
    }
    return [`${file}:<unclassified:${index + 1}>`];
  });
}

describe("Factory typography role inventory", () => {
  test("does not bypass semantic roles with direct Factory font families", () => {
    const directFamilies = CLIENT_FILES.flatMap((file) =>
      readFileSync(path.join(SOURCE_ROOT, file), "utf8")
        .split("\n")
        .flatMap((line, index) =>
          /IBM Plex Mono|Young Serif/.test(line) ? [`${file}:${index + 1} ${line.trim()}`] : [],
        ),
    );

    expect(directFamilies).toEqual([]);
  });

  test("classifies every data and display role at a named style boundary", () => {
    const unclassified = CLIENT_FILES.flatMap((file) =>
      readFileSync(path.join(SOURCE_ROOT, file), "utf8")
        .split("\n")
        .flatMap((line, index) =>
          /\btypography\.(?:data|display)\b/.test(line) && !line.includes("...typography.")
            ? [`${file}:${index + 1} ${line.trim()}`]
            : [],
        ),
    );

    expect(unclassified).toEqual([]);
  });

  test("limits IBM Plex Mono to station and machine data", () => {
    const dataStyles = CLIENT_FILES.flatMap((file) => assignedStyles(file, "data"));

    expect(dataStyles).toEqual([
      "factory-attention.client.tsx:eyebrow",
      "factory-attention.client.tsx:context",
      "factory-builder.client.tsx:nodeMeta",
      "factory-floor-kit.client.tsx:squadMeta",
      "factory-floor-kit.client.tsx:termPv",
    ]);
    expect(dataStyles.some((style) => /:(?:termSt\w*|termName)$/.test(style))).toBe(false);
  });

  test("keeps Young Serif out of the plugin; the host's start chat owns the display face", () => {
    const displayStyles = CLIENT_FILES.flatMap((file) => assignedStyles(file, "display"));

    expect(displayStyles).toEqual([]);
  });
});
