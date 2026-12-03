import { describe, expect, it } from "vitest";
import { bindingForProvider } from "./factory-planning-provider.shared";

describe("bindingForProvider", () => {
  it("matches a provider id to a live model binding", () => {
    expect(bindingForProvider("codex", ["claude/claude-opus-4-6", "codex/gpt-5.5"])).toBe(
      "codex/gpt-5.5",
    );
  });

  it("returns nothing when that provider is not ready", () => {
    expect(bindingForProvider("codex", ["claude/claude-opus-4-6"])).toBeUndefined();
  });
});
