import { describe, expect, test } from "vitest";
import { bindingIndependenceClass } from "./provider-binding-identity.shared";
import {
  checkpointBindings,
  loadProviderCapabilities,
  runProviderClasses,
} from "./provider-capabilities.server";

describe("provider capabilities", () => {
  test("registers OpenCode's native schema output without inventing a steering capability", () => {
    const opencode = loadProviderCapabilities().find((provider) => provider.id === "opencode");

    expect(opencode).toEqual({
      id: "opencode",
      independenceClass: "opencode-agent",
      structuredOutput: "native",
      supportsActiveSteer: false,
    });
  });

  test("classes the Qwen ACP provider for OpenFactory-bound configurations", () => {
    const qwen = loadProviderCapabilities().find((provider) => provider.id === "qwen");

    expect(qwen).toEqual({
      id: "qwen",
      independenceClass: "openfactory",
      structuredOutput: "strict-json",
      supportsActiveSteer: false,
    });
    expect(bindingIndependenceClass("qwen/some-model", { qwen: "openfactory" })).toBe(
      "openfactory",
    );
  });

  test("reads a station moved to a Pi or Goose binding with its vendor's class", () => {
    // Launched on Claude and Codex only: Pi and Goose classes are per binding.
    const launch = { claude: "anthropic-claude", codex: "openai-codex" };
    const pi = "pi/minimax/MiniMax-M3";
    const goose = "factory-goose/zai_coding_plan/glm-5.3";
    const bindings = checkpointBindings([
      { provider: "claude/claude-haiku-4-5" },
      { provider: pi },
      { provider: "codex/gpt-6-luna", resolvedBinding: { provider: goose } },
    ]);

    expect(bindingIndependenceClass(pi, runProviderClasses(launch))).toBeNull();
    const classes = runProviderClasses(launch, bindings);
    expect(bindingIndependenceClass(pi, classes)).toBe("minimax");
    expect(bindingIndependenceClass(goose, classes)).toBe("zai-glm");
    expect(bindingIndependenceClass("claude/claude-haiku-4-5", classes)).toBe("anthropic-claude");
    expect(bindingIndependenceClass("pi/unknown-vendor/model", classes)).toBeNull();
  });
});
