import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import {
  loadNativeCheckpoint,
  MANAGED_PI_CHECKPOINT_MARKER,
  persistNativeCheckpointDurablySync,
} from "./engine/native-checkpoint-io.server";
import { managedPiCompletionId } from "./engine/managed-pi-attempt.server";
import type { ManagedPiGoalState } from "./engine/managed-pi-attempt.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { WRITER_OK_RECEIPT_JSON } from "./harness/station-receipts.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { managedPiRecoveryDecision } from "./governor/decisions.shared";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { providerPreflightApi } from "./test-fixtures/provider-preflight-api";

const execFileAsync = promisify(execFile);
const binding = "pi/minimax/MiniMax-M3";
const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class PassiveAgent implements HostedAgent {
  private snapshot: HostedAgentSnapshot;

  constructor(
    readonly id: string,
    request: AgentCreateRequest,
  ) {
    this.snapshot = {
      id,
      workspaceId: request.workspaceId,
      cwd: request.cwd,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {}
  async waitForFinish(): Promise<AgentTurnResult> {
    return { status: "error", error: "controlled", lastMessage: null, usage: null };
  }
  async cancel(): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "closed" };
  }
  async archive(): Promise<void> {
    await this.cancel();
  }
  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }
  current(): HostedAgentSnapshot {
    return this.snapshot;
  }
}

class ProgressManagedPiAgent extends PassiveAgent {
  readonly goalRead = deferred<void>();
  readonly continueGoal = deferred<void>();
  readonly turnStarted = deferred<void>();
  readonly continueTurn = deferred<void>();
  readonly turnWaited = deferred<void>();
  readonly cancelled = deferred<void>();

  constructor(id: string, request: AgentCreateRequest) {
    super(id, request);
    const goal = request.factorySessionGoal;
    if (!goal) throw new Error("Managed Pi progress agent requires a reserved goal");
    const state = {
      version: 1 as const,
      goalId: goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      sessionId: `session-${id}`,
      status: "active" as const,
      revision: 0,
      visibility: "branch-visible" as const,
    };
    this.managedPi = {
      getGoal: async () => {
        this.goalRead.resolve();
        await this.continueGoal.promise;
        return state;
      },
      transitionGoal: async () => ({ ...state, status: "completed", revision: 1 }),
      startTurn: async () => {
        this.turnStarted.resolve();
        await this.continueTurn.promise;
        return { turnId: "turn-1" };
      },
      waitTurn: async () => {
        this.turnWaited.resolve();
        throw new Error("controlled wait uncertainty");
      },
      stopTurn: async () => {
        throw new Error("controlled test does not admit stopTurn");
      },
    };
  }

  readonly managedPi: NonNullable<HostedAgent["managedPi"]>;

  override async cancel(): Promise<void> {
    this.cancelled.resolve();
    await super.cancel();
  }
}

class SettlingManagedPiAgent extends PassiveAgent {
  readonly turnSettled = deferred<void>();
  // Inert matches of the progress fixture's controls so shared cleanup call
  // sites stay type-safe; this fixture never awaits them.
  readonly continueGoal = deferred<void>();
  readonly continueTurn = deferred<void>();
  readonly turnStarted = deferred<void>();
  readonly turnWaited = deferred<void>();
  readonly goalRead = deferred<void>();
  readonly cancelled = deferred<void>();
  readonly managedPi: NonNullable<HostedAgent["managedPi"]>;
  readonly transitionGoal = vi.fn<NonNullable<HostedAgent["managedPi"]>["transitionGoal"]>(
    async () => {
      throw new Error("controlled completion refusal");
    },
  );

  constructor(id: string, request: AgentCreateRequest) {
    super(id, request);
    const goal = request.factorySessionGoal;
    if (!goal) throw new Error("The settling fixture requires its original station goal");
    const state: ManagedPiGoalState = {
      version: 1,
      goalId: goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      sessionId: `session-${id}`,
      status: "active",
      revision: 0,
      visibility: "branch-visible",
    };
    this.managedPi = {
      getGoal: async () => state,
      transitionGoal: this.transitionGoal,
      startTurn: async () => ({ turnId: "turn-1" }),
      waitTurn: async (input: {
        version: 1;
        dispatchId: string;
        goalId: string;
        generation: number;
        expectedTurnId: string;
        timeoutMs: number;
      }) => {
        this.turnSettled.resolve();
        return {
          status: "settled" as const,
          receipt: {
            version: 1 as const,
            dispatchId: input.dispatchId,
            goalId: input.goalId,
            generation: input.generation,
            turnId: input.expectedTurnId,
            outcome: "completed" as const,
            resultText: WRITER_OK_RECEIPT_JSON,
            error: null,
          },
        };
      },
      stopTurn: async () => ({ status: "not_running" as const }),
    };
  }

