import { withFactoryRequestAccess } from "./factory-request-access.server";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import {
  appMakerCheckerPreset,
  softwareApplicationPreset,
  softwarePrPreset,
} from "./assemblies/presets.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import {
  createFactoryRuntime,
  retryCatalogSupportsApprovedDispatch,
} from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { loadFactory, replayEvents } from "./recovery/local-fs.server";
import { providerPreflightClock } from "./test-fixtures/provider-preflight-clock";
import { providerPreflightApi } from "./test-fixtures/provider-preflight-api";
import {
  refreshWaitingProviderCatalog,
  type HostProviderCatalog,
} from "./templates/providers.server";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "./templates/catalog.shared";
import { compileFactoryTemplate } from "./templates/compiler.server";

const exec = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

class WaitingAgent implements HostedAgent {
  readonly snapshot: HostedAgentSnapshot;
  private finish: ((result: AgentTurnResult) => void) | null = null;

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
    return await new Promise<AgentTurnResult>((resolve) => {
      this.finish = resolve;
    });
  }

  async complete(): Promise<void> {
    await writeFile(
      path.join(this.request.cwd, "maker-result.txt"),
      "completed by controlled Maker\n",
    );
    this.snapshot.status = "idle";
    this.snapshot.attentionReason = "finished";
    this.finish?.({ status: "idle", error: null, lastMessage: '{"ok":true}', usage: null });
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    this.finish?.({ status: "idle", error: null, lastMessage: null, usage: null });
  }

  async archive(): Promise<void> {
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot {
    return this.snapshot;
  }
}

class WaitingHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  readonly agents = new Map<string, WaitingAgent>();

  constructor(private readonly events: string[]) {}

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.events.push("create");
    this.creates.push(request);
    const agent = new WaitingAgent(`agent_${this.creates.length}`, request);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Missing controlled agent ${id}`);
    return agent;
  }
}

async function waitingFactory() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-refresh-retry-"));
  roots.push(cwd);
  await exec("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "Owned provider refresh fixture\n");
  await exec("git", ["add", "README.md"], { cwd });
  await exec(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
    { cwd },
  );
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const assembly = softwareApplicationPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "claude/opus",
    documentationProvider: "claude/opus",
    providerPool: ["claude/opus"],
    resolvedProviderClasses: { claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const bindings = [
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const compiled = compileFactoryTemplate({
    template: SOFTWARE_APPLICATION_TEMPLATE,
    pack: pack.pack,
    assembly,
    bindings,
  });
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "refresh-retry-fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_refresh_retry",
    goal: "Complete one ordinary Claude station after Retry",
    packId: "software-application.v1",
    assembly,
    bindings,
    planOverride: compiled.plan,
    template: SOFTWARE_APPLICATION_TEMPLATE,
  });
  await service.updateStatus(formed.factoryId, "waiting_for_provider", "waiting_for_provider");
  const waiting = await service.ledger(formed.factoryId);
  await service.shutdown();
  return {
    cwd,
    factoryId: formed.factoryId,
    gitCommonDir,
    revision: waiting.revision,
    goal: waiting.goal,
    plan: waiting.plan,
  };
}

test.each(["empty", "stale_auth"] as const)(
  "a waiting no-checkpoint Floor Retry refreshes the %s catalog before any host station",
  async (initial) => {
    const fixture = await waitingFactory();
    const historicalAuth = {
      code: "authentication",
      phase: "station",
      providerId: "claude",
    } as const;
    if (initial === "stale_auth") {
      const { writeFloorOverlay } = await import("./projections/floor-overlay-io.server");
      await writeFloorOverlay(
        fixture.cwd,
        { lastStationProviderIssue: historicalAuth },
        fixture.factoryId,
      );
    }
    const events: string[] = [];
    const host = new WaitingHost(events);
    let refreshed = false;
    const openkals = providerPreflightApi({
      providers: {
        snapshot: async () =>
          !refreshed && initial === "stale_auth"
            ? {
                entries: [
                  { provider: "claude", status: "error", error: "login required", models: [] },
                ],
              }
            : {
                entries: [
                  {
                    provider: "claude",
                    status: "ready",
                    enabled: true,
                    models: refreshed ? [{ id: "opus" }] : [],
                  },
                ],
              },
        listModes: async () => ({ modes: [] }),
        listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
      },
      workspaces: {
        ref: () => ({ refresh: async () => ({ workspaceDirectory: fixture.cwd }) }) as never,
      },
    });
    Object.assign(openkals.providers, {
      refresh: async (options: { providers: string[] }) => {
        expect(options).toEqual({ providers: ["claude"] });
        events.push("refresh");
        refreshed = true;
        return { requestId: "owned-refresh", acknowledged: true };
      },
    });
    const runtime = createFactoryRuntime({ host, openkals, skipLiveModes: false });
    try {
      const unprompted = await runtime.snapshot({
        cwd: fixture.cwd,
        workspaceId: "wks_refresh_retry",
        factoryId: fixture.factoryId,
      });
      expect(unprompted.status).toBe("waiting_for_provider");
      expect(events).toEqual([]);
      const result = await runtime.command({
        cwd: fixture.cwd,
        workspaceId: "wks_refresh_retry",
        factoryId: fixture.factoryId,
        command: {
          id: "accept_waiting_provider_refresh",
          kind: "accept_plan",
          expectedRevision: fixture.revision,
        },
      });
      expect(events[0]).toBe("refresh");
      expect(events.filter((event) => event === "refresh")).toEqual(["refresh"]);
      expect(refreshed).toBe(true);
      expect(result.factoryId).toBe(fixture.factoryId);
      expect(result.goal).toBe(fixture.goal);
      expect(result.linkedFromFactoryId).toBeNull();
      expect(result.status).toBe("running");
      await vi.waitFor(() => expect(host.creates.length).toBeGreaterThan(0), { timeout: 1_000 });
      expect(host.creates).toHaveLength(1);
      expect(host.creates[0]?.labels[FACTORY_LABEL_ROLE]).toBe("discovery");
      expect(host.creates[0]?.provider).toBe("claude/opus");
      expect(host.creates[0]?.workspaceId).toBe("wks_refresh_retry");
      expect(host.creates[0]?.cwd).toBe(fixture.cwd);
      if (initial === "stale_auth") {
        const live = await runtime.snapshot({
          cwd: fixture.cwd,
          workspaceId: "wks_refresh_retry",
          factoryId: fixture.factoryId,
        });
        expect(live.lastStationProviderIssue).toEqual(historicalAuth);
        const { loadFloorOverlay } = await import("./projections/floor-overlay-io.server");
        expect(
          (await loadFloorOverlay(fixture.cwd, fixture.factoryId))?.lastStationProviderIssue,
        ).toEqual(historicalAuth);
      }
      await runtime.command({
        cwd: fixture.cwd,
        workspaceId: "wks_refresh_retry",
        factoryId: fixture.factoryId,
        command: {
          id: "accept_waiting_provider_refresh",
          kind: "accept_plan",
          expectedRevision: fixture.revision,
        },
      });
      expect(events.filter((event) => event === "refresh")).toEqual(["refresh"]);
      expect(host.creates).toHaveLength(1);
      const recorded = await loadFactory(fixture.gitCommonDir, fixture.factoryId, {
        repairTruncatedTail: false,
      });
      expect(recorded.snapshot && replayEvents(recorded.snapshot, recorded.events)?.plan).toEqual(
        fixture.plan,
      );
    } finally {
      await runtime.shutdown();
    }
  },
);

test("a custom auto workflow retries with only Pi MiniMax and Goose GLM", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-refresh-pi-goose-"));
  roots.push(cwd);
  await exec("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "Pi and Goose provider refresh fixture\n");
  await exec("git", ["add", "README.md"], { cwd });
  await exec(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
    { cwd },
  );
  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const oldMaker = "pi/minimax/MiniMax-M2.7";
  const oldChecker = "factory-goose/zai_coding_plan/glm-5.2";
  const maker = "pi/minimax/MiniMax-M3";
  const checker = "factory-goose/zai_coding_plan/glm-5.3";
  const classes = {
    [oldMaker]: "minimax",
    [maker]: "minimax",
    [oldChecker]: "zai-glm",
    [checker]: "zai-glm",
  };
  const assembly = appMakerCheckerPreset({
    packDigest: pack.digest,
    defaultMakerProvider: oldMaker,
    documentationProvider: oldMaker,
    providerPool: [oldMaker, oldChecker],
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const template = {
    ...APP_MAKER_CHECKER_TEMPLATE,
    id: "custom-auto-pi-goose-retry.v1",
    origin: { kind: "user" as const, basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
  };
  const bindings = [
    { provider: oldMaker, independenceClass: "minimax", healthy: true },
    { provider: oldChecker, independenceClass: "zai-glm", healthy: true },
  ];
  const plan = compileFactoryTemplate({ template, pack: pack.pack, assembly, bindings }).plan;
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "pi-goose-retry-fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_pi_goose_retry",
    goal: "Retry an automatic Pi and Goose workflow",
    packId: "app-maker-checker.v1",
    assembly,
    bindings,
    planOverride: plan,
    template,
  });
  const intent = {
    revision: 1,
    originalGoal: "Retry an automatic Pi and Goose workflow",
    outcomes: [
      {
        id: "recovered_workflow",
        statement: "The custom workflow resumes with its independent team.",
        observableEvidence: "The recovered Maker station starts on Pi MiniMax.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: formed.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  await service.updateStatus(formed.factoryId, "waiting_for_provider", "waiting_for_provider");
  const waiting = await service.ledger(formed.factoryId);
  await service.shutdown();
  let refreshed = false;
  const events: string[] = [];
  const host = new WaitingHost(events);
  const model = (provider: "minimax" | "zai", modelId: string) => ({
    id: `${provider}/${modelId}`,
    metadata: { factoryManagedGoalContext: true, provider, modelId },
  });
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "pi",
            status: "ready",
            enabled: true,
            models: [refreshed ? model("minimax", "MiniMax-M3") : model("zai", "glm-5.3")],
          },
          {
            provider: "factory-goose",
            status: "ready",
            enabled: true,
            models: [
              {
                id: "zai_coding_plan/glm-5.3",
                metadata: {
                  factoryGoose: true,
                  provider: "zai",
                  backend: "zai_coding_plan",
                  modelId: "glm-5.3",
                },
              },
            ],
          },
        ],
      }),
      listModes: async () => ({ modes: [] }),
      listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }) as never,
    },
  });
  Object.assign(openkals.providers, {
    refresh: async () => {
      events.push("refresh");
      refreshed = true;
      return { acknowledged: true };
    },
  });
  const runtime = createFactoryRuntime({ host, openkals, skipLiveModes: false });
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_pi_goose_retry",
      factoryId: formed.factoryId,
      command: {
        id: "accept_pi_goose_provider_refresh",
        kind: "accept_plan",
        expectedRevision: waiting.revision,
      },
    });
    await vi.waitFor(() => expect(host.creates.length).toBeGreaterThan(0), { timeout: 1_000 });
    expect(events[0]).toBe("refresh");
    expect(host.creates[0]?.provider).toBe(maker);
    expect(host.creates[0]?.labels[FACTORY_LABEL_ROLE]).toBe("implementation");
    await host.agents.get("agent_1")?.complete();
    // The Checker start takes about 1.5s alone; a loaded suite run needs the headroom.
    await vi.waitFor(() => expect(host.creates.length).toBe(2), { timeout: 10_000 });
    expect(host.creates[1]?.provider).toBe(checker);
    expect(host.creates[1]?.labels[FACTORY_LABEL_ROLE]).toBe("checking");
  } finally {
    await runtime.shutdown();
  }
});

test("failed explicit Retry stays waiting and never opens a host worker", async () => {
  const fixture = await waitingFactory();
  const host = new WaitingHost([]);
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "claude", status: "unavailable", models: [] }],
      }),
      listModes: async () => ({ modes: [] }),
      listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: fixture.cwd }) }) as never,
    },
  });
  let refreshes = 0;
  Object.assign(openkals.providers, {
    refresh: async () => {
      refreshes++;
      return { acknowledged: false };
    },
  });
  const runtime = createFactoryRuntime({ host, openkals, skipLiveModes: false });
  try {
    await expect(
      runtime.command({
        cwd: fixture.cwd,
        workspaceId: "wks_refresh_retry",
        factoryId: fixture.factoryId,
        command: {
          id: "refuse_waiting_provider_refresh",
          kind: "accept_plan",
          expectedRevision: fixture.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "provider_catalog_refresh_failed" });
    expect(refreshes).toBe(1);
    const after = await runtime.snapshot({
      cwd: fixture.cwd,
      workspaceId: "wks_refresh_retry",
      factoryId: fixture.factoryId,
    });
    expect(after.status).toBe("waiting_for_provider");
    expect(after.error).toMatch(/could not confirm provider discovery/i);
    expect(after.providerRetryIssue).toEqual({ code: "refresh_unacknowledged", phase: "refresh" });
    expect(host.creates).toEqual([]);
  } finally {
    await runtime.shutdown();
  }
});

test("shutdown during the original refresh blocks a late worker dispatch", async () => {
  const fixture = await waitingFactory();
  const host = new WaitingHost([]);
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "claude", status: "unavailable", models: [] }],
      }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: fixture.cwd }) }) as never,
    },
  });
  let entered!: () => void;
  const refreshEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let completeRefresh!: (value: { acknowledged: boolean }) => void;
  Object.assign(openkals.providers, {
    refresh: () => {
      entered();
      return new Promise<{ acknowledged: boolean }>((resolve) => {
        completeRefresh = resolve;
      });
    },
  });
  const runtime = createFactoryRuntime({ host, openkals, skipLiveModes: false });
  const command = runtime.command({
    cwd: fixture.cwd,
    workspaceId: "wks_refresh_retry",
    factoryId: fixture.factoryId,
    command: {
      id: "cancel_waiting_provider_refresh",
      kind: "accept_plan",
      expectedRevision: fixture.revision,
    },
  });
  const refusal = expect(command).rejects.toThrow();
  await refreshEntered;
  const shutdown = runtime.shutdown();
  completeRefresh({ acknowledged: true });
  await refusal;
  await shutdown;
  expect(host.creates).toEqual([]);
});

test("an unrelated loading provider cannot force-refresh when an approved provider is settled missing", async () => {
  let refreshed = false;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            status: refreshed ? "ready" : "unavailable",
            models: refreshed ? [{ id: "opus" }] : [],
          },
          { provider: "codex", status: "loading", models: [] },
        ],
      }),
      waitForReady: async () => new Promise(() => {}),
    },
  });
  let calls = 0;
  Object.assign(api.providers, {
    refresh: async (options: { providers: string[] }) => {
      expect(options).toEqual({ providers: ["claude"] });
      calls++;
      refreshed = true;
      return { acknowledged: true };
    },
  });
  await refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude", "codex"],
    approvedProviderIds: ["claude"],
  });
  expect(calls).toBe(1);
  await refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude", "codex"],
    approvedProviderIds: ["claude"],
  });
  expect(calls).toBe(1);
});

test("a selected ready provider with an explicit empty model list refreshes despite unrelated loading", async () => {
  let refreshed = false;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          { provider: "claude", status: "ready", models: refreshed ? [{ id: "opus" }] : [] },
          { provider: "codex", status: "loading", models: [] },
        ],
      }),
      waitForReady: async () => new Promise(() => {}),
    },
  });
  let calls = 0;
  Object.assign(api.providers, {
    refresh: async (options: { providers: string[] }) => {
      expect(options).toEqual({ providers: ["claude"] });
      calls++;
      refreshed = true;
      return { acknowledged: true };
    },
  });
  await refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude", "codex"],
    approvedProviderIds: ["claude"],
  });
  expect(calls).toBe(1);
});

test("an incomplete selected model list refuses instead of forcing the provider", async () => {
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          { provider: "claude", status: "ready" },
          { provider: "codex", status: "loading", models: [] },
        ],
      }),
      waitForReady: async () => new Promise(() => {}),
    },
  });
  let calls = 0;
  Object.assign(api.providers, {
    refresh: async () => {
      calls++;
      return { acknowledged: true };
    },
  });
  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude", "codex"],
      approvedProviderIds: ["claude"],
    }),
  ).rejects.toThrow();
  expect(calls).toBe(0);
});

test("a selected provider read cannot accept a partial catalog after the original deadline", async () => {
  const clock = providerPreflightClock();
  let reads = 0;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => {
        reads++;
        if (reads === 3) clock.elapse(4_999);
        if (reads === 4) clock.elapse(1);
        return {
          entries: [
            { provider: "claude", status: "ready", models: reads >= 3 ? [{ id: "opus" }] : [] },
            { provider: "codex", status: "loading", models: [] },
          ],
        };
      },
    },
  });
  let refreshes = 0;
  Object.assign(api.providers, {
    refresh: async () => {
      refreshes++;
      return { acknowledged: true };
    },
  });
  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude", "codex"],
      approvedProviderIds: ["claude"],
      clock,
    }),
  ).rejects.toThrow();
  expect(reads).toBe(4);
  expect(refreshes).toBe(0);
});

test("an unrelated ready model does not hide a missing required Claude provider", async () => {
  let claudeReady = false;
  let materializeClaude = true;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          { provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] },
          {
            provider: "claude",
            status: claudeReady ? "ready" : "unavailable",
            models: claudeReady ? [{ id: "opus" }] : [],
          },
        ],
      }),
    },
  });
  let calls = 0;
  Object.assign(api.providers, {
    refresh: async (options: { providers: string[] }) => {
      expect(options).toEqual({ providers: ["claude"] });
      calls++;
      claudeReady = materializeClaude;
      return { acknowledged: true };
    },
  });
  const options = {
    cwd: "/controlled/project",
    supportedProviderIds: ["codex", "claude"],
    approvedProviderIds: ["codex", "claude"],
    requiredProviderIds: ["claude"],
  };
  await refreshWaitingProviderCatalog(api, options);
  expect(calls).toBe(1);
  claudeReady = false;
  materializeClaude = false;
  await expect(refreshWaitingProviderCatalog(api, options)).rejects.toThrow();
  expect(calls).toBe(2);
});

test("a runtime acceptance check can refresh a nonempty but unusable catalog", async () => {
  let refreshed = false;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "pi",
            status: "ready",
            models: [
              {
                id: refreshed ? "minimax/MiniMax-M3" : "zai/glm-5.3",
                metadata: {
                  factoryManagedGoalContext: true,
                  provider: refreshed ? "minimax" : "zai",
                  modelId: refreshed ? "MiniMax-M3" : "glm-5.3",
                },
              },
            ],
          },
        ],
      }),
    },
  });
  const refresh = vi.fn(async () => {
    refreshed = true;
    return { acknowledged: true };
  });
  Object.assign(api.providers, { refresh });

  await refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["pi"],
    approvedProviderIds: ["pi"],
    acceptCatalog: (catalog) => catalog.bindings.includes("pi/minimax/MiniMax-M3"),
  });

  expect(refresh).toHaveBeenCalledOnce();
});

test("a nonempty catalog rejected after refresh fails closed", async () => {
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "claude", status: "ready", models: [{ id: "opus" }] }],
      }),
    },
  });
  Object.assign(api.providers, { refresh: async () => ({ acknowledged: true }) });

  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude"],
      approvedProviderIds: ["claude"],
      requiredProviderIds: ["claude"],
      acceptCatalog: () => false,
    }),
  ).rejects.toMatchObject({ issue: { code: "model_unavailable", phase: "verify" } });
});

test("a hanging usage read expires inside the refresh catalog deadline", async () => {
  const clock = providerPreflightClock();
  let usageCalls = 0;
  const api = providerPreflightApi({
    providers: {
      listUsage: () => {
        usageCalls++;
        return new Promise(() => {});
      },
      snapshot: async () => ({
        entries: [{ provider: "claude", status: "ready", models: [{ id: "opus" }] }],
      }),
    },
  });
  const observation = refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude"],
    approvedProviderIds: ["claude"],
    loadUsageForAcceptance: true,
    acceptCatalog: () => true,
    clock,
  });
  const refusal = expect(observation).rejects.toMatchObject({
    issue: { code: "timeout", phase: "catalog" },
  });
  await vi.waitFor(() => expect(usageCalls).toBe(1));
  await clock.advance(5_000);
  await refusal;
  expect(clock.pending()).toBe(0);
});

test("Retry accepts preferred Pi MiniMax and Goose GLM translations that preserve assurance", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const oldMaker = "pi/minimax/MiniMax-M2.7";
  const oldChecker = "factory-goose/zai_coding_plan/glm-5.2";
  const maker = "pi/minimax/MiniMax-M3";
  const checker = "factory-goose/zai_coding_plan/glm-5.3";
  const classes = {
    [oldMaker]: "minimax",
    [maker]: "minimax",
    [oldChecker]: "zai-glm",
    [checker]: "zai-glm",
  };
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: oldMaker,
    documentationProvider: oldMaker,
    providerPool: [oldMaker, oldChecker],
    resolvedProviderClasses: classes,
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const plan = compileFactoryTemplate({
    template: PULL_REQUEST_TEMPLATE,
    pack: loaded.pack,
    assembly,
    bindings: [
      { provider: oldMaker, independenceClass: "minimax", healthy: true },
      { provider: oldChecker, independenceClass: "zai-glm", healthy: true },
    ],
  }).plan;
  const catalog: HostProviderCatalog = {
    bindings: [maker, checker],
    defaultBindings: [maker, checker],
    providers: [
      { id: "pi", ready: true, enabled: true },
      { id: "factory-goose", ready: true, enabled: true },
    ],
    bindingClasses: { [maker]: "minimax", [checker]: "zai-glm" },
    complete: true,
    message: null,
  };

  expect(retryCatalogSupportsApprovedDispatch({ assembly, plan, catalog, usage: null })).toBe(true);
  const requiredPlan = {
    ...plan,
    stations: plan.stations.map((station, index) =>
      index === 0 ? { ...station, providerPin: "required" as const } : station,
    ),
  };
  expect(
    retryCatalogSupportsApprovedDispatch({
      assembly,
      plan: requiredPlan,
      catalog,
      usage: null,
    }),
  ).toBe(false);
  expect(
    retryCatalogSupportsApprovedDispatch({
      assembly: { ...assembly, governorProvider: oldMaker },
      plan,
      catalog,
      usage: null,
    }),
  ).toBe(false);
  expect(
    retryCatalogSupportsApprovedDispatch({
      assembly,
      plan,
      catalog,
      usage: [
        {
          providerId: "pi",
          displayName: "Pi",
          status: "available",
          windows: [{ id: "session", remainingPct: 0, usedPct: 100 }],
        },
      ],
    }),
  ).toBe(false);
});

test("Retry rejects a preferred Pi replacement that changes the approved independence class", async () => {
  const loaded = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const maker = "pi/minimax/MiniMax-M3";
  const checker = "factory-goose/zai_coding_plan/glm-5.3";
  const assembly = softwarePrPreset({
    packDigest: loaded.digest,
    defaultMakerProvider: maker,
    documentationProvider: maker,
    providerPool: [maker, checker],
    resolvedProviderClasses: { [maker]: "minimax", [checker]: "zai-glm" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const plan = compileFactoryTemplate({
    template: PULL_REQUEST_TEMPLATE,
    pack: loaded.pack,
    assembly,
    bindings: [
      { provider: maker, independenceClass: "minimax", healthy: true },
      { provider: checker, independenceClass: "zai-glm", healthy: true },
    ],
  }).plan;
  const piZai = "pi/zai/glm-5.3";

  expect(
    retryCatalogSupportsApprovedDispatch({
      assembly,
      plan,
      catalog: {
        bindings: [piZai, checker],
        defaultBindings: [piZai, checker],
        providers: [
          { id: "pi", ready: true, enabled: true },
          { id: "factory-goose", ready: true, enabled: true },
        ],
        bindingClasses: { [piZai]: "zai-glm", [checker]: "zai-glm" },
        complete: true,
        message: null,
      },
      usage: null,
    }),
  ).toBe(false);
});

test("lost dispatch ownership during the catalog read prevents a force-refresh", async () => {
  let active = true;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => {
        active = false;
        return { entries: [{ provider: "claude", status: "unavailable", models: [] }] };
      },
    },
  });
  let refreshes = 0;
  Object.assign(api.providers, {
    refresh: async () => {
      refreshes++;
      return { acknowledged: true };
    },
  });
  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude"],
      approvedProviderIds: ["claude"],
      assertActive: () => {
        if (!active) throw new Error("dispatch ownership ended");
      },
    }),
  ).rejects.toThrow("dispatch ownership ended");
  expect(refreshes).toBe(0);
});

test.each(["missing", "bad_ack", "error"] as const)(
  "%s refresh refuses without treating a stale catalog as ready",
  async (failure) => {
    const api = providerPreflightApi({
      providers: {
        snapshot: async () => ({
          entries: [{ provider: "claude", status: "unavailable", models: [] }],
        }),
      },
    });
    let calls = 0;
    if (failure !== "missing") {
      Object.assign(api.providers, {
        refresh: async () => {
          calls++;
          if (failure === "error") throw new Error("controlled refresh failure");
          return { acknowledged: false };
        },
      });
    }
    await expect(
      refreshWaitingProviderCatalog(api, {
        cwd: "/controlled/project",
        supportedProviderIds: ["claude"],
        approvedProviderIds: ["claude"],
      }),
    ).rejects.toThrow();
    expect(calls).toBe(failure === "missing" ? 0 : 1);
  },
);

test("a stuck refresh expires its original catalog budget without a worker or second refresh", async () => {
  const clock = providerPreflightClock();
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "claude", status: "unavailable", models: [] }],
      }),
    },
  });
  let calls = 0;
  Object.assign(api.providers, {
    refresh: () => {
      calls++;
      return new Promise(() => {});
    },
  });
  const observation = refreshWaitingProviderCatalog(api, {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude"],
    approvedProviderIds: ["claude"],
    clock,
  });
  const refusal = expect(observation).rejects.toMatchObject({
    issue: { code: "timeout", phase: "refresh" },
  });
  await vi.waitFor(() => expect(calls).toBe(1));
  await clock.advance(5_000);
  await refusal;
  expect(calls).toBe(1);
  expect(clock.pending()).toBe(0);
});

test("a timed-out refresh is not forced again while loading and later ready Retry proceeds", async () => {
  const clock = providerPreflightClock();
  let phase: "stale" | "loading" | "ready" = "stale";
  let waitCalls = 0;
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            status: phase === "ready" ? "ready" : phase === "loading" ? "loading" : "unavailable",
            models: phase === "ready" ? [{ id: "opus" }] : [],
          },
        ],
      }),
      waitForReady: async () => {
        waitCalls++;
        return new Promise(() => {});
      },
    },
  });
  let refreshes = 0;
  let finishOriginal!: () => void;
  Object.assign(api.providers, {
    refresh: () => {
      refreshes++;
      phase = "loading";
      return new Promise<{ acknowledged: boolean }>((resolve) => {
        finishOriginal = () => {
          phase = "ready";
          resolve({ acknowledged: true });
        };
      });
    },
  });
  const options = {
    cwd: "/controlled/project",
    supportedProviderIds: ["claude"],
    approvedProviderIds: ["claude"],
    clock,
  };
  const first = refreshWaitingProviderCatalog(api, options);
  const firstRefusal = expect(first).rejects.toThrow();
  await vi.waitFor(() => expect(refreshes).toBe(1));
  await clock.advance(5_000);
  await firstRefusal;
  await expect(refreshWaitingProviderCatalog(api, options)).rejects.toThrow(/in progress/i);
  expect(refreshes).toBe(1);
  expect(waitCalls).toBe(0);
  finishOriginal();
  await refreshWaitingProviderCatalog(api, options);
  expect(refreshes).toBe(1);
  expect(waitCalls).toBe(0);
});

test("auth failures are scoped to the missing required provider and never expose host text", async () => {
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "codex",
            status: "error",
            error: "login required secret=do-not-copy",
            models: [],
          },
          { provider: "claude", status: "error", error: "sign in token=do-not-copy", models: [] },
        ],
      }),
    },
  });
  const refresh = vi.fn(async () => ({ acknowledged: true }));
  Object.assign(api.providers, { refresh });
  let result: unknown;
  try {
    await refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude", "codex"],
      approvedProviderIds: ["claude", "codex"],
      requiredProviderIds: ["claude"],
    });
  } catch (error) {
    result = error;
  }
  expect(result).toMatchObject({
    issue: { code: "authentication", phase: "verify", providerId: "claude" },
  });
  expect(refresh).toHaveBeenCalledExactlyOnceWith({ providers: ["claude"] });
  expect(JSON.stringify(result)).not.toContain("do-not-copy");
  expect(String(result)).not.toContain("do-not-copy");
});

test("Retry refreshes a settled stale authentication error after external sign-in", async () => {
  let refreshed = false;
  const refresh = vi.fn(async () => {
    refreshed = true;
    return { acknowledged: true };
  });
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          refreshed
            ? { provider: "claude", status: "ready", enabled: true, models: [{ id: "opus" }] }
            : {
                provider: "claude",
                status: "error",
                error: "sign in required token=never-copy",
                models: [],
              },
        ],
      }),
    },
  });
  Object.assign(api.providers, { refresh });
  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude"],
      approvedProviderIds: ["claude"],
      requiredProviderIds: ["claude"],
    }),
  ).resolves.toBeUndefined();
  expect(refresh).toHaveBeenCalledExactlyOnceWith({ providers: ["claude"] });
});

test("generic provider unavailable does not claim authentication", async () => {
  const api = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            status: "unavailable",
            error: "service unavailable secret=do-not-copy",
            models: [],
          },
        ],
      }),
    },
  });
  Object.assign(api.providers, { refresh: async () => ({ acknowledged: false }) });
  await expect(
    refreshWaitingProviderCatalog(api, {
      cwd: "/controlled/project",
      supportedProviderIds: ["claude"],
      approvedProviderIds: ["claude"],
    }),
  ).rejects.toMatchObject({ issue: { code: "refresh_unacknowledged", phase: "refresh" } });
});

test("an authentication failure is projected safely without dispatching a worker", async () => {
  const fixture = await waitingFactory();
  const host = new WaitingHost([]);
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            status: "error",
            error: "Please sign in token=private-value",
            models: [],
          },
        ],
      }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: fixture.cwd }) }) as never,
    },
  });
  const refresh = vi.fn(async () => ({ acknowledged: true }));
  Object.assign(openkals.providers, { refresh });
  const runtime = createFactoryRuntime({ host, openkals, skipLiveModes: false });
  try {
    await expect(
      runtime.command({
        cwd: fixture.cwd,
        workspaceId: "wks_refresh_retry",
        factoryId: fixture.factoryId,
        command: { id: "auth_retry", kind: "accept_plan", expectedRevision: fixture.revision },
      }),
    ).rejects.toMatchObject({ code: "provider_catalog_refresh_failed" });
    const snapshot = await runtime.snapshot({
      cwd: fixture.cwd,
      workspaceId: "wks_refresh_retry",
      factoryId: fixture.factoryId,
    });
    expect(snapshot.status).toBe("waiting_for_provider");
    expect(snapshot.providerRetryIssue).toEqual({
      code: "authentication",
      phase: "verify",
      providerId: "claude",
    });
    expect(snapshot.error).toMatch(/may need authentication/);
    expect(JSON.stringify(snapshot)).not.toContain("private-value");
    expect(host.creates).toEqual([]);
    expect(refresh).toHaveBeenCalledExactlyOnceWith({ providers: ["claude"] });
  } finally {
    await runtime.shutdown();
  }
});

test("station authentication survives a later Retry timeout without starting a worker", async () => {
  const fixture = await waitingFactory();
  const { writeFloorOverlay, loadFloorOverlay } =
    await import("./projections/floor-overlay-io.server");
  const stationIssue = { code: "authentication", phase: "station", providerId: "claude" } as const;
  await writeFloorOverlay(
    fixture.cwd,
    { lastStationProviderIssue: stationIssue },
    fixture.factoryId,
  );
  const clock = providerPreflightClock();
  const host = new WaitingHost([]);
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            status: "unavailable",
            models: [],
            error: "opaque secret=do-not-save",
          },
        ],
      }),
    },
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: fixture.cwd }) }) as never,
    },
  });
  let entered!: () => void;
  const enteredRefresh = new Promise<void>((resolve) => {
    entered = resolve;
  });
  Object.assign(openkals.providers, {
    refresh: () => {
      entered();
      return new Promise(() => {});
    },
  });
  const runtime = createFactoryRuntime({
    host,
    openkals,
    skipLiveModes: false,
    providerPreflightClock: clock,
  });
  try {
    const command = runtime.command({
      cwd: fixture.cwd,
      workspaceId: "wks_refresh_retry",
      factoryId: fixture.factoryId,
      command: {
        id: "retry_after_auth_timeout",
        kind: "accept_plan",
        expectedRevision: fixture.revision,
      },
    });
    const failure = expect(command).rejects.toMatchObject({
      code: "provider_catalog_refresh_failed",
    });
    await enteredRefresh;
    await clock.advance(5_000);
    await failure;
    const snapshot = await runtime.snapshot({
      cwd: fixture.cwd,
      workspaceId: "wks_refresh_retry",
      factoryId: fixture.factoryId,
    });
    expect(snapshot.providerRetryIssue).toEqual({ code: "timeout", phase: "refresh" });
    expect(snapshot.lastStationProviderIssue).toEqual(stationIssue);
    expect(
      (await loadFloorOverlay(fixture.cwd, fixture.factoryId))?.lastStationProviderIssue,
    ).toEqual(stationIssue);
    expect(JSON.stringify(snapshot)).not.toContain("do-not-save");
    expect(host.creates).toEqual([]);
  } finally {
    await runtime.shutdown();
  }
});

test("read-only Factory observations never schedule a retry or detached reattachment", async () => {
  const fixture = await waitingFactory();
  const schedules: string[] = [];
  const host = new WaitingHost([]);
  const openkals = providerPreflightApi({
    providers: {},
    workspaces: {
      ref: () => ({
        id: "wks_refresh_retry",
        projectId: null,
        directory: fixture.cwd,
        name: null,
        status: null,
        agents: {
          create: async () => {
            throw new Error("Observer cannot create an agent");
          },
        },
        current: () => null,
        refresh: async () => ({
          id: "wks_refresh_retry",
          workspaceDirectory: fixture.cwd,
          projectId: "prj_controlled",
          projectDisplayName: "Controlled",
          projectRootPath: fixture.cwd,
          projectKind: "git",
          workspaceKind: "local_checkout",
          name: "Controlled",
          status: "done",
          archivingAt: null,
          statusEnteredAt: null,
          activityAt: null,
          scripts: [],
          gitRuntime: null,
          githubRuntime: null,
        }),
        setTitle: async () => {
          throw new Error("Observer cannot rename a workspace");
        },
        archive: async () => {
          throw new Error("Observer cannot archive a workspace");
        },
        subscribe: () => () => undefined,
      }),
    },
  });
  const runtime = createFactoryRuntime({
    host,
    openkals,
    automaticRetryFactory: () => ({
      schedule: (key) => {
        schedules.push(key);
      },
      reset: () => undefined,
      cancelAll: () => undefined,
    }),
  });
  const request = {
    cwd: fixture.cwd,
    workspaceId: "wks_refresh_retry",
    factoryId: fixture.factoryId,
  };
  const observer = {
    caller: {
      sessionId: "viewer",
      clientId: "viewer",
      identity: null,
      isOwner: false,
      canSteer: false,
    },
  };
  try {
    const viewed = await withFactoryRequestAccess(observer, () => runtime.snapshot(request));
    expect(viewed.status).toBe("waiting_for_provider");
    expect(viewed.pendingDecision?.id).toBe("waiting_for_provider");
    await withFactoryRequestAccess(observer, () =>
      runtime.sidebarLiveState(fixture.factoryId, fixture.cwd, "running"),
    );
    expect(schedules).toEqual([]);
    await runtime.snapshot(request);
    await runtime.sidebarLiveState(fixture.factoryId, fixture.cwd, "running");
    expect(schedules).toEqual([fixture.factoryId, fixture.factoryId]);
    expect(host.creates).toEqual([]);
  } finally {
    await runtime.shutdown();
  }
});
