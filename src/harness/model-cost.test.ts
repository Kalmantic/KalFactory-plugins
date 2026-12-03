import { afterEach, describe, expect, test } from "vitest";
import {
  clearHostModelPrices,
  costsNoMoreThan,
  hostModelPriceEstimate,
  modelCost,
  recordHostModelPrice,
} from "./model-cost.shared";

describe("model cost", () => {
  afterEach(() => {
    clearHostModelPrices();
  });

  test("a name tier stands alone in the model id", () => {
    expect(modelCost("claude/claude-haiku-4-5").tier).toBe(1);
    expect(modelCost("pi/minimax/minimax-m3-flash").tier).toBe(1);
    expect(modelCost("codex/gpt-5.5-mini").tier).toBe(1);
    expect(modelCost("claude/claude-sonnet-5").tier).toBe(2);
    expect(modelCost("claude/claude-opus-5").tier).toBe(3);
    expect(modelCost("claude/claude-fable-5").tier).toBe(3);
    // "gemini" is not "mini", and "minimax" is not "mini".
    expect(modelCost("opencode/google/gemini-3-pro").tier).toBe(3);
    expect(modelCost("pi/minimax/minimax-m3").tier).toBe(3);
  });

  test("the host's price outranks the name and compares exactly", () => {
    recordHostModelPrice("opencode/anthropic/claude-haiku-4-5", "opencode", {
      metadata: { cost: { input: 1, output: 5 } },
    });
    recordHostModelPrice("opencode/opencode/big-pickle", "opencode", {
      metadata: { cost: { input: 0, output: 0 } },
    });
    expect(modelCost("opencode/anthropic/claude-haiku-4-5")).toEqual({ tier: 1, estimate: 8 });
    expect(modelCost("opencode/opencode/big-pickle")).toEqual({ tier: 0, estimate: 0 });
    expect(
      costsNoMoreThan({ tier: 1, estimate: 9 }, modelCost("opencode/anthropic/claude-haiku-4-5")),
    ).toBe(false);
    expect(costsNoMoreThan(modelCost("claude/claude-opus-5"), { tier: 1 })).toBe(false);
  });

  test("Pi reads only its normalized catalog price, and a zero Pi rate is unknown", () => {
    const pricing = {
      currency: "USD",
      unit: "per-million-tokens",
      source: "provider-catalog",
      input: 0.3,
      output: 1.2,
    };
    expect(hostModelPriceEstimate("pi", { metadata: { tokenPricing: pricing } })).toBeCloseTo(2.1);
    expect(
      hostModelPriceEstimate("pi", { metadata: { tokenPricing: { ...pricing, input: 0 } } }),
    ).toBeNull();
    expect(hostModelPriceEstimate("claude", { metadata: { cost: { input: 1, output: 5 } } })).toBe(
      null,
    );
  });
});
