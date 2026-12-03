import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "./assemblies/presets.shared";
import type { FactoryPlan } from "./contracts.shared";
import { compileStationGraph } from "./engine/compile-graph.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { startDispatch } from "./factory-dispatch.server";
import type { FactoryService } from "./factory-service.server";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { FACTORY_LABEL_ROLE, type LedgerSnapshot } from "./recovery/ledger-state.shared";
import { factoryRoot } from "./recovery/git-common-dir.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await rm(directory, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }
    }),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-live-pool-"));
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

class CompletingAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  constructor(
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
  }
  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
  }
  async waitForFinish(): Promise<AgentTurnResult> {
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    const lastMessage =
      role === "discovery"
        ? JSON.stringify({
            revision: 1,
            originalGoal: "A fan app for Star wars fans",
            outcomes: [
              {
                id: "working_app",
                statement: "The app starts.",
                observableEvidence: "A successful local start.",
              },
            ],
          })
        : '{"verdict":"accept","blocking":[]}';
    return { status: "idle", error: null, lastMessage, usage: null };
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

class CompletingHost implements AgentHost {
  private nextId = 1;
  private readonly agents = new Map<string, CompletingAgent>();
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new CompletingAgent(id, request);
    this.agents.set(id, agent);
    return agent;
  }
  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }
  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}

