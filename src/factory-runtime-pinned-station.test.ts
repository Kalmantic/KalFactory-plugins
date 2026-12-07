import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, describe, expect, test } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import { compileStationGraph } from "./engine/compile-graph.shared";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "./engine/native-checkpoint-io.server";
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
import { projectRunHealth } from "./medic/run-health.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";

// A station switched to a provider is pinned to it. These cover the run that had nowhere to go:
// Factory Medic moved a failed station to a provider the run did not launch with, the pin kept it
// there, and neither the Factory's retry, Recover nor Medic could move it again.

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const WORKSPACE_ID = "wks_pinned_station";
/** A provider the plugin supports but the run's launch-time class map does not name. */
const LATER_PROVIDER = "agy/gemini-3-pro";
const LATER_CLASS = "google-antigravity";
const POOL = ["codex/gpt-5.4", "claude/opus", "claude/sonnet", "opencode/default"] as const;
const BINDINGS = [
  { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
  { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
  { provider: "claude/sonnet", independenceClass: "anthropic-claude", healthy: true },
  { provider: "opencode/default", independenceClass: "opencode-agent", healthy: true },
];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function providerSwitchRequestDigest(input: {
  stationId: string;
  expectedGeneration: number;
  expectedActivityRevision: number;
  provider: string;
}) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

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
    if (!agent) throw new Error(`Unknown agent ${id}`);
    return agent;
  }
}

/** The selected host: it knows the run's workspace and lists ready providers. */
function hostApi(cwd: string): openKalsApi {
  return {
    workspaces: {
      ref(id: string) {
        return id === WORKSPACE_ID
          ? {
              async refresh() {
                return { workspaceDirectory: cwd };
              },
            }
          : undefined;
      },
    },
    providers: {
      async snapshot() {
        return {
          entries: [
            {
              provider: "claude",
              status: "ready",
              enabled: true,
              models: [{ id: "opus" }, { id: "sonnet" }],
            },
          ],
        };
      },
    },
  } as unknown as openKalsApi;
}

/**
 * A run waiting for a provider whose Checker failed. With `pin`, the Checker was switched to
 * `LATER_PROVIDER` by `pin.commandId` and pinned there; without it, the Checker failed on its
 * planned provider.
 */
