import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, describe, expect, test } from "vitest";
import { appMakerCheckerPreset } from "./assemblies/presets.shared";
import type { FactoryCommand } from "./contracts.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import type {
  AgentHost,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import {
  APPROVED_INTENT_FILE,
  CANONICAL_INTENT_RELATIVE,
  intentContractDigest,
  loadApprovedIntent,
  pinApprovedIntent,
} from "./execution/approved-intent.server";
import { createFactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory, replayEvents } from "./recovery/local-fs.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { compileFactoryTemplate } from "./templates/compiler.server";
import { TEMPLATE_SNAPSHOT_FILE } from "./templates/snapshot.server";
import { replacementRunCommand } from "./factory-resume.shared";
import { FACTORY_LABEL_FACTORY_ID } from "./recovery/ledger-state.shared";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function repairCommand(
  id: string,
  expectedRevision: number,
  expectedActivityRevision = 41,
): FactoryCommand {
  return { id, kind: "start_repair", expectedRevision, expectedActivityRevision };
}

function bindWorkspace(
  runtime: ReturnType<typeof createFactoryRuntime>,
  workspaceDirectory: string,
  observedAgents: () => Promise<HostedAgentSnapshot[]> = async () => [],
) {
  const created: Parameters<AgentHost["create"]>[0][] = [];
  runtime.withHost({
    workspaces: {
      ref() {
        return {
          async refresh() {
            return { workspaceDirectory };
          },
        };
      },
    },
    agents: {
      async listHistory() {
        const agents = await observedAgents();
        return {
          entries: agents.map((agent) => ({
            agent: {
              ...agent,
              provider: agent.provider.split("/")[0],
              model: agent.provider.slice(agent.provider.indexOf("/") + 1),
              persistence: {
                metadata: {
                  ...(agent.workerCleanupUnconfirmed ? { runtimeCleanupUnconfirmed: true } : {}),
                  ...(agent.nativeGoalUnsettled ? { factoryNativeGoalUnsettled: true } : {}),
                },
              },
            },
          })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      async list() {
        return { entries: [] };
      },
      async create(request: Parameters<AgentHost["create"]>[0]) {
        created.push(request);
        throw new Error("Opening a repair request must not dispatch an agent");
      },
    },
  } as unknown as openKalsApi);
  return created;
}

async function persistedState(gitCommonDir: string, factoryId: string) {
  const loaded = await loadFactory(gitCommonDir, factoryId);
  if (loaded.health !== "valid" || !loaded.snapshot) {
    throw new Error(`Expected valid Factory ${factoryId}`);
  }
  return replayEvents(loaded.snapshot, loaded.events) ?? loaded.snapshot;
}

async function fixture(options: { exhausted?: boolean } = {}) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-repair-run-"));
  roots.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "repair run fixture\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
    { cwd },
  );

  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const bindings = [
    {
      provider: "codex/gpt-5.4" as const,
      independenceClass: "openai-codex",
      healthy: true,
    },
    {
      provider: "claude/opus" as const,
      independenceClass: "anthropic-claude",
      healthy: true,
    },
  ];
  const assembly = appMakerCheckerPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: bindings.map((binding) => binding.provider),
    resolvedProviderClasses: {
      codex: "openai-codex",
      claude: "anthropic-claude",
    },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const compiled = compileFactoryTemplate({
    template: APP_MAKER_CHECKER_TEMPLATE,
    pack: pack.pack,
    assembly,
    bindings,
  });
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "repair-fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_repair_fixture",
    goal: "Keep the todo app working and safe for malformed URLs",
    packId: pack.pack.id,
    assembly,
    bindings,
    planOverride: compiled.plan,
    template: APP_MAKER_CHECKER_TEMPLATE,
  });
  const intent = {
    revision: 1,
    originalGoal: "Keep the todo app working and safe for malformed URLs",
    outcomes: [
      {
        id: "safe_url",
        statement: "Malformed URLs return a controlled error without crashing the app.",
        observableEvidence:
          "An invalid encoded request returns 4xx and the next health request succeeds.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: formed.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  await service.updateStatus(formed.factoryId, "needs_attention", "fixture_failed");
  const ledger = await service.ledger(formed.factoryId);
  const graph = compileStationGraph(ledger.plan!.stations);
  const reviewerPlan = ledger.plan!.stations.find((station) => Boolean(station.reviewsOutput));
  if (!reviewerPlan?.reviewsOutput) throw new Error("Expected an app Checker");
  const authorPlan = ledger.plan!.stations.find(
    (station) =>
      station.role === reviewerPlan.reviewsOutput &&
      graph
        .find((node) => node.id === reviewerPlan.stationId)
        ?.dependsOn.includes(station.stationId),
  );
  if (!authorPlan) throw new Error("Expected the Checker's direct Maker dependency");

  const checkpoint: NativeCheckpoint = {
    factoryId: formed.factoryId,
    epoch: ledger.epoch,
    revision: 41,
    assembly: ledger.assembly,
    plan: ledger.plan!,
    goal: ledger.goal,
    cwd,
    commandIds: [],
    engineFacts: ["completed"],
    tasks: ledger.plan!.stations.map((station) => ({
      id: station.stationId,
      name: station.name,
      instructions: station.instructions,
      role: station.role,
      sourceRole: station.sourceRole,
      skillId: station.skillId,
      provider: station.provider,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
      status:
        station.stationId === reviewerPlan.stationId
          ? "failed"
          : station.stationId === authorPlan.stationId
            ? "completed"
            : "canceled",
      generation: station.stationId === reviewerPlan.stationId ? 9 : 4,
      attempts:
        station.stationId === authorPlan.stationId
          ? options.exhausted === false
            ? 1
            : ledger.assembly.limits.maxGenerationsPerRole
          : 1,
      ...(station.stationId === reviewerPlan.stationId
        ? {
            lastResultGeneration: 9,
            lastRawText:
              options.exhausted === false
                ? undefined
                : JSON.stringify({
                    verdict: "reject",
                    blocking: ["Malformed URL crashes the server"],
                    nonBlocking: [],
                  }),
            resolvedBinding: {
              provider: "claude/opus" as const,
              independenceClass: "anthropic-claude",
              agentId: "agent_repair_checker",
              generation: 9,
            },
          }
        : {}),
    })),
  };
  const root = factoryRoot(gitCommonDir, formed.factoryId);
  persistNativeCheckpointSync(root, checkpoint);
  await service.shutdown();
  return {
    cwd,
    gitCommonDir,
    factoryId: formed.factoryId,
    ledger,
    checkpoint,
    checkpointPath: path.join(root, "engine-checkpoint.json"),
    templatePath: path.join(root, TEMPLATE_SNAPSHOT_FILE),
    intentPath: path.join(root, APPROVED_INTENT_FILE),
    intent,
  };
}

describe("Factory exhausted-review repair run", () => {
  test("opens one non-dispatched linked repair for an exhausted review and replays a lost response", async () => {
    const source = await fixture();
    const checkpointBefore = await readFile(source.checkpointPath);
    const templateBefore = await readFile(source.templatePath);
    const intentBefore = await readFile(source.intentPath);
    const unapprovedDraft = "Unapproved draft must not be materialized during review.\n";
    await writeFile(path.join(source.cwd, CANONICAL_INTENT_RELATIVE), unapprovedDraft);
    const command = repairCommand("repair-malformed-url", source.ledger.revision);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(runtime, source.cwd);
    let childId: string;
    try {
      const child = await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
        command,
      });
      childId = child.factoryId;
      expect(child).toMatchObject({
        status: "forming",
        linkedFromFactoryId: source.factoryId,
        pendingDecision: { id: "accept_plan" },
        receipts: emptyReceipts(),
      });
      expect(child.goal).toContain(source.ledger.goal);
      expect(child.goal).toContain("Malformed URL crashes the server");
      expect(await loadApprovedIntent({ cwd: source.cwd, factoryId: childId })).toEqual({
        schemaVersion: 1,
        factoryId: childId,
        intent: source.intent,
        digest: intentContractDigest(source.intent),
      });
      expect(await readFile(source.intentPath)).toEqual(intentBefore);
      expect(await readFile(path.join(source.cwd, CANONICAL_INTENT_RELATIVE), "utf8")).toBe(
        unapprovedDraft,
      );
      const persistedChild = await persistedState(source.gitCommonDir, childId);
      expect(persistedChild.plan).toEqual(source.ledger.plan);
      expect(persistedChild.assembly).toEqual(source.ledger.assembly);
      expect(persistedChild.cwd).toBe(source.cwd);
      expect(persistedChild.executionWorkspaceId).toBe("wks_repair_fixture");
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
      expect(
        JSON.parse(
          await readFile(
            path.join(factoryRoot(source.gitCommonDir, childId), TEMPLATE_SNAPSHOT_FILE),
            "utf8",
          ),
        ),
      ).toEqual(JSON.parse(templateBefore.toString("utf8")));
      expect(created).toEqual([]);
      // Simulate the persisted child/consumed parent command left by the old handoff.
      // Replaying must heal only this missing metadata, without another child.
      await rm(path.join(factoryRoot(source.gitCommonDir, childId), APPROVED_INTENT_FILE));
    } finally {
      await runtime.shutdown();
    }

    const reopened = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const reopenedCreated = bindWorkspace(reopened, source.cwd);
    try {
      const replayed = await reopened.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
        command,
      });
      expect(replayed.factoryId).toBe(childId!);
      expect(await loadApprovedIntent({ cwd: source.cwd, factoryId: childId! })).toEqual({
        schemaVersion: 1,
        factoryId: childId!,
        intent: source.intent,
        digest: intentContractDigest(source.intent),
      });
      expect(await readFile(source.intentPath)).toEqual(intentBefore);
      expect(await readFile(path.join(source.cwd, CANONICAL_INTENT_RELATIVE), "utf8")).toBe(
        unapprovedDraft,
      );
      expect(
        (await reopened.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toHaveLength(2);
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
      expect(reopenedCreated).toEqual([]);
    } finally {
      await reopened.shutdown();
    }
  });

  test.each(["missing", "malformed", "wrong-factory", "wrong-digest"] as const)(
    "refuses a %s parent intent without creating a child or consuming the request",
    async (damage) => {
      const source = await fixture();
      const original = await readFile(source.intentPath, "utf8");
      if (damage === "missing") await rm(source.intentPath);
      else if (damage === "malformed") await writeFile(source.intentPath, "{broken");
      else {
        const record = JSON.parse(original);
        if (damage === "wrong-factory") record.factoryId = "factory_wrongparent";
        else record.digest = `sha256:${"0".repeat(64)}`;
        await writeFile(source.intentPath, JSON.stringify(record));
      }
      const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
      const created = bindWorkspace(runtime, source.cwd);
      try {
        await expect(
          runtime.command({
            cwd: source.cwd,
            workspaceId: "wks_repair_fixture",
            factoryId: source.factoryId,
            command: repairCommand(`repair-intent-${damage}`, source.ledger.revision),
          }),
        ).rejects.toMatchObject({ code: "approved_intent_required" });
        expect(
          (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
            .factoryIds,
        ).toEqual([source.factoryId]);
        expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual(
          [],
        );
        expect(created).toEqual([]);
      } finally {
        await runtime.shutdown();
      }
    },
  );

  test("explicitly starting a linked repair reaches the Maker with the reviewed intent", async () => {
    const source = await fixture();
    const created: Parameters<AgentHost["create"]>[0][] = [];
    const agents = new Map<string, HostedAgent>();
    const snapshots = new Map<string, HostedAgentSnapshot>();
    const host: AgentHost = {
      async create(request) {
        created.push(request);
        const id = `repair-worker-${created.length}`;
        const snapshot: HostedAgentSnapshot = {
          id,
          status: "idle",
          provider: request.provider,
          labels: request.labels,
          attentionReason: null,
        };
        snapshots.set(id, snapshot);
        let finish: ((result: AgentTurnResult) => void) | undefined;
        const done = new Promise<AgentTurnResult>((resolve) => {
          finish = resolve;
        });
        const cancel = async () => {
          snapshot.status = "closed";
          finish?.({
            status: "error",
            error: "Stopped by the test",
            lastMessage: null,
            usage: null,
          });
        };
        const agent: HostedAgent = {
          id,
          async send() {
            snapshot.status = "running";
          },
          async waitForFinish() {
            return done;
          },
          cancel,
          archive: cancel,
          async refresh() {
            return snapshot;
          },
          current() {
            return snapshot;
          },
        };
        agents.set(id, agent);
        return agent;
      },
      async list() {
        return [...snapshots.values()];
      },
      ref(id) {
        const agent = agents.get(id);
        if (!agent) throw new Error(`Unknown test worker ${id}`);
        return agent;
      },
    };
    const runtime = createFactoryRuntime({
      host,
      skipLiveModes: true,
      bindings: [],
      stationTimeoutMs: 10_000,
      openkals: {
        workspaces: {
          ref() {
            return {
              async refresh() {
                return { workspaceDirectory: source.cwd };
              },
            };
          },
        },
      } as unknown as openKalsApi,
    });
    try {
      const child = await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
        command: repairCommand("repair-start-worker", source.ledger.revision),
      });
      expect(created).toEqual([]);
      await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: child.factoryId,
        command: { id: "approve-repair", kind: "accept_plan", expectedRevision: child.revision },
      });
      await expect.poll(() => created.length, { timeout: 3_000 }).toBe(1);
      const current = await runtime.snapshot({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: child.factoryId,
      });
      expect(current.error).toBeNull();
      expect(created[0]?.workspaceId).toBe("wks_repair_fixture");
      expect(
        JSON.parse(await readFile(path.join(created[0]!.cwd, CANONICAL_INTENT_RELATIVE), "utf8")),
      ).toEqual(source.intent);
      expect(await readFile(source.intentPath, "utf8")).toContain(source.factoryId);
      await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: child.factoryId,
        command: { id: "stop-repair-worker", kind: "archive", expectedRevision: current.revision },
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("rejects a stale repair command without creating a child or changing the parent checkpoint", async () => {
    const source = await fixture();
    const checkpointBefore = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(runtime, source.cwd);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: repairCommand("stale-repair", source.ledger.revision - 1),
        }),
      ).rejects.toMatchObject({ code: "stale_revision" });
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toEqual([source.factoryId]);
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test.each([
    {
      name: "missing",
      command: (revision: number): FactoryCommand => ({
        id: "missing-activity-repair",
        kind: "start_repair",
        expectedRevision: revision,
      }),
      code: "activity_revision_required",
    },
    {
      name: "stale",
      command: (revision: number) => repairCommand("stale-activity-repair", revision, 40),
      code: "stale_activity",
    },
  ])("rejects a $name activity revision without creating a child", async ({ command, code }) => {
    const source = await fixture();
    const checkpointBefore = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(runtime, source.cwd);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: command(source.ledger.revision),
        }),
      ).rejects.toMatchObject({ code });
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toEqual([source.factoryId]);
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
    } finally {
      await runtime.shutdown();
    }
  });

  test("does not offer a repair child for a provider-only station failure", async () => {
    const source = await fixture({ exhausted: false });
    const checkpointBefore = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(runtime, source.cwd);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: repairCommand("provider-is-not-review", source.ledger.revision),
        }),
      ).rejects.toMatchObject({ code: "review_exhausted_not_available" });
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toEqual([source.factoryId]);
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("retains an exhausted repair decision across Stop and a fresh runtime", async () => {
    const source = await fixture();
    const first = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(first, source.cwd);
    const archived = await first.command({
      cwd: source.cwd,
      workspaceId: "wks_repair_fixture",
      factoryId: source.factoryId,
      command: {
        id: "stop-before-repair",
        kind: "archive",
        expectedRevision: source.ledger.revision,
      },
    });
    expect(archived).toMatchObject({
      status: "archived",
      pendingDecision: { id: "review_exhausted" },
    });
    await first.shutdown();
    const checkpointBefore = await readFile(source.checkpointPath);

    const reopened = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(reopened, source.cwd);
    try {
      const stopped = await reopened.snapshot({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
      });
      expect(stopped).toMatchObject({
        status: "archived",
        pendingDecision: { id: "review_exhausted" },
      });
      const child = await reopened.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
        command: repairCommand("repair-after-reopen", stopped.revision),
      });
      expect(child).toMatchObject({
        status: "forming",
        linkedFromFactoryId: source.factoryId,
        pendingDecision: { id: "accept_plan" },
      });
      expect(child.goal).toContain("Malformed URL crashes the server");
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
      expect(created).toEqual([]);
    } finally {
      await reopened.shutdown();
    }
  });

  test("rejects a repair request supplied from a different workspace directory", async () => {
    const source = await fixture();
    const other = await mkdtemp(path.join(tmpdir(), "factory-repair-wrong-workspace-"));
    roots.push(other);
    const checkpointBefore = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(runtime, other);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: repairCommand("wrong-workspace-repair", source.ledger.revision),
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
      expect(await readFile(source.checkpointPath)).toEqual(checkpointBefore);
    } finally {
      await runtime.shutdown();
    }
  });
});