describe("dispatch live provider pool", () => {
  test.each([
    {
      source: "approved plan",
      restore: false,
      providerPin: "preferred" as const,
      completedAuthor: false,
      shouldStart: false,
      factoryId: "factory_onefamilyplan",
      digestSeed: "f",
    },
    {
      source: "uncompleted restored tasks",
      restore: true,
      providerPin: "required" as const,
      completedAuthor: false,
      shouldStart: false,
      factoryId: "factory_onefamilyrestore",
      digestSeed: "e",
    },
    {
      source: "completed author evidence",
      restore: true,
      providerPin: "preferred" as const,
      completedAuthor: true,
      shouldStart: true,
      factoryId: "factory_onefamilycompleted",
      digestSeed: "d",
    },
  ])(
    "enforces independent assurance after one-family rebind of $source",
    async ({ restore, providerPin, completedAuthor, shouldStart, factoryId, digestSeed }) => {
      const cwd = await gitRepo();
      const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
      const assembly = softwareApplicationPreset({
        packDigest: pack.digest,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4", "claude/opus"],
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      });
      const plan: FactoryPlan = {
        revision: 1,
        resolvedAssurance: "independent",
        templateOrigin: {
          templateId: "software-application.v1",
          revision: 1,
          digest: `sha256:${digestSeed}${"0".repeat(63)}`,
        },
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            authority: "read",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin,
            parallelizable: false,
            reviewsOutput: null,
          },
          {
            stationId: "station_product_checker",
            role: "productCheck",
            skillId: "product-checker",
            authority: "verify",
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            providerPin,
            parallelizable: false,
            reviewsOutput: "discovery",
          },
        ],
      };
      const gitCommonDir = path.join(cwd, ".git");
      const ledger: LedgerSnapshot = {
        schemaVersion: 1,
        factoryId,
        epoch: 1,
        sequence: 2,
        revision: 2,
        status: "running",
        goal: "Keep independent review independent",
        cwd,
        gitCommonDir,
        packId: pack.pack.id,
        packDigest: pack.digest,
        assembly,
        plan,
        commandIds: ["cmd_accept_plan"],
        sourceWorkspaceId: null,
        executionWorkspaceId: "wks_onefamily",
        linkedFromFactoryId: null,
        recoveryTier: "local_only",
      };
      if (restore) {
        const graph = compileStationGraph(plan.stations);
        const checkpoint: NativeCheckpoint = {
          factoryId,
          epoch: ledger.epoch,
          revision: 3,
          assembly,
          plan,
          goal: ledger.goal,
          cwd,
          tasks: plan.stations.map((station) => {
            const authorCompleted = completedAuthor && station.role === "discovery";
            return {
              id: station.stationId,
              role: station.role,
              sourceRole: station.sourceRole,
              name: station.name,
              instructions: station.instructions,
              skillId: station.skillId,
              provider: station.provider,
              independenceClass: station.independenceClass,
              // Legacy checkpoints may omit this; the approved pin and any
              // completed binding still constrain live task translation.
              providerPin: undefined,
              authority: station.authority,
              parallelizable: station.parallelizable,
              dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
              status: authorCompleted ? ("completed" as const) : ("waiting" as const),
              generation: authorCompleted ? 1 : 0,
              attempts: authorCompleted ? 1 : 0,
              resolvedBinding: authorCompleted
                ? {
                    provider: station.provider,
                    independenceClass: station.independenceClass,
                    agentId: "agent_completed_author",
                    generation: 1,
                  }
                : undefined,
            };
          }),
          commandIds: [],
          engineFacts: ["checkpointed"],
        };
        persistNativeCheckpointSync(factoryRoot(gitCommonDir, factoryId), checkpoint);
      }
      const statuses: Array<{ status: string; reason: string }> = [];
      const service = {
        async ledger() {
          return ledger;
        },
        async updateStatus(_factoryId: string, status: string, reason: string) {
          statuses.push({ status, reason });
          return {} as FactorySnapshot;
        },
      } as unknown as FactoryService;

      const started = await startDispatch({
        service,
        factoryId,
        cwd,
        host: new CompletingHost(),
        pack,
        restore,
        openkals: {
          providers: {
            snapshot: async () => ({
              entries: [
                {
                  provider: "claude",
                  status: "ready",
                  enabled: true,
                  models: [{ id: "opus" }, { id: "claude-opus-5" }],
                },
              ],
            }),
          },
        } as never,
      });

      try {
        if ("handle" in started) {
          expect(shouldStart).toBe(true);
          expect(statuses).not.toContainEqual({
            status: "waiting_for_provider",
            reason: "provider_preflight",
          });
        } else {
          expect(shouldStart).toBe(false);
          expect(statuses).toContainEqual({
            status: "waiting_for_provider",
            reason: "provider_preflight",
          });
          expect(started.overlay.pendingDecision?.id).toBe("waiting_for_provider");
        }
      } finally {
        if ("handle" in started) {
          await started.handle.dispose();
          await started.artifacts.disposeFactory(started.factoryId);
          await started.finished.catch(() => undefined);
        }
      }
    },
  );

  test("Retry keeps exact catalog bindings instead of replacing them with ranked siblings", async () => {
    const cwd = await gitRepo();
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan: FactoryPlan = {
      revision: 1,
      resolvedAssurance: "independent",
      templateOrigin: {
        templateId: "software-application.v1",
        revision: 1,
        digest: `sha256:${"b".repeat(64)}`,
      },
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          authority: "read",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: null,
        },
        {
          stationId: "station_product_checker",
          role: "productCheck",
          skillId: "product-checker",
          authority: "verify",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: "discovery",
        },
      ],
    };
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_livepool01",
      epoch: 1,
      sequence: 2,
      revision: 2,
      status: "running",
      goal: "A fan app for Star wars fans",
      cwd,
      gitCommonDir: path.join(cwd, ".git"),
      packId: pack.pack.id,
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: ["cmd_accept_plan_retry"],
      sourceWorkspaceId: null,
      executionWorkspaceId: "wks_livepool01",
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const statuses: Array<{ status: string; reason: string }> = [];
    const service = {
      async ledger() {
        return ledger;
      },
      async updateStatus(_factoryId: string, status: string, reason: string) {
        statuses.push({ status, reason });
        return {} as FactorySnapshot;
      },
    } as unknown as FactoryService;

    const started = await startDispatch({
      service,
      factoryId: ledger.factoryId,
      cwd,
      host: new CompletingHost(),
      pack,
      openkals: {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "codex",
                status: "ready",
                enabled: true,
                models: [{ id: "gpt-5.4" }, { id: "gpt-5.5" }, { id: "gpt-5.6-sol" }],
              },
              {
                provider: "claude",
                status: "ready",
                enabled: true,
                models: [{ id: "opus" }, { id: "claude-opus-5" }, { id: "claude-fable-5" }],
              },
            ],
          }),
        },
      } as never,
    });

    try {
      expect(statuses).not.toContainEqual({
        status: "waiting_for_provider",
        reason: "provider_preflight",
      });
      expect("handle" in started).toBe(true);
      if ("handle" in started) {
        expect(started.plan.stations.map((station) => station.provider)).toEqual([
          "codex/gpt-5.4",
          "claude/opus",
        ]);
      }
    } finally {
      if ("handle" in started) {
        await started.handle.dispose();
        await started.artifacts.disposeFactory(started.factoryId);
        await started.finished.catch(() => undefined);
      }
    }
  });

  test("still waits when the host catalog has no Factory providers", async () => {
    const cwd = await gitRepo();
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan: FactoryPlan = {
      revision: 1,
      resolvedAssurance: "independent",
      templateOrigin: {
        templateId: "software-application.v1",
        revision: 1,
        digest: `sha256:${"c".repeat(64)}`,
      },
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          authority: "read",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    };
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_livepool02",
      epoch: 1,
      sequence: 2,
      revision: 2,
      status: "running",
      goal: "A fan app for Star wars fans",
      cwd,
      gitCommonDir: path.join(cwd, ".git"),
      packId: pack.pack.id,
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: ["cmd_accept_plan_retry"],
      sourceWorkspaceId: null,
      executionWorkspaceId: "wks_livepool02",
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const statuses: Array<{ status: string; reason: string }> = [];
    const service = {
      async ledger() {
        return ledger;
      },
      async updateStatus(_factoryId: string, status: string, reason: string) {
        statuses.push({ status, reason });
        return {} as FactorySnapshot;
      },
    } as unknown as FactoryService;

    const started = await startDispatch({
      service,
      factoryId: ledger.factoryId,
      cwd,
      host: new CompletingHost(),
      pack,
      openkals: {
        providers: {
          snapshot: async () => ({ entries: [] }),
        },
      } as never,
    });

    expect("handle" in started).toBe(false);
    expect(statuses).toContainEqual({
      status: "waiting_for_provider",
      reason: "provider_preflight",
    });
    expect(started.overlay.pendingDecision?.question).toBe(
      "Set up an available provider, then Retry.",
    );
  });

  test("quota exhaustion keeps the usage overlay instead of provider setup", async () => {
    const cwd = await gitRepo();
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const plan: FactoryPlan = {
      revision: 1,
      resolvedAssurance: "independent",
      templateOrigin: {
        templateId: "software-application.v1",
        revision: 1,
        digest: `sha256:${"d".repeat(64)}`,
      },
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          authority: "read",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    };
    const ledger: LedgerSnapshot = {
      schemaVersion: 1,
      factoryId: "factory_livepool03",
      epoch: 1,
      sequence: 2,
      revision: 2,
      status: "running",
      goal: "A fan app for Star wars fans",
      cwd,
      gitCommonDir: path.join(cwd, ".git"),
      packId: pack.pack.id,
      packDigest: pack.digest,
      assembly,
      plan,
      commandIds: ["cmd_accept_plan_retry"],
      sourceWorkspaceId: null,
      executionWorkspaceId: "wks_livepool03",
      linkedFromFactoryId: null,
      recoveryTier: "local_only",
    };
    const statuses: Array<{ status: string; reason: string }> = [];
    const service = {
      async ledger() {
        return ledger;
      },
      async updateStatus(_factoryId: string, status: string, reason: string) {
        statuses.push({ status, reason });
        return {} as FactorySnapshot;
      },
    } as unknown as FactoryService;

    const started = await startDispatch({
      service,
      factoryId: ledger.factoryId,
      cwd,
      host: new CompletingHost(),
      pack,
      openkals: {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "codex",
                status: "ready",
                enabled: true,
                models: [{ id: "gpt-5.5" }],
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
                providerId: "codex",
                status: "available",
                windows: [{ id: "session", remainingPct: 0, usedPct: 100 }],
              },
              {
                providerId: "claude",
                status: "available",
                windows: [{ id: "session", remainingPct: 0, usedPct: 100 }],
              },
            ],
          }),
        },
      } as never,
    });

    expect("handle" in started).toBe(false);
    expect(statuses).toContainEqual({
      status: "waiting_for_provider",
      reason: "provider_preflight",
    });
    expect(started.overlay.pendingDecision?.question).toBe("Provider usage limit reached.");
  });
});
