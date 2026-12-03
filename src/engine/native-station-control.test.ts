import { describe, expect, test } from "vitest";
import type { FactoryAssemblyV1, FactoryPlan, StationAssignment } from "../contracts.shared";
import type {
  StationExecutor,
  StationPauseCheckpointReceipt,
  StationRunRequest,
  StationRunResult,
  StationSteerRequest,
  SteerReceipt,
} from "../ports.shared";
import { greenfieldLimits } from "../modes/greenfield-product.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  nativeStationControlStates,
  recordNativeStationStall,
  type NativeCheckpoint,
} from "./native-engine.server";
import { NativeCheckpointSchema } from "./native-checkpoint.shared";

class ControlledExecutor implements StationExecutor {
  readonly requests: StationRunRequest[] = [];
  readonly steers: StationSteerRequest[] = [];
  pauseReceipt: Promise<StationPauseCheckpointReceipt> = Promise.resolve({
    writerCount: 0,
    artifactCommit: null,
    artifactDigest: null,
  });
  pauseFailure: Error | null = null;
  ignoreAbort = false;
  private readonly pending = new Map<string, (result: StationRunResult) => void>();

  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    this.requests.push(request);
    return await new Promise((resolve) => {
      const finish = (result: StationRunResult) => {
        this.pending.delete(request.stationId);
        resolve(result);
      };
      this.pending.set(request.stationId, finish);
      signal.addEventListener(
        "abort",
        () => {
          if (!this.ignoreAbort) {
            finish({
              stationId: request.stationId,
              rawText: "",
              exitStatus: "canceled",
              outcome: "blocked",
            });
          }
        },
        { once: true },
      );
    });
  }

  agentForStation(stationId: string): string | undefined {
    return this.pending.has(stationId) ? `agent_${stationId}` : undefined;
  }

  checkpointForPause(): Promise<StationPauseCheckpointReceipt> {
    if (this.pauseFailure) return Promise.reject(this.pauseFailure);
    return this.pauseReceipt;
  }

  async steer(request: StationSteerRequest): Promise<SteerReceipt> {
    this.steers.push(request);
    return { commandId: request.commandId, accepted: true };
  }

  /** The agent's turn ends canceled while the engine keeps running, as when a daemon goes down. */
  cancel(stationId: string): void {
    const finish = this.pending.get(stationId);
    if (!finish) throw new Error(`No pending ${stationId}`);
    finish({ stationId, rawText: "", exitStatus: "canceled", outcome: "blocked" });
  }

  complete(stationId: string, rawText = "{}"): void {
    const finish = this.pending.get(stationId);
    if (!finish) throw new Error(`No pending ${stationId}`);
    finish({ stationId, rawText, exitStatus: "completed", outcome: "completed" });
  }

  fail(stationId: string, rawText = '{"code":"waiting_for_provider"}'): void {
    const finish = this.pending.get(stationId);
    if (!finish) throw new Error(`No pending ${stationId}`);
    finish({ stationId, rawText, exitStatus: "failed", outcome: "failed" });
  }
}

function assembly(): FactoryAssemblyV1 {
  return {
    schemaVersion: 1,
    id: "software-application.v1",
    mode: "greenfield_product",
    pack: "software-application.v1",
    packDigest: `sha256:${"ab".repeat(32)}`,
    workflow: "adaptive-software.v1",
    engine: "native.v1",
    governor: "adaptive-governor.v1",
    governorProvider: "auto",
    verification: "verified-delivery.v1",
    knowledge: "openwiki.v1",
    dependencyPolicy: "mit-first-reuse.v1",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    formation: { mode: "system", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 3,
      providerCooldownSeconds: 0,
    },
    recoveryStore: "local-fs.v1",
    authority: { governorModeId: "read", makerModeId: "write", checkerModeId: "verify" },
    limits: { ...greenfieldLimits(), maxConcurrentStations: 2, maxConcurrentWriters: 2 },
  };
}

function station(
  role: string,
  authority: StationAssignment["authority"],
  dependsOn: string[] = [],
): StationAssignment {
  return {
    stationId: `station_${role}`,
    role,
    skillId: role,
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    authority,
    parallelizable: false,
    reviewsOutput: null,
    dependsOn,
  };
}

function plan(stations: StationAssignment[]): FactoryPlan {
  return { revision: 1, resolvedAssurance: "single_path", stations };
}

function parallelAppPlan(): FactoryPlan {
  const architecture = station("architecture", "read");
  const review = {
    ...station("architectureReview", "verify", [architecture.stationId]),
    reviewsOutput: architecture.role,
  };
  const implementation = {
    ...station("implementation", "write", [review.stationId]),
    parallelizable: true,
  };
  const integration = station("integration", "write", [implementation.stationId]);
  const checking = {
    ...station("checking", "verify", [integration.stationId]),
    reviewsOutput: integration.role,
  };
  return {
    revision: 1,
    resolvedAssurance: "independent",
    stations: [architecture, review, implementation, integration, checking],
    executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 2 },
    templateOrigin: {
      templateId: "app-maker-checker.v1",
      revision: 1,
      digest: `sha256:${"cd".repeat(32)}`,
    },
  };
}

