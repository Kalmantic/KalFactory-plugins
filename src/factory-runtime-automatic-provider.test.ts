import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "./engine/native-checkpoint-io.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { waitingForProviderDecision } from "./governor/decisions.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

function providerSwitchRequestDigest(input: {
  stationId: string;
  expectedGeneration: number;
  expectedActivityRevision: number;
  provider: string;
}) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

class RecordingAgent implements HostedAgent {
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
    return {
      status: "idle",
      error: null,
      lastMessage: '{"verdict":"accept","blocking":[]}',
      usage: null,
    };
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

class RecordingHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  private nextId = 1;
  private readonly agents = new Map<string, RecordingAgent>();
  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new RecordingAgent(id, request);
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

async function waitingProviderFixture(pinnedByUser = false) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-auto-provider-"));
  roots.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
    { cwd },
  );
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus", "claude/sonnet", "opencode/default"],
    resolvedProviderClasses: {
      codex: "openai-codex",
      claude: "anthropic-claude",
      opencode: "opencode-agent",
    },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "auto-provider-fixture" });
  const formed = await service.start({
    cwd,
    goal: "Keep the captured product and finish independent review",
    packId: "pull-request.v1",
    assembly,
    bindings: [
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "claude/sonnet", independenceClass: "anthropic-claude", healthy: true },
      { provider: "opencode/default", independenceClass: "opencode-agent", healthy: true },
    ],
  });
  await service.updateStatus(formed.factoryId, "waiting_for_provider", "waiting_for_provider");
  const ledger = await service.ledger(formed.factoryId);
  const graph = compileStationGraph(ledger.plan!.stations);
  const author = ledger.plan!.stations.find((station) => station.role === "implementation")!;
  const reviewer = ledger.plan!.stations.find(
    (station) => station.reviewsOutput === "implementation",
  )!;
  const manualSwitchCommandId = "switch-reviewer-to-claude";
  const checkpoint: NativeCheckpoint = {
    factoryId: formed.factoryId,
    epoch: ledger.epoch,
    revision: 9,
    assembly: ledger.assembly,
    plan: ledger.plan!,
    goal: ledger.goal,
    cwd,
    commandIds: pinnedByUser ? [manualSwitchCommandId] : [],
    providerSwitchReceipts: pinnedByUser
      ? [
          {
            commandId: manualSwitchCommandId,
            requestDigest: providerSwitchRequestDigest({
              stationId: reviewer.stationId,
              expectedGeneration: 3,
              expectedActivityRevision: 7,
              provider: "claude/opus",
            }),
            resultingRevision: 8,
          },
        ]
      : [],
    engineFacts: ["checkpointed"],
    tasks: ledger.plan!.stations.map((station) => {
      const failed = station.stationId === reviewer.stationId;
      const completed = station.stationId === author.stationId;
      return {
        id: station.stationId,
        role: station.role,
        sourceRole: station.sourceRole,
        name: station.name,
        instructions: station.instructions,
        skillId: station.skillId,
        provider: failed ? "claude/opus" : station.provider,
        independenceClass: failed ? "anthropic-claude" : station.independenceClass,
        providerPin: failed ? (pinnedByUser ? "required" : "preferred") : station.providerPin,
        authority: station.authority,
        parallelizable: station.parallelizable,
        dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
        status: failed ? "failed" : "completed",
        generation: failed ? 3 : 1,
        attempts: 1,
        lastRawText: failed
          ? JSON.stringify({
              ok: false,
              code: "waiting_for_provider",
              message: "Required provider binding claude/opus is unavailable",
            })
          : undefined,
        resolvedBinding: completed
          ? {
              provider: "codex/gpt-5.4",
              independenceClass: "openai-codex",
              agentId: "agent_author",
              generation: 1,
            }
          : undefined,
      };
    }),
  };
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), checkpoint);
  const decision = waitingForProviderDecision({
    category: "quota",
    detail: "The provider usage limit was reached.",
    retryAt: null,
    retryHint: null,
    attempts: [
      {
        binding: "claude/opus",
        category: "quota",
        detail: "The provider usage limit was reached.",
        retryAt: null,
        retryHint: null,
      },
    ],
  });
  await writeFloorOverlay(
    cwd,
    {
      factoryId: formed.factoryId,
      error: decision.question,
      pendingDecision: decision,
      receipts: emptyReceipts(),
    },
    formed.factoryId,
  );
  await service.shutdown();
  return {
    cwd,
    factoryId: formed.factoryId,
    gitCommonDir,
    ledger,
    reviewerId: reviewer.stationId,
  };
}

