import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
import { createFactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { loadMachineSettings, saveMachineSettings } from "./harness/machine-instances.server";
import {
  ENGINE_CHECKPOINT_FILE,
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "./engine/native-checkpoint-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { loadFloorOverlay, writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-stop-"));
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

async function waitForSnapshot(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
  predicate: (snapshot: Awaited<ReturnType<typeof runtime.snapshot>>) => boolean,
  workspaceId?: string,
): Promise<Awaited<ReturnType<typeof runtime.snapshot>>> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const snapshot = await runtime.snapshot({ cwd, factoryId, workspaceId });
    if (predicate(snapshot)) {
      return snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Factory did not reach the expected station");
}

async function waitForCheckpoint(
  root: string,
  predicate: (checkpoint: NonNullable<Awaited<ReturnType<typeof loadNativeCheckpoint>>>) => boolean,
): Promise<NonNullable<Awaited<ReturnType<typeof loadNativeCheckpoint>>>> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const checkpoint = await loadNativeCheckpoint(root);
    if (checkpoint && predicate(checkpoint)) {
      return checkpoint;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Factory did not persist the expected native checkpoint");
}

/**
 * A Stop closes the running station's interval and persists that timing before
 * the engine detaches. Everything else in the checkpoint must survive the Stop
 * byte for byte.
 */
function checkpointWithoutStationTiming(bytes: string): unknown {
  const parsed = JSON.parse(bytes) as {
    tasks?: Array<{ timing?: unknown }>;
  };
  for (const task of parsed.tasks ?? []) delete task.timing;
  return parsed;
}

