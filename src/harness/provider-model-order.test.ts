import { describe, expect, test } from "vitest";
import {
  compareFactoryMakerBindings,
  compareHostOrderedBindings,
  selectLiveMaker,
} from "./factory-pool.shared";
import {
  applyHostModelOrder,
  clearHostModelOrder,
  hostModelRank,
} from "./provider-model-order.shared";
import { loadHostProviderCatalog } from "../templates/providers.server";

describe("host model order", () => {
  test("ranks a provider's models by the order the host returned", () => {
    clearHostModelOrder();
    applyHostModelOrder(["codex/gpt-6.1-sol", "codex/gpt-6-astra", "codex/gpt-5.6-sol"]);

    expect(hostModelRank("codex/gpt-6-astra")).toBe(1);
    expect(hostModelRank("codex/gpt-5.6-sol")).toBe(2);
    expect(hostModelRank("codex/never-seen")).toBe(-1);

    const ranked = [
      "codex/gpt-5.6-sol",
      "codex/never-seen",
      "codex/gpt-6-astra",
      "codex/gpt-6.1-sol",
    ].sort(compareHostOrderedBindings);

    expect(ranked).toEqual([
      "codex/gpt-6.1-sol",
      "codex/gpt-6-astra",
      "codex/gpt-5.6-sol",
      "codex/never-seen",
    ]);
  });

  test("a provider the host did not order keeps its fallback order", () => {
    clearHostModelOrder();
    applyHostModelOrder(["codex/gpt-6-astra"]);

    // Claude was never ordered by the host, so the static fallback applies.
    expect(
      ["claude/claude-haiku-4-5", "claude/claude-opus-5"].sort(compareHostOrderedBindings),
    ).toEqual(["claude/claude-opus-5", "claude/claude-haiku-4-5"]);
  });

  test("the maker is the host's first choice for the first provider in policy order", async () => {
    clearHostModelOrder();
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "codex",
                status: "ready",
                enabled: true,
                models: [
                  { id: "gpt-6.1-sol" },
                  { id: "gpt-6-astra", isDefault: true },
                  { id: "gpt-5.6-sol" },
                ],
              },
              {
                provider: "claude",
                status: "ready",
                enabled: true,
                models: [{ id: "claude-opus-5", isDefault: true }],
              },
            ],
          }),
        },
      },
      { cwd: "/controlled", supportedProviderIds: ["codex", "claude"] },
    );

    expect(catalog.modelOrder?.slice(0, 2)).toEqual(["codex/gpt-6.1-sol", "codex/gpt-6-astra"]);
    // The provider order stays a product policy; the model order is the host's.
    expect(selectLiveMaker(["codex/gpt-5.6-sol", "claude/claude-opus-5"])).toBe(
      "claude/claude-opus-5",
    );
    expect(selectLiveMaker(["codex/gpt-5.6-sol", "codex/gpt-6-astra", "codex/gpt-6.1-sol"])).toBe(
      "codex/gpt-6.1-sol",
    );
  });

  test("comparing across providers keeps the policy order", () => {
    clearHostModelOrder();
    expect(compareFactoryMakerBindings("claude/claude-opus-5", "codex/gpt-6-astra")).toBeLessThan(
      0,
    );
    expect(compareFactoryMakerBindings("codex/gpt-6-astra", "pi/minimax/MiniMax-M3")).toBeLessThan(
      0,
    );
  });
});