async function expectReviewerSwitchedWithinClaude(input: {
  cwd: string;
  factoryId: string;
  gitCommonDir: string;
  reviewerId: string;
  revision: number;
  kind: "recover" | "accept_plan";
}): Promise<void> {
  const host = new RecordingHost();
  const runtime = createFactoryRuntime({
    host,
    skipLiveModes: true,
    bindings: [
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "claude/sonnet", independenceClass: "anthropic-claude", healthy: true },
      { provider: "opencode/default", independenceClass: "opencode-agent", healthy: true },
    ],
  });
  try {
    const result = await runtime.command({
      cwd: input.cwd,
      factoryId: input.factoryId,
      command: {
        id: `cmd_${input.kind}_${input.factoryId}`,
        expectedRevision: input.revision,
        kind: input.kind,
      },
    });
    expect(result.factoryId).toBe(input.factoryId);
    const checkpoint = (await loadNativeCheckpoint(
      factoryRoot(input.gitCommonDir, input.factoryId),
    ))!;
    expect(checkpoint.tasks.find((task) => task.id === input.reviewerId)).toMatchObject({
      provider: "claude/sonnet",
      independenceClass: "anthropic-claude",
      providerPin: "preferred",
      freshSession: true,
    });
    expect(
      checkpoint.providerSwitchReceipts?.some((receipt) =>
        receipt.commandId.includes("claude/sonnet"),
      ),
    ).toBe(true);
    expect(result.status).toBe("running");
    expect(result.error ?? "").not.toMatch(/Switch its provider|Choose a supported provider/i);
    expect(checkpoint.tasks.find((task) => task.id === input.reviewerId)?.provider).not.toBe(
      "claude/opus",
    );
  } finally {
    await runtime.shutdown();
  }
}

describe("Factory automatic provider recovery", () => {
  test.each(["recover", "accept_plan"] as const)(
    "%s retries a user-pinned model without silently switching within its family",
    async (kind) => {
      const fixture = await waitingProviderFixture(true);
      const host = new RecordingHost();
      const runtime = createFactoryRuntime({
        host,
        skipLiveModes: true,
        automaticRetryDelaysMs: [],
        bindings: [
          { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
          { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
          { provider: "claude/sonnet", independenceClass: "anthropic-claude", healthy: true },
        ],
      });
      try {
        await runtime.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: { id: `cmd_pinned_${kind}`, expectedRevision: fixture.ledger.revision, kind },
        });
        const checkpoint = (await loadNativeCheckpoint(
          factoryRoot(fixture.gitCommonDir, fixture.factoryId),
        ))!;
        expect(checkpoint.tasks.find((task) => task.id === fixture.reviewerId)).toMatchObject({
          provider: "claude/opus",
          providerPin: "required",
          independenceClass: "anthropic-claude",
        });
        expect(checkpoint.providerSwitchReceipts).toHaveLength(1);
        expect(checkpoint.providerSwitchReceipts![0]!.commandId).toBe("switch-reviewer-to-claude");
        expect(host.creates.filter((create) => create.provider === "claude/sonnet")).toEqual([]);
      } finally {
        await runtime.shutdown();
      }
    },
    20_000,
  );

  test("Recover selects the next eligible host without a user provider switch", async () => {
    const fixture = await waitingProviderFixture();
    await expectReviewerSwitchedWithinClaude({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      gitCommonDir: fixture.gitCommonDir,
      reviewerId: fixture.reviewerId,
      revision: fixture.ledger.revision,
      kind: "recover",
    });
  }, 20_000);

  test("Floor Retry accept_plan still switches hosts after status becomes running", async () => {
    // Strip Retry maps to accept_plan, which persists status running before
    // dispatchAccepted. Recovery must honor priorStatus or FightAging-class
    // Retry sticks on the exhausted host.
    const fixture = await waitingProviderFixture();
    await expectReviewerSwitchedWithinClaude({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      gitCommonDir: fixture.gitCommonDir,
      reviewerId: fixture.reviewerId,
      revision: fixture.ledger.revision,
      kind: "accept_plan",
    });
  }, 20_000);
});