describe("Stop Factory overlay", () => {
  test("blocks reload while Stop waits for a Maker cancellation", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const host = new HeldCancelHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge: {
        async generate() {
          return { revision: "1" };
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
      skipLiveModes: true,
    });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const running = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );
      await host.makerCreated;
      await host.makerWrote;
      const checkpointRoot = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
      const currentCheckpoint = await waitForCheckpoint(
        checkpointRoot,
        (checkpoint) =>
          checkpoint.tasks.find((task) => task.id === "station_maker")?.status === "started",
      );
      const checkpointPath = path.join(checkpointRoot, ENGINE_CHECKPOINT_FILE);
      const checkpointBytes = await readFile(checkpointPath, "utf8");
      const currentCheckpointRevision = currentCheckpoint.revision;
      const archive = runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `archive_${started.factoryId}`,
          expectedRevision: running.revision,
          kind: "archive",
        },
      });
      await host.cancelRequested;
      await expect(runtime.reloadGuard()).resolves.toMatchObject({ ok: false });

      host.releaseCancel();
      const archived = await archive;
      expect(archived.status).toBe("archived");
      const archivedMaker = archived.watch.tasks.find((task) => task.id === "station_maker");
      const archivedChecker = archived.watch.tasks.find((task) => task.id === "station_checker");
      expect(archivedMaker?.status).toBe("canceled");
      expect(archivedMaker?.status).not.toBe("completed");
      expect(archivedChecker?.status).toBe("canceled");
      expect(archivedChecker?.status).not.toBe("completed");
      expect(archived).toMatchObject({
        activeStationId: null,
        steerTarget: null,
        activityRevision: currentCheckpointRevision,
      });
      const occupyingStopped = await runtime.occupyingState();
      expect(
        occupyingStopped.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).not.toBe(true);

      const capturedOverlay = await loadFloorOverlay(cwd, started.factoryId);
      const artifactCommit = capturedOverlay?.artifactCommit;
      expect(artifactCommit).toMatch(/^[a-f0-9]{40}$/);
      const captureFile = JSON.parse(
        await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
      ) as { $productCapture?: { stationId?: string; commit?: string } };
      expect(captureFile.$productCapture).toMatchObject({
        stationId: "station_maker",
        commit: artifactCommit,
      });
      await expect(
        execFileAsync("git", ["cat-file", "-e", `${artifactCommit}^{commit}`], { cwd }),
      ).resolves.toBeTruthy();
      await expect(
        execFileAsync("git", ["show", `${artifactCommit}:server.mjs`], { cwd }),
      ).resolves.toMatchObject({ stdout: "// partial\n" });
      const afterStop = await readFile(checkpointPath, "utf8");
      expect(checkpointWithoutStationTiming(afterStop)).toEqual(
        checkpointWithoutStationTiming(checkpointBytes),
      );

      await runtime.shutdown();
      const fresh = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
      try {
        const restored = await fresh.snapshot({ cwd, factoryId: started.factoryId });
        const restoredMaker = restored.watch.tasks.find((task) => task.id === "station_maker");
        const restoredChecker = restored.watch.tasks.find((task) => task.id === "station_checker");
        expect(restoredMaker?.status).toBe("canceled");
        expect(restoredMaker?.status).not.toBe("completed");
        expect(restoredChecker?.status).toBe("canceled");
        expect(restoredChecker?.status).not.toBe("completed");
        expect(restored).toMatchObject({
          activeStationId: null,
          steerTarget: null,
          activityRevision: currentCheckpointRevision,
        });
      } finally {
        await fresh.shutdown();
      }
    } finally {
      host.releaseCancel();
      await runtime.shutdown();
    }
  }, 20_000);

  test("keeps the stopped partial worktree when Maker cancellation will not settle", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const host = new HeldCancelHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge: {
        async generate() {
          return { revision: "1" };
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
      skipLiveModes: true,
      stopCaptureTimeoutMs: 50,
    });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_timeout_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const running = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );
      await host.makerCreated;
      await host.makerWrote;
      const checkpointRoot = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
      const currentCheckpoint = await waitForCheckpoint(
        checkpointRoot,
        (checkpoint) =>
          checkpoint.tasks.find((task) => task.id === "station_maker")?.status === "started",
      );
      const checkpointPath = path.join(checkpointRoot, ENGINE_CHECKPOINT_FILE);
      const checkpointBytes = await readFile(checkpointPath, "utf8");
      const currentCheckpointRevision = currentCheckpoint.revision;
      const stopped = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `archive_timeout_${started.factoryId}`,
          expectedRevision: running.revision,
          kind: "archive",
        },
      });
      expect(stopped.pendingDecision).toMatchObject({
        id: "archived_restart",
        options: [{ id: "retry" }, { id: "new_run" }, { id: "stop" }],
      });
      expect(stopped.pendingDecision?.whyNow).toContain("partial work is not tested or verified");
      expect(stopped.error).toContain("did not settle before the partial work checkpoint");
      expect(stopped.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
        "canceled",
      );
      expect(stopped.watch.tasks.find((task) => task.id === "station_checker")?.status).toBe(
        "canceled",
      );
      expect(stopped).toMatchObject({
        activeStationId: null,
        steerTarget: null,
        activityRevision: currentCheckpointRevision,
      });
      const occupyingHungStop = await runtime.occupyingState();
      expect(
        occupyingHungStop.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).not.toBe(true);
      const followup = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(followup.pendingDecision).toMatchObject({
        id: "archived_restart",
        options: [{ id: "retry" }, { id: "new_run" }, { id: "stop" }],
      });
      expect(followup.error).toContain("did not settle before the partial work checkpoint");
      expect(followup.watch.tasks.find((task) => task.id === "station_maker")?.status).toBe(
        "canceled",
      );
      expect(followup.watch.tasks.find((task) => task.id === "station_checker")?.status).toBe(
        "canceled",
      );
      expect(followup).toMatchObject({
        activeStationId: null,
        steerTarget: null,
        activityRevision: currentCheckpointRevision,
      });
      host.releaseCancel();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const afterDispatchSettled = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(afterDispatchSettled.status).toBe("archived");
      expect(afterDispatchSettled.pendingDecision?.id).toBe("archived_restart");
      expect(
        (await runtime.occupyingState()).factories.find(
          (factory) => factory.factoryId === started.factoryId,
        )?.occupiesSlot,
      ).not.toBe(true);
      await expect(runtime.reloadGuard()).resolves.toMatchObject({ ok: false });
      const makerCwd = host.makerWorktree();
      expect(makerCwd).toBeTruthy();
      await expect(access(path.join(makerCwd ?? "", "server.mjs"))).resolves.toBeUndefined();
      const afterStop = await readFile(checkpointPath, "utf8");
      expect(checkpointWithoutStationTiming(afterStop)).toEqual(
        checkpointWithoutStationTiming(checkpointBytes),
      );
    } finally {
      host.releaseCancel();
      await runtime.shutdown();
    }
  }, 20_000);

  test("archive, reopen, and Restart keep Watch progress before dispatch", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const started = await runtime.start({
      cwd,
      goal: "Build a small HTTP app",
      packId: "software-application.v1",
    });
    const discovery = started.watch.tasks.find((task) => task.role === "discovery");
    expect(discovery?.id).toBeTruthy();
    await writeFloorOverlay(
      cwd,
      {
        factoryId: started.factoryId,
        tasks: [
          { id: "station_governor", status: "waiting" },
          { id: discovery?.id ?? "station_discovery", status: "started" },
        ],
        receipts: { ...emptyReceipts(), intent: true, experience: true },
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd,
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
      },
      started.factoryId,
    );

    const archived = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: `cmd_archive_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "archive",
      },
    });
    expect(archived.status).toBe("archived");
    expect(archived.pendingDecision?.id).toBe("archived_restart");
    expect(archived.pendingDecision?.options.map((option) => option.id)).toEqual([
      "retry",
      "new_run",
      "stop",
    ]);
    expect(
      archived.watch.tasks.some((task) => task.id === discovery?.id && task.status === "started"),
    ).toBe(true);
    expect(archived.receipts?.intent).toBe(true);
    expect(archived.receipts?.experience).toBe(true);
    expect(archived.runnable?.startCommand).toEqual(["node", "server.mjs"]);

    await runtime.shutdown();

    const reopened = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const restored = await reopened.snapshot({ cwd, factoryId: started.factoryId });
      expect(restored.status).toBe("archived");
      expect(restored.pendingDecision?.id).toBe("archived_restart");
      expect(restored.receipts?.intent).toBe(true);
      expect(restored.receipts?.experience).toBe(true);
      expect(restored.runnable?.startCommand).toEqual(["node", "server.mjs"]);

      const restarted = await reopened.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `cmd_restart_${started.factoryId}`,
          expectedRevision: restored.revision,
          kind: "accept_plan",
        },
      });
      expect(restarted.status).toBe("running");
      expect(
        restarted.watch.tasks.some(
          (task) => task.id === discovery?.id && task.status === "started",
        ),
      ).toBe(true);
      expect(restarted.receipts?.intent).toBe(true);
      expect(restarted.receipts?.experience).toBe(true);
      expect(restarted.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    } finally {
      await reopened.shutdown();
    }
  });

  test("Pause drops the occupying slot and Resume takes it again", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const host = new HeldCancelHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge: {
        async generate() {
          return { revision: "1" };
        },
        async list() {
          return [];
        },
        async read() {
          return { body: "" };
        },
      },
      skipLiveModes: true,
    });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_pause_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      const running = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );
      await host.makerCreated;
      await host.makerWrote;
      const checkpointRoot = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
      const occupyingLive = await runtime.occupyingState();
      expect(
        occupyingLive.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).toBe(true);

      const pausing = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `pause_${started.factoryId}`,
          expectedRevision: running.revision,
          kind: "pause",
        },
      });
      const occupyingPaused = await runtime.occupyingState();
      const pausedRow = occupyingPaused.factories.find(
        (factory) => factory.factoryId === started.factoryId,
      );
      expect(pausedRow?.occupiesSlot).toBe(false);
      expect(pausedRow?.status).toBe("running");
      expect(pausing.engineAttached).toBe(true);

      host.releaseCancel();
      await waitForCheckpoint(
        checkpointRoot,
        (checkpoint) =>
          checkpoint.tasks.find((task) => task.id === "station_maker")?.controlState === "paused",
      );
      const beforeResume = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      const resumed = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `resume_${started.factoryId}`,
          expectedRevision: beforeResume.revision,
          kind: "resume",
        },
      });
      expect(resumed.engineAttached).toBe(true);
      await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.watch.tasks.find((task) => task.id === "station_maker")?.agentActivity ===
          "running",
      );
      const occupyingResumed = await runtime.occupyingState();
      expect(
        occupyingResumed.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).toBe(true);

      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `archive_after_pause_${started.factoryId}`,
          expectedRevision: resumed.revision,
          kind: "archive",
        },
      });
      const occupyingStopped = await runtime.occupyingState();
      expect(
        occupyingStopped.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).not.toBe(true);
    } finally {
      host.releaseCancel();
      await runtime.shutdown();
    }
  }, 20_000);

  const noKnowledge = {
    async generate() {
      return { revision: "1" };
    },
    async list() {
      return [];
    },
    async read() {
      return { body: "" };
    },
  };

  /** An openKals host that knows one workspace, the run's folder. */
  const hostKnowing = (workspaceId: string, cwd: string) =>
    ({
      workspaces: {
        ref(id: string) {
          return id === workspaceId
            ? {
                async refresh() {
                  return { workspaceDirectory: cwd };
                },
              }
            : undefined;
        },
      },
    }) as unknown as openKalsApi;

  /** A run left running when its daemon went away: running on disk, no engine in memory. */
  async function detachedRunningFactory(): Promise<{ cwd: string; factoryId: string }> {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const host = new HeldCancelHost();
    const runtime = createFactoryRuntime({ host, knowledge: noKnowledge, skipLiveModes: true });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_detach_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );
      await host.makerCreated;
      await host.makerWrote;
      host.releaseCancel();
      await runtime.shutdown();
      return { cwd, factoryId: started.factoryId };
    } finally {
      host.releaseCancel();
      await runtime.shutdown();
    }
  }

  test("a detached run left long ago stays put: reading it creates no agents", async () => {
    const { cwd, factoryId } = await detachedRunningFactory();
    const freshHost = new CountingHost();
    const fresh = createFactoryRuntime({
      host: freshHost,
      skipLiveModes: true,
      bindings: [],
      automaticReattachDelaysMs: [10],
      // Every run counts as old: it was left, not interrupted.
      automaticReattachRecentMs: -1,
    });
    try {
      const detached = await fresh.snapshot({ cwd, factoryId });
      expect(detached.status).toBe("running");
      expect(detached.engineAttached).toBe(false);
      await expect(fresh.seats({ cwd, factoryId })).resolves.toEqual(expect.any(Array));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(freshHost.creates).toEqual([]);
      expect((await fresh.snapshot({ cwd, factoryId })).engineAttached).toBe(false);
      const occupyingDetached = await fresh.occupyingState();
      expect(
        occupyingDetached.factories.find((factory) => factory.factoryId === factoryId)
          ?.occupiesSlot,
      ).toBe(false);
    } finally {
      await fresh.shutdown();
    }
  }, 30_000);

  test("three detached canceled Test runs do not block Continue improving at a limit of two", async () => {
    const savedSettings = await loadMachineSettings();
    await saveMachineSettings({ ...savedSettings, maxParallelInstances: 2 });
    const canceled = [];
    for (let index = 0; index < 3; index += 1) {
      const run = await detachedRunningFactory();
      const root = factoryRoot(await resolveGitCommonDir(run.cwd), run.factoryId);
      const checkpoint = (await loadNativeCheckpoint(root))!;
      persistNativeCheckpointSync(root, {
        ...checkpoint,
        tasks: checkpoint.tasks.map((task) => ({ ...task, status: "canceled" as const })),
      });
      await writeFloorOverlay(
        run.cwd,
        {
          factoryId: run.factoryId,
          tasks: checkpoint.tasks.map((task) => ({ id: task.id, status: "canceled" as const })),
          error: null,
          pendingDecision: null,
        },
        run.factoryId,
      );
      canceled.push(run);
    }
    const parent = await detachedRunningFactory();
    const parentService = createFactoryService({
      cwd: parent.cwd,
      gitCommonDir: await resolveGitCommonDir(parent.cwd),
      holderId: "capacity-parent",
    });
    const delivered = await parentService.updateStatus(
      parent.factoryId,
      "verified",
      "verified_fixture",
    );
    await parentService.shutdown();
    const host = new CountingHost();
    const fresh = createFactoryRuntime({
      host,
      skipLiveModes: true,
      enforceParallelLimit: true,
      automaticReattachDelaysMs: [],
      automaticRetryDelaysMs: [],
      automaticReattachRecentMs: -1,
    });
    try {
      for (const run of canceled) {
        const snapshot = await fresh.snapshot(run);
        expect(snapshot.engineAttached).toBe(false);
        expect(
          snapshot.watch.tasks
            .filter((task) => task.id !== "governor")
            .map((task) => ({ id: task.id, status: task.status })),
        ).toContainEqual({ id: "station_maker", status: "canceled" });
      }
      await fresh.snapshot(parent);
      const capacity = await fresh.occupyingState();
      expect(capacity.count).toBe(0);
      expect(await fresh.parallelCapacity()).toEqual({ ok: true, message: null });
      const next = await fresh.command({
        ...parent,
        command: {
          id: "continue_after_three_canceled",
          expectedRevision: delivered.revision,
          kind: "continue_improving",
        },
      });
      expect(next.factoryId).not.toBe(parent.factoryId);
      expect(next.status).toBe("forming");
      expect(host.creates).toEqual([]);
    } finally {
      await fresh.shutdown();
      await saveMachineSettings(savedSettings);
    }
  }, 30_000);

  test("a run bound to a workspace heals from the sidebar check alone", async () => {
    const workspaceId = "wks_squad";
    const { cwd, factoryId } = await detachedRunningFactory();
    // Bind it like every current run, in a runtime that never heals, so nothing races ahead.
    const binder = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      openkals: hostKnowing(workspaceId, cwd),
      automaticReattachDelaysMs: [],
    });
    try {
      const unbound = await binder.snapshot({ cwd, factoryId });
      await binder.adoptWorkspace({
        cwd,
        factoryId,
        workspaceId,
        expectedRevision: unbound.revision,
      });
    } finally {
      await binder.shutdown();
    }
    const freshHost = new HeldCancelHost();
    const fresh = createFactoryRuntime({
      host: freshHost,
      knowledge: noKnowledge,
      skipLiveModes: true,
      openkals: hostKnowing(workspaceId, cwd),
      automaticReattachDelaysMs: [10],
    });
    try {
      // A call that names no workspace is refused for a bound run.
      await expect(fresh.snapshot({ cwd, factoryId })).rejects.toMatchObject({
        code: "execution_workspace_required",
      });
      // The app opens: the sidebar asks for live state, names no workspace, and opens no Floor.
      await expect(fresh.sidebarLiveState(factoryId, cwd, "running")).resolves.toMatchObject({
        engineAttached: false,
      });
      const healed = await waitForSnapshot(
        fresh,
        cwd,
        factoryId,
        (snapshot) => Boolean(snapshot.engineAttached),
        workspaceId,
      );
      expect(healed.status).toBe("running");
    } finally {
      freshHost.releaseCancel();
      await fresh.shutdown();
    }
  }, 30_000);

  test("an unlimited run interrupted before yesterday re-attaches by itself", async () => {
    const { cwd, factoryId } = await detachedRunningFactory();
    const root = factoryRoot(await resolveGitCommonDir(cwd), factoryId);
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    await utimes(path.join(root, ENGINE_CHECKPOINT_FILE), old, old);
    const freshHost = new HeldCancelHost();
    const fresh = createFactoryRuntime({
      host: freshHost,
      knowledge: noKnowledge,
      skipLiveModes: true,
      automaticReattachDelaysMs: [10],
    });
    try {
      const detached = await fresh.snapshot({ cwd, factoryId });
      expect(detached.engineAttached).toBe(false);
      // Nobody presses Resume: the runtime does, through the run's own checkpoint.
      const healed = await waitForSnapshot(fresh, cwd, factoryId, (snapshot) =>
        Boolean(snapshot.engineAttached),
      );
      expect(healed.status).toBe("running");
      expect(healed.pendingDecision).toBeFalsy();
    } finally {
      freshHost.releaseCancel();
      await fresh.shutdown();
    }
  }, 30_000);
});

class HeldCancelAgent implements HostedAgent {
  // Match the current host's explicit Codex goal protocol; cancellation remains held below.
  nativeCodexGoal = {
    start: async (_input: { goalId: string; objective: string; deferActivation?: boolean }) => {},
    complete: async (_input: { goalId: string; objective: string }) => {},
  };
  snapshot: HostedAgentSnapshot;
  private readonly waiters: Array<(result: AgentTurnResult) => void> = [];

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly beforeCancel: () => Promise<void>,
    private readonly afterWrite: () => void,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    if (this.request.labels[FACTORY_LABEL_ROLE] === "implementation") {
      await mkdir(path.join(this.request.cwd, "public"), { recursive: true });
      await writeFile(path.join(this.request.cwd, "server.mjs"), "// partial\n");
      this.afterWrite();
    }
    this.snapshot.status = "running";
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async cancel(): Promise<void> {
    if (this.request.labels[FACTORY_LABEL_ROLE] === "implementation") {
      await this.beforeCancel();
    }
    this.snapshot.status = "closed";
    for (const resolve of this.waiters.splice(0)) {
      resolve({ status: "error", error: "aborted", lastMessage: null, usage: null });
    }
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class HeldCancelHost implements AgentHost {
  private nextId = 1;
  private release!: () => void;
  private readonly cancelGate = new Promise<void>((resolve) => {
    this.release = resolve;
  });
  private resolveCancelRequested!: () => void;
  readonly cancelRequested = new Promise<void>((resolve) => {
    this.resolveCancelRequested = resolve;
  });
  private resolveMakerCreated!: () => void;
  readonly makerCreated = new Promise<void>((resolve) => {
    this.resolveMakerCreated = resolve;
  });
  private resolveMakerWrote!: () => void;
  readonly makerWrote = new Promise<void>((resolve) => {
    this.resolveMakerWrote = resolve;
  });
  private readonly agents = new Map<string, HeldCancelAgent>();

  releaseCancel(): void {
    this.release();
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${this.nextId++}`;
    const agent = new HeldCancelAgent(
      id,
      request,
      async () => {
        this.resolveCancelRequested();
        await this.cancelGate;
      },
      () => this.resolveMakerWrote(),
    );
    this.agents.set(id, agent);
    if (request.labels[FACTORY_LABEL_ROLE] === "implementation") {
      this.resolveMakerCreated();
    }
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  makerWorktree(): string | undefined {
    return [...this.agents.values()].find(
      (agent) => agent.request.labels[FACTORY_LABEL_ROLE] === "implementation",
    )?.request.cwd;
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}

class CountingHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    throw new Error("snapshot must not create agents");
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [];
  }

  ref(id: string): HostedAgent {
    throw new Error(`Unknown agent ${id}`);
  }
}
