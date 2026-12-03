import { describe, expect, test } from "vitest";
import { factoryProviderSelectionSnapshot } from "./provider-selection.server";

describe("factory provider selection snapshot", () => {
  test("canonicalizes defaults and explicit bindings with resolved classes", () => {
    const classes = {
      "pi/minimax/MiniMax-M3": "pi-minimax",
      "factory-goose/zai/glm-5.3": "goose-zai",
      codex: "openai-codex",
    };
    const first = factoryProviderSelectionSnapshot({
      automaticDefaults: ["pi/minimax/MiniMax-M3", "factory-goose/zai/glm-5.3"],
      explicitBindings: ["pi/minimax/MiniMax-M3"],
      resolvedProviderClasses: classes,
    });
    const reordered = factoryProviderSelectionSnapshot({
      automaticDefaults: ["factory-goose/zai/glm-5.3", "pi/minimax/MiniMax-M3"],
      explicitBindings: ["pi/minimax/MiniMax-M3", "pi/minimax/MiniMax-M3"],
      resolvedProviderClasses: classes,
    });
    expect(reordered).toEqual(first);
    expect(first.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(
      factoryProviderSelectionSnapshot({
        automaticDefaults: ["codex/gpt-5.4"],
        explicitBindings: [],
        resolvedProviderClasses: classes,
      }).digest,
    ).not.toBe(
      factoryProviderSelectionSnapshot({
        automaticDefaults: ["codex/gpt-5.4"],
        explicitBindings: [],
        resolvedProviderClasses: { ...classes, codex: "other-codex" },
      }).digest,
    );
  });

  test("changes when a provider default or its independence class changes", () => {
    const baseline = factoryProviderSelectionSnapshot({
      automaticDefaults: ["pi/minimax/MiniMax-M3"],
      explicitBindings: [],
      resolvedProviderClasses: { "pi/minimax/MiniMax-M3": "pi-minimax" },
    });
    const changedDefault = factoryProviderSelectionSnapshot({
      automaticDefaults: ["pi/minimax/MiniMax-M2.7"],
      explicitBindings: [],
      resolvedProviderClasses: { "pi/minimax/MiniMax-M2.7": "pi-minimax" },
    });
    const changedClass = factoryProviderSelectionSnapshot({
      automaticDefaults: ["codex/gpt-5.4"],
      explicitBindings: [],
      resolvedProviderClasses: { codex: "other-codex" },
    });
    expect(changedDefault.digest).not.toBe(baseline.digest);
    expect(changedClass.digest).not.toBe(
      factoryProviderSelectionSnapshot({
        automaticDefaults: ["codex/gpt-5.4"],
        explicitBindings: [],
        resolvedProviderClasses: { codex: "openai-codex" },
      }).digest,
    );
  });
});
