import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const kit = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "factory-floor-kit.client.tsx"),
  "utf8",
);

describe("Floor kit chrome", () => {
  test("does not ship a plugin PromptEntry for Floor to mount", () => {
    expect(kit).not.toContain("export function PromptEntry");
    expect(kit).not.toContain("export function StartComposer");
    expect(kit).not.toContain("export function SteerComposer");
    expect(kit).not.toContain("export function NewRunComposer");
    expect(kit).toContain("export function FloorComposers");
    expect(kit).toContain("return null;");
  });
});
