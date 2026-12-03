import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { FactoryAssemblyV1, FactoryPlan, StationAssignment } from "../contracts.shared";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { greenfieldLimits } from "../modes/greenfield-product.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";
import { createBoundStationExecutor } from "./bound-executor.server";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  nativeStationControlStates,
} from "../engine/native-engine.server";
import { loadPackFromDir, bundledPackRoot } from "../packs/pack-io.server";
import type { GitArtifactStore } from "../ports.shared";
import { createOpenKalsStationExecutor } from "./openkals-station.server";
import { loadProviderCapabilities } from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("native station steering across the bound executor", () => {
  test("steers the created host agent before its turn completes and clears it afterward", async () => {
    const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-station-steering-"));
    directories.push(repoRoot);
    await initEmptyGitDirectory(repoRoot);
    const host = new PendingAgentHost();
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const inner = createOpenKalsStationExecutor({
      host,
      capabilities: loadProviderCapabilities(),
      health: createProviderHealthTracker({ cooldownMs: 0 }),
      pool: ["codex/gpt-5.4"],
      factoryId: "factory_station_steering",
      cwd: repoRoot,
      maxProviderAttempts: 1,
    });
    const bound = createBoundStationExecutor({
      inner,
      artifacts: unusedArtifacts(),
      knowledge: unusedKnowledge(),
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_station_steering",
      repoRoot,
    });
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_station_steering",
        assembly: assembly(),
        plan: plan([station("implementation", "read")]),
        cwd: repoRoot,
      },
      createEngineContext(bound),
    );

    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    const started = handle.snapshot();
    const task = started.tasks[0]!;
    const control = nativeStationControlStates(engine, "factory_station_steering")[0]!;
    expect(task).toMatchObject({ id: "station_implementation", status: "started" });
    expect(control).toMatchObject({
      stationId: "station_implementation",
      status: "started",
      generation: 1,
    });

    try {
      await handle.command({
        id: "steer-while-pending",
        kind: "steer_station",
        stationId: task.id,
        expectedGeneration: control.generation,
        expectedRevision: started.revision,
        text: "Keep the current implementation scope.",
      });
      expect(host.sends).toContainEqual({
        agentId: "agent_pending",
        text: "Keep the current implementation scope.",
        messageId: "steer-while-pending",
        activeTurnBehavior: "steer",
      });
    } finally {
      agent.release({
        status: "idle",
        error: null,
        lastMessage: '{"ok":true}',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      await handle.done;
    }

    expect(handle.snapshot().tasks).toEqual([
      expect.objectContaining({ id: "station_implementation", status: "completed" }),
    ]);
    expect(bound.agentForStation?.("station_implementation")).toBeUndefined();
    expect(host.sends.filter((send) => send.activeTurnBehavior === "steer")).toHaveLength(1);
  }, 120_000);
});

class PendingAgent implements HostedAgent {
  readonly snapshot: HostedAgentSnapshot;
  private releaseWait!: (result: AgentTurnResult) => void;
  private readonly waiting: Promise<void>;
  private resolveWaiting!: () => void;

  constructor(
    private readonly host: PendingAgentHost,
    readonly id: string,
    readonly request: AgentCreateRequest,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
    this.waiting = new Promise((resolve) => {
      this.resolveWaiting = resolve;
    });
  }

  waitUntilWaiting(): Promise<void> {
    return this.waiting;
  }

  async send(text: string, options: AgentSendOptions): Promise<void> {
    this.host.sends.push({
      agentId: this.id,
      text,
      messageId: options.messageId,
      activeTurnBehavior: options.activeTurnBehavior,
    });
    this.snapshot.status = "running";
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    this.resolveWaiting();
    return await new Promise((resolve) => {
      this.releaseWait = resolve;
    });
  }

  release(result: AgentTurnResult): void {
    if (result.status === "idle") {
      this.snapshot.status = "idle";
    }
    this.releaseWait(result);
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async archive(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class PendingAgentHost implements AgentHost {
  readonly sends: Array<{
    agentId: string;
    text: string;
    messageId: string;
    activeTurnBehavior?: "interrupt" | "steer";
  }> = [];
  private readonly agents = new Map<string, PendingAgent>();
  private resolveFirstAgent!: (agent: PendingAgent) => void;
  private readonly firstAgent = new Promise<PendingAgent>((resolve) => {
    this.resolveFirstAgent = resolve;
  });

  waitForFirstAgent(): Promise<PendingAgent> {
    return this.firstAgent;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const agent = new PendingAgent(this, "agent_pending", request);
    this.agents.set(agent.id, agent);
    this.resolveFirstAgent(agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown agent ${id}`);
    return agent;
  }
}

function station(role: string, authority: StationAssignment["authority"]): StationAssignment {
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
    dependsOn: [],
  };
}

function plan(stations: StationAssignment[]): FactoryPlan {
  return { revision: 1, resolvedAssurance: "single_path", stations };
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
    providerPool: ["codex/gpt-5.4"],
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    resolvedProviderClasses: { codex: "openai-codex" },
    formation: { mode: "system", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 1,
      providerCooldownSeconds: 0,
    },
    recoveryStore: "local-fs.v1",
    authority: { governorModeId: "read", makerModeId: "write", checkerModeId: "verify" },
    limits: { ...greenfieldLimits(), maxConcurrentStations: 1, maxConcurrentWriters: 1 },
  };
}

function unusedArtifacts(): GitArtifactStore {
  const unused = async (): Promise<never> => {
    throw new Error("artifact port is unused by this read-authority regression");
  };
  return {
    openGenerationWorktree: unused,
    capture: unused,
    promote: unused,
    openCheckerWorktree: unused,
    verifyUnchanged: unused,
    verifyFinalCheckerUnchanged: unused,
    verifyWriterOutputUnchanged: unused,
    applyCommits: unused,
    syncWorkingTree: unused,
    async listCaptures() {
      return [];
    },
    disposeFactory: unused,
  };
}

function unusedKnowledge() {
  return {
    async generate() {
      throw new Error("knowledge port is unused by this regression");
    },
    async list() {
      return [];
    },
    async read() {
      return { body: "" };
    },
  };
}