  override async waitForFinish(): Promise<AgentTurnResult> {
    return {
      status: "idle",
      error: null,
      lastMessage: WRITER_OK_RECEIPT_JSON,
      usage: { inputTokens: null, outputTokens: null },
    } satisfies AgentTurnResult;
  }
}

class DelayedManagedPiHost implements AgentHost {
  readonly managedCreate = deferred<AgentCreateRequest>();
  readonly supportCheck = deferred<void>();
  readonly creates: AgentCreateRequest[] = [];
  managedAgent: ProgressManagedPiAgent | SettlingManagedPiAgent | null = null;
  private readonly agents = new Map<string, PassiveAgent>();
  private nextId = 1;

  constructor(
    private readonly holdSupport = false,
    private readonly managedBehavior: "throw" | "progress" | "settle" = "throw",
    private readonly beforeSupportReturn?: () => Promise<void>,
  ) {}

  releaseSupport(): void {
    this.supportCheck.resolve();
  }

  async supportsManagedPiGoals(): Promise<boolean> {
    if (this.holdSupport) await this.supportCheck.promise;
    await this.beforeSupportReturn?.();
    return true;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    if (request.factorySessionGoal) {
      this.managedCreate.resolve(request);
      if (this.managedBehavior === "progress") {
        const agent = new ProgressManagedPiAgent(`managed-${this.nextId++}`, request);
        this.managedAgent = agent;
        this.agents.set(agent.id, agent);
        return agent;
      }
      if (this.managedBehavior === "settle") {
        const agent = new SettlingManagedPiAgent(`managed-${this.nextId++}`, request);
        this.managedAgent = agent;
        this.agents.set(agent.id, agent);
        return agent;
      }
      throw new Error("controlled host create uncertainty");
    }
    const agent = new PassiveAgent(`agent-${this.nextId++}`, request);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.current());
  }

  restore(agent: PassiveAgent): void {
    this.agents.set(agent.id, agent);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown agent ${id}`);
    return agent;
  }
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-runtime-managed-pi-persistence-"));
  directories.push(cwd);
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-qm", "init"],
    { cwd },
  );
  return cwd;
}

async function configuredRuntime(host: AgentHost) {
  const cwd = await gitRepo();
  vi.stubEnv("OPENKALS_HOME", path.join(cwd, ".controlled-openkals-home"));
  const template = {
    ...APP_MAKER_CHECKER_TEMPLATE,
    id: "managed-pi-persistence.v1",
    revision: 0,
    origin: { kind: "user" as const },
    defaultModelChoice: { mode: "require" as const, binding },
    stations: APP_MAKER_CHECKER_TEMPLATE.stations.map((station) => ({
      ...station,
      modelChoice: {
        mode: "require" as const,
        binding: station.role === "checker" ? "codex/gpt-5.4" : binding,
      },
    })),
  };
  await writePendingFactoryTemplate(cwd, template);
  const openkals = providerPreflightApi({
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "pi",
            status: "ready",
            enabled: true,
            models: [
              {
                id: "minimax/MiniMax-M3",
                metadata: {
                  provider: "minimax",
                  modelId: "MiniMax-M3",
                  factoryManagedGoalContext: true,
                },
              },
            ],
          },
          {
            provider: "codex",
            status: "ready",
            enabled: true,
            models: [{ id: "gpt-5.4" }],
          },
        ],
      }),
      listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
    },
    workspaces: {
      list: async () => ({
        entries: [{ id: "wks_managed_pi", workspaceDirectory: cwd }],
      }),
      ref: () =>
        ({
          refresh: async () => ({ id: "wks_managed_pi", workspaceDirectory: cwd }),
        }) as never,
    },
  });
  const runtime = createFactoryRuntime({
    host,
    openkals,
    skipLiveModes: true,
    bindings: [
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
      { provider: binding, independenceClass: "minimax", healthy: true },
    ],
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
  });
  const started = await runtime.start({
    cwd,
    workspaceId: "wks_managed_pi",
    goal: "Build a controlled local app",
    packId: "app-maker-checker.v1",
  });
  const intent = {
    revision: 1,
    originalGoal: "Build a controlled local app",
    outcomes: [
      {
        id: "working_app",
        statement: "The local app starts.",
        observableEvidence: "A local start receipt.",
      },
    ],
  };
  await pinApprovedIntent({
    cwd,
    factoryId: started.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
  return { cwd, runtime, started, openkals };
}

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForNeedsAttention(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const snapshot = await runtime.snapshot({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId,
    });
    if (snapshot.status === "needs_attention") return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Factory did not preserve the uncertain checkpoint failure");
}

async function archiveCurrent(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await runtime.snapshot({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId,
    });
    try {
      return await runtime.command({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId,
        command: {
          id: `archive_${factoryId}_${attempt}`,
          expectedRevision: current.revision,
          kind: "archive",
        },
      });
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        error.code !== "stale_revision"
      )
        throw error;
    }
  }
  throw new Error("Factory revision did not settle for archive");
}

test("a managed Pi reserve after runtime attachment is durable before host creation", async () => {
  const host = new DelayedManagedPiHost();
  const { cwd, runtime, started } = await configuredRuntime(host);
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    let request: AgentCreateRequest;
    try {
      request = await bounded(host.managedCreate.promise, "managed Pi creation");
    } catch (error) {
      const snapshot = await runtime.snapshot({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
      });
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}: ${JSON.stringify({
          status: snapshot.status,
          error: snapshot.error,
          tasks: snapshot.watch.tasks.map((task) => ({
            id: task.id,
            status: task.status,
            provider: task.provider,
          })),
          creates: host.creates.map((created) => ({
            provider: created.provider,
            role: created.labels["openkals.factory.role"],
            managed: Boolean(created.factorySessionGoal),
          })),
        })}`,
      );
    }
    expect(request.factorySessionGoal).toBeDefined();
    const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
    await expect(access(path.join(root, MANAGED_PI_CHECKPOINT_MARKER))).resolves.toBeUndefined();
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)).toMatchObject({
      phase: "reserved",
      stationId: "station_maker",
    });
  } finally {
    host.releaseSupport();
    await expect(runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 15_000);

test("post-transfer managed Pi created and turn updates remain durably admitted", async () => {
  const host = new DelayedManagedPiHost(false, "progress");
  const { cwd, runtime, started } = await configuredRuntime(host);
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_progress_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    await bounded(host.managedCreate.promise, "managed Pi creation");
    const agent = host.managedAgent;
    if (!agent) throw new Error("Managed Pi progress agent was not created");
    const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);

    await bounded(agent.goalRead.promise, "managed Pi goal read");
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.phase).toBe("reserved");
    agent.continueGoal.resolve();

    await bounded(agent.turnStarted.promise, "managed Pi turn start");
    const pending = (await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1);
    expect(pending?.phase).toBe("active");
    expect(pending?.turns.at(-1)?.phase).toBe("pending");
    agent.continueTurn.resolve();

    await bounded(agent.turnWaited.promise, "managed Pi turn wait");
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.turns.at(-1)?.phase).toBe(
      "running",
    );
  } finally {
    host.managedAgent?.continueGoal.resolve();
    host.managedAgent?.continueTurn.resolve();
    await expect(runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 15_000);

test("a delayed post-transfer turn update is rejected after runtime abandonment", async () => {
  const host = new DelayedManagedPiHost(false, "progress");
  const { cwd, runtime, started } = await configuredRuntime(host);
  await runtime.command({
    cwd,
    workspaceId: "wks_managed_pi",
    factoryId: started.factoryId,
    command: {
      id: `accept_abandon_${started.factoryId}`,
      expectedRevision: started.revision,
      kind: "accept_plan",
    },
  });
  await bounded(host.managedCreate.promise, "managed Pi creation");
  const agent = host.managedAgent;
  if (!agent) throw new Error("Managed Pi progress agent was not created");
  const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
  await bounded(agent.goalRead.promise, "managed Pi goal read");
  agent.continueGoal.resolve();
  await bounded(agent.turnStarted.promise, "managed Pi turn start");
  expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.turns.at(-1)?.phase).toBe(
    "pending",
  );

  const shutdown = runtime.shutdown();
  agent.continueTurn.resolve();
  await expect(shutdown).rejects.toMatchObject({ code: "partial_work_checkpoint_pending" });
  expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.turns.at(-1)?.phase).toBe(
    "pending",
  );
  await expect(
    Promise.race([
      agent.turnWaited.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
    ]),
  ).resolves.toBe(false);
}, 15_000);

