import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadNativeCheckpoint, persistNativeCheckpointSync } from "./native-checkpoint-io.server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import type { StationExecutor, StationRunRequest, StationRunResult } from "../ports.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  nativeStationControlStates,
  type NativeCheckpoint,
} from "./native-engine.server";

class TimedExecutor implements StationExecutor {
  readonly requests: StationRunRequest[] = [];
  private readonly pending: Array<(result: StationRunResult) => void> = [];

  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    this.requests.push(request);
    return new Promise((resolve) => {
      this.pending.push(resolve);
      signal.addEventListener(
        "abort",
        () =>
          resolve({
            stationId: request.stationId,
            rawText: "",
            exitStatus: "canceled",
            outcome: "blocked",
          }),
        { once: true },
      );
    });
  }

  async steer() {
    return { commandId: "unused", accepted: true };
  }

  async checkpointForPause() {
    return { writerCount: 0, artifactCommit: null, artifactDigest: null };
  }

  finish(exitStatus: StationRunResult["exitStatus"]): void {
    const resolve = this.pending.shift();
    if (!resolve) throw new Error("No active station attempt");
    resolve({
      stationId: "station_discovery",
      rawText: "{}",
      exitStatus,
      outcome:
        exitStatus === "completed" ? "completed" : exitStatus === "canceled" ? "blocked" : "failed",
    });
  }
}

const plan: FactoryPlan = {
  revision: 1,
  resolvedAssurance: "single_path",
  stations: [
    {
      stationId: "station_discovery",
      role: "discovery",
      skillId: "product-discovery",
      provider: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      authority: "read",
      parallelizable: false,
      reviewsOutput: null,
    },
  ],
};

const assembly = softwareApplicationPreset({
  packDigest: `sha256:${"ab".repeat(32)}`,
  defaultMakerProvider: "codex/gpt-5.4",
  documentationProvider: "codex/gpt-5.4",
  providerPool: ["codex/gpt-5.4"],
  resolvedProviderClasses: { codex: "openai-codex" },
  governorModeId: "read",
  makerModeId: "write",
  checkerModeId: "verify",
});

