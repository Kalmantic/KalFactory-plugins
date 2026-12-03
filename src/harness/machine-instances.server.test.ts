import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { ProviderModelRef } from "../ids.shared";
import { loadMachineSettings, saveMachineSettings } from "./machine-instances.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function home(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "factory-machine-"));
  directories.push(directory);
  return directory;
}

describe("machine instance persistence", () => {
  test("missing machine.json is one Auto Factory", async () => {
    const env = { OPENKALS_HOME: await home() };
    expect(await loadMachineSettings({ env })).toEqual({
      maxParallelInstances: 1,
      slots: [{ makerProvider: null, checkerProvider: null }],
      agentAccess: "full",
      thinking: "high",
      accessNoticeSeen: false,
    });
  });

  test("raising the count persists a second slot on a different class", async () => {
    const env = { OPENKALS_HOME: await home() };
    const claude = "claude/claude-opus-5" as ProviderModelRef;
    const codex = "codex/gpt-5.5" as ProviderModelRef;
    const saved = await saveMachineSettings(
      {
        maxParallelInstances: 2,
        slots: [{ makerProvider: claude, checkerProvider: codex }],
      },
      {
        env,
        live: [
          { provider: claude, independenceClass: "anthropic-claude" },
          { provider: codex, independenceClass: "openai-codex" },
        ],
      },
    );
    expect(saved.maxParallelInstances).toBe(2);
    expect(saved.slots[1]?.makerProvider).toBe(codex);
    expect(await loadMachineSettings({ env })).toEqual(saved);
  });

  test("Pi MiniMax models persist as Maker and Checker selections", async () => {
    const env = { OPENKALS_HOME: await home() };
    const minimax = "pi/minimax/MiniMax-M3" as ProviderModelRef;
    const anthropic = "pi/anthropic/claude-sonnet-5" as ProviderModelRef;
    const slots = [
      { makerProvider: minimax, checkerProvider: anthropic },
      { makerProvider: anthropic, checkerProvider: minimax },
    ];
    const saved = await saveMachineSettings(
      { maxParallelInstances: 2, slots },
      {
        env,
        live: [
          { provider: minimax, independenceClass: "minimax" },
          { provider: anthropic, independenceClass: "anthropic-claude" },
        ],
      },
    );
    expect(saved.slots).toEqual(slots);
    expect(await loadMachineSettings({ env })).toEqual(saved);
  });
});
