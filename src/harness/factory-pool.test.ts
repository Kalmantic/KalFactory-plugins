import { describe, expect, test } from "vitest";
import {
  CORE_FACTORY_POOL,
  CURSOR_BINDING,
  factoryProviderPool,
  rebaseFactoryPoolToLive,
  rebaseProviderBinding,
  selectLiveMaker,
  uniqueBindings,
} from "./factory-pool.shared";

describe("factory provider pool", () => {
  test("keeps Codex and Claude when Cursor is not live", () => {
    expect(factoryProviderPool()).toEqual(CORE_FACTORY_POOL);
    expect(factoryProviderPool([{ id: "cursor", ready: false }])).toEqual(CORE_FACTORY_POOL);
  });

  test("adds Cursor when the live snapshot says it is ready", () => {
    expect(factoryProviderPool([{ id: "cursor" }])).toEqual([
      "codex/gpt-5.4",
      "claude/opus",
      CURSOR_BINDING,
    ]);
  });

  test("dedupes bindings so Maya can prefer the maker then walk the pool", () => {
    expect(uniqueBindings(["claude/opus", "codex/gpt-5.4", "claude/opus"])).toEqual([
      "claude/opus",
      "codex/gpt-5.4",
    ]);
  });

  test("uses the live catalog instead of silently defaulting to Codex GPT 5.4", () => {
    expect(
      factoryProviderPool(
        [{ id: "claude", ready: true, enabled: true }],
        ["claude/claude-opus-5", "opencode/anthropic/claude-sonnet-4"],
      ),
    ).toEqual(["claude/claude-opus-5", "opencode/anthropic/claude-sonnet-4"]);
    expect(selectLiveMaker(["codex/gpt-5.4", "claude/claude-opus-5"])).toBe("claude/claude-opus-5");
    expect(selectLiveMaker(["cursor/composer-2.5"])).toBeNull();
    expect(
      selectLiveMaker(["claude/claude-haiku-4-5", "claude/claude-fable-5", "claude/claude-opus-5"]),
    ).toBe("claude/claude-opus-5");
    expect(selectLiveMaker(["claude/claude-opus-4-6", "claude/claude-opus-5"])).toBe(
      "claude/claude-opus-5",
    );
    expect(selectLiveMaker(["codex/gpt-5.4", "codex/gpt-5.5", "codex/gpt-5.3-codex-spark"])).toBe(
      "codex/gpt-5.5",
    );
    expect(selectLiveMaker(["opencode/opencode/big-pickle", "opencode/opencode/glm-4.6"])).toBe(
      "opencode/opencode/glm-4.6",
    );
    expect(
      selectLiveMaker([
        "opencode/anthropic/claude-fable-5",
        "opencode/opencode/big-pickle",
        "opencode/openai/gpt-5",
      ]),
    ).toBe("opencode/opencode/big-pickle");
    expect(
      selectLiveMaker([
        "opencode/opencode/claude-fable-5",
        "opencode/opencode/gpt-5.5",
        "opencode/opencode/big-pickle",
      ]),
    ).toBe("opencode/opencode/big-pickle");
  });

  test("an empty live catalog still keeps an explicit OpenCode maker", () => {
    expect(
      uniqueBindings([
        ...factoryProviderPool([{ id: "opencode", ready: true, enabled: true }], []),
        "opencode/opencode/gpt-5.5",
      ]),
    ).toEqual(["opencode/opencode/gpt-5.5"]);
  });

  test("Retry rebinds leftover GPT 5.4 and claude/opus onto the live ranked models", () => {
    expect(
      rebaseFactoryPoolToLive(
        ["codex/gpt-5.4", "claude/opus"],
        [
          "codex/gpt-6-astra",
          "codex/gpt-5.6-sol",
          "codex/gpt-5.5",
          "codex/gpt-5.3-codex-spark",
          "claude/claude-opus-5",
          "claude/claude-fable-5",
          "claude/sonnet",
        ],
      ),
    ).toEqual([
      // The host's own default leads. The plugin used to rank every gpt-6
      // model last, because its table stopped at gpt-5.6.
      "codex/gpt-6-astra",
      "codex/gpt-5.6-sol",
      "codex/gpt-5.5",
      "codex/gpt-5.3-codex-spark",
      "claude/claude-opus-5",
      "claude/sonnet",
      "claude/claude-fable-5",
    ]);
    expect(rebaseProviderBinding("codex/gpt-5.4", ["codex/gpt-5.5", "claude/claude-opus-5"])).toBe(
      "codex/gpt-5.5",
    );
  });

  test("keeps an exact binding while retaining ranked siblings in the live pool", () => {
    expect(
      rebaseFactoryPoolToLive(
        ["codex/gpt-5.4", "claude/opus"],
        ["codex/gpt-5.4", "codex/gpt-5.5", "claude/opus", "claude/claude-opus-5"],
      ),
    ).toEqual(["codex/gpt-5.5", "codex/gpt-5.4", "claude/claude-opus-5", "claude/opus"]);
    expect(
      rebaseProviderBinding("codex/gpt-5.4", [
        "codex/gpt-5.4",
        "codex/gpt-5.5",
        "claude/claude-opus-5",
      ]),
    ).toBe("codex/gpt-5.4");
  });

  test("drops a leftover provider that is not installed on this host", () => {
    expect(
      rebaseFactoryPoolToLive(["codex/gpt-5.4", "claude/opus"], ["claude/claude-opus-5"]),
    ).toEqual(["claude/claude-opus-5"]);
    expect(rebaseProviderBinding("codex/gpt-5.4", ["claude/claude-opus-5"])).toBe(
      "claude/claude-opus-5",
    );
    expect(rebaseFactoryPoolToLive(["codex/gpt-5.4"], null)).toEqual(["codex/gpt-5.4"]);
  });

  test("a leftover OpenCode-only pool still walks to live Claude on this host", () => {
    expect(
      rebaseFactoryPoolToLive(
        ["opencode/opencode/big-pickle"],
        ["opencode/opencode/big-pickle", "claude/claude-opus-5"],
      ),
    ).toEqual(["opencode/opencode/big-pickle", "claude/claude-opus-5"]);
    expect(
      rebaseFactoryPoolToLive(
        ["opencode/opencode/big-pickle"],
        [
          "opencode/opencode/claude-fable-5",
          "opencode/opencode/gpt-5.5",
          "opencode/opencode/big-pickle",
          "opencode/opencode/glm-5",
        ],
      ),
    ).toEqual([
      "opencode/opencode/glm-5",
      "opencode/opencode/big-pickle",
      "opencode/opencode/claude-fable-5",
      "opencode/opencode/gpt-5.5",
    ]);
    expect(
      rebaseProviderBinding("codex/gpt-5.4", ["claude/claude-opus-5", "opencode/default"], {
        avoidProviders: ["claude"],
      }),
    ).toBe("opencode/default");
  });

  test("keeps sibling live Claude models so Retry can leave Opus", () => {
    expect(
      rebaseFactoryPoolToLive(
        [
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
          "claude/claude-haiku-4-5",
          "codex/gpt-5.5",
        ],
        [
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
          "claude/claude-haiku-4-5",
          "codex/gpt-5.5",
        ],
      ),
    ).toEqual([
      "claude/claude-opus-5",
      "claude/claude-sonnet-5",
      "claude/claude-haiku-4-5",
      "codex/gpt-5.5",
    ]);
    expect(
      rebaseFactoryPoolToLive(
        ["claude/claude-opus-5", "codex/gpt-5.5"],
        [
          "claude/claude-opus-5",
          "claude/claude-sonnet-5",
          "claude/claude-haiku-4-5",
          "codex/gpt-5.5",
        ],
      ),
    ).toEqual([
      "claude/claude-opus-5",
      "claude/claude-sonnet-5",
      "claude/claude-haiku-4-5",
      "codex/gpt-5.5",
    ]);
  });
});
