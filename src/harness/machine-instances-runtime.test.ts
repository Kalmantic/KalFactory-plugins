import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "../factory-runtime.server";
import { PINNED_INDEPENDENT_CHECKER_UNAVAILABLE_MESSAGE } from "./machine-instances.shared";
import { saveMachineSettings } from "./machine-instances.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
let priorHome: string | undefined;

beforeEach(async () => {
  priorHome = process.env.OPENKALS_HOME;
  const home = await mkdtemp(path.join(tmpdir(), "factory-cap-home-"));
  directories.push(home);
  process.env.OPENKALS_HOME = home;
});

afterEach(async () => {
  if (priorHome === undefined) {
    delete process.env.OPENKALS_HOME;
  } else {
    process.env.OPENKALS_HOME = priorHome;
  }
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-cap-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

describe("machine instance cap", () => {
  test("a waiting Factory does not occupy the cap or refuse another start", async () => {
    const firstCwd = await gitRepo();
    const secondCwd = await gitRepo();
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      enforceParallelLimit: true,
      bindings: [],
    });
    try {
      const started = await runtime.start({
        cwd: firstCwd,
        goal: "Build the first app",
        packId: "software-application.v1",
      });
      expect(started.status).toBe("waiting_for_provider");
      const occupying = await runtime.occupyingState();
      expect(occupying.count).toBe(0);
      expect(occupying.factories).toHaveLength(1);
      expect(occupying.factories[0]?.status).toBe("waiting_for_provider");
      expect(occupying.factories[0]?.occupiesSlot).toBe(false);
      await expect(runtime.parallelCapacity()).resolves.toEqual({ ok: true, message: null });
      const second = await runtime.start({
        cwd: secondCwd,
        goal: "Build a different app",
        packId: "software-application.v1",
      });
      expect(second.status).toBe("waiting_for_provider");
    } finally {
      await runtime.shutdown();
    }
  });

  test("a Settings Checker pin that cannot check independently does not stop the start", async () => {
    const cwd = await gitRepo();
    await saveMachineSettings({
      maxParallelInstances: 1,
      slots: [
        {
          makerProvider: "opencode/opencode/deepseek-v4-flash",
          checkerProvider: "claude/claude-opus-5",
        },
      ],
    });
    const runtime = createFactoryRuntime({
      openkals: {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "opencode/deepseek-v4-flash" }],
              },
            ],
          }),
        },
      } as never,
    });
    try {
      // A pinned Checker that cannot check independently no longer stops the start:
      // the run goes ahead on what works and records the fallback.
      const outcome = await runtime
        .start({ cwd, goal: "Build a branded app", packId: "app-maker-checker.v1" })
        .then(
          () => null,
          (error: unknown) => error as { code?: string; message?: string },
        );
      expect(outcome?.message).not.toBe(PINNED_INDEPENDENT_CHECKER_UNAVAILABLE_MESSAGE);
    } finally {
      await runtime.shutdown();
    }
  });

  test("a Settings Checker in the catalog still starts when usage dropped it from live", async () => {
    const cwd = await gitRepo();
    await saveMachineSettings({
      maxParallelInstances: 1,
      slots: [
        {
          makerProvider: "opencode/opencode/deepseek-v4-flash",
          checkerProvider: "claude/claude-opus-5",
        },
      ],
    });
    const runtime = createFactoryRuntime({
      openkals: {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "opencode/deepseek-v4-flash" }],
              },
              {
                provider: "claude",
                status: "ready",
                enabled: true,
                models: [{ id: "claude-opus-5" }],
              },
            ],
          }),
          listUsage: async () => ({
            providers: [
              {
                providerId: "claude",
                displayName: "Claude",
                status: "available",
                windows: [{ remainingPct: 0, usedPct: 100 }],
              },
            ],
          }),
        },
      } as never,
    });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a branded app",
        packId: "app-maker-checker.v1",
      });
      expect(started.error).not.toBe(PINNED_INDEPENDENT_CHECKER_UNAVAILABLE_MESSAGE);
      expect(started.watch.tasks.some((task) => task.provider === "claude/claude-opus-5")).toBe(
        true,
      );
    } finally {
      await runtime.shutdown();
    }
  });
});
