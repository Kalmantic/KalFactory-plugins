import { describe, expect, test } from "vitest";
import { rebaseFactoryPoolToLive } from "./factory-pool.shared";
import {
  eligibleFactoryBindings,
  observedCatalogBindings,
  remainingQuota,
} from "./provider-quota.shared";

describe("provider quota preflight", () => {
  test("a model-specific window does not exhaust the rest of that provider", () => {
    expect(
      remainingQuota({
        providerId: "claude",
        status: "available",
        windows: [
          { id: "five_hour", remainingPct: 93 },
          { id: "weekly", remainingPct: 30 },
          { id: "weekly_model_fable", remainingPct: 0, usedPct: 100 },
        ],
      }),
    ).toBe("remaining");
  });

  test("extra-usage credits at zero do not exhaust a provider with remaining session quota", () => {
    expect(
      remainingQuota({
        providerId: "codex",
        status: "available",
        windows: [{ id: "session", remainingPct: 22, usedPct: 78 }],
        balances: [{ remaining: 0 }],
      }),
    ).toBe("remaining");
  });

  test("drops only the exhausted model binding and keeps sibling models", () => {
    const result = eligibleFactoryBindings({
      pool: [
        "claude/claude-fable-5",
        "claude/opus",
        "codex/gpt-5.4",
        "opencode/opencode/big-pickle",
      ],
      catalogBindings: [
        "claude/claude-fable-5",
        "claude/opus",
        "codex/gpt-5.4",
        "opencode/opencode/big-pickle",
      ],
      usage: [
        {
          providerId: "claude",
          status: "available",
          windows: [
            { id: "five_hour", remainingPct: 93 },
            { id: "weekly_model_fable", remainingPct: 0, usedPct: 100 },
          ],
        },
        {
          providerId: "codex",
          status: "available",
          windows: [{ id: "session", remainingPct: 22 }],
          balances: [{ remaining: 0 }],
        },
      ],
    });
    expect(result.bindings).toEqual([
      "claude/opus",
      "codex/gpt-5.4",
      "opencode/opencode/big-pickle",
    ]);
    expect(result.quotaExhausted).toBe(false);
  });

  test("matches an underscore model window to an underscore binding identity", () => {
    const result = eligibleFactoryBindings({
      pool: ["claude/claude_opus_5"],
      catalogBindings: ["claude/claude_opus_5"],
      usage: [
        {
          providerId: "claude",
          status: "available",
          windows: [{ id: "weekly_model_opus_5", remainingPct: 0, usedPct: 100 }],
        },
      ],
    });

    expect(result).toEqual({
      bindings: [],
      quotaExhausted: true,
    });
  });

  test("does not apply an underscore model window to a hyphen sibling", () => {
    const result = eligibleFactoryBindings({
      pool: ["claude/claude-opus-5"],
      catalogBindings: ["claude/claude-opus-5"],
      usage: [
        {
          providerId: "claude",
          status: "available",
          windows: [{ id: "weekly_model_opus_5", remainingPct: 0, usedPct: 100 }],
        },
      ],
    });

    expect(result).toEqual({
      bindings: ["claude/claude-opus-5"],
      quotaExhausted: false,
    });
  });

  test("does not apply a longer model version window to a shorter binding", () => {
    const result = eligibleFactoryBindings({
      pool: ["claude/claude-opus-5"],
      catalogBindings: ["claude/claude-opus-5"],
      usage: [
        {
          providerId: "claude",
          status: "available",
          windows: [{ id: "weekly_model_opus-5-5", remainingPct: 0, usedPct: 100 }],
        },
      ],
    });

    expect(result).toEqual({
      bindings: ["claude/claude-opus-5"],
      quotaExhausted: false,
    });
  });

  test("treats a zero remaining window as exhausted", () => {
    expect(
      remainingQuota({
        providerId: "codex",
        status: "available",
        windows: [{ remainingPct: 0, usedPct: 100 }],
      }),
    ).toBe("exhausted");
    expect(
      remainingQuota({
        providerId: "claude",
        status: "available",
        windows: [{ remainingPct: 40 }],
      }),
    ).toBe("remaining");
    expect(remainingQuota({ providerId: "opencode", status: "error" })).toBe("unknown");
  });

  test("keeps only catalog bindings that still have quota", () => {
    const result = eligibleFactoryBindings({
      pool: ["codex/gpt-5.4", "claude/opus", "opencode/anthropic/claude-sonnet-4"],
      catalogBindings: ["claude/opus", "opencode/anthropic/claude-sonnet-4"],
      usage: [
        { providerId: "claude", status: "available", windows: [{ remainingPct: 12 }] },
        { providerId: "opencode", status: "available", windows: [{ remainingPct: 0 }] },
      ],
    });
    expect(result).toEqual({ bindings: ["claude/opus"], quotaExhausted: false });
  });

  test("does not silently keep Codex GPT 5.4 when the catalog omitted it", () => {
    const result = eligibleFactoryBindings({
      pool: ["codex/gpt-5.4", "claude/opus"],
      catalogBindings: ["claude/opus"],
      usage: [{ providerId: "claude", status: "available", windows: [{ remainingPct: 8 }] }],
    });
    expect(result.bindings).toEqual(["claude/opus"]);
  });

  test("uses observed bindings from an incomplete catalog instead of wiping the pool", () => {
    expect(
      observedCatalogBindings({
        bindings: ["opencode/opencode/gpt-5.5", "claude/claude-opus-4-6"],
      }),
    ).toEqual(["opencode/opencode/gpt-5.5", "claude/claude-opus-4-6"]);
    expect(observedCatalogBindings({ bindings: [] })).toBeNull();
    const result = eligibleFactoryBindings({
      pool: ["opencode/opencode/gpt-5.5", "codex/gpt-5.4"],
      catalogBindings: observedCatalogBindings({
        bindings: ["opencode/opencode/gpt-5.5", "claude/claude-opus-4-6"],
      }),
      usage: [{ providerId: "opencode", status: "available" }],
    });
    expect(result.bindings).toEqual(["opencode/opencode/gpt-5.5"]);
  });

  test("keeps a signed-in provider whose usage the host cannot read", () => {
    const result = eligibleFactoryBindings({
      pool: ["claude/claude-haiku-4-5", "codex/gpt-6.1-sol"],
      catalogBindings: ["claude/claude-haiku-4-5", "codex/gpt-6.1-sol"],
      usage: [
        { providerId: "claude", status: "unavailable", windows: [] },
        { providerId: "codex", status: "available", windows: [{ remainingPct: 98 }] },
      ],
    });
    expect(result).toEqual({
      bindings: ["claude/claude-haiku-4-5", "codex/gpt-6.1-sol"],
      quotaExhausted: false,
    });
  });

  test("fails closed when the host catalog is unavailable", () => {
    expect(
      eligibleFactoryBindings({
        pool: ["codex/gpt-5.4"],
        catalogBindings: null,
        usage: [{ providerId: "codex", status: "available", windows: [{ remainingPct: 50 }] }],
      }).bindings,
    ).toEqual([]);
  });

  test("keeps catalog bindings when usage is unknown instead of inventing a fallback model", () => {
    expect(
      eligibleFactoryBindings({
        pool: ["claude/claude-opus-4-6", "codex/gpt-5.4"],
        catalogBindings: ["claude/claude-opus-4-6"],
        usage: null,
      }).bindings,
    ).toEqual(["claude/claude-opus-4-6"]);
  });

  test("does not overlay quota for a leftover OpenCode when this host still has Anthropic", () => {
    const catalogBindings = ["opencode/opencode/big-pickle", "claude/claude-opus-5"] as const;
    const result = eligibleFactoryBindings({
      pool: rebaseFactoryPoolToLive(["opencode/opencode/big-pickle"], catalogBindings),
      catalogBindings,
      usage: [
        {
          providerId: "opencode",
          status: "available",
          windows: [{ remainingPct: 0, usedPct: 100 }],
        },
        { providerId: "claude", status: "available", windows: [{ remainingPct: 64 }] },
      ],
    });
    expect(result).toEqual({
      bindings: ["claude/claude-opus-5"],
      quotaExhausted: false,
    });
  });
});
