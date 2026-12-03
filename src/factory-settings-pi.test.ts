import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { handleFactorySettingsGet, handleFactorySettingsSet } from "./factory-handlers.server";

test("Factory settings expose and persist qualified Pi MiniMax choices", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "factory-settings-pi-"));
  const previous = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = home;
  const minimax = "pi/minimax/MiniMax-M3";
  const anthropic = "pi/anthropic/claude-sonnet-5";
  const model = (provider: string, modelId: string) => ({
    id: `${provider}/${modelId}`,
    metadata: { provider, modelId, factoryManagedGoalContext: true },
  });
  const context = {
    openkals: {
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "pi",
              enabled: true,
              status: "ready",
              models: [
                model("minimax", "MiniMax-M3"),
                model("anthropic", "claude-sonnet-5"),
                model("openrouter", "minimax/MiniMax-M3"),
                { ...model("minimax", "hidden"), isSelectable: false },
              ],
            },
          ],
        }),
      },
    },
  } as never;
  try {
    const initial = await handleFactorySettingsGet({}, context);
    expect(initial.liveProviders).toEqual([
      { provider: anthropic, independenceClass: "anthropic-claude" },
      { provider: minimax, independenceClass: "minimax" },
    ]);
    const slots = [
      { makerProvider: minimax, checkerProvider: anthropic },
      { makerProvider: anthropic, checkerProvider: minimax },
    ];
    const saved = await handleFactorySettingsSet({ maxParallelInstances: 2, slots }, context);
    expect(saved.ok).toBe(true);
    expect(saved.settings?.slots).toEqual(slots);
    expect((await handleFactorySettingsGet({}, context)).settings?.slots).toEqual(slots);
  } finally {
    if (previous === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("Factory settings expose and persist direct Pi GLM choices, but exclude proxies and forged identities", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "factory-settings-glm-"));
  const previous = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = home;
  const global = "pi/zai/glm-5.3";
  const china = "pi/zai-coding-cn/glm-5.3";
  const anthropic = "pi/anthropic/claude-sonnet-5";
  const model = (provider: string, modelId: string) => ({
    id: `${provider}/${modelId}`,
    metadata: { provider, modelId, factoryManagedGoalContext: true },
  });
  const context = {
    openkals: {
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "pi",
              enabled: true,
              status: "ready",
              models: [
                model("zai", "glm-5.3"),
                model("zai-coding-cn", "glm-5.3"),
                model("anthropic", "claude-sonnet-5"),
                model("openrouter", "zai/glm-5.3"),
                { ...model("zai", "hidden"), isSelectable: false },
                { ...model("zai", "forged"), id: "openrouter/forged" },
              ],
            },
          ],
        }),
      },
    },
  } as never;
  try {
    const initial = await handleFactorySettingsGet({}, context);
    expect(initial.liveProviders).toEqual([
      { provider: anthropic, independenceClass: "anthropic-claude" },
      { provider: china, independenceClass: "zai-glm" },
      { provider: global, independenceClass: "zai-glm" },
    ]);
    const slots = [
      { makerProvider: global, checkerProvider: anthropic },
      { makerProvider: anthropic, checkerProvider: china },
    ];
    const saved = await handleFactorySettingsSet({ maxParallelInstances: 2, slots }, context);
    expect(saved.ok).toBe(true);
    expect(saved.settings?.slots).toEqual(slots);
    expect((await handleFactorySettingsGet({}, context)).settings?.slots).toEqual(slots);
  } finally {
    if (previous === undefined) delete process.env.OPENKALS_HOME;
    else process.env.OPENKALS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});