// These regressions exercise explicitly chosen finite limits.
Object.assign(assembly.limits, {
  stationTimeoutMinutes: 45,
  maxWallTimeMinutes: 180,
  maxGenerationsPerRole: 5,
});

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Engine did not settle");
}

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("native station active timing", () => {
  test("the original whole-Factory deadline bounds later stations", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const limited = {
      ...assembly,
      limits: { ...assembly.limits, maxWallTimeMinutes: 5, maxConcurrentStations: 1 },
    };
    const sequential: FactoryPlan = {
      ...plan,
      stations: [
        ...plan.stations,
        {
          ...plan.stations[0]!,
          stationId: "station_second",
          role: "documentation",
          skillId: "documentation",
        },
      ],
    };
    const runner = new TimedExecutor();
    const checkpoints = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({ checkpoints });
    await engine.start(
      { factoryId: "factory_whole01", assembly: limited, plan: sequential },
      createEngineContext(runner),
    );
    await until(() => runner.requests.length === 1);
    const deadline = now + 5 * 60_000;
    expect(checkpoints.get("factory_whole01")?.recoveryDeadline).toEqual({
      kind: "recorded",
      at: deadline,
    });
    now += 3 * 60_000;
    runner.finish("completed");
    await until(() => runner.requests.length === 2);
    expect(runner.requests[1]?.recoveryDeadline).toEqual({ kind: "recorded", at: deadline });
    expect(runner.requests[1]?.recoveryParentAttempts).toEqual({
      limit: limited.limits.maxGenerationsPerRole,
      used: 1,
    });
    detachNativeEngineRun(engine, "factory_whole01");
  });

  test("an older Factory deadline stays unrecorded even when its station deadline survived", async () => {
    const checkpoints = new Map<string, NativeCheckpoint>();
    const first = new TimedExecutor();
    const engine = createNativeWorkflowEngine({ checkpoints });
    await engine.start(
      { factoryId: "factory_whole02", assembly, plan },
      createEngineContext(first),
    );
    await until(() => first.requests.length === 1);
    detachNativeEngineRun(engine, "factory_whole02");
    const saved = structuredClone(checkpoints.get("factory_whole02")!);
    delete saved.recoveryDeadline;
    const next = new TimedExecutor();
    const restored = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_whole02", saved]]),
    });
    await restored.restore({ factoryId: "factory_whole02", epoch: 2 }, createEngineContext(next));
    await until(() => next.requests.length === 1);
    expect(next.requests[0]?.recoveryDeadline).toEqual({ kind: "not_recorded" });
    detachNativeEngineRun(restored, "factory_whole02");
  });

  test("cold restore retains the station's original absolute deadline", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const checkpoints = new Map<string, NativeCheckpoint>();
    const firstExecutor = new TimedExecutor();
    const root = await mkdtemp(path.join(tmpdir(), "factory-deadline-"));
    roots.push(root);
    const engine = createNativeWorkflowEngine({
      checkpoints,
      persistCheckpoint: (checkpoint) => persistNativeCheckpointSync(root, checkpoint),
    });
    await engine.start(
      { factoryId: "factory_deadline01", assembly, plan },
      createEngineContext(firstExecutor),
    );
    await until(() => firstExecutor.requests.length === 1);
    const originalDeadline = now + assembly.limits.stationTimeoutMinutes! * 60_000;
    expect(firstExecutor.requests[0]).toMatchObject({
      recoveryDeadline: { kind: "recorded", at: originalDeadline },
    });
    now += 5 * 60_000;
    detachNativeEngineRun(engine, "factory_deadline01");
    const saved = await loadNativeCheckpoint(root);
    expect(saved?.tasks[0]?.recoveryDeadline).toEqual({ kind: "recorded", at: originalDeadline });
    now += 10 * 60_000;
    const nextExecutor = new TimedExecutor();
    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_deadline01", saved!]]),
    });
    await restoredEngine.restore(
      { factoryId: "factory_deadline01", epoch: 2 },
      createEngineContext(nextExecutor),
    );
    await until(() => nextExecutor.requests.length === 1);
    expect(nextExecutor.requests[0]).toMatchObject({
      recoveryDeadline: { kind: "recorded", at: originalDeadline },
    });
    detachNativeEngineRun(restoredEngine, "factory_deadline01");
  });

  test("older in-flight checkpoints retain missing deadline evidence", async () => {
    const checkpoints = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({ checkpoints });
    const first = new TimedExecutor();
    await engine.start(
      { factoryId: "factory_deadline02", assembly, plan },
      createEngineContext(first),
    );
    await until(() => first.requests.length === 1);
    detachNativeEngineRun(engine, "factory_deadline02");
    const saved = structuredClone(checkpoints.get("factory_deadline02")!);
    delete saved.tasks[0]!.recoveryDeadline;
    const restored = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_deadline02", saved]]),
    });
    const next = new TimedExecutor();
    await restored.restore(
      { factoryId: "factory_deadline02", epoch: 2 },
      createEngineContext(next),
    );
    await until(() => next.requests.length === 1);
    expect(next.requests[0]).toMatchObject({ recoveryDeadline: { kind: "not_recorded" } });
    detachNativeEngineRun(restored, "factory_deadline02");
  });

  test("accumulates active attempts across a retry and records completion", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const checkpoints = new Map<string, NativeCheckpoint>();
    const executor = new TimedExecutor();
    const engine = createNativeWorkflowEngine({ checkpoints });
    const handle = await engine.start(
      { factoryId: "factory_timing01", assembly, plan },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    expect(handle.snapshot().tasks[0]?.timing).toEqual({ activeMs: 0, activeSince: now });

    now += 30 * 60_000;
    executor.finish("failed");
    await until(() => executor.requests.length === 2);
    expect(executor.requests[1]?.recoveryDeadline).toEqual(executor.requests[0]?.recoveryDeadline);
    expect(handle.snapshot().tasks[0]?.timing).toEqual({ activeMs: 30 * 60_000, activeSince: now });

    now += 15 * 60_000;
    executor.finish("completed");
    await until(() => handle.snapshot().tasks[0]?.status === "completed");
    expect(handle.snapshot().tasks[0]?.timing).toEqual({
      activeMs: 45 * 60_000,
      completedAt: now,
    });
    expect(checkpoints.get("factory_timing01")?.tasks[0]?.timing).toEqual({
      activeMs: 45 * 60_000,
      completedAt: now,
    });
  });

  test("pause excludes idle time and resume starts a fresh active interval", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const executor = new TimedExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      { factoryId: "factory_timing02", assembly, plan },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    const station = nativeStationControlStates(engine, "factory_timing02")[0]!;
    now += 20 * 60_000;
    await handle.command({
      id: "pause-timing",
      kind: "pause_station",
      stationId: station.stationId,
      expectedGeneration: station.generation,
      expectedRevision: handle.snapshot().revision,
    });
    await until(() => handle.snapshot().tasks[0]?.status === "waiting");
    expect(handle.snapshot().tasks[0]?.timing).toEqual({ activeMs: 20 * 60_000 });

    now += 120 * 60_000;
    await handle.command({
      id: "resume-timing",
      kind: "resume_station",
      stationId: station.stationId,
      expectedGeneration: station.generation,
      expectedRevision: handle.snapshot().revision,
    });
    await until(() => executor.requests.length === 2);
    expect(handle.snapshot().tasks[0]?.timing).toEqual({ activeMs: 20 * 60_000, activeSince: now });
  });

  test("detach banks the in-flight interval and restore excludes detached downtime", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const checkpoints = new Map<string, NativeCheckpoint>();
    const firstExecutor = new TimedExecutor();
    const firstEngine = createNativeWorkflowEngine({ checkpoints });
    await firstEngine.start(
      { factoryId: "factory_timing03", assembly, plan },
      createEngineContext(firstExecutor),
    );
    await until(() => firstExecutor.requests.length === 1);
    now += 120 * 60_000;
    detachNativeEngineRun(firstEngine, "factory_timing03");
    expect(checkpoints.get("factory_timing03")?.tasks[0]?.timing).toEqual({
      activeMs: 120 * 60_000,
    });
    now += 180 * 60_000;

    const nextExecutor = new TimedExecutor();
    const restoredEngine = createNativeWorkflowEngine({ checkpoints });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_timing03", epoch: 2 },
      createEngineContext(nextExecutor),
    );
    await until(() => nextExecutor.requests.length === 1);
    expect(restored.snapshot().tasks[0]?.timing).toEqual({
      activeMs: 120 * 60_000,
      activeSince: now,
    });
  });

  test("detach remains safe when its final timing checkpoint cannot persist", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let failPersistence = false;
    let durableCheckpoint: NativeCheckpoint | null = null;
    const firstExecutor = new TimedExecutor();
    const firstEngine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        if (failPersistence) throw new Error("disk unavailable");
        durableCheckpoint = structuredClone(checkpoint);
      },
    });
    await firstEngine.start(
      { factoryId: "factory_timing04", assembly, plan },
      createEngineContext(firstExecutor),
    );
    await until(() => firstExecutor.requests.length === 1);
    now += 120 * 60_000;
    failPersistence = true;
    expect(() => detachNativeEngineRun(firstEngine, "factory_timing04")).not.toThrow();
    expect(warning).toHaveBeenCalledOnce();
    expect(durableCheckpoint).not.toBeNull();

    // The earlier valid checkpoint can still resume, even if its final interval is lost.
    now += 180 * 60_000;
    const nextExecutor = new TimedExecutor();
    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_timing04", durableCheckpoint!]]),
    });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_timing04", epoch: 2 },
      createEngineContext(nextExecutor),
    );
    await until(() => nextExecutor.requests.length === 1);
    expect(restored.snapshot().tasks[0]?.timing).toEqual({ activeMs: 0, activeSince: now });
  });
});
