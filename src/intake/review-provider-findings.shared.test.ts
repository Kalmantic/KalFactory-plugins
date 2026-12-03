import { describe, expect, it } from "vitest";
import { reviewProviderFindings } from "./review-provider-findings.shared";

describe("reviewProviderFindings", () => {
  it("blocks Start and offers Sign in when the required provider needs login", () => {
    const result = reviewProviderFindings({
      mode: "require",
      binding: "claude/claude-opus-4-6",
      catalogComplete: true,
      providers: [
        {
          id: "claude",
          ready: false,
          enabled: true,
          error: "Sign in to Claude before starting",
        },
      ],
    });
    expect(result.startBlocked).toBe(true);
    expect(result.findings[0]).toMatchObject({
      providerId: "claude",
      state: "needs_attention",
      action: "sign_in",
      blocking: true,
    });
  });

  it("keeps the required unavailable provider as the only blocker when another provider is ready", () => {
    expect(
      reviewProviderFindings({
        mode: "require",
        binding: "claude/claude-opus-4-6",
        catalogComplete: true,
        providers: [
          { id: "claude", ready: false, enabled: true, error: "Provider is unavailable" },
          { id: "codex", ready: true, enabled: true },
        ],
      }),
    ).toEqual({
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
        {
          providerId: "codex",
          state: "ready",
          action: "none",
          blocking: false,
          detail: null,
        },
      ],
      startBlocked: true,
      fallbackProviderId: null,
    });
  });

  it("keeps a non-required unavailable provider nonblocking in provider order", () => {
    expect(
      reviewProviderFindings({
        mode: "require",
        binding: "claude/claude-opus-4-6",
        catalogComplete: true,
        providers: [
          { id: "claude", ready: false, enabled: true, error: "Provider is unavailable" },
          { id: "codex", ready: false, enabled: true, error: "Provider is unavailable" },
        ],
      }),
    ).toEqual({
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
        {
          providerId: "codex",
          state: "unavailable",
          action: "setup",
          blocking: false,
          detail: "Setup instructions",
        },
      ],
      startBlocked: true,
      fallbackProviderId: null,
    });
  });

  it("shows a blocking Choose provider row when the required provider is disabled", () => {
    const result = reviewProviderFindings({
      mode: "require",
      binding: "claude/claude-opus-4-6",
      catalogComplete: true,
      providers: [
        { id: "claude", ready: false, enabled: false },
        { id: "codex", ready: true, enabled: true },
      ],
    });
    expect(result.startBlocked).toBe(true);
    expect(result.findings[0]).toMatchObject({
      providerId: "claude",
      state: "unavailable",
      action: "choose_provider",
      blocking: true,
      detail: "Choose provider",
    });
  });

  it("shows a blocking Choose provider row when the required provider is absent", () => {
    const result = reviewProviderFindings({
      mode: "require",
      binding: "claude/claude-opus-4-6",
      catalogComplete: true,
      providers: [{ id: "codex", ready: true, enabled: true }],
    });
    expect(result.startBlocked).toBe(true);
    expect(result.findings[0]).toMatchObject({
      providerId: "claude",
      state: "unavailable",
      action: "choose_provider",
      blocking: true,
      detail: "Choose provider",
    });
  });

  it("keeps a quota-exhausted required provider blocking", () => {
    const result = reviewProviderFindings({
      mode: "require",
      binding: "claude/claude-opus-4-6",
      catalogComplete: true,
      providers: [{ id: "claude", ready: false, enabled: true, error: "quota exhausted" }],
    });
    expect(result.startBlocked).toBe(true);
    expect(result.findings[0]).toMatchObject({
      providerId: "claude",
      state: "needs_attention",
      action: "choose_provider",
      blocking: true,
    });
  });

  it("names a fallback and leaves Start available when quota blocks only the preferred provider", () => {
    const result = reviewProviderFindings({
      mode: "prefer",
      binding: "claude/claude-opus-4-6",
      catalogComplete: true,
      providers: [
        { id: "claude", ready: false, enabled: true, error: "quota exhausted" },
        { id: "codex", ready: true, enabled: true },
      ],
    });
    expect(result.startBlocked).toBe(false);
    expect(result.fallbackProviderId).toBe("codex");
    expect(result.findings.find((finding) => finding.providerId === "claude")?.action).toBe(
      "choose_provider",
    );
  });

  it("stays on Checking and does not block Start while the catalog is incomplete", () => {
    expect(
      reviewProviderFindings({
        mode: "require",
        binding: "claude/claude-opus-4-6",
        catalogComplete: false,
        providers: [],
      }),
    ).toEqual({
      findings: [
        {
          providerId: "catalog",
          state: "checking",
          action: "none",
          blocking: false,
          detail: "Checking...",
        },
      ],
      startBlocked: false,
      fallbackProviderId: null,
    });
  });
});
