import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import type { FactoryAssemblyV1, FactoryPlan, StationAssignment } from "../contracts.shared";
import { compileStationGraph } from "./compile-graph.shared";
import { NativeEngineError } from "./errors.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  exhaustedReviewFromCheckpoint,
  nativeCheckpointReviewVerdicts,
  nativeCheckpointReviewState,
  nativeReviewAssurance,
  nativeReviewEvents,
  nativeReviewGatesSatisfied,
  nativeReviewVerdicts,
  nativeStationControlStates,
  type NativeCheckpoint,
} from "./native-engine.server";
import { createWorkflowEngine } from "./registry.server";
import { formTeam } from "../formation/form-team.shared";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { greenfieldLimits } from "../modes/greenfield-product.shared";
import { statusAfterEngineCompletion } from "../policy/factory-policy.shared";
import type {
  StationExecutor,
  StationRunRequest,
  StationRunResult,
  SteerReceipt,
} from "../ports.shared";
import { intentContractDigest } from "../execution/approved-intent.server";
import { prepareParallelExpansionRetryCheckpoint } from "./independent-review-retry.server";
import { SOFTWARE_APPLICATION_TEMPLATE } from "../templates/catalog.shared";
import { compileFactoryTemplate } from "../templates/compiler.server";
import { reserveManagedPiAttempt } from "./managed-pi-attempt.shared";
import { managedPiAttemptId } from "./managed-pi-attempt.server";

class ControllableExecutor implements StationExecutor {
  readonly started: string[] = [];
  readonly requests = new Map<string, StationRunRequest>();
  ignoreAbort = false;
  private readonly waiters = new Map<string, Array<(result: StationRunResult) => void>>();
  private readonly startListeners: Array<(id: string) => void> = [];

  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    return await new Promise<StationRunResult>((resolve) => {
      const finish = (result: StationRunResult) => {
        const queue = this.waiters.get(request.stationId) ?? [];
        this.waiters.set(
          request.stationId,
          queue.filter((item) => item !== finish),
        );
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => {
        if (!this.ignoreAbort) {
          finish({
            stationId: request.stationId,
            rawText: "",
            exitStatus: "canceled",
            outcome: "blocked",
          });
        }
      };
      if (signal.aborted && !this.ignoreAbort) {
        finish({
          stationId: request.stationId,
          rawText: "",
          exitStatus: "canceled",
          outcome: "blocked",
        });
        return;
      }
      signal.addEventListener("abort", onAbort);
      const queue = this.waiters.get(request.stationId) ?? [];
      queue.push(finish);
      this.waiters.set(request.stationId, queue);
      this.requests.set(request.stationId, request);
      this.started.push(request.stationId);
      for (const listener of this.startListeners) {
        listener(request.stationId);
      }
    });
  }

  pending(stationId: string): number {
    return (this.waiters.get(stationId) ?? []).length;
  }

  async steer(): Promise<SteerReceipt> {
    return { commandId: "unused", accepted: false };
  }

  async waitUntilStarted(stationId: string): Promise<void> {
    if (this.started.includes(stationId)) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.startListeners.push((started) => {
        if (started === stationId) {
          resolve();
        }
      });
      if (this.started.includes(stationId)) {
        resolve();
      }
    });
  }

  async waitUntilPending(stationId: string): Promise<void> {
    if (this.pending(stationId) > 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.startListeners.push((started) => {
        if (started === stationId && this.pending(stationId) > 0) {
          resolve();
        }
      });
      if (this.pending(stationId) > 0) {
        resolve();
      }
    });
  }

  complete(
    stationId: string,
    exitStatus: StationRunResult["exitStatus"] = "completed",
    rawText = "{}",
    resolvedBinding?: StationRunResult["resolvedBinding"],
    managedPi?: StationRunResult["managedPi"],
    managedPiHandoff?: StationRunResult["managedPiHandoff"],
  ): void {
    const queue = this.waiters.get(stationId) ?? [];
    const finish = queue[0];
    if (!finish) {
      throw new Error(`No pending executor run for ${stationId}`);
    }
    finish({
      stationId,
      rawText,
      exitStatus,
      outcome:
        exitStatus === "completed" ? "completed" : exitStatus === "canceled" ? "blocked" : "failed",
      resolvedBinding,
      managedPi,
      managedPiHandoff,
    });
  }
}

async function until(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for engine state");
}

async function settledPiTurn(
  executor: ControllableExecutor,
  factoryId: string,
  stationId = "station_discovery",
) {
  const request = executor.requests.get(stationId)!;
  const journal = request.managedPiJournal!;
  const identity = {
    factoryId,
    stationId,
    engineGeneration: request.targetTaskGeneration!,
    providerGeneration: 1,
    goalId: `goal-${stationId}`,
  };
  const attemptId = managedPiAttemptId(identity);
  const goal = {
    version: 1 as const,
    goalId: identity.goalId,
    generation: 1,
    objectiveDigest: "a".repeat(64),
    sessionId: `session-${stationId}`,
    status: "active" as const,
    revision: 0,
    visibility: "branch-visible" as const,
  };
  await journal.reserve({
    version: 1,
    ...identity,
    attemptId,
    provider: "pi/model",
    authority: request.authority!,
    objectiveDigest: goal.objectiveDigest,
  });
  await journal.created(attemptId, `agent-${stationId}`, goal);
  await journal.prepareTurn(attemptId, `dispatch-${stationId}`, "b".repeat(64));
  await journal.admitted(attemptId, `dispatch-${stationId}`, `turn-${stationId}`);
  await journal.settled(attemptId, `dispatch-${stationId}`, `turn-${stationId}`);
  return { attemptId, goal };
}

function assignment(
  role: string,
  input: Partial<StationAssignment> & Pick<StationAssignment, "authority">,
): StationAssignment {
  return {
    stationId: `station_${role}`,
    role,
    skillId: `${role}-skill`,
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput: null,
    ...input,
  };
}

function assemblyFor(limits: Partial<ReturnType<typeof greenfieldLimits>> = {}): FactoryAssemblyV1 {
  return {
    schemaVersion: 1,
    executionPolicyVersion: 1,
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
    providerPool: ["codex/gpt-5.4"],
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    resolvedProviderClasses: { codex: "openai-codex" },
    formation: { mode: "system", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 3,
      providerCooldownSeconds: 300,
    },
    recoveryStore: "local-fs.v1",
    authority: { governorModeId: "read", makerModeId: "write", checkerModeId: "verify" },
    limits: {
      ...greenfieldLimits(),
      maxGenerationsPerRole: 5,
      maxPlanRevisions: 4,
      maxStallCycles: 2,
      stationTimeoutMinutes: 45,
      maxWallTimeMinutes: 180,
      ...limits,
    },
  };
}

function planFor(stations: StationAssignment[]): FactoryPlan {
  return { revision: 1, stations, resolvedAssurance: "single_path" };
}

const PARALLEL_INTENT = {
  revision: 1,
  originalGoal: "Keep a reading queue across reloads.",
  outcomes: [
    {
      id: "save-reading",
      statement: "A reader can save an item.",
      observableEvidence: "The saved item remains after reload.",
    },
  ],
};

function parallelArchitecture(intentDigest: string) {
  return {
    revision: 1,
    intentDigest,
    modules: [
      {
        id: "data",
        responsibility: "Persist the reading queue",
        writeScopes: ["src/data"],
        dependsOn: [],
        interfaces: ["ReadingStore"],
        acceptanceChecks: ["data.test.ts"],
      },
      {
        id: "interactions",
        responsibility: "Implement queue interactions",
        writeScopes: ["src/interactions"],
        dependsOn: ["data"],
        interfaces: ["ReadingActions"],
        acceptanceChecks: ["interactions.test.ts"],
      },
      {
        id: "presentation",
        responsibility: "Render the reading queue",
        writeScopes: ["src/presentation"],
        dependsOn: ["data"],
        interfaces: ["ReadingView"],
        acceptanceChecks: ["presentation.test.ts"],
      },
    ],
    sharedContracts: [],
    integrationOrder: ["data", "interactions", "presentation"],
    integrationChecks: ["integration.test.ts"],
  };
}

function appParallelPlan(): FactoryPlan {
  return {
    ...planFor([
      assignment("architecture", { authority: "read" }),
      assignment("architectureReview", {
        authority: "verify",
        reviewsOutput: "architecture",
      }),
      assignment("implementation", { authority: "write", parallelizable: true }),
      assignment("integration", { authority: "write" }),
    ]),
    executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 3 },
    templateOrigin: {
      templateId: "app-maker-checker.v1",
      revision: 1,
      digest: `sha256:${"cd".repeat(32)}`,
    },
  };
}