test.each(["worker", "native"])(
  "linked recovery retains its parent ownership fence before creating a new run (%s)",
  async (kind) => {
    const source = await fixture();
    persistNativeCheckpointSync(factoryRoot(source.gitCommonDir, source.factoryId), {
      ...source.checkpoint,
      factoryId: "factory_foreign01",
    });
    const before = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(runtime, source.cwd, async () => [
      {
        id: "archived-uncertain-maker",
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        provider: "claude/claude-haiku-4-5",
        status: kind === "native" ? "idle" : "closed",
        attentionReason: null,
        archivedAt: "2026-11-17T00:00:00Z",
        labels: { [FACTORY_LABEL_FACTORY_ID]: source.factoryId },
        ...(kind === "native" ? { nativeGoalUnsettled: true } : { workerCleanupUnconfirmed: true }),
      },
    ]);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: replacementRunCommand({
            factoryId: source.factoryId,
            revision: source.ledger.revision,
          }),
        }),
      ).rejects.toMatchObject({ code: "linked_factory_workers_unconfirmed" });
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toEqual([source.factoryId]);
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
      expect(await readFile(source.checkpointPath)).toEqual(before);
      expect(created).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  },
);

function previousWorker(
  factoryId: string,
  overrides: Partial<HostedAgentSnapshot> = {},
): HostedAgentSnapshot {
  return {
    id: "previous-" + factoryId,
    provider: "claude/claude-haiku-4-5",
    status: "closed",
    attentionReason: null,
    labels: { [FACTORY_LABEL_FACTORY_ID]: factoryId },
    ...overrides,
  };
}

