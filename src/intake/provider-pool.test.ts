import { describe, expect, test } from "vitest";
import type { HostProviderCatalog } from "../templates/providers.server";
import { providerPoolEntries, signedOutProviderIds } from "./provider-pool.server";

const classes: Record<string, string> = {
  claude: "anthropic-claude",
  codex: "openai-codex",
};

function catalog(overrides: Partial<HostProviderCatalog> = {}): HostProviderCatalog {
  return {
    bindings: ["codex/gpt-5.4", "claude/opus"],
    defaultBindings: ["codex/gpt-5.4"],
    providers: [
      { id: "codex", ready: true, enabled: true },
      { id: "claude", ready: true, enabled: true },
    ],
    complete: true,
    message: null,
    ...overrides,
  };
}

describe("provider pool", () => {
  test("the pool follows the host's model order rather than a plugin table", () => {
    const pool = providerPoolEntries({
      catalog: catalog({
        bindings: ["codex/gpt-5.4", "codex/gpt-6-astra"],
        defaultBindings: ["codex/gpt-6-astra"],
        modelOrder: ["codex/gpt-6-astra", "codex/gpt-5.4"],
      }),
      classes,
    });
    expect(pool.map((entry) => entry.provider)).toEqual(["codex/gpt-6-astra", "codex/gpt-5.4"]);
    expect(pool[0]?.isDefault).toBe(true);
    expect(pool[1]?.isDefault).toBe(false);
  });

  test("each binding carries its independence class", () => {
    const pool = providerPoolEntries({
      catalog: catalog({ modelOrder: ["claude/opus", "codex/gpt-5.4"] }),
      classes,
    });
    expect(pool.map((entry) => entry.independenceClass)).toEqual([
      "anthropic-claude",
      "openai-codex",
    ]);
  });

  test("a signed-out provider is named on its bindings and in the signed-out list", () => {
    const pool = providerPoolEntries({
      catalog: catalog({
        providers: [
          { id: "codex", ready: true, enabled: true },
          { id: "claude", ready: true, enabled: true, authStatus: "unauthenticated" },
        ],
        modelOrder: ["claude/opus", "codex/gpt-5.4"],
      }),
      classes,
    });
    expect(pool[0]?.signedOut).toBe(true);
    expect(pool[1]?.signedOut).toBe(false);
    expect(
      signedOutProviderIds(
        pool.length
          ? catalog({
              providers: [
                { id: "codex", ready: true, enabled: true },
                { id: "claude", ready: true, enabled: true, authStatus: "unauthenticated" },
              ],
            })
          : catalog(),
      ),
    ).toEqual(["claude"]);
  });

  test("excluded bindings never reach the pool", () => {
    const pool = providerPoolEntries({
      catalog: catalog({
        excludedBindings: ["codex/gpt-5.4"],
        modelOrder: ["codex/gpt-5.4", "claude/opus"],
      }),
      classes,
    });
    expect(pool.map((entry) => entry.provider)).toEqual(["claude/opus"]);
  });
});
