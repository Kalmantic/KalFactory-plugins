import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_ASK_PERMISSION_SENTINEL,
  factoryAgentCreateConfig,
} from "./factory-agent-create-config.server";

describe("factoryAgentCreateConfig", () => {
  test("enables the exact unattended feature for each supported provider binding", () => {
    expect(factoryAgentCreateConfig("opencode/opencode/glm-5", "")).toEqual({
      featureValues: { auto_accept: true },
    });
    expect(factoryAgentCreateConfig("claude/claude-opus-5")).toEqual({
      featureValues: { fast_mode: true },
    });
    expect(factoryAgentCreateConfig("claude/opus")).toEqual({});
  });

  test("keeps OpenCode interactive when the Factory home has the ask sentinel", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "factory-agent-create-config-"));
    try {
      await writeFile(path.join(home, FACTORY_ASK_PERMISSION_SENTINEL), "");

      expect(factoryAgentCreateConfig("opencode/opencode/glm-5", home)).toEqual({
        options: { permission: "ask" },
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