describe("linked Factory worker ownership", () => {
  test.each([
    { name: "a running station", agent: { status: "running" as const } },
    { name: "an initializing station", agent: { status: "initializing" as const } },
    {
      name: "an idle cleanup fence",
      agent: { status: "idle" as const, workerCleanupUnconfirmed: true as const },
    },
    {
      name: "a retained provider cleanup diagnostic",
      agent: {
        status: "error" as const,
        lastError: "Pi tool cleanup is unconfirmed. Inspect external work.",
      },
    },
  ])("linked recovery retains $name before creating a new run", async ({ agent }) => {
    const source = await fixture();
    persistNativeCheckpointSync(factoryRoot(source.gitCommonDir, source.factoryId), {
      ...source.checkpoint,
      factoryId: "factory_foreign01",
    });
    const before = await readFile(source.checkpointPath);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(runtime, source.cwd, async () => [
      previousWorker(source.factoryId, agent),
    ]);
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: replacementRunCommand({
            factoryId: source.factoryId,
            revision: source.ledger.revision,
          }),
        }),
      ).rejects.toMatchObject({ code: "linked_factory_workers_unconfirmed" });
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toEqual([source.factoryId]);
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
      expect(await readFile(source.checkpointPath)).toEqual(before);
      expect(created).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test.each(["recover", "start_repair", "review_legacy_intent"] as const)(
    "%s cannot bypass the previous worker's cleanup fence",
    async (kind) => {
      const source = await fixture();
      if (kind === "recover")
        persistNativeCheckpointSync(factoryRoot(source.gitCommonDir, source.factoryId), {
          ...source.checkpoint,
          factoryId: "factory_foreign01",
        });
      if (kind === "review_legacy_intent") await rm(source.intentPath);
      const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
      const created = bindWorkspace(runtime, source.cwd, async () => [
        previousWorker(source.factoryId, { workerCleanupUnconfirmed: true }),
      ]);
      try {
        await expect(
          runtime.command({
            cwd: source.cwd,
            workspaceId: "wks_repair_fixture",
            factoryId: source.factoryId,
            command: {
              kind,
              id: "fenced-" + kind,
              expectedRevision: source.ledger.revision,
              expectedActivityRevision: 41,
            },
          }),
        ).rejects.toMatchObject({ code: "linked_factory_workers_unconfirmed" });
        expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual(
          [],
        );
        expect(created).toEqual([]);
      } finally {
        await runtime.shutdown();
      }
    },
  );

  test("incomplete host history withholds linked recovery without consuming its command", async () => {
    const source = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(runtime, source.cwd, async () => {
      throw new Error("Private host history unavailable");
    });
    try {
      await expect(
        runtime.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: source.factoryId,
          command: repairCommand("history-unavailable", source.ledger.revision),
        }),
      ).rejects.toMatchObject({ code: "linked_factory_workers_unavailable" });
      expect((await persistedState(source.gitCommonDir, source.factoryId)).commandIds).toEqual([]);
      expect(created).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("closed clean owners and unrelated cleanup fences permit one idempotent linked run", async () => {
    const source = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(runtime, source.cwd, async () => [
      previousWorker(source.factoryId),
      previousWorker("factory_unrelated", { workerCleanupUnconfirmed: true }),
    ]);
    const input = {
      cwd: source.cwd,
      workspaceId: "wks_repair_fixture",
      factoryId: source.factoryId,
      command: repairCommand("clean-repair", source.ledger.revision),
    };
    try {
      const child = await runtime.command(input);
      expect(child).toMatchObject({ status: "forming", linkedFromFactoryId: source.factoryId });
      expect((await runtime.command(input)).factoryId).toBe(child.factoryId);
      expect(
        (await runtime.preflight({ cwd: source.cwd, workspaceId: "wks_repair_fixture" }))
          .factoryIds,
      ).toHaveLength(2);
      expect(created).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("approval after a restart rechecks the oldest linked owner before accepting work", async () => {
    const source = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    bindWorkspace(runtime, source.cwd);
    let grandchild: Awaited<ReturnType<typeof runtime.command>>;
    try {
      const child = await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: source.factoryId,
        command: repairCommand("first-link", source.ledger.revision),
      });
      persistNativeCheckpointSync(factoryRoot(source.gitCommonDir, child.factoryId), {
        ...source.checkpoint,
        factoryId: "factory_foreign01",
      });
      grandchild = await runtime.command({
        cwd: source.cwd,
        workspaceId: "wks_repair_fixture",
        factoryId: child.factoryId,
        command: replacementRunCommand({ factoryId: child.factoryId, revision: child.revision }),
      });
    } finally {
      await runtime.shutdown();
    }
    const reopened = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const created = bindWorkspace(reopened, source.cwd, async () => [
      previousWorker(source.factoryId, { workerCleanupUnconfirmed: true }),
    ]);
    try {
      await expect(
        reopened.command({
          cwd: source.cwd,
          workspaceId: "wks_repair_fixture",
          factoryId: grandchild!.factoryId,
          command: {
            id: "fenced-grandchild-approval",
            kind: "accept_plan",
            expectedRevision: grandchild!.revision,
          },
        }),
      ).rejects.toMatchObject({ code: "linked_factory_workers_unconfirmed" });
      const persisted = await persistedState(source.gitCommonDir, grandchild!.factoryId);
      expect(persisted.status).toBe("forming");
      expect(persisted.commandIds).toEqual([]);
      expect(created).toEqual([]);
    } finally {
      await reopened.shutdown();
    }
  });
});