test("a delayed post-transfer turn update is rejected after Factory archive", async () => {
  const host = new DelayedManagedPiHost(false, "progress");
  const { cwd, runtime, started } = await configuredRuntime(host);
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_archive_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    await bounded(host.managedCreate.promise, "managed Pi creation");
    const agent = host.managedAgent;
    if (!agent) throw new Error("Managed Pi progress agent was not created");
    const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
    await bounded(agent.goalRead.promise, "managed Pi goal read");
    agent.continueGoal.resolve();
    await bounded(agent.turnStarted.promise, "managed Pi turn start");
    const archive = archiveCurrent(runtime, cwd, started.factoryId);
    await bounded(agent.cancelled.promise, "managed Pi cancellation");
    agent.continueTurn.resolve();
    expect((await archive).status).toBe("archived");
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.turns.at(-1)?.phase).toBe(
      "pending",
    );
    await expect(
      Promise.race([
        agent.turnWaited.promise.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
      ]),
    ).resolves.toBe(false);
  } finally {
    host.managedAgent?.continueGoal.resolve();
    host.managedAgent?.continueTurn.resolve();
    await runtime.shutdown().catch(() => undefined);
  }
}, 15_000);

test("a durable managed Pi checkpoint failure remains uncertain without host creation", async () => {
  let checkpointRoot = "";
  const host = new DelayedManagedPiHost(false, "throw", async () => {
    if (!checkpointRoot) throw new Error("Checkpoint root was not assigned");
    await writeFile(path.join(checkpointRoot, MANAGED_PI_CHECKPOINT_MARKER), "invalid\n");
  });
  const { cwd, runtime, started } = await configuredRuntime(host);
  checkpointRoot = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_persistence_failure_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    const failed = await waitForNeedsAttention(runtime, cwd, started.factoryId);
    expect(failed.error).toMatch(/unreadable.*preserved.*new Factory/i);
    expect(host.creates.filter((request) => request.factorySessionGoal)).toEqual([]);
    await expect(
      access(path.join(checkpointRoot, MANAGED_PI_CHECKPOINT_MARKER)),
    ).resolves.toBeUndefined();
    expect((await loadNativeCheckpoint(checkpointRoot))?.managedPiAttempts).toBeUndefined();
  } finally {
    await expect(runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 15_000);

test("shutdown before ownership transfer rejects managed Pi reserve without host creation", async () => {
  const host = new DelayedManagedPiHost(true);
  const { cwd, runtime, started } = await configuredRuntime(host);
  const accepted = await runtime.command({
    cwd,
    workspaceId: "wks_managed_pi",
    factoryId: started.factoryId,
    command: {
      id: `accept_then_shutdown_${started.factoryId}`,
      expectedRevision: started.revision,
      kind: "accept_plan",
    },
  });
  expect(accepted.status).toBe("running");
  const shutdown = runtime.shutdown();
  host.releaseSupport();
  await shutdown;
  const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
  await expect(access(path.join(root, MANAGED_PI_CHECKPOINT_MARKER))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await loadNativeCheckpoint(root)).toBeNull();
  await expect(
    Promise.race([
      host.managedCreate.promise.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
    ]),
  ).resolves.toBe(false);
}, 15_000);

test("current managed Pi failure keeps its cause while reopened recovery distrusts disk detail", async () => {
  const host = new DelayedManagedPiHost();
  const { cwd, runtime, started, openkals } = await configuredRuntime(host);
  const currentDetail =
    "The Pi host creation outcome could not be confirmed. Manual recovery is required.";
  const previousProcessDetail =
    "A previous Pi goal process cannot be proven stopped. Manual recovery is required before retrying this Factory.";
  const fresh = createFactoryRuntime({ openkals, skipLiveModes: true, bindings: [] });
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    await bounded(host.managedCreate.promise, "managed Pi creation");
    await waitForNeedsAttention(runtime, cwd, started.factoryId);
    await vi.waitFor(async () => {
      const current = await runtime.snapshot({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
      });
      expect(current.engineAttached).toBe(false);
      expect(current.error).toBe(currentDetail);
      expect(current.pendingDecision).toEqual(managedPiRecoveryDecision(currentDetail));
    });
    const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
    const before = await loadNativeCheckpoint(root);
    expect(before?.managedPiAttempts).toHaveLength(1);
    expect(before?.managedPiAttempts?.[0]?.phase).toBe("reserved");
    await writeFloorOverlay(
      cwd,
      {
        error: currentDetail,
        pendingDecision: managedPiRecoveryDecision(currentDetail),
      },
      started.factoryId,
    );
    const reopened = await fresh.snapshot({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
    });
    expect(reopened.engineAttached).toBe(false);
    expect(reopened.error).toBe(previousProcessDetail);
    expect(reopened.pendingDecision).toEqual(managedPiRecoveryDecision(previousProcessDetail));
    expect(await loadNativeCheckpoint(root)).toEqual(before);
    expect(host.creates.filter((request) => request.factorySessionGoal)).toHaveLength(1);
  } finally {
    await fresh.shutdown();
    await expect(runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 15_000);

class RestoredPausedPiAgent extends PassiveAgent {
  readonly finishTurn = deferred<void>();
  readonly managedPi: NonNullable<HostedAgent["managedPi"]>;

  constructor(id: string, request: AgentCreateRequest) {
    super(id, request);
    const goal = request.factorySessionGoal;
    if (!goal) throw new Error("The restored fixture requires its original station goal");
    let state: ManagedPiGoalState = {
      version: 1,
      goalId: goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      sessionId: `session-${id}`,
      status: "paused",
      revision: 1,
      visibility: "branch-visible",
    };
    this.managedPi = {
      getGoal: vi.fn<NonNullable<HostedAgent["managedPi"]>["getGoal"]>(async () => state),
      transitionGoal: vi.fn<NonNullable<HostedAgent["managedPi"]>["transitionGoal"]>(
        async (input) => {
          expect(input).toMatchObject({
            goalId: state.goalId,
            generation: state.generation,
            expectedRevision: state.revision,
          });
          state = { ...state, status: input.status, revision: state.revision + 1 };
          return state;
        },
      ),
      startTurn: vi.fn<NonNullable<HostedAgent["managedPi"]>["startTurn"]>(async (input) => {
        expect(state).toMatchObject({ status: "active", revision: input.expectedRevision });
        return { turnId: "restored-turn-1" };
      }),
      waitTurn: vi.fn<NonNullable<HostedAgent["managedPi"]>["waitTurn"]>(async (input) => {
        if (!input.expectedTurnId) throw new Error("This fixture requires an acknowledged turn");
        await this.finishTurn.promise;
        return {
          status: "settled",
          receipt: {
            version: 1,
            dispatchId: input.dispatchId,
            goalId: input.goalId,
            generation: input.generation,
            turnId: input.expectedTurnId,
            outcome: "canceled",
            resultText: null,
            error: "controlled fixture cleanup",
          },
        };
      }),
      stopTurn: vi.fn<NonNullable<HostedAgent["managedPi"]>["stopTurn"]>(async () => {
        this.finishTurn.resolve();
        return { status: "settled" };
      }),
    };
  }
}

async function pausedRuntimeRecoveryFixture() {
  const originalHost = new DelayedManagedPiHost();
  const { cwd, runtime, started, openkals } = await configuredRuntime(originalHost);
  await runtime.command({
    cwd,
    workspaceId: "wks_managed_pi",
    factoryId: started.factoryId,
    command: {
      id: `accept_paused_${started.factoryId}`,
      expectedRevision: started.revision,
      kind: "accept_plan",
    },
  });
  const request = await bounded(originalHost.managedCreate.promise, "original goal reservation");
  await waitForNeedsAttention(runtime, cwd, started.factoryId);
  await expect(runtime.shutdown()).rejects.toMatchObject({
    code: "partial_work_checkpoint_pending",
  });
  const root = factoryRoot(await resolveGitCommonDir(cwd), started.factoryId);
  const checkpoint = await loadNativeCheckpoint(root);
  if (!checkpoint) throw new Error("The runtime must have persisted its original reservation");
  const reserved = checkpoint.managedPiAttempts?.[0];
  const task = checkpoint.tasks.find((candidate) => candidate.id === reserved?.stationId);
  if (!reserved || !task) throw new Error("The fixture requires the original journal and station");
  // Model the acknowledged, explicitly paused boundary before a first turn was admitted.
  // Keep the real runtime's plan, pin, generation, artifact store and native goal identity.
  const agent = new RestoredPausedPiAgent("restored-owner", request);
  const attempt = {
    ...reserved,
    phase: "active" as const,
    agentId: agent.id,
    sessionId: `session-${agent.id}`,
    goalRevision: 1,
  };
  checkpoint.managedPiAttempts = [attempt];
  task.status = "waiting";
  task.controlState = "paused";
  task.pausedBy = "you";
  checkpoint.revision += 1;
  persistNativeCheckpointDurablySync(root, checkpoint);
  await writeFloorOverlay(cwd, { error: null, pendingDecision: null }, started.factoryId);

  const host = new DelayedManagedPiHost();
  host.restore(agent);
  const fresh = createFactoryRuntime({ host, openkals, skipLiveModes: true, bindings: [] });
  return { cwd, started, root, checkpoint, task, attempt, agent, host, fresh };
}

test("public Retry reattaches a proven paused Pi station and station Resume activates its original goal", async () => {
  const { cwd, started, root, checkpoint, task, attempt, agent, host, fresh } =
    await pausedRuntimeRecoveryFixture();
  try {
    const snapshot = await fresh.snapshot({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
    });
    expect(snapshot.retryActivityRevision).toBe(checkpoint.revision);
    expect(snapshot.pendingDecision?.id).not.toBe("managed_pi_recovery_required");
    await fresh.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: "retry_original_paused_goal",
        kind: "accept_plan",
        expectedRevision: snapshot.revision,
        expectedActivityRevision: checkpoint.revision,
      },
    });
    let controls: Awaited<ReturnType<typeof fresh.stationControls>> | undefined;
    await vi.waitFor(async () => {
      controls = await fresh.stationControls({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
      });
      expect(controls.snapshot.engineAttached).toBe(true);
      expect(controls.controls.find((control) => control.stationId === task.id)).toMatchObject({
        controlState: "paused",
        generation: task.generation,
      });
    });
    expect(agent.managedPi.startTurn).not.toHaveBeenCalled();
    expect(agent.managedPi.transitionGoal).not.toHaveBeenCalled();
    const beforeResume = await loadNativeCheckpoint(root);
    if (!beforeResume) throw new Error("The restored checkpoint is required");
    await fresh.stationControl({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: "resume_original_paused_goal",
        kind: "resume",
        stationId: task.id,
        expectedGeneration: task.generation,
        expectedActivityRevision: beforeResume.revision,
      },
    });
    await vi.waitFor(() => expect(agent.managedPi.startTurn).toHaveBeenCalledTimes(1));
    expect(agent.managedPi.transitionGoal).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: "resume_original_paused_goal",
        status: "active",
        expectedRevision: 1,
      }),
    );
    expect(host.creates.filter((created) => created.factorySessionGoal)).toHaveLength(0);
    const resumed = (await loadNativeCheckpoint(root))?.managedPiAttempts?.[0];
    expect(resumed).toMatchObject({
      attemptId: attempt.attemptId,
      agentId: agent.id,
      sessionId: attempt.sessionId,
      provider: attempt.provider,
      goalRevision: 2,
      engineGeneration: attempt.engineGeneration,
      providerGeneration: attempt.providerGeneration,
    });
  } finally {
    agent.finishTurn.resolve();
    await expect(fresh.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 20_000);

test("public Retry still refuses a structurally recoverable Pi journal when its native session does not match", async () => {
  const { cwd, started, root, checkpoint, agent, host, fresh } =
    await pausedRuntimeRecoveryFixture();
  const goal = await agent.managedPi.getGoal();
  vi.spyOn(agent.managedPi, "getGoal").mockResolvedValue({
    ...goal,
    sessionId: "foreign-native-session",
  });
  try {
    const snapshot = await fresh.snapshot({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
    });
    expect(snapshot.retryActivityRevision).toBe(checkpoint.revision);
    await expect(
      fresh.command({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
        command: {
          id: "retry_native_owner_mismatch",
          kind: "accept_plan",
          expectedRevision: snapshot.revision,
          expectedActivityRevision: checkpoint.revision,
        },
      }),
    ).rejects.toThrow("Managed Pi goal acknowledgement does not match its Factory reservation");
    await vi.waitFor(async () => {
      const stopped = await fresh.snapshot({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
      });
      expect(stopped.engineAttached).toBe(false);
      expect(stopped.status).toBe("needs_attention");
      expect(stopped.error).toContain("does not match its Factory reservation");
    });
    expect(agent.managedPi.transitionGoal).not.toHaveBeenCalled();
    expect(agent.managedPi.startTurn).not.toHaveBeenCalled();
    expect(host.creates.filter((created) => created.factorySessionGoal)).toHaveLength(0);
    expect(await loadNativeCheckpoint(root)).toEqual(checkpoint);
  } finally {
    await expect(fresh.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 20_000);

test.each(["completion", "capture"])(
  "an accepted Pi result offers Retry with missing %s evidence explicit",
  async (missing) => {
    const { cwd, started, root, checkpoint, task, attempt, agent, host, fresh } =
      await pausedRuntimeRecoveryFixture();
    const raw = '{"ok":true}';
    const accepted = {
      ...attempt,
      phase: "receipt_accepted" as const,
      receiptDigest: createHash("sha256").update(raw).digest("hex"),
      artifactCommit: "a".repeat(40),
      artifactDigest: "b".repeat(40),
      turns: [
        {
          phase: "settled" as const,
          dispatchId: "accepted-dispatch",
          promptDigest: "c".repeat(64),
          turnId: "accepted-turn",
        },
      ],
      completionCommandId: "pending",
    };
    accepted.completionCommandId = managedPiCompletionId(
      accepted,
      accepted.receiptDigest,
      accepted.artifactCommit,
      accepted.artifactDigest,
    );
    checkpoint.managedPiAttempts = [accepted];
    Object.assign(task, {
      status: "completed",
      controlState: undefined,
      pausedBy: undefined,
      lastRawText: raw,
      lastOutcome: "completed",
      lastResultGeneration: task.generation,
      resolvedBinding: {
        provider: accepted.provider,
        independenceClass: "minimax",
        agentId: accepted.agentId!,
        generation: accepted.providerGeneration,
      },
    });
    checkpoint.revision += 1;
    persistNativeCheckpointDurablySync(root, checkpoint);
    const detail =
      "Pi goal completion could not be confirmed against the accepted result. Manual recovery is required.";
    const currentError =
      missing === "capture"
        ? "The accepted Pi writer capture could not be verified. Its work was retained."
        : detail;
    await writeFloorOverlay(
      cwd,
      { error: currentError, pendingDecision: managedPiRecoveryDecision(detail) },
      started.factoryId,
    );
    try {
      const snapshot = await fresh.snapshot({
        cwd,
        workspaceId: "wks_managed_pi",
        factoryId: started.factoryId,
      });
      expect(snapshot.pendingDecision?.options.some((option) => option.id === "retry")).toBe(true);
      expect(snapshot.error).toContain(
        missing === "capture"
          ? "writer capture could not be verified"
          : "completion acknowledgement",
      );
      expect(snapshot.pendingDecision?.whyNow).toContain("without repeating the station");
      expect(snapshot.watch.tasks.find((candidate) => candidate.id === task.id)?.status).toBe(
        "completed",
      );
      expect(snapshot.retryActivityRevision).toBe(checkpoint.revision);
      expect(agent.managedPi.transitionGoal).not.toHaveBeenCalled();
      expect(agent.managedPi.startTurn).not.toHaveBeenCalled();
      expect(host.creates).toHaveLength(0);
    } finally {
      await fresh.shutdown();
    }
  },
  20000,
);

test("a settled managed Pi finalize failure records its failing step in the halt detail", async () => {
  const host = new DelayedManagedPiHost(false, "settle");
  const { cwd, runtime, started } = await configuredRuntime(host);
  try {
    await runtime.command({
      cwd,
      workspaceId: "wks_managed_pi",
      factoryId: started.factoryId,
      command: {
        id: `accept_settle_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    await bounded(host.managedCreate.promise, "managed Pi creation");
    const snapshot = await waitForNeedsAttention(runtime, cwd, started.factoryId);
    expect(snapshot.error).toContain("Pi goal completion could not be confirmed");
    expect(snapshot.error).toContain("Completion step failed:");
    expect(snapshot.error).toContain("The Pi result cannot be accepted for this station");
    expect(snapshot.error).toContain("Station outcome: failed");
    expect(snapshot.error).toContain('Station result: {"ok":false,"code":"empty_generation"');
  } finally {
    await expect(runtime.shutdown()).rejects.toMatchObject({
      code: "partial_work_checkpoint_pending",
    });
  }
}, 20_000);

class SlowThenSettledManagedPiAgent extends PassiveAgent {
  readonly managedPi: NonNullable<HostedAgent["managedPi"]>;
  private pendingSeen = 0;

  constructor(
    id: string,
    request: AgentCreateRequest,
    private readonly pendingObservations: number,
  ) {
    super(id, request);
    const goal = request.factorySessionGoal;
    if (!goal) throw new Error("The slow fixture requires its original station goal");
    const state: ManagedPiGoalState = {
      version: 1,
      goalId: goal.goalId,
      generation: goal.generation,
      objectiveDigest: goal.objectiveDigest,
      sessionId: `session-${id}`,
      status: "active",
      revision: 0,
      visibility: "branch-visible",
    };
    this.managedPi = {
      getGoal: async () => state,
      transitionGoal: vi.fn<NonNullable<HostedAgent["managedPi"]>["transitionGoal"]>(
        async () => state,
      ),
      startTurn: async () => ({ turnId: "turn-1" }),
      waitTurn: async (input: {
        dispatchId: string;
        expectedTurnId?: string;
        expectedPromptDigest?: string;
        timeoutMs: number;
      }) => {
        if (this.pendingSeen < this.pendingObservations) {
          this.pendingSeen += 1;
          // Each pending observation consumes most of a 100ms wait window, so
          // three of them exceed any single fixed deadline.
          await new Promise((resolve) => setTimeout(resolve, 60));
          return { status: "pending" as const };
        }
        return {
          status: "settled" as const,
          receipt: {
            version: 1 as const,
            dispatchId: input.dispatchId,
            goalId: state.goalId,
            generation: state.generation,
            turnId: input.expectedTurnId ?? "turn-1",
            outcome: "completed" as const,
            resultText: WRITER_OK_RECEIPT_JSON,
            error: null,
          },
        };
      },
      stopTurn: async () => ({ status: "not_running" as const }),
    };
  }
}

test("a live pending turn refreshes the managed wait window instead of expiring it", async () => {
  const goalInput = {
    version: 1 as const,
    scope: "station" as const,
    goalId: "goal-slow",
    factoryId: "factory-slow",
    stationId: "station_maker",
    generation: 1,
    objective: "Slow fixture goal",
    objectiveDigest: "a".repeat(64),
  };
  const request: AgentCreateRequest = {
    provider: "pi/minimax/MiniMax-M3",
    cwd: "/tmp",
    workspaceId: "wks_managed_pi",
    openkalsTools: "none",
    autoArchive: false,
    labels: { [FACTORY_LABEL_ROLE]: "implementation" },
    factorySessionGoal: goalInput,
  };
  const slowNative = new SlowThenSettledManagedPiAgent("managed-slow", request, 3);
  const memoryJournal = {
    attempts: new Map<string, any>(),
    async reserve(reservation: any) {
      this.attempts.set(reservation.attemptId, { ...reservation, turns: [] });
      return this.attempts.get(reservation.attemptId);
    },
    async created(attemptId: string, agentId: string, goal: any) {
      const attempt = this.attempts.get(attemptId);
      attempt.agentId = agentId;
      attempt.goalRevision = goal.revision;
      return attempt;
    },
    async prepareTurn(attemptId: string, dispatchId: string) {
      this.attempts.get(attemptId).turns.push({ phase: "pending", dispatchId });
      return this.attempts.get(attemptId);
    },
    async admitted(attemptId: string, dispatchId: string, turnId: string) {
      const attempt = this.attempts.get(attemptId);
      const turn = attempt.turns.find((entry: any) => entry.dispatchId === dispatchId);
      turn.phase = "running";
      turn.turnId = turnId;
      return attempt;
    },
    async settled(attemptId: string, dispatchId: string, turnId: string) {
      const attempt = this.attempts.get(attemptId);
      const turn = attempt.turns.find((entry: any) => entry.dispatchId === dispatchId);
      turn.phase = "settled";
      return attempt;
    },
  };
  const { createManagedPiAgent } = await import("./execution/managed-pi-agent.server");
  const signal = new AbortController().signal;
  const { agent } = await createManagedPiAgent({
    host: {
      supportsManagedPiGoals: async () => true,
      create: async () => slowNative as unknown as HostedAgent,
      list: async () => [],
      ref: () => slowNative as unknown as HostedAgent,
    } as never,
    create: request,
    goal: goalInput,
    journal: memoryJournal as never,
    request: {
      stationId: "station_maker",
      factoryId: "factory-slow",
      targetTaskGeneration: 1,
      authority: "write",
    } as never,
    signal,
  });
  await agent.send("goal prompt", { messageId: "m1" });
  // Three pending observations, each ~40ms apart, inside a 100ms window: the
  // total exceeds one window, so a fixed deadline would expire; a refreshed
  // window must let the settled observation arrive.
  const result = await agent.waitForFinish(100);
  expect(result.status).toBe("idle");
  expect(result.lastMessage).toBe(WRITER_OK_RECEIPT_JSON);
}, 25_000);
