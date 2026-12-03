import { describe, expect, it } from "vitest";
import { startProviderRecheck } from "./start-readiness.shared";

describe("startProviderRecheck", () => {
  it("blocks a required provider that is no longer eligible", () => {
    expect(
      startProviderRecheck({
        mode: "require",
        binding: "claude/claude-opus-4-6",
        eligibleBindings: ["codex/gpt-5.5"],
        quotaExhausted: false,
        catalogComplete: true,
      }),
    ).toEqual({
      ok: false,
      message: "The required provider is not ready. Choose another provider, then start again.",
    });
  });

  it("blocks start when a fresh catalog shows the quota is exhausted", () => {
    expect(
      startProviderRecheck({
        mode: "auto",
        binding: null,
        eligibleBindings: [],
        quotaExhausted: true,
        catalogComplete: true,
      }),
    ).toEqual({ ok: false, message: "Provider usage limit reached." });
  });

  it("keeps start available when a preferred binding can fall back", () => {
    expect(
      startProviderRecheck({
        mode: "prefer",
        binding: "claude/claude-opus-4-6",
        eligibleBindings: ["codex/gpt-5.5"],
        quotaExhausted: false,
        catalogComplete: true,
      }),
    ).toEqual({ ok: true });
  });

  it("does not block when the host catalog could not be loaded", () => {
    expect(
      startProviderRecheck({
        mode: "require",
        binding: "claude/claude-opus-4-6",
        eligibleBindings: [],
        quotaExhausted: false,
        catalogComplete: false,
      }),
    ).toEqual({ ok: true });
  });
});