function architectureContract(intentDigest: string, count: number): string {
  const modules = Array.from({ length: count }, (_value, index) => ({
    id: `module-${index + 1}`,
    responsibility: `Own module ${index + 1}`,
    writeScopes: [`modules/${index + 1}`],
    dependsOn: [],
    interfaces: [],
    acceptanceChecks: [`module ${index + 1} works`],
  }));
  return JSON.stringify({
    revision: 1,
    intentDigest,
    modules,
    sharedContracts: ["modules remain isolated"],
    integrationOrder: modules.map((module) => module.id),
    integrationChecks: ["all modules integrate"],
  });
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("Condition did not settle");
}

describe("native station controls", () => {
  test("active pause fences dispatch until the agent settles and its checkpoint succeeds", async () => {
    const executor = new ControlledExecutor();
    let release!: (receipt: StationPauseCheckpointReceipt) => void;
    executor.pauseReceipt = new Promise((resolve) => {
      release = resolve;
    });
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_pause01",
        assembly: assembly(),
        plan: plan([
          station("implementation", "write"),
          station("checking", "verify", ["station_implementation"]),
        ]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    const before = nativeStationControlStates(engine, "factory_pause01")[0]!;
    await handle.command({
      id: "pause-1",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: before.stationId,
      expectedGeneration: before.generation,
      timeoutMs: 50,
    });
    expect(nativeStationControlStates(engine, "factory_pause01")[0]).toMatchObject({
      status: "started",
      controlState: "pausing",
      pausedBy: "you",
    });
    expect(executor.requests).toHaveLength(1);

    release({ writerCount: 1, artifactCommit: "abc", artifactDigest: "sha256:test" });
    await until(
      () => nativeStationControlStates(engine, "factory_pause01")[0]?.controlState === "paused",
    );
    expect(nativeStationControlStates(engine, "factory_pause01")[0]).toMatchObject({
      status: "waiting",
      controlState: "paused",
      pauseError: null,
    });
    expect(executor.requests).toHaveLength(1);
  });

  test("a paused station keeps guidance and a provider switch for its fresh generation", async () => {
    const executor = new ControlledExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_pause02",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    let task = nativeStationControlStates(engine, "factory_pause02")[0]!;
    await handle.command({
      // Factory Medic's commands carry its prefix, so its pauses are told from yours.
      id: "cmd_medic_pause-2",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(
      () => nativeStationControlStates(engine, "factory_pause02")[0]?.controlState === "paused",
    );
    task = nativeStationControlStates(engine, "factory_pause02")[0]!;
    expect(task.pausedBy).toBe("medic");
    await handle.command({
      id: "guide-2",
      kind: "steer_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
      text: "Keep the existing scope.",
    });
    await handle.command({
      id: "provider-2",
      kind: "switch_station_provider",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
    });
    await handle.command({
      id: "resume-2",
      kind: "resume_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(() => executor.requests.length === 2);
    expect(executor.requests[1]).toMatchObject({
      provider: "claude/opus",
      providerPin: "required",
      independenceClass: "anthropic-claude",
      freshSession: true,
    });
    expect(executor.requests[1]?.resumeNote).toContain("Keep the existing scope");
  });

  test("a failed station pins a replacement provider without pause", async () => {
    const executor = new ControlledExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_pause05",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    const before = nativeStationControlStates(engine, "factory_pause05")[0]!;
    executor.fail(before.stationId, '{"code":"waiting_for_provider"}');
    await until(
      () => nativeStationControlStates(engine, "factory_pause05")[0]?.status === "failed",
    );
    const failed = nativeStationControlStates(engine, "factory_pause05")[0]!;
    await handle.command({
      id: "provider-failed-1",
      kind: "switch_station_provider",
      expectedRevision: handle.snapshot().revision,
      stationId: failed.stationId,
      expectedGeneration: failed.generation,
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
    });
    expect(nativeStationControlStates(engine, "factory_pause05")[0]).toMatchObject({
      status: "failed",
      provider: "claude/opus",
      generation: failed.generation,
    });
    expect(executor.requests).toHaveLength(1);
  });

  test("Factory Medic's provider switch keeps the station's planned pin", async () => {
    const executor = new ControlledExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_pause06",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    let task = nativeStationControlStates(engine, "factory_pause06")[0]!;
    await handle.command({
      id: "cmd_medic_pause-6",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(
      () => nativeStationControlStates(engine, "factory_pause06")[0]?.controlState === "paused",
    );
    task = nativeStationControlStates(engine, "factory_pause06")[0]!;
    await handle.command({
      id: "cmd_medic_provider-6",
      kind: "switch_station_provider",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
    });
    await handle.command({
      id: "cmd_medic_resume-6",
      kind: "resume_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(() => executor.requests.length === 2);
    expect(executor.requests[1]).toMatchObject({
      provider: "claude/opus",
      providerPin: "preferred",
      independenceClass: "anthropic-claude",
      freshSession: true,
    });
  });

  test("pause failure stays fenced and never reports paused", async () => {
    const executor = new ControlledExecutor();
    executor.ignoreAbort = true;
    executor.pauseFailure = new Error("writer did not settle");
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_pause03",
        assembly: assembly(),
        plan: plan([
          station("implementation", "write"),
          station("checking", "verify", ["station_implementation"]),
        ]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    const task = nativeStationControlStates(engine, "factory_pause03")[0]!;
    await handle.command({
      id: "pause-3",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(() =>
      Boolean(nativeStationControlStates(engine, "factory_pause03")[0]?.pauseError),
    );
    expect(nativeStationControlStates(engine, "factory_pause03")[0]).toMatchObject({
      status: "started",
      controlState: "pausing",
    });
    expect(executor.requests).toHaveLength(1);
  });

  test("a turn cut off without a pause is not yours, and carries on when the run restores", async () => {
    const executor = new ControlledExecutor();
    const saved = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    await engine.start(
      {
        factoryId: "factory_cut01",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    executor.cancel(executor.requests[0]!.stationId);
    await until(
      () => nativeStationControlStates(engine, "factory_cut01")[0]?.controlState === "paused",
    );
    expect(nativeStationControlStates(engine, "factory_cut01")[0]?.pausedBy).toBe("interrupted");

    detachNativeEngineRun(engine, "factory_cut01");
    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_cut01", saved.get("factory_cut01")!]]),
    });
    await restoredEngine.restore(
      { factoryId: "factory_cut01", epoch: 2 },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 2);
    const restored = nativeStationControlStates(restoredEngine, "factory_cut01")[0]!;
    expect(restored.controlState).toBeNull();
    expect(restored.pausedBy).toBeNull();
  });

  test("a paused checkpoint restores without dispatch and resumes once", async () => {
    const executor = new ControlledExecutor();
    const saved = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_pause04",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    const task = nativeStationControlStates(engine, "factory_pause04")[0]!;
    await handle.command({
      id: "pause-4",
      kind: "pause_station",
      expectedRevision: handle.snapshot().revision,
      stationId: task.stationId,
      expectedGeneration: task.generation,
    });
    await until(
      () => nativeStationControlStates(engine, "factory_pause04")[0]?.controlState === "paused",
    );
    detachNativeEngineRun(engine, "factory_pause04");
    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_pause04", saved.get("factory_pause04")!]]),
    });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_pause04", epoch: 2 },
      createEngineContext(executor),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(executor.requests).toHaveLength(1);
    const restoredTask = nativeStationControlStates(restoredEngine, "factory_pause04")[0]!;
    await restored.command({
      id: "resume-4",
      kind: "resume_station",
      expectedRevision: restored.snapshot().revision,
      stationId: restoredTask.stationId,
      expectedGeneration: restoredTask.generation,
    });
    await until(() => executor.requests.length === 2);
  });
});

describe("station history", () => {
  test("stalls and failed attempts are counted per station and checkpointed", async () => {
    const executor = new ControlledExecutor();
    const saved = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    await engine.start(
      {
        factoryId: "factory_history01",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    // A fresh run records history before anything happens: no stalls, no failures.
    expect(nativeStationControlStates(engine, "factory_history01")[0]).toMatchObject({
      stalls: 0,
      failures: [],
    });

    recordNativeStationStall(engine, "factory_history01", "station_implementation");
    recordNativeStationStall(engine, "factory_history01", "station_implementation");
    recordNativeStationStall(engine, "factory_history01", "station_unknown");
    await until(() => nativeStationControlStates(engine, "factory_history01")[0]?.stalls === 2);

    executor.fail(
      "station_implementation",
      '{"ok":false,"code":"missing_receipt_field","message":"No files listed."}',
    );
    await until(() => executor.requests.length === 2);
    executor.fail("station_implementation", "not json");
    await until(() => executor.requests.length === 3);
    executor.cancel("station_implementation");
    await until(
      () => nativeStationControlStates(engine, "factory_history01")[0]?.controlState === "paused",
    );

    const control = nativeStationControlStates(engine, "factory_history01")[0]!;
    // The canceled turn is an interruption, not a failure.
    expect(control.failures?.map((failure) => [failure.code, failure.generation])).toEqual([
      ["missing_receipt_field", 1],
      ["failed", 2],
    ]);
    expect(Number.isNaN(Date.parse(control.failures![0]!.at))).toBe(false);

    const checkpoint = NativeCheckpointSchema.parse(saved.get("factory_history01"));
    expect(checkpoint.stationHistory).toEqual({
      station_implementation: { stalls: 2, failures: control.failures },
    });
  });

  test("a restored run keeps the last ten failures, and an older checkpoint stays unrecorded", async () => {
    const executor = new ControlledExecutor();
    const saved = new Map<string, NativeCheckpoint>();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    await engine.start(
      {
        factoryId: "factory_history02",
        assembly: assembly(),
        plan: plan([station("implementation", "write")]),
      },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 1);
    executor.cancel("station_implementation");
    await until(
      () => nativeStationControlStates(engine, "factory_history02")[0]?.controlState === "paused",
    );
    detachNativeEngineRun(engine, "factory_history02");
    const checkpoint = saved.get("factory_history02")!;
    const full = Array.from({ length: 10 }, (_, index) => ({
      code: `code_${String(index)}`,
      at: "2026-11-14T10:00:00.000Z",
      generation: index,
    }));

    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([
        [
          "factory_history02",
          {
            ...checkpoint,
            stationHistory: { station_implementation: { stalls: 1, failures: full } },
          },
        ],
      ]),
    });
    await restoredEngine.restore(
      { factoryId: "factory_history02", epoch: 2 },
      createEngineContext(executor),
    );
    await until(() => executor.requests.length === 2);
    executor.fail("station_implementation", '{"code":"incomplete_handoff"}');
    await until(
      () =>
        nativeStationControlStates(restoredEngine, "factory_history02")[0]?.failures?.at(-1)
          ?.code === "incomplete_handoff",
    );
    const failures = nativeStationControlStates(restoredEngine, "factory_history02")[0]!.failures!;
    expect(failures).toHaveLength(10);
    expect(failures[0]?.code).toBe("code_1");

    const { stationHistory: _dropped, ...older } = checkpoint;
    const olderEngine = createNativeWorkflowEngine({
      checkpoints: new Map([["factory_history02", older]]),
    });
    await olderEngine.restore(
      { factoryId: "factory_history02", epoch: 3 },
      createEngineContext(new ControlledExecutor()),
    );
    recordNativeStationStall(olderEngine, "factory_history02", "station_implementation");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const control = nativeStationControlStates(olderEngine, "factory_history02")[0]!;
    expect("stalls" in control || "failures" in control).toBe(false);
  });
});

describe("reviewed parallel app execution", () => {
  test("expands every reviewed module but runs no more than the chosen writer concurrency", async () => {
    const executor = new ControlledExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_parallel01",
        assembly: { ...assembly(), pack: "app-maker-checker.v1" },
        plan: parallelAppPlan(),
        intentDigest: "sha256:reviewed",
      },
      createEngineContext(executor),
    );
    await until(() =>
      executor.requests.some((request) => request.stationId === "station_architecture"),
    );
    executor.complete("station_architecture", architectureContract("sha256:reviewed", 4));
    await until(() =>
      executor.requests.some((request) => request.stationId === "station_architectureReview"),
    );
    executor.complete("station_architectureReview", '{"verdict":"accept","blocking":[]}');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const firstWave = executor.requests.filter((request) =>
      request.stationId.startsWith("station_implementation_"),
    );
    expect(
      handle.snapshot().tasks.filter((task) => task.id.startsWith("station_implementation_")),
    ).toHaveLength(4);
    expect(firstWave).toHaveLength(2);
    executor.complete(firstWave[0]!.stationId);
    await until(
      () =>
        executor.requests.filter((request) =>
          request.stationId.startsWith("station_implementation_"),
        ).length === 3,
    );
  });

  test("does not dispatch Makers when architecture targets another reviewed intent", async () => {
    const executor = new ControlledExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_parallel02",
        assembly: { ...assembly(), pack: "app-maker-checker.v1" },
        plan: parallelAppPlan(),
        intentDigest: "sha256:reviewed",
      },
      createEngineContext(executor),
    );
    await until(() =>
      executor.requests.some((request) => request.stationId === "station_architecture"),
    );
    executor.complete("station_architecture", architectureContract("sha256:other", 2));
    await until(() =>
      executor.requests.some((request) => request.stationId === "station_architectureReview"),
    );
    executor.complete("station_architectureReview", '{"verdict":"accept","blocking":[]}');
    await until(
      () =>
        handle.snapshot().tasks.find((task) => task.id === "station_implementation")?.status ===
        "failed",
    );
    expect(
      executor.requests.some((request) => request.stationId.startsWith("station_implementation")),
    ).toBe(false);
  });
});