describe("native.v1 compile", () => {
  test("software-application stations follow pack order, reviews, and parallel fan-in", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const formed = formTeam({
      pack: pack.pack,
      assembly: softwareApplicationPreset({
        packDigest: pack.digest,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4", "claude/opus"],
        resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      bindings: [
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      ],
    });
    const compiled = compileStationGraph(formed.plan.stations);
    const graph = Object.fromEntries(compiled.map((task) => [task.role, task.dependsOn]));
    const ids = Object.fromEntries(
      formed.plan.stations.map((station) => [station.role, station.stationId]),
    );
    expect(graph.discovery).toEqual([]);
    expect(graph.research).toEqual([ids.discovery]);
    expect(graph.approachReview).toEqual([ids.approach]);
    expect(graph.architectureReview).toEqual([ids.architecture]);
    expect(graph.implementation).toEqual([ids.architectureReview]);
    expect(graph.integration).toEqual([ids.implementation]);
    expect(graph.checking).toEqual([ids.integration]);
    expect(graph.documentation).toEqual([ids.checking]);
    expect(graph.handoff).toEqual([ids.checking]);
  });
});

describe("native.v1 engine", () => {
  test("passes generic Implementation topology through the selected software-application template", async () => {
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan = compileFactoryTemplate({
      template: SOFTWARE_APPLICATION_TEMPLATE,
      pack: pack.pack,
      assembly,
      bindings: [
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      ],
    }).plan;
    expect(plan.stations).toHaveLength(12);
    const stationIds = Object.fromEntries(
      plan.stations.map((station) => [station.role, station.stationId]),
    );
    const requests: StationRunRequest[] = [];
    const executor: StationExecutor = {
      async run(request) {
        requests.push(request);
        return {
          stationId: request.stationId,
          rawText:
            request.sourceRole === "architecture" || request.role === "architecture"
              ? JSON.stringify({
                  revision: 1,
                  intentDigest: "sha256:intent",
                  modules: [
                    {
                      id: "frontend",
                      responsibility: "ui",
                      writeScopes: ["src/web"],
                      dependsOn: [],
                      interfaces: ["Web"],
                      acceptanceChecks: ["web.test.ts"],
                    },
                    {
                      id: "backend",
                      responsibility: "api",
                      writeScopes: ["src/api"],
                      dependsOn: [],
                      interfaces: ["Api"],
                      acceptanceChecks: ["api.test.ts"],
                    },
                  ],
                  sharedContracts: [],
                  integrationOrder: ["frontend", "backend"],
                  integrationChecks: ["e2e.test.ts"],
                })
              : "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const handle = await createNativeWorkflowEngine().start(
      {
        factoryId: "factory_native_serial_generic_topology",
        assembly,
        plan,
      },
      createEngineContext(executor),
    );
    await handle.done;
    expect(
      requests.find((request) => request.stationId === stationIds.integration)
        ?.integrationWriterStationIds,
    ).toEqual([stationIds.implementation]);
    await handle.dispose();
  });

  test("dispatches in dependency order and records only mechanical facts", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native01",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    expect(handle.snapshot().tasks).toMatchObject([
      { id: "station_discovery", status: "started", dependsOn: [] },
      { id: "station_implementation", status: "queued", dependsOn: ["station_discovery"] },
    ]);
    expect(executor.started).toEqual(["station_discovery"]);
    expect(executor.requests.get("station_discovery")?.contextDependencies).toEqual([]);
    executor.complete("station_discovery");
    await executor.waitUntilStarted("station_implementation");
    expect(executor.requests.get("station_implementation")).toMatchObject({
      targetTaskGeneration: 1,
      contextDependencies: [
        {
          sourceStationId: "station_discovery",
          sourceRole: "discovery",
          sourceGeneration: 1,
          sourceResultDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ],
    });
    executor.complete("station_implementation");
    const result = await handle.done;
    expect(result.engineFacts).toEqual([
      "accepted",
      "queued",
      "checkpointed",
      "started",
      "completed",
    ]);
    expect(statusAfterEngineCompletion(result.engineFacts)).toBe("running");
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    await handle.dispose();
  });

  test("a failed documentation station still dispatches handoff that does not depend on it", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_handoff",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("documentation", { authority: "write" }),
          assignment("handoff", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_documentation");
    expect(handle.snapshot().tasks.find((task) => task.id === "station_handoff")?.status).toBe(
      "queued",
    );
    executor.complete("station_documentation", "failed");
    await executor.waitUntilStarted("station_handoff");
    executor.complete("station_handoff");
    await handle.done;
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_integration: "completed",
      station_documentation: "failed",
      station_handoff: "completed",
    });
    await handle.dispose();
  });

  test("bounds concurrent writers", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native02",
        assembly: assemblyFor({ maxConcurrentStations: 3, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("frontend", { authority: "write", parallelizable: true }),
          assignment("backend", { authority: "write", parallelizable: true }),
          assignment("integration", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_frontend");
    expect(executor.started).toEqual(["station_frontend"]);
    expect(handle.snapshot().tasks.find((task) => task.id === "station_backend")?.status).toBe(
      "queued",
    );
    executor.complete("station_frontend");
    await executor.waitUntilStarted("station_backend");
    expect(executor.started).toEqual(["station_frontend", "station_backend"]);
    executor.complete("station_backend");
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await handle.done;
    await handle.dispose();
  });

  test("abort cancels remaining work and is idempotent", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native03",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const revision = handle.snapshot().revision;
    const abort = { id: "cmd_abort", expectedRevision: revision, kind: "abort" };
    await handle.command(abort);
    await handle.command(abort);
    const result = await handle.done;
    expect(result.engineFacts.includes("canceled")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["canceled", "canceled"]);
    expect(statusAfterEngineCompletion(result.engineFacts)).toBe("failed");
    await handle.dispose();
  });

  test("abort after Maker completes, restore, and Checker finishes without duplicating Maker", async () => {
    const saved = new Map<string, NativeCheckpoint>();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_f03_stop_resume",
        assembly: {
          ...assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
          providerPool: ["opencode/opencode/big-pickle", "claude/claude-opus-5"],
          defaultMakerProvider: "opencode/opencode/big-pickle",
          documentationProvider: "opencode/opencode/big-pickle",
          resolvedProviderClasses: { opencode: "opencode-agent", claude: "anthropic-claude" },
        },
        plan: planFor([
          assignment("implementation", {
            authority: "write",
            provider: "opencode/opencode/big-pickle",
            independenceClass: "opencode-agent",
          }),
          assignment("checking", {
            authority: "verify",
            reviewsOutput: "implementation",
            provider: "claude/claude-opus-5",
            independenceClass: "anthropic-claude",
          }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation", "completed", '{"ok":true}');
    await executor.waitUntilStarted("station_checking");
    expect(
      handle.snapshot().tasks.find((task) => task.id === "station_implementation")?.status,
    ).toBe("completed");
    await handle.command({
      id: "cmd_abort_between_stations",
      expectedRevision: handle.snapshot().revision,
      kind: "abort",
    });
    await handle.done;
    expect(
      handle.snapshot().tasks.find((task) => task.id === "station_implementation")?.status,
    ).toBe("completed");
    expect(handle.snapshot().tasks.find((task) => task.id === "station_checking")?.status).toBe(
      "canceled",
    );
    expect(handle.snapshot().tasks.find((task) => task.id === "station_checking")?.status).not.toBe(
      "completed",
    );
    await handle.dispose();
    detachNativeEngineRun(engine, "factory_native_f03_stop_resume");

    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_f03_stop_resume", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilPending("station_checking");
    expect(executor.started.filter((id) => id === "station_implementation")).toHaveLength(1);
    expect(executor.started.filter((id) => id === "station_checking")).toHaveLength(2);
    expect(
      restored.snapshot().tasks.find((task) => task.id === "station_implementation")?.status,
    ).toBe("completed");
    executor.complete("station_checking", "completed", '{"verdict":"accept","blocking":[]}');
    await restored.done;
    expect(restored.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(executor.started.filter((id) => id === "station_implementation")).toHaveLength(1);
    await restored.dispose();
  });

  test("stale engine commands are rejected", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native04",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([assignment("discovery", { authority: "read" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    await expect(
      handle.command({ id: "cmd_stale", expectedRevision: 0, kind: "abort" }),
    ).rejects.toMatchObject({ code: "stale_revision" });
    executor.complete("station_discovery");
    await handle.done;
    await handle.dispose();
  });

  test("late results after abort are ignored", async () => {
    const executor = new ControllableExecutor();
    executor.ignoreAbort = true;
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native05",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([assignment("discovery", { authority: "read" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    await handle.command({
      id: "cmd_abort",
      expectedRevision: handle.snapshot().revision,
      kind: "abort",
    });
    await handle.done;
    executor.complete("station_discovery");
    await Promise.resolve();
    expect(handle.snapshot().tasks).toMatchObject([
      { id: "station_discovery", status: "canceled", dependsOn: [] },
    ]);
    await handle.dispose();
  });

  test("a native station cancel without factory abort pauses for explicit Resume", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_interrupt_resume",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    executor.complete("station_discovery");
    await executor.waitUntilStarted("station_research");
    executor.complete("station_research", "canceled");
    await until(
      () =>
        handle.snapshot().tasks.find((task) => task.id === "station_research")?.status ===
        "waiting",
    );

    expect(handle.snapshot().tasks).toMatchObject([
      { id: "station_discovery", status: "completed" },
      { id: "station_research", status: "waiting" },
    ]);
    expect(nativeStationControlStates(engine, "factory_native_interrupt_resume")).toMatchObject([
      { stationId: "station_discovery", controlState: null, status: "completed" },
      { stationId: "station_research", controlState: "paused", status: "waiting" },
    ]);

    const research = nativeStationControlStates(engine, "factory_native_interrupt_resume").find(
      (task) => task.stationId === "station_research",
    )!;
    await handle.command({
      id: "resume-interrupt",
      kind: "resume_station",
      expectedRevision: handle.snapshot().revision,
      stationId: research.stationId,
      expectedGeneration: research.generation,
    });
    await until(
      () => executor.started.filter((stationId) => stationId === "station_research").length === 2,
    );
    expect(executor.requests.get("station_research")?.freshSession).toBe(true);
    expect(executor.requests.get("station_research")?.resumeNote).toContain("interrupted");
    executor.complete("station_research");
    await handle.done;
    await handle.dispose();
  });

  test("restore re-dispatches in-flight work from the last checkpoint", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const intentDigest = `sha256:${"ef".repeat(32)}`;
    await engine.start(
      {
        factoryId: "factory_native06",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ]),
        intentDigest,
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    expect(executor.requests.get("station_discovery")?.intentDigest).toBe(intentDigest);
    detachNativeEngineRun(engine, "factory_native06");
    const restored = await engine.restore(
      { factoryId: "factory_native06", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilPending("station_discovery");
    expect(executor.requests.get("station_discovery")?.intentDigest).toBe(intentDigest);
    expect(executor.started).toEqual(["station_discovery", "station_discovery"]);
    executor.complete("station_discovery");
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    const result = await restored.done;
    expect(result.engineFacts.includes("completed")).toBe(true);
    expect(statusAfterEngineCompletion(result.engineFacts)).toBe("running");
    await restored.dispose();
  });

  test("restore never dispatches an interrupted managed Pi attempt", async () => {
    const checkpoints = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({ checkpoints });
    await engine.start(
      {
        factoryId: "factory_pirestore",
        assembly: assemblyFor(),
        plan: planFor([assignment("discovery", { authority: "read" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    detachNativeEngineRun(engine, "factory_pirestore");
    const previous = checkpoints.get("factory_pirestore")!;
    checkpoints.set("factory_pirestore", {
      ...previous,
      managedPiAttempts: [
        reserveManagedPiAttempt({
          version: 1,
          factoryId: "factory_pirestore",
          stationId: "station_discovery",
          engineGeneration: 1,
          providerGeneration: 1,
          provider: "pi/model",
          authority: "read",
          attemptId: "attempt-1",
          goalId: "goal-1",
          objectiveDigest: "a".repeat(64),
        }),
      ],
    });
    const resumed = new ControllableExecutor();
    await expect(
      createNativeWorkflowEngine({ checkpoints }).restore(
        { factoryId: "factory_pirestore", epoch: 2 },
        createEngineContext(resumed),
      ),
    ).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
    expect(resumed.started).toEqual([]);
  });

  test("Pi journal persists before admission and poisons the run on an uncertain checkpoint write", async () => {
    const checkpoints = new Map();
    const persisted: NativeCheckpoint[] = [];
    let failWrite = false;
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints,
      persistManagedPiCheckpoint(checkpoint) {
        if (failWrite) throw new Error("injected checkpoint failure");
        persisted.push(structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_pijournal",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const journal = executor.requests.get("station_discovery")!.managedPiJournal!;
    const identity = {
      factoryId: "factory_pijournal",
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 1,
      goalId: "goal-1",
    };
    const attemptId = managedPiAttemptId(identity);
    await journal.reserve({
      version: 1,
      ...identity,
      attemptId,
      provider: "pi/model",
      authority: "read",
      objectiveDigest: "a".repeat(64),
    });
    expect(persisted.at(-1)?.managedPiAttempts?.[0]?.phase).toBe("reserved");
    failWrite = true;
    await expect(
      journal.created(attemptId, "agent-1", {
        version: 1,
        goalId: "goal-1",
        generation: 1,
        objectiveDigest: "a".repeat(64),
        sessionId: "session-1",
        status: "active",
        revision: 0,
        visibility: "branch-visible",
      }),
    ).rejects.toThrow("injected checkpoint failure");
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    expect(checkpoints.get("factory_pijournal")?.managedPiAttempts?.[0]?.phase).toBe("reserved");
    await expect(journal.prepareTurn(attemptId, "turn-1", "b".repeat(64))).rejects.toThrow();
    expect(executor.started).not.toContain("station_research");
  });

  test("a station result cannot release dependents without an accepted Pi receipt", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({ persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_pireceipt",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const journal = executor.requests.get("station_discovery")!.managedPiJournal!;
    const identity = {
      factoryId: "factory_pireceipt",
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 1,
      goalId: "goal-1",
    };
    await journal.reserve({
      version: 1,
      ...identity,
      attemptId: managedPiAttemptId(identity),
      provider: "pi/model",
      authority: "read",
      objectiveDigest: "a".repeat(64),
    });
    executor.complete("station_discovery");
    expect((await handle.done).managedPiFailure).toContain("not been durably accepted");
    expect(executor.started).not.toContain("station_research");
  });

  test("Pi receipt and task are persisted before goal ACK, and dependents wait for that ACK", async () => {
    const executor = new ControllableExecutor();
    const persisted: NativeCheckpoint[] = [];
    const engine = createNativeWorkflowEngine({
      persistManagedPiCheckpoint(checkpoint) {
        persisted.push(structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_pibarrier",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const { attemptId, goal } = await settledPiTurn(executor, "factory_pibarrier");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let called = false;
    let confirmed = false;
    executor.complete("station_discovery", "completed", "{}", undefined, {
      attemptId,
      async completeGoal(input) {
        called = true;
        const saved = persisted.at(-1)!;
        expect(saved.tasks.find((task) => task.id === "station_discovery")?.status).toBe(
          "completed",
        );
        expect(saved.managedPiAttempts?.[0]).toMatchObject({
          phase: "receipt_accepted",
          completionCommandId: input.commandId,
        });
        await gate;
        return { ...goal, status: "completed", revision: 1 };
      },
      onConfirmed() {
        expect(persisted.at(-1)?.managedPiAttempts?.[0]?.phase).toBe("completed");
        confirmed = true;
      },
    });
    await until(() => called);
    expect(confirmed).toBe(false);
    expect(executor.started).not.toContain("station_research");
    release();
    await executor.waitUntilStarted("station_research");
    expect(confirmed).toBe(true);
    expect(
      persisted.some((checkpoint) => checkpoint.managedPiAttempts?.[0]?.phase === "completed"),
    ).toBe(true);
    executor.complete("station_research");
    await handle.done;
  });

  test("failed Pi completion acknowledgement preserves the outbox and never starts dependents", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({ checkpoints, persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_piackfail",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const { attemptId } = await settledPiTurn(executor, "factory_piackfail");
    let confirmed = false;
    executor.complete("station_discovery", "completed", "{}", undefined, {
      attemptId,
      async completeGoal() {
        throw new Error("lost ACK");
      },
      onConfirmed() {
        confirmed = true;
      },
    });
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    expect(confirmed).toBe(false);
    expect(checkpoints.get("factory_piackfail")?.managedPiAttempts?.[0]?.phase).toBe(
      "receipt_accepted",
    );
    expect(executor.started).not.toContain("station_research");
  });

  test("failed accepted-receipt persistence never sends the Pi completion transition", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({
      checkpoints,
      persistManagedPiCheckpoint(checkpoint) {
        if (checkpoint.managedPiAttempts?.some((attempt) => attempt.phase === "receipt_accepted"))
          throw new Error("receipt write failed");
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_pireceiptwrite",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const { attemptId, goal } = await settledPiTurn(executor, "factory_pireceiptwrite");
    let transitionCalled = false;
    executor.complete("station_discovery", "completed", "{}", undefined, {
      attemptId,
      async completeGoal() {
        transitionCalled = true;
        return { ...goal, status: "completed", revision: 1 };
      },
    });
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    expect(transitionCalled).toBe(false);
    expect(checkpoints.get("factory_pireceiptwrite")?.managedPiAttempts?.[0]?.phase).toBe("active");
    expect(executor.started).not.toContain("station_research");
  });

  test("concurrent Pi writers bind their own artifacts and both ACKs fence integration", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({ checkpoints, persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_piparallel",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxConcurrentWriters: 2 }),
        plan: planFor([
          assignment("frontend", { authority: "write", parallelizable: true }),
          assignment("backend", { authority: "write", parallelizable: true }),
          assignment("integration", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_frontend");
    await executor.waitUntilStarted("station_backend");
    const front = await settledPiTurn(executor, "factory_piparallel", "station_frontend");
    const back = await settledPiTurn(executor, "factory_piparallel", "station_backend");
    let releaseFront!: () => void;
    let releaseBack!: () => void;
    const frontGate = new Promise<void>((resolve) => {
      releaseFront = resolve;
    });
    const backGate = new Promise<void>((resolve) => {
      releaseBack = resolve;
    });
    const called = new Set<string>();
    for (const [station, data, artifact, gate] of [
      ["station_frontend", front, "c", frontGate],
      ["station_backend", back, "d", backGate],
    ] as const) {
      executor.complete(station, "completed", "{}", undefined, {
        attemptId: data.attemptId,
        artifactCommit: artifact.repeat(40),
        artifactDigest: artifact.repeat(40),
        async completeGoal() {
          called.add(station);
          await gate;
          return { ...data.goal, status: "completed", revision: 1 };
        },
      });
    }
    await until(() => called.size === 2);
    const saved = checkpoints.get("factory_piparallel")!;
    expect(saved.managedPiAttempts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stationId: "station_frontend",
          phase: "receipt_accepted",
          artifactCommit: "c".repeat(40),
        }),
        expect.objectContaining({
          stationId: "station_backend",
          phase: "receipt_accepted",
          artifactCommit: "d".repeat(40),
        }),
      ]),
    );
    releaseFront();
    await until(
      () =>
        checkpoints
          .get("factory_piparallel")
          ?.managedPiAttempts?.find(
            (item: { stationId: string }) => item.stationId === "station_frontend",
          )?.phase === "completed",
    );
    expect(executor.started).not.toContain("station_integration");
    releaseBack();
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await handle.done;
  });

  test("a negative Pi review is saved as a bounce before its completion ACK releases the author", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({ checkpoints, persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_pibounce",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", {
            stationId: "station_architecturereview",
            authority: "verify",
            reviewsOutput: "architecture",
          }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architecturereview");
    const { attemptId, goal } = await settledPiTurn(
      executor,
      "factory_pibounce",
      "station_architecturereview",
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let called = false;
    executor.complete(
      "station_architecturereview",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["missing boundary"], nonBlocking: [] }),
      undefined,
      {
        attemptId,
        async completeGoal() {
          called = true;
          await gate;
          return { ...goal, status: "completed", revision: 1 };
        },
      },
    );
    await until(() => called);
    const saved = checkpoints.get("factory_pibounce")!;
    expect(saved.managedPiAttempts?.[0]?.phase).toBe("receipt_accepted");
    expect(
      saved.tasks.find((task: { id: string }) => task.id === "station_architecturereview")?.status,
    ).toBe("queued");
    expect(executor.started.filter((id) => id === "station_architecture")).toHaveLength(1);
    release();
    await executor.waitUntilPending("station_architecture");
    expect(executor.started.filter((id) => id === "station_architecture")).toHaveLength(2);
    await handle.dispose();
  });

  test("fresh Checker goal requires completed phase one and exactly matching capture and evidence", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({ checkpoints, persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_piphases",
        assembly: assemblyFor(),
        plan: planFor([assignment("research", { authority: "verify" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_research");
    const { attemptId, goal } = await settledPiTurn(
      executor,
      "factory_piphases",
      "station_research",
    );
    const journal = executor.requests.get("station_research")!.managedPiJournal!;
    const source = {
      phase1AttemptId: attemptId,
      evidenceDigest: "c".repeat(64),
      captureCommit: "d".repeat(40),
      captureDigest: "e".repeat(40),
    };
    const phase1 = await journal.acceptPhase(
      attemptId,
      source.evidenceDigest,
      source.captureCommit,
      source.captureDigest,
    );
    const identity = {
      factoryId: "factory_piphases",
      stationId: "station_research",
      engineGeneration: 1,
      providerGeneration: 2,
      goalId: "goal-final",
    };
    const final = {
      version: 1 as const,
      ...identity,
      attemptId: managedPiAttemptId(identity),
      provider: "pi/model",
      authority: "verify" as const,
      objectiveDigest: "f".repeat(64),
      checkerFinalSource: source,
    };
    await expect(journal.reserve(final)).rejects.toMatchObject({
      code: "managed_pi_attempt_uncertain",
    });
    await journal.completedPhase(attemptId, {
      ...goal,
      status: "completed",
      revision: phase1.goalRevision! + 1,
    });
    await expect(
      journal.reserve({
        ...final,
        checkerFinalSource: { ...source, captureDigest: "0".repeat(40) },
      }),
    ).rejects.toMatchObject({ code: "managed_pi_phase_mismatch" });
    await expect(
      journal.reserve({
        ...final,
        checkerFinalSource: { ...source, evidenceDigest: "1".repeat(64) },
      }),
    ).rejects.toMatchObject({ code: "managed_pi_phase_mismatch" });
    await expect(
      createNativeWorkflowEngine({ checkpoints }).restore(
        { factoryId: "factory_piphases", epoch: 2 },
        createEngineContext(new ControllableExecutor()),
      ),
    ).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
    const reserved = await journal.reserve(final);
    expect(reserved.checkerFinalSource).toEqual(source);
    await handle.dispose();
  });

  test.each(["success", "mismatch", "write-failure"] as const)(
    "mixed-provider Checker handoff %s releases only after durable task acceptance",
    async (scenario) => {
      const executor = new ControllableExecutor();
      const checkpoints = new Map();
      const engine = createNativeWorkflowEngine({
        checkpoints,
        persistManagedPiCheckpoint(checkpoint) {
          if (scenario === "write-failure" && checkpoint.tasks[0]?.status === "completed")
            throw new Error("checkpoint write failed");
        },
      });
      const handle = await engine.start(
        {
          factoryId: "factory_pimixed",
          assembly: assemblyFor(),
          plan: planFor([assignment("research", { authority: "verify" })]),
        },
        createEngineContext(executor),
      );
      await executor.waitUntilStarted("station_research");
      const { attemptId, goal } = await settledPiTurn(
        executor,
        "factory_pimixed",
        "station_research",
      );
      const journal = executor.requests.get("station_research")!.managedPiJournal!;
      const source = {
        phase1AttemptId: attemptId,
        evidenceDigest: "c".repeat(64),
        captureCommit: "d".repeat(40),
        captureDigest: "e".repeat(40),
      };
      const accepted = await journal.acceptPhase(
        attemptId,
        source.evidenceDigest,
        source.captureCommit,
        source.captureDigest,
      );
      await journal.completedPhase(attemptId, {
        ...goal,
        status: "completed",
        revision: accepted.goalRevision! + 1,
      });
      let released = false;
      executor.complete(
        "station_research",
        "completed",
        "{}",
        {
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          agentId: "fresh-codex",
          generation: 2,
        },
        undefined,
        {
          source: scenario === "mismatch" ? { ...source, evidenceDigest: "f".repeat(64) } : source,
          onAccepted() {
            expect(checkpoints.get("factory_pimixed")?.tasks[0]?.status).toBe("completed");
            released = true;
          },
        },
      );
      const result = await handle.done;
      expect(released).toBe(scenario === "success");
      if (scenario === "success") expect(result.managedPiFailure).toBeUndefined();
      else expect(result.managedPiFailure).toMatch(/manual recovery/i);
    },
  );

  test("abort during Pi completion is fenced even if the late ACK arrives", async () => {
    const executor = new ControllableExecutor();
    const checkpoints = new Map();
    const engine = createNativeWorkflowEngine({ checkpoints, persistManagedPiCheckpoint() {} });
    const handle = await engine.start(
      {
        factoryId: "factory_piabort",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const { attemptId, goal } = await settledPiTurn(executor, "factory_piabort");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let called = false;
    executor.complete("station_discovery", "completed", "{}", undefined, {
      attemptId,
      async completeGoal() {
        called = true;
        await gate;
        return { ...goal, status: "completed", revision: 1 };
      },
    });
    await until(() => called);
    await handle.command({
      id: "abort-pi",
      kind: "abort",
      expectedRevision: handle.snapshot().revision,
    });
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(checkpoints.get("factory_piabort")?.managedPiAttempts?.[0]?.phase).toBe(
      "receipt_accepted",
    );
    expect(executor.started).not.toContain("station_research");
  });

  test("a lost Pi turn acknowledgement preserves pending admission and blocks all retry", async () => {
    const checkpoints = new Map();
    let failWrite = false;
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints,
      persistManagedPiCheckpoint() {
        if (failWrite) throw new Error("ack write failed");
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_piturn",
        assembly: assemblyFor({ maxConcurrentStations: 1 }),
        plan: planFor([assignment("discovery", { authority: "read" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const journal = executor.requests.get("station_discovery")!.managedPiJournal!;
    const identity = {
      factoryId: "factory_piturn",
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 1,
      goalId: "goal-1",
    };
    const attemptId = managedPiAttemptId(identity);
    await journal.reserve({
      version: 1,
      ...identity,
      attemptId,
      provider: "pi/model",
      authority: "read",
      objectiveDigest: "a".repeat(64),
    });
    await journal.created(attemptId, "agent-1", {
      version: 1,
      goalId: "goal-1",
      generation: 1,
      objectiveDigest: "a".repeat(64),
      sessionId: "session-1",
      status: "active",
      revision: 0,
      visibility: "branch-visible",
    });
    await journal.prepareTurn(attemptId, "dispatch-1", "b".repeat(64));
    failWrite = true;
    await expect(journal.admitted(attemptId, "dispatch-1", "turn-1")).rejects.toThrow(
      "ack write failed",
    );
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    expect(checkpoints.get("factory_piturn")?.managedPiAttempts?.[0]?.turns).toEqual([
      { phase: "pending", dispatchId: "dispatch-1", promptDigest: "b".repeat(64) },
    ]);
    await expect(journal.admitted(attemptId, "dispatch-1", "turn-1")).rejects.toThrow();
    await expect(
      createNativeWorkflowEngine({ checkpoints }).restore(
        { factoryId: "factory_piturn", epoch: 2 },
        createEngineContext(new ControllableExecutor()),
      ),
    ).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
  });

  test("a new engine instance restores in-flight work from a persisted checkpoint", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    await engine.start(
      {
        factoryId: "factory_native07",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    detachNativeEngineRun(engine, "factory_native07");
    expect(saved.has("factory_native07")).toBe(true);
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native07", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilPending("station_discovery");
    executor.complete("station_discovery");
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    const result = await restored.done;
    expect(result.engineFacts.includes("completed")).toBe(true);
    await restored.dispose();
  });

  test("persists only the resolved identities of accepted completed station results", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_resolved_binding",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation", "completed", "{}", {
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_maker",
      generation: 2,
    });
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
      {
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        agentId: "agent_checker",
        generation: 3,
      },
    );
    await handle.done;
    const acceptedCheckpoint = structuredClone(saved.get("factory_native_resolved_binding"));
    expect(nativeCheckpointReviewState(acceptedCheckpoint)).toEqual({
      gatesSatisfied: true,
      actualIndependent: true,
    });
    for (const [invalidReview, verdict] of [
      [{ lastRawText: JSON.stringify({ verdict: "reject", blocking: ["broken"] }) }, "reject"],
      [
        { lastRawText: JSON.stringify({ verdict: "reject", status: "accept", blocking: [] }) },
        "reject",
      ],
      [
        {
          lastRawText: JSON.stringify({
            verdict: "accept",
            blocking: [],
            safe_to_start_parallel_writers: false,
          }),
        },
        "reject",
      ],
      [{ lastRawText: "review complete" }, "pending"],
      [{ resolvedBinding: undefined }, "accept"],
    ] as const) {
      const invalidCheckpoint = structuredClone(acceptedCheckpoint);
      const reviewer = invalidCheckpoint.tasks.find(
        (task: { id: string }) => task.id === "station_checking",
      );
      Object.assign(reviewer, invalidReview);
      expect(nativeCheckpointReviewState(invalidCheckpoint).gatesSatisfied).toBe(false);
      expect(nativeCheckpointReviewVerdicts(invalidCheckpoint).station_checking).toBe(verdict);
    }
    expect(handle.snapshot().tasks).toEqual([
      expect.objectContaining({
        id: "station_implementation",
        resolvedBinding: expect.objectContaining({ provider: "claude/opus" }),
      }),
      expect.objectContaining({
        id: "station_checking",
        resolvedBinding: expect.objectContaining({ provider: "codex/gpt-5.4" }),
      }),
    ]);
    expect(nativeReviewVerdicts(engine, "factory_native_resolved_binding")).toEqual({
      station_checking: "accept",
    });
    expect(nativeReviewAssurance(engine, "factory_native_resolved_binding")).toBe("independent");
    detachNativeEngineRun(engine, "factory_native_resolved_binding");

    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_resolved_binding", epoch: 2 },
      createEngineContext(new ControllableExecutor()),
    );
    await restored.done;
    expect(restored.snapshot().tasks.map((task) => task.resolvedBinding?.provider)).toEqual([
      "claude/opus",
      "codex/gpt-5.4",
    ]);
    await restored.dispose();
  });

  test("persists authored dependency edges through checkpoint restore", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_builder_restore",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify" }),
        ]),
        customDependenciesByStation: { station_checking: ["station_discovery"] },
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    expect(
      handle.snapshot().tasks.find((task) => task.id === "station_checking")?.dependsOn,
    ).toEqual(["station_implementation", "station_discovery"]);
    detachNativeEngineRun(engine, "factory_native_builder_restore");
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_builder_restore", epoch: 2 },
      createEngineContext(executor),
    );
    expect(
      restored.snapshot().tasks.find((task) => task.id === "station_checking")?.dependsOn,
    ).toEqual(["station_implementation", "station_discovery"]);
    await restored.dispose();
  });

  test("restore retries failed and canceled stations when nothing is in flight", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_retry",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 1,
        }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("checking", { authority: "verify" }),
          assignment("documentation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_checking");
    executor.complete("station_checking", "failed");
    await handle.done;
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_integration: "completed",
      station_checking: "failed",
      station_documentation: "canceled",
    });
    detachNativeEngineRun(engine, "factory_native_retry");
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_retry", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_checking");
    executor.complete("station_checking");
    await executor.waitUntilStarted("station_documentation");
    executor.complete("station_documentation");
    await restored.done;
    expect(
      Object.fromEntries(restored.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_integration: "completed",
      station_checking: "completed",
      station_documentation: "completed",
    });
    await restored.dispose();
  });

  test("restore does not implicitly requeue an accepted same-class review", async () => {
    const assembly = {
      ...assemblyFor(),
      assurance: { mode: "independent_required" as const, allowSinglePathFallback: false },
    };
    const plan = {
      ...planFor([
        assignment("implementation", { authority: "write" }),
        assignment("checking", {
          authority: "verify",
          reviewsOutput: "implementation",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
        }),
      ]),
      resolvedAssurance: "independent" as const,
    };
    const saved = new Map([
      [
        "factory_native_same_class_restore",
        {
          factoryId: "factory_native_same_class_restore" as const,
          epoch: 1,
          revision: 7,
          assembly,
          plan,
          goal: "preserve",
          cwd: "/tmp/factory-native-same-class",
          commandIds: [],
          independentReviewRetry: {
            commandId: "retry-persisted",
            authorStationId: "station_implementation",
            authorGeneration: 1,
            reviewerStationIds: ["station_checking"],
            commit: "a".repeat(40),
            digest: "b".repeat(40),
          },
          engineFacts: ["completed" as const],
          tasks: plan.stations.map((station) => ({
            id: station.stationId,
            role: station.role,
            skillId: station.skillId,
            provider: station.provider,
            authority: station.authority,
            parallelizable: station.parallelizable,
            dependsOn: station.reviewsOutput ? ["station_implementation"] : [],
            status: "completed" as const,
            generation: 1,
            attempts: 1,
            lastRawText: station.reviewsOutput
              ? JSON.stringify({ verdict: "accept", blocking: [] })
              : "{}",
            resolvedBinding: {
              provider: "claude/opus" as const,
              independenceClass: "anthropic-claude",
              agentId: `${station.stationId}-agent`,
              generation: 1,
            },
          })),
        },
      ],
    ]);
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({ checkpoints: saved });
    const handle = await engine.restore(
      { factoryId: "factory_native_same_class_restore", epoch: 2 },
      createEngineContext(executor),
    );
    await handle.done;
    expect(executor.started).toEqual([]);
    expect(handle.snapshot().tasks.every((task) => task.status === "completed")).toBe(true);
    expect(nativeReviewAssurance(engine, "factory_native_same_class_restore")).toBe("single_path");
    expect(saved.get("factory_native_same_class_restore")?.independentReviewRetry).toMatchObject({
      commandId: "retry-persisted",
      authorStationId: "station_implementation",
    });
    await handle.dispose();
  });

  test("restore leaves completed rejected or identity-missing reviews for explicit Retry", async () => {
    const saved = new Map();
    const initialExecutor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    await engine.start(
      {
        factoryId: "factory_native_legacy_reject",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 1,
        }),
        plan: planFor([
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
        ]),
      },
      createEngineContext(initialExecutor),
    );
    await initialExecutor.waitUntilStarted("station_implementation");
    detachNativeEngineRun(engine, "factory_native_legacy_reject");

    const checkpoint = saved.get("factory_native_legacy_reject");
    expect(checkpoint).toBeDefined();
    checkpoint.tasks = checkpoint.tasks.map((task: { id: string }) =>
      task.id === "station_checking"
        ? {
            ...task,
            status: "completed",
            lastRawText: JSON.stringify({
              status: "blocked",
              blocking: [
                {
                  id: "visual_inspection_unavailable",
                  severity: "high",
                  issue: "Browser verification was unavailable",
                },
              ],
            }),
          }
        : { ...task, status: "completed", lastRawText: "{}" },
    );
    saved.set("factory_native_legacy_reject", checkpoint);

    const retryExecutor = new ControllableExecutor();
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_legacy_reject", epoch: 2 },
      createEngineContext(retryExecutor),
    );
    await restored.done;
    expect(retryExecutor.started).toEqual([]);
    expect(nativeReviewGatesSatisfied(restoredEngine, "factory_native_legacy_reject")).toBe(false);
    await restored.dispose();

    const acceptedWithoutIdentity = saved.get("factory_native_legacy_reject");
    acceptedWithoutIdentity.tasks = acceptedWithoutIdentity.tasks.map(
      (task: { id: string; resolvedBinding?: unknown }) =>
        task.id === "station_checking"
          ? {
              ...task,
              lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
              resolvedBinding: undefined,
            }
          : task,
    );
    saved.set("factory_native_legacy_reject", acceptedWithoutIdentity);
    const identityRetryExecutor = new ControllableExecutor();
    const identityRetryEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const identityRetry = await identityRetryEngine.restore(
      { factoryId: "factory_native_legacy_reject", epoch: 3 },
      createEngineContext(identityRetryExecutor),
    );
    await identityRetry.done;
    expect(identityRetryExecutor.started).toEqual([]);
    expect(
      identityRetry.snapshot().tasks.find((task) => task.id === "station_checking")?.status,
    ).toBe("completed");
    expect(
      identityRetry.snapshot().tasks.find((task) => task.id === "station_checking")
        ?.resolvedBinding,
    ).toBeUndefined();
    await identityRetry.dispose();
  });

  test("a failed checking station requeues until it completes", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_check_retry",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 3,
        }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("checking", { authority: "verify" }),
          assignment("documentation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "failed",
      JSON.stringify({ ok: false, code: "protocol" }),
    );
    await executor.waitUntilPending("station_checking");
    expect(executor.started.filter((id) => id === "station_checking")).toHaveLength(2);
    expect(executor.requests.get("station_checking")?.freshSession).toBe(true);
    executor.complete("station_checking");
    await executor.waitUntilStarted("station_documentation");
    executor.complete("station_documentation");
    await handle.done;
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_integration: "completed",
      station_checking: "completed",
      station_documentation: "completed",
    });
    await handle.dispose();
  });

  test("waiting_for_provider does not auto-retry the station", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_wait_host",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 3,
        }),
        plan: planFor([
          assignment("checking", { authority: "verify" }),
          assignment("documentation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "failed",
      JSON.stringify({
        ok: false,
        code: "waiting_for_provider",
        message: "No eligible provider binding remains",
      }),
    );
    await handle.done;
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_checking: "failed",
      station_documentation: "canceled",
    });
    await handle.dispose();
  });

  test("incomplete_handoff does not auto-retry the same writer", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_incomplete_handoff",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 5,
        }),
        plan: planFor([
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete(
      "station_implementation",
      "failed",
      JSON.stringify({
        ok: false,
        code: "incomplete_handoff",
        message:
          "Writer did not return a final JSON receipt after continuation. Partial work was preserved.",
      }),
    );
    await handle.done;
    expect(executor.started).toEqual(["station_implementation"]);
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({
      station_implementation: "failed",
      station_checking: "canceled",
    });
    await handle.dispose();
  });

  test("an exhausted host-verification request fails the Checker without rewriting its Maker", async () => {
    const checkpoints = new Map<string, NativeCheckpoint>();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({ checkpoints });
    const handle = await engine.start(
      {
        factoryId: "factory_native_host_request_exhausted",
        assembly: assemblyFor({
          maxConcurrentStations: 1,
          maxConcurrentWriters: 1,
          maxGenerationsPerRole: 3,
        }),
        plan: planFor([
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await executor.waitUntilStarted("station_checking");
    const receipt = JSON.stringify({
      ok: false,
      code: "host_verification_request_exhausted",
      message: "The bound Checker has no unambiguous host verification target.",
    });
    executor.complete("station_checking", "failed", receipt);
    await handle.done;

    expect(executor.started).toEqual(["station_implementation", "station_checking"]);
    expect(
      Object.fromEntries(handle.snapshot().tasks.map((task) => [task.id, task.status])),
    ).toEqual({ station_implementation: "completed", station_checking: "failed" });
    const checkpoint = checkpoints.get("factory_native_host_request_exhausted")!;
    expect(checkpoint.tasks.find((task) => task.id === "station_checking")).toMatchObject({
      status: "failed",
      lastRawText: receipt,
    });
    await handle.dispose();

    const retryExecutor = new ControllableExecutor();
    const restored = await createNativeWorkflowEngine({ checkpoints }).restore(
      { factoryId: "factory_native_host_request_exhausted", epoch: checkpoint.epoch },
      createEngineContext(retryExecutor),
    );
    await retryExecutor.waitUntilStarted("station_checking");
    expect(retryExecutor.started).toEqual(["station_checking"]);
    retryExecutor.complete("station_checking");
    await restored.done;
    await restored.dispose();
  });

  test("an incomplete station contract fails without automatic requeue", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_incomplete_contract",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxConcurrentWriters: 1 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    const receipt = JSON.stringify({
      ok: false,
      code: "incomplete_station_contract",
      message: "Discovery must write the contract.",
    });
    executor.complete("station_discovery", "failed", receipt);
    await handle.done;

    expect(executor.started).toEqual(["station_discovery"]);
    expect(handle.snapshot().tasks).toMatchObject([
      { id: "station_discovery", status: "failed" },
      { id: "station_research", status: "canceled" },
    ]);
    await handle.dispose();
  });

  test("registry creates native.v1 and rejects unknown engines", () => {
    const engine = createWorkflowEngine("native.v1");
    expect(engine.id).toBe("native.v1");
    expect(() => createWorkflowEngine("oma.v1")).toThrow(/Unknown workflow engine/);
  });

  test("splits parallel implementations after a reviewed architecture contract", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_split",
        assembly: assemblyFor({ maxConcurrentStations: 4, maxConcurrentWriters: 2 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write", parallelizable: true }),
          assignment("integration", { authority: "write" }),
          assignment("documentation", { authority: "write" }),
        ]),
        customDependenciesByStation: {
          station_implementation: ["station_architecture"],
          station_documentation: ["station_implementation"],
        },
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src/web"],
            dependsOn: [],
            interfaces: ["Web"],
            acceptanceChecks: ["web.test.ts"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src/api"],
            dependsOn: [],
            interfaces: ["Api"],
            acceptanceChecks: ["api.test.ts"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e.test.ts"],
      }),
    );
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation_frontend");
    expect(
      handle
        .snapshot()
        .tasks.map((task) => task.id)
        .sort(),
    ).toEqual(
      [
        "station_architecture",
        "station_architectureReview",
        "station_implementation_backend",
        "station_implementation_frontend",
        "station_integration",
        "station_documentation",
      ].sort(),
    );
    const expanded = handle.snapshot().tasks;
    expect(
      expanded.find((task) => task.id === "station_implementation_frontend")?.dependsOn,
    ).toEqual(expect.arrayContaining(["station_architecture", "station_architectureReview"]));
    expect(expanded.find((task) => task.id === "station_documentation")?.dependsOn).toEqual(
      expect.arrayContaining([
        "station_integration",
        "station_implementation_frontend",
        "station_implementation_backend",
      ]),
    );
    executor.complete("station_implementation_frontend");
    await executor.waitUntilStarted("station_implementation_backend");
    executor.complete("station_implementation_backend");
    await executor.waitUntilStarted("station_integration");
    expect(executor.requests.get("station_integration")?.integrationWriterStationIds).toEqual([
      "station_implementation_frontend",
      "station_implementation_backend",
    ]);
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_documentation");
    executor.complete("station_documentation");
    await handle.done;
    await handle.dispose();
  });

  test("uses the canonical approved intent digest when expanding app-profile writers", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const canonicalDigest = intentContractDigest(PARALLEL_INTENT);
    const prettyFileDigest = `sha256:${createHash("sha256")
      .update(`${JSON.stringify(PARALLEL_INTENT, null, 2)}\n`)
      .digest("hex")}`;
    expect(prettyFileDigest).not.toBe(canonicalDigest);

    const handle = await engine.start(
      {
        factoryId: "factory_native_app_parallel_digest",
        assembly: {
          ...assemblyFor({ maxConcurrentStations: 5, maxConcurrentWriters: 3 }),
          pack: "app-maker-checker.v1",
        },
        plan: appParallelPlan(),
        goal: PARALLEL_INTENT.originalGoal,
        intentDigest: canonicalDigest,
      },
      createEngineContext(executor),
    );

    await executor.waitUntilStarted("station_architecture");
    expect(executor.requests.get("station_architecture")?.intentDigest).toBe(canonicalDigest);
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify(parallelArchitecture(canonicalDigest)),
    );
    await executor.waitUntilStarted("station_architectureReview");
    expect(executor.requests.get("station_architectureReview")?.intentDigest).toBe(canonicalDigest);
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );

    for (const stationId of [
      "station_implementation_data",
      "station_implementation_interactions",
      "station_implementation_presentation",
    ]) {
      await executor.waitUntilStarted(stationId);
    }
    expect(executor.started).not.toContain("station_implementation");

    await handle.command({
      id: "cmd_abort_app_parallel_digest",
      expectedRevision: handle.snapshot().revision,
      kind: "abort",
    });
    await handle.done;
    await handle.dispose();
  });

  test("rejects a formatted-file digest before any app-profile module Maker starts", async () => {
    const checkpoints = new Map<string, NativeCheckpoint>();
    const executor = new ControllableExecutor();
    const canonicalDigest = intentContractDigest(PARALLEL_INTENT);
    const prettyFileDigest = `sha256:${createHash("sha256")
      .update(`${JSON.stringify(PARALLEL_INTENT, null, 2)}\n`)
      .digest("hex")}`;
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        checkpoints.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_app_parallel_wrong_digest",
        assembly: {
          ...assemblyFor({ maxConcurrentStations: 5, maxConcurrentWriters: 3 }),
          pack: "app-maker-checker.v1",
        },
        plan: appParallelPlan(),
        goal: PARALLEL_INTENT.originalGoal,
        intentDigest: canonicalDigest,
      },
      createEngineContext(executor),
    );

    await executor.waitUntilStarted("station_architecture");
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify(parallelArchitecture(prettyFileDigest)),
    );
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );

    await handle.done;
    expect(
      executor.started.some((stationId) => stationId.startsWith("station_implementation_")),
    ).toBe(false);
    expect(
      checkpoints
        .get("factory_native_app_parallel_wrong_digest")
        ?.tasks.find((task) => task.id === "station_implementation"),
    ).toMatchObject({
      status: "failed",
      lastRawText: expect.stringContaining("architecture_intent_mismatch"),
    });
    await handle.dispose();

    const failed = checkpoints.get("factory_native_app_parallel_wrong_digest");
    if (!failed) throw new Error("Missing failed parallel checkpoint");
    const prepared = prepareParallelExpansionRetryCheckpoint({
      checkpoint: failed,
      request: {
        commandId: "cmd_retry_app_parallel_digest",
        expectedActivityRevision: failed.revision,
      },
    });
    if (!prepared) throw new Error("Parallel Architecture Retry was not prepared");
    const retryExecutor = new ControllableExecutor();
    const retryEngine = createNativeWorkflowEngine({
      checkpoints: new Map([[prepared.factoryId, prepared]]),
    });
    const retried = await retryEngine.restore(
      { factoryId: prepared.factoryId, epoch: prepared.epoch + 1 },
      createEngineContext(retryExecutor),
    );

    await retryExecutor.waitUntilStarted("station_architecture");
    expect(retryExecutor.started).toEqual(["station_architecture"]);
    expect(retryExecutor.requests.get("station_architecture")?.intentDigest).toBe(canonicalDigest);
    retryExecutor.complete(
      "station_architecture",
      "completed",
      JSON.stringify(parallelArchitecture(canonicalDigest)),
    );
    await retryExecutor.waitUntilStarted("station_architectureReview");
    expect(retryExecutor.started).toEqual(["station_architecture", "station_architectureReview"]);
    retryExecutor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );
    for (const stationId of [
      "station_implementation_data",
      "station_implementation_interactions",
      "station_implementation_presentation",
    ]) {
      await retryExecutor.waitUntilStarted(stationId);
    }
    expect(retryExecutor.started).not.toContain("station_implementation");
    retryExecutor.complete("station_implementation_data");
    retryExecutor.complete("station_implementation_interactions");
    retryExecutor.complete("station_implementation_presentation");
    await retryExecutor.waitUntilStarted("station_integration");
    expect(retryExecutor.requests.get("station_integration")?.integrationWriterStationIds).toEqual([
      "station_implementation_data",
      "station_implementation_interactions",
      "station_implementation_presentation",
    ]);
    retryExecutor.complete("station_integration");
    const retryResult = await retried.done;
    expect(retryResult.engineFacts).not.toContain("failed");
    expect(retryResult.engineFacts).not.toContain("canceled");
    expect(statusAfterEngineCompletion(retryResult.engineFacts)).toBe("running");
    await retried.dispose();
  });

  test("never launches a legacy unexpanded placeholder from an explicit parallel plan", async () => {
    const plan = appParallelPlan();
    const tasks: NativeCheckpoint["tasks"] = compileStationGraph(plan.stations).map((station) => ({
      id: station.id,
      role: station.role,
      sourceRole: station.sourceRole,
      name: station.name,
      instructions: station.instructions,
      skillId: station.skillId,
      provider: station.provider,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: [...station.dependsOn],
      status: "completed" as const,
      generation: 1,
      attempts: 1,
      lastRawText: "{}",
    }));
    const placeholder = tasks.find((task) => task.id === "station_implementation");
    if (!placeholder) throw new Error("Missing implementation placeholder");
    placeholder.status = "queued";
    placeholder.generation = 0;
    placeholder.attempts = 0;
    const integration = tasks.find((task) => task.id === "station_integration");
    if (integration) {
      integration.status = "canceled";
      integration.generation = 0;
      integration.attempts = 0;
    }
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_native_forged_parallel_placeholder",
      epoch: 1,
      revision: 4,
      assembly: {
        ...assemblyFor({ maxConcurrentStations: 5, maxConcurrentWriters: 3 }),
        pack: "app-maker-checker.v1",
      },
      plan,
      goal: PARALLEL_INTENT.originalGoal,
      cwd: "",
      intentDigest: intentContractDigest(PARALLEL_INTENT),
      tasks,
      commandIds: [],
      engineFacts: ["completed"],
    };
    const saved = new Map<string, NativeCheckpoint>();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints: new Map([[checkpoint.factoryId, checkpoint]]),
      persistCheckpoint(next) {
        saved.set(next.factoryId, structuredClone(next));
      },
    });
    const handle = await engine.restore(
      { factoryId: checkpoint.factoryId, epoch: 2 },
      createEngineContext(executor),
    );

    await handle.done;
    expect(executor.started).toEqual([]);
    expect(
      saved.get(checkpoint.factoryId)?.tasks.find((task) => task.id === placeholder.id),
    ).toMatchObject({
      status: "failed",
      lastRawText: expect.stringContaining("parallel_expansion_unproven"),
    });
    await handle.dispose();
  });

  test("splits writers when sharedContracts are prose seams", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_split_prose_seams",
        assembly: assemblyFor({ maxConcurrentStations: 4, maxConcurrentWriters: 2 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write", parallelizable: true }),
          assignment("integration", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify({
        revision: 2,
        intentDigest: "5296662d3313568aecbbb58a7b98b9b995f346e9b60c6fdf294da5370a4537ac",
        modules: [
          {
            id: "backend",
            responsibility: "HTTP process, static hosting for GET /, and /health",
            writeScopes: ["src", "server.mjs", "package.json"],
            dependsOn: [],
            interfaces: ["GET /", "GET /health"],
            acceptanceChecks: [
              'GET /health returns 200 {"ok":true}',
              "package.json exposes npm run verify",
            ],
          },
          {
            id: "frontend",
            responsibility: "Usable product page at GET / with real product look",
            writeScopes: ["public", "tests"],
            dependsOn: ["backend"],
            interfaces: ["GET /"],
            acceptanceChecks: [
              "GET / completes start-steep",
              "verify ownership: tests/ holds the frontend-owned verification runner",
            ],
          },
        ],
        sharedContracts: [
          "Static document seam: backend serves the frontend-owned GET / document from public/.",
          "Verification seam: backend owns npm run verify; frontend owns the runner.",
        ],
        integrationOrder: ["backend", "frontend"],
        integrationChecks: ["process starts without crashing", "GET /health", "GET /"],
      }),
    );
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation_frontend");
    expect(
      handle
        .snapshot()
        .tasks.map((task) => task.id)
        .sort(),
    ).toEqual(
      [
        "station_architecture",
        "station_architectureReview",
        "station_implementation_backend",
        "station_implementation_frontend",
        "station_integration",
      ].sort(),
    );
    executor.complete("station_implementation_frontend");
    await executor.waitUntilStarted("station_implementation_backend");
    executor.complete("station_implementation_backend");
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await handle.done;
    await handle.dispose();
  });

  test("keeps a single writer when the architecture contract splits the HTTP process", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_nosplit",
        assembly: assemblyFor({ maxConcurrentStations: 4, maxConcurrentWriters: 2 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write", parallelizable: true }),
          assignment("integration", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "backend",
            responsibility: "HTTP process",
            writeScopes: ["src", "server.mjs"],
            dependsOn: [],
            interfaces: ["GET /", "GET /health"],
            acceptanceChecks: ["GET /health"],
          },
          {
            id: "frontend",
            responsibility: "UI",
            writeScopes: ["public", "tests", "package.json"],
            dependsOn: ["backend"],
            interfaces: ["GET /"],
            acceptanceChecks: ["tests/ holds the spec files"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["backend", "frontend"],
        integrationChecks: ["GET /health"],
      }),
    );
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    expect(
      handle
        .snapshot()
        .tasks.map((task) => task.id)
        .sort(),
    ).toEqual(
      [
        "station_architecture",
        "station_architectureReview",
        "station_implementation",
        "station_integration",
      ].sort(),
    );
    executor.complete("station_implementation");
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await handle.done;
    await handle.dispose();
  });

  test("a rejected review sends the author back until the reviewer accepts", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_bounce",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["unowned app.js"], nonBlocking: [] }),
      {
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        agentId: "agent_bouncing_reviewer",
        generation: 1,
      },
    );
    await executor.waitUntilPending("station_architecture");
    expect(
      handle.snapshot().tasks.find((task) => task.id === "station_implementation")?.status,
    ).toBe("queued");
    expect(saved.get("factory_native_bounce")?.tasks).toContainEqual(
      expect.objectContaining({
        id: "station_architectureReview",
        status: "queued",
        lastRawText: expect.stringContaining('"verdict":"reject"'),
        resolvedBinding: expect.objectContaining({
          provider: "claude/opus",
          agentId: "agent_bouncing_reviewer",
        }),
      }),
    );
    expect(nativeReviewEvents(engine, "factory_native_bounce")).toEqual([
      expect.objectContaining({
        authorRole: "architecture",
        reviewerRole: "architectureReview",
        outcome: "bounce",
        summary: "Codex missed: unowned app.js",
      }),
    ]);
    expect(executor.started.filter((id) => id === "station_architecture")).toHaveLength(2);
    expect(executor.requests.get("station_architecture")?.freshSession).toBe(true);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    expect(executor.requests.get("station_architectureReview")?.freshSession).toBe(true);
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    await handle.dispose();
  });

  test("a station's request lists every earlier station, not only its direct parent", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_ledger",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("discovery", { authority: "read" }),
          assignment("research", { authority: "network_read" }),
          assignment("architecture", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_discovery");
    expect(executor.requests.get("station_discovery")?.earlierStations).toEqual([]);
    executor.complete("station_discovery", "completed", '{"ok":true}');
    await executor.waitUntilStarted("station_research");
    executor.complete("station_research", "completed", '{"ok":true}');
    await executor.waitUntilStarted("station_architecture");
    executor.complete(
      "station_architecture",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], summary: "Two modules, one store" }),
    );
    await executor.waitUntilStarted("station_implementation");
    const ledger = executor.requests.get("station_implementation")?.earlierStations;
    expect(ledger?.map((entry) => [entry.stationId, entry.state])).toEqual([
      ["station_discovery", "finished"],
      ["station_research", "finished"],
      ["station_architecture", "finished"],
    ]);
    expect(ledger?.[0]).toMatchObject({
      verdict: "ok",
      leaves: [
        ".openfactory/intent-contract.v1.json",
        "docs/requirements.md",
        "docs/test-cases.md",
      ],
    });
    expect(ledger?.[1]?.leaves).toEqual([
      ".openfactory/component-research.v1.json",
      "docs/research.md",
    ]);
    expect(ledger?.[2]).toMatchObject({ verdict: "accept", summary: "Two modules, one store" });
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("a retry after a reviewer bounce keeps the findings and names the stale contract", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_bounce_retry",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["unowned app.js"] }),
    );
    await executor.waitUntilPending("station_architecture");
    executor.complete(
      "station_architecture",
      "failed",
      JSON.stringify({ ok: false, code: "stale_contract" }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(executor.started.filter((id) => id === "station_architecture")).toHaveLength(3);
    const note = executor.requests.get("station_architecture")?.resumeNote ?? "";
    expect(note).toContain("The last attempt failed before a verdict: stale_contract");
    expect(note).toContain(
      "Rewrite .openfactory/architecture-contract.v1.json before your receipt.",
    );
    expect(note).toContain("A reviewer sent this back.");
    expect(note).toContain("unowned app.js");
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await handle.done;
    await handle.dispose();
  });

  test("review reject after the generation limit fails the review gate", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_review_limit",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 1 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["unowned app.js"], nonBlocking: [] }),
      {
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        agentId: "agent_exhausted_reviewer",
        // Provider generation is not the engine generation (live values can differ).
        generation: 6,
      },
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "failed",
      "canceled",
    ]);
    expect(nativeReviewEvents(engine, "factory_native_review_limit")).toEqual([
      expect.objectContaining({
        outcome: "exhausted",
        summary: "Codex missed: unowned app.js",
      }),
    ]);
    expect(saved.get("factory_native_review_limit")?.tasks).toContainEqual(
      expect.objectContaining({
        id: "station_architectureReview",
        status: "failed",
        generation: 1,
        lastResultGeneration: 1,
        lastRawText: JSON.stringify({
          verdict: "reject",
          blocking: ["unowned app.js"],
          nonBlocking: [],
        }),
        resolvedBinding: expect.objectContaining({
          provider: "claude/opus",
          agentId: "agent_exhausted_reviewer",
        }),
      }),
    );
    expect(nativeCheckpointReviewVerdicts(saved.get("factory_native_review_limit"))).toEqual({
      station_architectureReview: "reject",
    });
    expect(exhaustedReviewFromCheckpoint(saved.get("factory_native_review_limit"))).toEqual({
      reviewerStationId: "station_architectureReview",
      authorStationId: "station_architecture",
      detail: "Codex missed: unowned app.js",
    });
    const unmarked = structuredClone(saved.get("factory_native_review_limit"));
    const unmarkedReviewer = unmarked.tasks.find(
      (task: { id: string }) => task.id === "station_architectureReview",
    );
    delete unmarkedReviewer.lastResultGeneration;
    expect(exhaustedReviewFromCheckpoint(unmarked)).toBeNull();
    const unrelatedAuthor = structuredClone(saved.get("factory_native_review_limit"));
    unrelatedAuthor.plan.stations.push({
      ...unrelatedAuthor.plan.stations[0],
      stationId: "station_architecture_unrelated",
    });
    unrelatedAuthor.tasks.push({
      ...unrelatedAuthor.tasks.find((task: { id: string }) => task.id === "station_architecture"),
      id: "station_architecture_unrelated",
    });
    expect(exhaustedReviewFromCheckpoint(unrelatedAuthor)?.authorStationId).toBe(
      "station_architecture",
    );
    const sourceRoleAlias = structuredClone(saved.get("factory_native_review_limit"));
    sourceRoleAlias.plan.stations.find(
      (station: { stationId: string }) => station.stationId === "station_architecture",
    ).sourceRole = "different-source-role";
    expect(exhaustedReviewFromCheckpoint(sourceRoleAlias)?.authorStationId).toBe(
      "station_architecture",
    );
    const invalidSiblingReview = structuredClone(saved.get("factory_native_review_limit"));
    invalidSiblingReview.plan.stations.unshift({
      ...invalidSiblingReview.plan.stations.find(
        (station: { stationId: string }) => station.stationId === "station_architectureReview",
      ),
      stationId: "station_invalidReview",
    });
    invalidSiblingReview.tasks.push({
      ...invalidSiblingReview.tasks.find(
        (task: { id: string }) => task.id === "station_architectureReview",
      ),
      id: "station_invalidReview",
      dependsOn: [],
    });
    expect(exhaustedReviewFromCheckpoint(invalidSiblingReview)?.reviewerStationId).toBe(
      "station_architectureReview",
    );
    await handle.dispose();
  });

  test("failed executor output shaped as rejection remains provider failure without completed-review provenance", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) =>
        saved.set(checkpoint.factoryId, structuredClone(checkpoint)),
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_failed_reject",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 1 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    const raw = JSON.stringify({
      verdict: "reject",
      blocking: ["retained partial finding"],
      nonBlocking: [],
    });
    executor.complete("station_architectureReview", "failed", raw, {
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_failed_executor",
      generation: 6,
    });
    await handle.done;
    const checkpoint = saved.get("factory_native_failed_reject");
    const reviewer = checkpoint.tasks.find(
      (task: { id: string }) => task.id === "station_architectureReview",
    );
    expect(exhaustedReviewFromCheckpoint(checkpoint)).toBeNull();
    expect(reviewer).toMatchObject({
      status: "failed",
      lastRawText: raw,
      resolvedBinding: { agentId: "agent_failed_executor", generation: 6 },
    });
    expect(reviewer.lastResultGeneration).toBeUndefined();
    expect(nativeReviewEvents(engine, "factory_native_failed_reject")).toEqual([]);
    await handle.dispose();
  });

  test("an environment-only checker block halts without bouncing the maker and retry runs only the checker", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_checking_limit",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
          assignment("handoff", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration", "completed", "{}", {
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_integration",
      generation: 1,
    });
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "completed",
      JSON.stringify({
        status: "blocked",
        blocking: [
          {
            id: "visual_inspection_unavailable",
            severity: "high",
            issue: "Cannot complete independent browser gates in this environment.",
          },
        ],
      }),
      {
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        agentId: "agent_blocked_checker",
        generation: 1,
      },
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "failed",
      "canceled",
    ]);
    expect(handle.snapshot().tasks[1]?.resolvedBinding).toMatchObject({
      provider: "codex/gpt-5.4",
      agentId: "agent_blocked_checker",
    });
    expect(nativeReviewEvents(engine, "factory_native_checking_limit")).toEqual([
      expect.objectContaining({
        reviewerStationId: "station_checking",
        reviewerGeneration: 1,
        outcome: "environment_blocked",
        summary: expect.stringContaining("Cannot complete independent browser gates"),
      }),
    ]);
    expect(nativeReviewEvents(engine, "factory_native_checking_limit")[0]?.summary).not.toContain(
      "missed",
    );
    expect(saved.get("factory_native_checking_limit").tasks).toEqual([
      expect.objectContaining({ id: "station_integration", attempts: 1, generation: 1 }),
      expect.objectContaining({
        id: "station_checking",
        attempts: 1,
        generation: 1,
        lastRawText: expect.stringContaining("visual_inspection_unavailable"),
        resolvedBinding: expect.objectContaining({
          provider: "codex/gpt-5.4",
          agentId: "agent_blocked_checker",
        }),
      }),
      expect.objectContaining({ id: "station_handoff", attempts: 0, generation: 0 }),
    ]);
    await handle.dispose();

    const retryExecutor = new ControllableExecutor();
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_checking_limit", epoch: 2 },
      createEngineContext(retryExecutor),
    );
    await retryExecutor.waitUntilStarted("station_checking");
    expect(retryExecutor.started).toEqual(["station_checking"]);
    retryExecutor.complete(
      "station_checking",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
      {
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        agentId: "agent_retried_checker",
        generation: 2,
      },
    );
    await retryExecutor.waitUntilStarted("station_handoff");
    retryExecutor.complete("station_handoff");
    await restored.done;
    expect(retryExecutor.started).toEqual(["station_checking", "station_handoff"]);
    expect(restored.snapshot().tasks).toEqual([
      expect.objectContaining({ id: "station_integration", status: "completed" }),
      expect.objectContaining({ id: "station_checking", status: "completed" }),
      expect.objectContaining({ id: "station_handoff", status: "completed" }),
    ]);
    expect(nativeReviewGatesSatisfied(restoredEngine, "factory_native_checking_limit")).toBe(true);
    await restored.dispose();
  });

  test("a broken runnable path remains a product rejection and bounces the maker", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_broken_runnable",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "completed",
      JSON.stringify({
        verdict: "reject",
        blocking: [
          {
            id: "visual_inspection_unavailable",
            issue: "Browser inspection is unavailable.",
          },
        ],
        findings: [
          {
            id: "runnable_path_blocked",
            issue: "npm start exits before the app binds its port.",
          },
        ],
      }),
    );
    await executor.waitUntilPending("station_integration");
    expect(executor.started).toEqual([
      "station_integration",
      "station_checking",
      "station_integration",
    ]);
    expect(nativeReviewEvents(engine, "factory_native_broken_runnable")).toEqual([
      expect.objectContaining({ outcome: "bounce" }),
    ]);
    await handle.dispose();
  });

  test("checking reject after the generation limit fails on a no-op primary action", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_checking_noop",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 1 }),
        plan: planFor([
          assignment("implementation", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "completed",
      JSON.stringify({
        verdict: "reject",
        blocking: [
          "The primary action still has a no-op failure path. Clicking `Say echo` with an empty field returns immediately with no visible error.",
        ],
      }),
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["completed", "failed"]);
    expect(nativeReviewEvents(engine, "factory_native_checking_noop")).toEqual([
      expect.objectContaining({
        outcome: "exhausted",
        summary: expect.stringContaining("no-op failure path"),
      }),
    ]);
    await handle.dispose();
  });

  test("checking leftover findings after the generation limit stop downstream dispatch", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_checking_nits",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 1 }),
        plan: planFor([
          assignment("integration", { authority: "write" }),
          assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
          assignment("handoff", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_integration");
    executor.complete("station_integration");
    await executor.waitUntilStarted("station_checking");
    executor.complete(
      "station_checking",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["gitignore is missing"], nonBlocking: [] }),
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "failed",
      "canceled",
    ]);
    await handle.dispose();
  });

  test("the first exhausted planning rejection stops downstream dispatch", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_stall_stop",
        assembly: assemblyFor({
          maxConcurrentStations: 2,
          maxGenerationsPerRole: 1,
          maxStallCycles: 1,
        }),
        plan: planFor([
          assignment("approach", { authority: "read" }),
          assignment("approachReview", { authority: "verify", reviewsOutput: "approach" }),
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_approach");
    executor.complete("station_approach");
    await executor.waitUntilStarted("station_approachReview");
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({ verdict: "reject", blocking: ["unowned jobs"], nonBlocking: [] }),
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual([
      "completed",
      "failed",
      "canceled",
      "canceled",
      "canceled",
    ]);
    await handle.dispose();
  });

  test("empty_generation requeues the writer until it leaves product files", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_empty_bounce",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 3 }),
        plan: planFor([assignment("implementation", { authority: "write" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete(
      "station_implementation",
      "failed",
      JSON.stringify({
        ok: false,
        code: "empty_generation",
        discarded: ["package.json", "public/index.html"],
        writeScopes: ["src", "server.mjs", "package.json"],
      }),
    );
    await executor.waitUntilPending("station_implementation");
    expect(executor.started.filter((id) => id === "station_implementation")).toHaveLength(2);
    expect(executor.requests.get("station_implementation")?.freshSession).toBe(true);
    expect(executor.requests.get("station_implementation")?.resumeNote).toContain(
      "Discarded out-of-scope writes: package.json, public/index.html.",
    );
    expect(executor.requests.get("station_implementation")?.resumeNote).toContain(
      "Write only these paths: src, server.mjs, package.json.",
    );
    executor.complete("station_implementation");
    await handle.done;
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["completed"]);
    await handle.dispose();
  });

  test("empty_generation after the generation limit fails the writer", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_empty_limit",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 1 }),
        plan: planFor([assignment("implementation", { authority: "write" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete(
      "station_implementation",
      "failed",
      JSON.stringify({ ok: false, code: "empty_generation" }),
    );
    const result = await handle.done;
    expect(result.engineFacts.includes("failed")).toBe(true);
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["failed"]);
    await handle.dispose();
  });

  test("restore of an empty_generation failure starts a fresh writer session", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_empty_restore",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 1 }),
        plan: planFor([assignment("implementation", { authority: "write" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete(
      "station_implementation",
      "failed",
      JSON.stringify({
        ok: false,
        code: "empty_generation",
        discarded: ["package.json"],
        writeScopes: ["src", "server.mjs", "package.json"],
      }),
    );
    await handle.done;
    detachNativeEngineRun(engine, "factory_native_empty_restore");
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_empty_restore", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilPending("station_implementation");
    expect(executor.started.filter((id) => id === "station_implementation")).toHaveLength(2);
    expect(executor.requests.get("station_implementation")?.freshSession).toBe(true);
    executor.complete("station_implementation");
    await restored.done;
    await restored.dispose();
  });

  test("restore of an incomplete_handoff failure starts a fresh writer session", async () => {
    const saved = new Map();
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint: (checkpoint) => {
        saved.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_native_incomplete_restore",
        assembly: assemblyFor({ maxConcurrentStations: 1, maxGenerationsPerRole: 1 }),
        plan: planFor([assignment("implementation", { authority: "write" })]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete(
      "station_implementation",
      "failed",
      JSON.stringify({
        ok: false,
        code: "incomplete_handoff",
        message:
          "Writer did not return a final JSON receipt after continuation. Partial work was preserved.",
      }),
    );
    await handle.done;
    detachNativeEngineRun(engine, "factory_native_incomplete_restore");
    const restoredEngine = createNativeWorkflowEngine({ checkpoints: saved });
    const restored = await restoredEngine.restore(
      { factoryId: "factory_native_incomplete_restore", epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilPending("station_implementation");
    expect(executor.started.filter((id) => id === "station_implementation")).toHaveLength(2);
    expect(executor.requests.get("station_implementation")?.freshSession).toBe(true);
    executor.complete("station_implementation");
    await restored.done;
    await restored.dispose();
  });

  test("a catch summary is the blocking finding, not the verdict word", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_text",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        verdict: "changes_requested",
        findings: [{ summary: "unowned app.js overlaps the integrator write scope" }],
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_text")).toEqual([
      expect.objectContaining({
        authorRole: "architecture",
        reviewerRole: "architectureReview",
        outcome: "bounce",
        summary: "Codex missed: unowned app.js overlaps the integrator write scope",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [], nonBlocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("reads live reviewer blocking.reason and makerHost, not only verdict/summary", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_reason",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        status: "reject",
        blocking: [
          {
            id: "codex-verification-contract",
            makerHost: "Codex",
            reason:
              "GET / HTML inspection cannot prove browse, save, and persisted cart on the bootstrapped UI path.",
          },
        ],
        findings: [],
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_reason")).toEqual([
      expect.objectContaining({
        outcome: "bounce",
        summary:
          "Codex missed GET / HTML inspection cannot prove browse, save, and persisted cart on the bootstrapped UI path.",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("a catch summary reads blocking.why and intentCheck, not the verdict word bounce", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_why",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        verdict: "bounce",
        blocking: [
          {
            why: "No executable assertion is named for remaining seconds.",
            outcome: "start-steep",
          },
        ],
        intentCheck: [
          {
            outcome: "keep-last",
            verifyCanFail: false,
            why: "Nothing exercises a real reload.",
          },
        ],
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_why")).toEqual([
      expect.objectContaining({
        outcome: "bounce",
        summary:
          "Codex missed: No executable assertion is named for remaining seconds.; Nothing exercises a real reload.",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("a catch summary reads blocking.unmetIntent and detail when why is absent", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_unmet",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("approach", { authority: "read" }),
          assignment("approachReview", { authority: "verify", reviewsOutput: "approach" }),
          assignment("architecture", { authority: "read" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_approach");
    executor.complete("station_approach");
    await executor.waitUntilStarted("station_approachReview");
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({
        verdict: "bounce",
        blocking: [
          {
            id: "keep-glow-not-failable",
            outcome: "keep-glow",
            unmetIntent: "The keep-glow outcome has no check that npm run verify can fail.",
            detail:
              "No mechanism is named that can actually perform set-then-reload against the running product.",
          },
        ],
      }),
    );
    await executor.waitUntilPending("station_approach");
    expect(nativeReviewEvents(engine, "factory_native_catch_unmet")).toEqual([
      expect.objectContaining({
        outcome: "bounce",
        summary: "Codex missed: The keep-glow outcome has no check that npm run verify can fail.",
      }),
    ]);
    executor.complete("station_approach");
    await executor.waitUntilPending("station_approachReview");
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await handle.done;
    await handle.dispose();
  });

  test("rejects on status=reject even when blocking is empty", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_status_reject",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        status: "reject",
        blocking: [],
        summary: "GET / HTML inspection cannot prove the bootstrapped UI path.",
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_status_reject")).toEqual([
      expect.objectContaining({
        outcome: "bounce",
        summary: "Codex missed: GET / HTML inspection cannot prove the bootstrapped UI path.",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("a catch summary names the host and original job from object blocking", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_host_issue",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        verdict: "reject",
        blocking: [
          {
            host: "Codex",
            issue:
              "sharedContracts is empty, so save-titled-note and list-saved-notes-on-open will fail",
          },
        ],
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_host_issue")).toEqual([
      expect.objectContaining({
        authorRole: "architecture",
        reviewerRole: "architectureReview",
        outcome: "bounce",
        summary:
          "Codex missed sharedContracts is empty, so save-titled-note and list-saved-notes-on-open will fail",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("prefers the blocking issue over a long summary so the catch names the jobs", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_issue_over_summary",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read" }),
          assignment("architectureReview", { authority: "verify", reviewsOutput: "architecture" }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        verdict: "reject",
        blocking: [
          {
            host: "Codex",
            issue: "save-titled-note and list-saved-notes-on-open are not contracted",
            summary:
              "The architecture contract is coherent on ownership, but two seams are unspecified.",
          },
        ],
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_issue_over_summary")).toEqual([
      expect.objectContaining({
        authorRole: "architecture",
        reviewerRole: "architectureReview",
        outcome: "bounce",
        summary: "Codex missed save-titled-note and list-saved-notes-on-open are not contracted",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("names the maker when a reject only puts the miss in summary", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_catch_summary_only",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: planFor([
          assignment("architecture", { authority: "read", provider: "codex/gpt-5.4" }),
          assignment("architectureReview", {
            authority: "verify",
            reviewsOutput: "architecture",
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
          }),
          assignment("implementation", { authority: "write" }),
        ]),
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await executor.waitUntilStarted("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({
        verdict: "reject",
        blocking: [],
        summary: "GET / is not contracted for the journal home.",
      }),
    );
    await executor.waitUntilPending("station_architecture");
    expect(nativeReviewEvents(engine, "factory_native_catch_summary_only")).toEqual([
      expect.objectContaining({
        outcome: "bounce",
        summary: "Codex missed: GET / is not contracted for the journal home.",
      }),
    ]);
    executor.complete("station_architecture");
    await executor.waitUntilPending("station_architectureReview");
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_implementation");
    executor.complete("station_implementation");
    await handle.done;
    await handle.dispose();
  });

  test("verify stations receive the author's resolved identity and required independence", async () => {
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_native_author_provider",
        assembly: assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        plan: {
          ...planFor([
            assignment("architecture", { authority: "read", provider: "codex/gpt-5.4" }),
            assignment("architectureReview", {
              authority: "verify",
              reviewsOutput: "architecture",
              provider: "claude/opus",
              independenceClass: "anthropic-claude",
            }),
          ]),
          resolvedAssurance: "independent",
        },
      },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture", "completed", "{}", {
      provider: "claude/fable",
      independenceClass: "anthropic-claude",
      agentId: "author-agent",
      generation: 4,
    });
    await executor.waitUntilStarted("station_architectureReview");
    expect(executor.requests.get("station_architectureReview")).toMatchObject({
      authorProvider: "claude/fable",
      authorIndependenceClass: "anthropic-claude",
      reviewIndependence: "require_different",
    });
    executor.complete(
      "station_architectureReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await handle.done;
    await handle.dispose();
  });

  test("Retry of an independent review reconstructs the author's class from the completed assignment", async () => {
    const plan = {
      ...planFor([
        assignment("approach", { authority: "read", provider: "codex/gpt-5.4" }),
        assignment("approachReview", {
          authority: "verify",
          reviewsOutput: "approach",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
        }),
        assignment("architecture", { authority: "read" }),
      ]),
      resolvedAssurance: "independent" as const,
    };
    const tasks: NativeCheckpoint["tasks"] = compileStationGraph(plan.stations).map((station) => ({
      id: station.id,
      role: station.role,
      sourceRole: station.sourceRole,
      skillId: station.skillId,
      provider: station.provider,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: [...station.dependsOn],
      status:
        station.id === "station_approach"
          ? ("completed" as const)
          : station.id === "station_approachReview"
            ? ("failed" as const)
            : ("canceled" as const),
      generation: 1,
      attempts: 1,
      lastRawText:
        station.id === "station_approachReview"
          ? JSON.stringify({
              ok: false,
              code: "waiting_for_provider",
              message:
                "The completed author has no recorded provider identity for an independent review.",
            })
          : "{}",
    }));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_native_author_identity_restore",
      epoch: 1,
      revision: 38,
      assembly: {
        ...assemblyFor({ maxConcurrentStations: 2, maxGenerationsPerRole: 3 }),
        providerPool: ["codex/gpt-5.4", "claude/opus"],
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      },
      plan,
      goal: "Build the captured approach.",
      cwd: "",
      tasks,
      commandIds: [],
      engineFacts: ["failed"],
    };
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints: new Map([[checkpoint.factoryId, checkpoint]]),
    });
    const handle = await engine.restore(
      { factoryId: checkpoint.factoryId, epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_approachReview");
    expect(executor.requests.get("station_approachReview")).toMatchObject({
      authorProvider: "codex/gpt-5.4",
      authorIndependenceClass: "openai-codex",
      reviewIndependence: "require_different",
    });
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await executor.waitUntilStarted("station_architecture");
    executor.complete("station_architecture");
    await handle.done;
    await handle.dispose();
  });

  test("Retry reconstructs the author's class from assembly when the plan omitted it", async () => {
    const plan = {
      ...planFor([
        assignment("approach", {
          authority: "read",
          provider: "codex/gpt-5.4",
          independenceClass: "unknown",
        }),
        assignment("approachReview", {
          authority: "verify",
          reviewsOutput: "approach",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
        }),
      ]),
      resolvedAssurance: "independent" as const,
    };
    const tasks: NativeCheckpoint["tasks"] = compileStationGraph(plan.stations).map((station) => ({
      id: station.id,
      role: station.role,
      sourceRole: station.sourceRole,
      skillId: station.skillId,
      provider: station.provider,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: [...station.dependsOn],
      status: station.id === "station_approach" ? ("completed" as const) : ("failed" as const),
      generation: 1,
      attempts: 1,
      lastRawText: "{}",
    }));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_native_author_class_from_assembly",
      epoch: 1,
      revision: 2,
      assembly: {
        ...assemblyFor({ maxConcurrentStations: 2 }),
        providerPool: ["codex/gpt-5.4", "claude/opus"],
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      },
      plan,
      goal: "Build the captured approach.",
      cwd: "",
      tasks,
      commandIds: [],
      engineFacts: ["failed"],
    };
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints: new Map([[checkpoint.factoryId, checkpoint]]),
    });
    const handle = await engine.restore(
      { factoryId: checkpoint.factoryId, epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_approachReview");
    expect(executor.requests.get("station_approachReview")).toMatchObject({
      authorProvider: "codex/gpt-5.4",
      authorIndependenceClass: "openai-codex",
      reviewIndependence: "require_different",
    });
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await handle.done;
    await handle.dispose();
  });

  test("independent review prefers the recorded author binding over the leftover assignment", async () => {
    const plan = {
      ...planFor([
        assignment("approach", { authority: "read", provider: "codex/gpt-5.4" }),
        assignment("approachReview", {
          authority: "verify",
          reviewsOutput: "approach",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
        }),
      ]),
      resolvedAssurance: "independent" as const,
    };
    const tasks: NativeCheckpoint["tasks"] = compileStationGraph(plan.stations).map((station) =>
      station.id === "station_approach"
        ? {
            id: station.id,
            role: station.role,
            skillId: station.skillId,
            provider: station.provider,
            providerPin: station.providerPin,
            authority: station.authority,
            parallelizable: station.parallelizable,
            dependsOn: [...station.dependsOn],
            status: "completed" as const,
            generation: 1,
            attempts: 1,
            lastRawText: "{}",
            resolvedBinding: {
              provider: "claude/fable",
              independenceClass: "anthropic-claude",
              agentId: "author-failover",
              generation: 2,
            },
          }
        : {
            id: station.id,
            role: station.role,
            skillId: station.skillId,
            provider: station.provider,
            providerPin: station.providerPin,
            authority: station.authority,
            parallelizable: station.parallelizable,
            dependsOn: [...station.dependsOn],
            status: "failed" as const,
            generation: 1,
            attempts: 1,
            lastRawText: "{}",
          },
    );
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_native_author_failover_identity",
      epoch: 1,
      revision: 3,
      assembly: {
        ...assemblyFor({ maxConcurrentStations: 2 }),
        providerPool: ["codex/gpt-5.4", "claude/opus"],
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      },
      plan,
      goal: "Build the captured approach.",
      cwd: "",
      tasks,
      commandIds: [],
      engineFacts: ["failed"],
    };
    const executor = new ControllableExecutor();
    const engine = createNativeWorkflowEngine({
      checkpoints: new Map([[checkpoint.factoryId, checkpoint]]),
    });
    const handle = await engine.restore(
      { factoryId: checkpoint.factoryId, epoch: 2 },
      createEngineContext(executor),
    );
    await executor.waitUntilStarted("station_approachReview");
    expect(executor.requests.get("station_approachReview")).toMatchObject({
      authorProvider: "claude/fable",
      authorIndependenceClass: "anthropic-claude",
      reviewIndependence: "require_different",
    });
    executor.complete(
      "station_approachReview",
      "completed",
      JSON.stringify({ verdict: "accept", blocking: [] }),
    );
    await handle.done;
    await handle.dispose();
  });

  test("cyclic graphs are rejected before dispatch", () => {
    expect(() =>
      compileStationGraph([
        assignment("a", { authority: "read", reviewsOutput: "b" }),
        assignment("b", { authority: "verify", reviewsOutput: "a" }),
      ]),
    ).toThrow(NativeEngineError);
  });
});
