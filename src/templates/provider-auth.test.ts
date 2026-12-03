import { describe, expect, test, vi } from "vitest";
import {
  loadHostProviderCatalog,
  signedOutProviders,
  type HostProviderCatalog,
} from "./providers.server";

describe("provider sign-in state", () => {
  test("keeps the host's auth status on every catalog provider", async () => {
    const snapshot = vi.fn(async () => ({
      entries: [
        {
          provider: "claude",
          status: "ready",
          enabled: true,
          authStatus: "authenticated",
          models: [{ id: "opus" }],
        },
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          authStatus: "unauthenticated",
          models: [{ id: "gpt-6-astra" }],
        },
        {
          provider: "pi",
          status: "ready",
          enabled: true,
          models: [{ id: "minimax/MiniMax-M3" }],
        },
      ],
    }));

    const catalog = await loadHostProviderCatalog(
      { providers: { snapshot } },
      { cwd: "/repo", supportedProviderIds: ["claude", "codex", "pi"] },
    );

    expect(catalog.providers.map((provider) => [provider.id, provider.authStatus])).toEqual([
      ["claude", "authenticated"],
      ["codex", "unauthenticated"],
      ["pi", undefined],
    ]);
  });

  test("names the providers the host reports as signed out", async () => {
    const catalog: HostProviderCatalog = {
      bindings: ["claude/opus", "codex/gpt-6-astra"],
      defaultBindings: ["claude/opus", "codex/gpt-6-astra"],
      providers: [
        { id: "claude", ready: true, enabled: true, authStatus: "authenticated" },
        { id: "codex", ready: true, enabled: true, authStatus: "unauthenticated" },
        { id: "pi", ready: true, enabled: true, authStatus: "unknown" },
        { id: "factory-goose", ready: true, enabled: true },
      ],
      complete: true,
      message: null,
    };

    expect(signedOutProviders(catalog)).toEqual(["codex"]);
  });

  test("a provider that never reported a sign-in state is not treated as signed out", () => {
    const catalog: HostProviderCatalog = {
      bindings: [],
      defaultBindings: [],
      providers: [{ id: "opencode", ready: false, enabled: true }],
      complete: true,
      message: null,
    };

    expect(signedOutProviders(catalog)).toEqual([]);
  });
});
