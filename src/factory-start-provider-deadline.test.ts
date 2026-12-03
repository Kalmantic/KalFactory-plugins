import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { expect, test } from "vitest";
import { handleFactoryStart } from "./factory-handlers.server";
import { providerPreflightApi } from "./test-fixtures/provider-preflight-api";

const exec = promisify(execFile);

test("public cold start bounds provider readiness before returning without workers", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-start-provider-budget-"));
  const timeouts: number[] = [];
  let creates = 0;
  // Controlled SDK boundary only; the real handler/runtime/service are used.
  const context: PluginHandlerContext = {
    openkals: providerPreflightApi({
      agents: {
        list: async () => ({ entries: [] }),
        create: async () => {
          creates += 1;
          throw new Error("Workers must not start before approval");
        },
      },
      providers: {
        snapshot: async (options) =>
          options?.cwd
            ? { entries: [{ provider: "pi", status: "loading", enabled: true }] }
            : {
                entries: [
                  {
                    provider: "pi",
                    status: "ready",
                    enabled: true,
                    models: [
                      {
                        id: "minimax/MiniMax-M3",
                        isDefault: true,
                        metadata: {
                          factoryManagedGoalContext: true,
                          provider: "minimax",
                          modelId: "MiniMax-M3",
                        },
                      },
                    ],
                  },
                ],
              },
        waitForReady: async (options) => {
          expect(options?.cwd).toBe(cwd);
          timeouts.push(options?.timeoutMs ?? 0);
          throw new Error("Controlled unavailable provider");
        },
      },
    }),
  };
  try {
    await exec("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "Controlled cold-start test\n");
    await exec("git", ["add", "README.md"], { cwd });
    await exec(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=test@factory", "commit", "-m", "fixture"],
      { cwd },
    );
    const result = await handleFactoryStart(
      { cwd, goal: "Build a local notes app", packId: "software-application.v1" },
      context,
    );
    expect(timeouts.length).toBeGreaterThan(0);
    expect(Math.max(...timeouts)).toBeLessThanOrEqual(5000);
    expect(result).toMatchObject({ ok: false, code: "waiting_for_provider" });
    expect(result.factoryIds).toEqual([]);
    expect(result.snapshot).toBeNull();
    expect(creates).toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("public software-application.v1 prepares a roster with zero workers before approval", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-public-approval-"));
  let creates = 0;
  const context: PluginHandlerContext = {
    openkals: providerPreflightApi({
      agents: {
        list: async () => ({ entries: [] }),
        create: async () => {
          creates += 1;
          throw new Error("No workers before approval");
        },
      },
      providers: {
        snapshot: async () => ({
          entries: [
            { provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] },
            { provider: "claude", status: "ready", models: [{ id: "opus" }] },
          ],
        }),
        listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
      },
    }),
  };
  try {
    await exec("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "Controlled approval test\n");
    await exec("git", ["add", "README.md"], { cwd });
    await exec(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=test@factory", "commit", "-m", "fixture"],
      { cwd },
    );
    const result = await handleFactoryStart(
      { cwd, goal: "A controlled local app change", packId: "software-application.v1" },
      context,
    );
    expect(result).toMatchObject({
      ok: true,
      snapshot: { status: "forming", pendingDecision: { id: "accept_plan" } },
    });
    expect(creates).toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("public pull-request.v1 refuses a start the legacy RPC cannot complete", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-public-pr-approval-"));
  let creates = 0;
  const context: PluginHandlerContext = {
    openkals: providerPreflightApi({
      agents: {
        list: async () => ({ entries: [] }),
        create: async () => {
          creates += 1;
          throw new Error("No workers before approval");
        },
      },
      providers: {
        snapshot: async () => ({
          entries: [
            { provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] },
            { provider: "claude", status: "ready", models: [{ id: "opus" }] },
          ],
        }),
        listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
      },
    }),
  };
  try {
    await exec("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "Controlled approval test\n");
    await exec("git", ["add", "README.md"], { cwd });
    await exec(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=test@factory", "commit", "-m", "fixture"],
      { cwd },
    );
    const result = await handleFactoryStart(
      { cwd, goal: "A controlled local app change", packId: "pull-request.v1" },
      context,
    );
    expect(result).toMatchObject({ ok: false, code: "intake_required" });
    expect(creates).toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