async function waitingRun(input: { pin?: { commandId: string }; bind?: boolean }) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-pinned-station-"));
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
    providerPool: [...POOL],
    // Frozen at launch, before the later provider existed.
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
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "pinned-station-fixture" });
  const formed = await service.start({
    cwd,
    goal: "Keep the captured product and finish independent review",
    packId: "pull-request.v1",
    assembly,
    bindings: BINDINGS,
  });
  if (input.bind) await service.bindExecutionWorkspace(formed.factoryId, WORKSPACE_ID);
  await service.updateStatus(formed.factoryId, "waiting_for_provider", "waiting_for_provider");
  const ledger = await service.ledger(formed.factoryId);
  const graph = compileStationGraph(ledger.plan!.stations);
  const author = ledger.plan!.stations.find((station) => station.role === "implementation")!;
  const checker = ledger.plan!.stations.find(
    (station) => station.reviewsOutput === "implementation",
  )!;
  const checkerProvider = input.pin ? LATER_PROVIDER : checker.provider;
  const checkpoint: NativeCheckpoint = {
    factoryId: formed.factoryId,
    epoch: ledger.epoch,
    revision: 9,
    assembly: ledger.assembly,
    plan: ledger.plan!,
    goal: ledger.goal,
    cwd,
    commandIds: input.pin ? [input.pin.commandId] : [],
    providerSwitchReceipts: input.pin
      ? [
          {
            commandId: input.pin.commandId,
            requestDigest: providerSwitchRequestDigest({
              stationId: checker.stationId,
              expectedGeneration: 3,
              expectedActivityRevision: 7,
              provider: LATER_PROVIDER,
            }),
            resultingRevision: 8,
          },
        ]
      : [],
    engineFacts: ["checkpointed"],
    tasks: ledger.plan!.stations.map((station) => {
      const failed = station.stationId === checker.stationId;
      const completed = station.stationId === author.stationId;
      return {
        id: station.stationId,
        role: station.role,
        sourceRole: station.sourceRole,
        name: station.name,
        instructions: station.instructions,
        skillId: station.skillId,
        provider: failed ? checkerProvider : station.provider,
        independenceClass: failed && input.pin ? LATER_CLASS : station.independenceClass,
        providerPin: failed && input.pin ? "required" : station.providerPin,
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
              message: "The provider could not complete this station.",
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
    category: "model_unavailable",
    detail: "The selected model is not available for this provider account.",
    retryAt: null,
    retryHint: null,
    attempts: [],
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
    root: factoryRoot(gitCommonDir, formed.factoryId),
    revision: ledger.revision,
    checker,
  };
}

async function ledgerCommandIds(root: string): Promise<string[]> {
  const events = (await readFile(path.join(root, "events.ndjson"), "utf8")).trim().split("\n");
  return events
    .map((line) => JSON.parse(line) as { idempotencyKey: string })
    .map((event) => {
      return event.idempotencyKey;
    });
}

describe("A station pinned to a provider that cannot run", () => {
  test("a station Medic moved to a provider the run did not launch with stays a known, failed station", async () => {
    const run = await waitingRun({ pin: { commandId: "cmd_medic_switch_provider_1" } });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [],
    });
    try {
      const snapshot = await runtime.snapshot({ cwd: run.cwd, factoryId: run.factoryId });
      expect(snapshot.status).toBe("waiting_for_provider");
      expect(snapshot.error ?? "").not.toMatch(/does not match this Factory/);
      expect(snapshot.watch.tasks.find((task) => task.id === run.checker.stationId)?.status).toBe(
        "failed",
      );
      // What factory.run.health hands Medic: the failure names the station it can heal.
      const health = projectRunHealth({
        snapshot,
        controls: [],
        providerOptions: [],
        observedAt: new Date().toISOString(),
      });
      expect(health.failure?.stationId).toBe(run.checker.stationId);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("Recover moves a station Medic pinned to a ready provider and drops Medic's pin", async () => {
    const run = await waitingRun({ pin: { commandId: "cmd_medic_switch_provider_1" } });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [],
    });
    try {
      await runtime.command({
        cwd: run.cwd,
        factoryId: run.factoryId,
        command: { id: "cmd_recover_pinned", expectedRevision: run.revision, kind: "recover" },
      });
      expect(
        (await ledgerCommandIds(run.root)).filter((key) => key.startsWith("dispatch_accepted:")),
      ).toHaveLength(1);
      const checkpoint = (await loadNativeCheckpoint(run.root))!;
      const checker = checkpoint.tasks.find((task) => task.id === run.checker.stationId)!;
      // The first ready provider in the Factory's order that keeps the Checker independent of the
      // Maker's class, with the station's planned pin back.
      expect(run.checker.providerPin).toBe("preferred");
      expect(checker).toMatchObject({
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
      });
      expect(
        checkpoint.providerSwitchReceipts?.some(
          (receipt) =>
            receipt.commandId.startsWith("factory_auto_switch|") &&
            receipt.commandId.includes(LATER_PROVIDER),
        ),
      ).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("Recover says plainly that only you can move a station you pinned to a provider that is not ready", async () => {
    const run = await waitingRun({ pin: { commandId: "switch-checker-by-you" } });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [],
    });
    try {
      const before = await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8");
      const recovered = await runtime.command({
        cwd: run.cwd,
        factoryId: run.factoryId,
        command: { id: "cmd_recover_yours", expectedRevision: run.revision, kind: "recover" },
      });
      // The station as the Floor names it.
      const label = recovered.watch.tasks.find((task) => task.id === run.checker.stationId)!.label;
      expect(recovered.status).toBe("waiting_for_provider");
      expect(recovered.error).toBe(
        `${label} is pinned to ${LATER_PROVIDER}, which is not ready. Only you can change that: switch ${label} to another provider, or get ${LATER_PROVIDER} ready and Retry.`,
      );
      // Nothing was dispatched and the saved progress is untouched.
      expect(await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8")).toBe(before);
      expect(
        (await ledgerCommandIds(run.root)).filter((key) => key.startsWith("dispatch_accepted:")),
      ).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("a ready model in the same family cannot replace an unavailable user pin", async () => {
    const run = await waitingRun({ pin: { commandId: "switch-checker-by-you" } });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      skipLiveModes: true,
      automaticRetryDelaysMs: [],
      bindings: [
        ...BINDINGS,
        { provider: "agy/gemini-3-flash", independenceClass: LATER_CLASS, healthy: true },
      ],
    });
    try {
      const before = await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8");
      const recovered = await runtime.command({
        cwd: run.cwd,
        factoryId: run.factoryId,
        command: { id: "cmd_recover_same_family", expectedRevision: run.revision, kind: "recover" },
      });
      expect(recovered.status).toBe("waiting_for_provider");
      expect(recovered.error).toContain(`is pinned to ${LATER_PROVIDER}`);
      expect(await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8")).toBe(before);
      expect(
        (await ledgerCommandIds(run.root)).filter((key) => key.startsWith("dispatch_accepted:")),
      ).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("Medic's provider switch moves a failed station without pinning it", async () => {
    const run = await waitingRun({ bind: true });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      openkals: hostApi(run.cwd),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [],
    });
    try {
      const switched = await runtime.stationControl({
        cwd: run.cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: run.factoryId,
        command: {
          id: "cmd_medic_switch_provider_2",
          kind: "switch_provider",
          stationId: run.checker.stationId,
          expectedGeneration: 3,
          expectedActivityRevision: 9,
          provider: "claude/sonnet",
        },
      });
      expect(
        switched.controls.find((control) => control.stationId === run.checker.stationId),
      ).toMatchObject({ provider: "claude/sonnet", status: "failed" });
      const checker = (await loadNativeCheckpoint(run.root))!.tasks.find(
        (task) => task.id === run.checker.stationId,
      )!;
      expect(run.checker.providerPin).toBe("preferred");
      expect(checker).toMatchObject({
        provider: "claude/sonnet",
        providerPin: "preferred",
        freshSession: true,
      });
      // The run still reads its own checkpoint: the station stays controllable.
      const controls = await runtime.stationControls({
        cwd: run.cwd,
        workspaceId: WORKSPACE_ID,
        factoryId: run.factoryId,
      });
      expect(controls.controls.map((control) => control.stationId)).toEqual([
        run.checker.stationId,
      ]);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("Medic may not move a station you pinned", async () => {
    const run = await waitingRun({ pin: { commandId: "switch-checker-by-you" }, bind: true });
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      openkals: hostApi(run.cwd),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [],
    });
    try {
      const before = await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8");
      await expect(
        runtime.stationControl({
          cwd: run.cwd,
          workspaceId: WORKSPACE_ID,
          factoryId: run.factoryId,
          command: {
            id: "cmd_medic_switch_provider_3",
            kind: "switch_provider",
            stationId: run.checker.stationId,
            expectedGeneration: 3,
            expectedActivityRevision: 9,
            provider: "claude/sonnet",
          },
        }),
      ).rejects.toMatchObject({ code: "station_pinned_by_you" });
      expect(await readFile(path.join(run.root, "engine-checkpoint.json"), "utf8")).toBe(before);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);
});

describe("A run found waiting for a provider", () => {
  test("a run left waiting long ago does not retry itself when read", async () => {
    const run = await waitingRun({});
    const checkpoint = (await loadNativeCheckpoint(run.root))!;
    checkpoint.assembly.executionPolicyVersion = 1;
    checkpoint.assembly.limits.maxWallTimeMinutes = 180;
    persistNativeCheckpointSync(run.root, checkpoint);
    const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    await utimes(path.join(run.root, "engine-checkpoint.json"), old, old);
    const host = new RecordingHost();
    const diag: string[] = [];
    const runtime = createFactoryRuntime({
      host,
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [10],
      logDiag: (line) => diag.push(line),
    });
    try {
      const snapshot = await runtime.snapshot({ cwd: run.cwd, factoryId: run.factoryId });
      expect(snapshot.status).toBe("waiting_for_provider");
      // The try comes due, finds the run was left, and stands down.
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !diag.some((line) => line.includes('"reason":"left"'))) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(diag.filter((line) => line.includes('"event":"automatic_retry"'))).toEqual([
        expect.stringContaining('"reason":"left"'),
      ]);
      expect(host.creates).toEqual([]);
      expect(
        (await ledgerCommandIds(run.root)).filter((id) => id.startsWith("cmd_accept_plan_")),
      ).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);

  test("an unlimited run waiting since yesterday retries on its pinned provider", async () => {
    const run = await waitingRun({});
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    await utimes(path.join(run.root, "engine-checkpoint.json"), old, old);
    const runtime = createFactoryRuntime({
      host: new RecordingHost(),
      skipLiveModes: true,
      bindings: BINDINGS,
      automaticRetryDelaysMs: [10],
    });
    try {
      await runtime.snapshot({ cwd: run.cwd, factoryId: run.factoryId });
      const deadline = Date.now() + 10_000;
      let retried: string[] = [];
      while (Date.now() < deadline && retried.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        retried = (await ledgerCommandIds(run.root)).filter((id) =>
          id.startsWith("cmd_accept_plan_"),
        );
      }
      expect(retried).toEqual([`cmd_accept_plan_${run.factoryId}_${String(run.revision)}`]);
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);
});
