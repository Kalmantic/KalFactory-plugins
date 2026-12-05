import {
  CHECKER_PHASE_1_OUTPUT_SCHEMA,
  CHECKER_PHASE_2_OUTPUT_SCHEMA,
} from "./host-browser-output-schema.server";
import { createHash } from "node:crypto";
import { stationRecoveryOwners } from "./station-recovery-owner.server";
import { RecoveryAccessUnsupportedError } from "../templates/providers.server";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";
import { createOpenKalsStationExecutor, StationExecutorError } from "./openkals-station.server";
import {
  loadProviderCapabilities,
  withBindingCapabilities,
} from "../harness/provider-capabilities.server";
import {
  createProviderHealthTracker,
  type ProviderHealthTracker,
} from "../harness/provider-health.server";
import { isStrictJsonPrompt } from "../harness/skill-renderer.server";
import type { ProviderModelRef } from "../ids.shared";
import { ensureBriefHasExactConstraints } from "../intake/brief-provenance.shared";
import type { StationRunRequest } from "../ports.shared";
import type { ContextHandoffRecorder } from "./context-handoffs.server";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_GENERATION,
  FACTORY_LABEL_STATION_ID,
} from "../recovery/ledger-state.shared";

class FakeAgent implements HostedAgent {
  nativeCodexGoal = {
    start: async (input: { goalId: string; objective: string; deferActivation?: boolean }) => {
      this.host.nativeGoalStarts.push(input);
      this.host.recordSend({
        agentId: this.id,
        text: `/goal ${input.objective}`,
        messageId: `${input.goalId}:goal`,
      });
    },
    complete: async (input: { goalId: string; objective: string }) => {
      this.host.nativeGoalCompletions.push({ agentId: this.id, ...input });
      if (this.host.nativeGoalCompletionError) throw this.host.nativeGoalCompletionError;
      this.snapshot.status = "idle";
    },
  };
  snapshot: HostedAgentSnapshot;
  waitCalls = 0;
  private waits: Array<(result: AgentTurnResult) => void> = [];
  private readonly waitCallWaiters: Array<{ count: number; resolve: () => void }> = [];
  private resolveWaiting: (() => void) | null = null;
  private waiting: Promise<void>;

  constructor(
    private readonly host: FakeAgentHost,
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

  waitForWaitCount(count: number): Promise<void> {
    if (this.waitCalls >= count) return Promise.resolve();
    return new Promise((resolve) => this.waitCallWaiters.push({ count, resolve }));
  }

  async send(text: string, options: AgentSendOptions): Promise<void> {
    if (!options.activeTurnBehavior) {
      await this.host.waitForInitialSend();
    }
    this.host.recordSend({
      agentId: this.id,
      text,
      messageId: options.messageId,
      activeTurnBehavior: options.activeTurnBehavior,
      ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
    });
    this.snapshot.status = "running";
    this.snapshot.attentionReason = null;
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    this.waitCalls += 1;
    for (let index = this.waitCallWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waitCallWaiters[index]!;
      if (this.waitCalls >= waiter.count) {
        this.waitCallWaiters.splice(index, 1);
        waiter.resolve();
      }
    }
    const queued = this.host.takeTurn(this.request.provider);
    if (queued) {
      return this.observeTurn(queued);
    }
    if (this.host.holdWaits) {
      this.resolveWaiting?.();
      return await new Promise<AgentTurnResult>((resolve) => {
        this.waits.push((turn) => resolve(this.observeTurn(turn)));
      });
    }
    return this.observeTurn(this.host.defaultTurn);
  }

  release(result: AgentTurnResult): void {
    const wait = this.waits.shift();
    if (!wait) {
      throw new Error(`No held wait on ${this.id}`);
    }
    wait(result);
  }

  private observeTurn(turn: AgentTurnResult): AgentTurnResult {
    if (turn.status === "idle") {
      this.snapshot.status = "idle";
      this.snapshot.attentionReason = null;
    }
    return turn;
  }

  async cancel(): Promise<void> {
    this.host.cancels.push(this.id);
    this.host.stopRequests.push(this.id);
    if (this.host.cancelError) throw this.host.cancelError;
    this.snapshot.status = "closed";
  }

  async retire(input: {
    expectedMessageId: string;
    expectedBinding: string;
  }): Promise<
    { kind: "retired"; archivedAt: string } | { kind: "changed" } | { kind: "unconfirmed" }
  > {
    this.host.retirements.push({ agentId: this.id, ...input });
    this.host.stopRequests.push(this.id);
    const overridden = await this.host.retirement?.(this, input);
    if (overridden) return overridden;
    this.snapshot.status = "closed";
    delete this.snapshot.nativeGoalUnsettled;
    return { kind: "retired", archivedAt: "2026-11-18T00:00:00.000Z" };
  }

  async archive(): Promise<void> {
    this.host.archives.push(this.id);
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    if (this.host.refreshObservation) {
      return this.host.refreshObservation(this.snapshot);
    }
    if (this.host.idleAfterWaitError && this.waitCalls >= 1) {
      this.snapshot.status = "idle";
      this.snapshot.attentionReason = "finished";
      return this.snapshot;
    }
    if (this.host.reconcileAfterTimeout && this.waitCalls >= 1) {
      this.snapshot.status = "idle";
      this.snapshot.attentionReason = "finished";
      this.host.enqueue(this.request.provider, {
        status: "idle",
        error: null,
        lastMessage: '{"ok":true}',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    }
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    if (this.host.currentObservation) {
      return this.host.currentObservation(this.snapshot);
    }
    return this.snapshot;
  }
}

class FakeAgentHost implements AgentHost {
  assertPromptOutputSchemaSupport() {}
  creates: AgentCreateRequest[] = [];
  sends: Array<{
    agentId: string;
    text: string;
    messageId: string;
    activeTurnBehavior?: "interrupt" | "steer";
    outputSchema?: Record<string, unknown>;
  }> = [];
  goalSends: Array<{
    agentId: string;
    text: string;
    messageId: string;
  }> = [];
  nativeGoalStarts: Array<{ goalId: string; objective: string; deferActivation?: boolean }> = [];
  nativeGoalCompletions: Array<{ agentId: string; goalId: string; objective: string }> = [];
  nativeGoalCompletionError: Error | null = null;
  cancels: string[] = [];
  stopRequests: string[] = [];
  archives: string[] = [];
  retirements: Array<{ agentId: string; expectedMessageId: string; expectedBinding: string }> = [];
  retirement?: (
    agent: FakeAgent,
    input: { expectedMessageId: string; expectedBinding: string },
  ) => Promise<
    | { kind: "retired"; archivedAt: string }
    | { kind: "changed" }
    | { kind: "unconfirmed" }
    | undefined
  >;
  defaultTurn: AgentTurnResult = {
    status: "idle",
    error: null,
    lastMessage: '{"ok":true}',
    usage: { inputTokens: 4, outputTokens: 2 },
  };
  holdWaits = false;
  holdInitialSends = false;
  initialSendError: Error | null = null;
  cancelError: Error | null = null;
  onSend: ((send: (typeof this.sends)[number]) => void) | undefined;
  onGoalSend: ((send: (typeof this.goalSends)[number]) => void) | undefined;
  reconcileAfterTimeout = false;
  idleAfterWaitError = false;
  refreshObservation?: (snapshot: HostedAgentSnapshot) => HostedAgentSnapshot | null;
  currentObservation?: (snapshot: HostedAgentSnapshot) => HostedAgentSnapshot | null;
  private readonly turns = new Map<string, AgentTurnResult[]>();
  private readonly agents = new Map<string, FakeAgent>();
  private nextId = 1;
  private firstAgent!: Promise<FakeAgent>;
  private resolveFirstAgent!: (agent: FakeAgent) => void;
  private readonly createWaiters: Array<{ count: number; resolve: () => void }> = [];
  private readonly sendWaiters: Array<{ count: number; resolve: () => void }> = [];
  private initialSendStarted: Promise<void>;
  private resolveInitialSendStarted!: () => void;
  private initialSendReleased: Promise<void>;
  private resolveInitialSendReleased!: () => void;
  launchError: Error | null = null;
  listError: Error | null = null;
  listedAgents: HostedAgentSnapshot[] = [];
  listCalls = 0;
  listOptions: Array<{ includeArchived?: boolean; labels?: Record<string, string> } | undefined> =
    [];

  constructor() {
    this.firstAgent = new Promise((resolve) => {
      this.resolveFirstAgent = resolve;
    });
    this.initialSendStarted = new Promise((resolve) => {
      this.resolveInitialSendStarted = resolve;
    });
    this.initialSendReleased = new Promise((resolve) => {
      this.resolveInitialSendReleased = resolve;
    });
  }

  async waitForInitialSend(): Promise<void> {
    this.resolveInitialSendStarted();
    if (!this.holdInitialSends) {
      if (this.initialSendError) throw this.initialSendError;
      return;
    }
    await this.initialSendReleased;
    if (this.initialSendError) throw this.initialSendError;
  }

  waitUntilInitialSend(): Promise<void> {
    return this.initialSendStarted;
  }

  releaseInitialSend(): void {
    this.resolveInitialSendReleased();
  }

  waitForFirstAgent(): Promise<FakeAgent> {
    return this.firstAgent;
  }

  waitForCreateCount(count: number): Promise<void> {
    if (this.creates.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.createWaiters.push({ count, resolve }));
  }

  recordSend(send: (typeof this.sends)[number]): void {
    if (send.messageId.endsWith(":goal")) {
      this.goalSends.push(send);
      this.onGoalSend?.(send);
      return;
    }
    this.sends.push(send);
    this.onSend?.(send);
    for (let index = this.sendWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.sendWaiters[index]!;
      if (this.sends.length >= waiter.count) {
        this.sendWaiters.splice(index, 1);
        waiter.resolve();
      }
    }
  }

  waitForSendCount(count: number): Promise<void> {
    if (this.sends.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.sendWaiters.push({ count, resolve }));
  }

  addExisting(snapshot: HostedAgentSnapshot): FakeAgent {
    const agent = new FakeAgent(this, snapshot.id, {
      provider: snapshot.provider,
      cwd: "/tmp/factory",
      labels: snapshot.labels,
      openkalsTools: "none",
      autoArchive: false,
    });
    agent.snapshot = { ...snapshot, labels: { ...snapshot.labels } };
    this.agents.set(agent.id, agent);
    return agent;
  }

  enqueue(provider: string, result: AgentTurnResult): void {
    const list = this.turns.get(provider) ?? [];
    list.push(result);
    this.turns.set(provider, list);
  }

  takeTurn(provider: string): AgentTurnResult | null {
    const list = this.turns.get(provider) ?? [];
    return list.shift() ?? null;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    if (this.launchError) {
      const error = this.launchError;
      this.launchError = null;
      throw error;
    }
    this.creates.push(request);
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new FakeAgent(this, id, request);
    this.agents.set(id, agent);
    if (this.creates.length === 1) {
      this.resolveFirstAgent(agent);
    }
    for (let index = this.createWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.createWaiters[index]!;
      if (this.creates.length >= waiter.count) {
        this.createWaiters.splice(index, 1);
        waiter.resolve();
      }
    }
    return agent;
  }

  async list(options?: {
    includeArchived?: boolean;
    labels?: Record<string, string>;
  }): Promise<HostedAgentSnapshot[]> {
    this.listCalls += 1;
    this.listOptions.push(options);
    if (this.listError) {
      const error = this.listError;
      this.listError = null;
      throw error;
    }
    return [...this.listedAgents, ...this.agents.values()].map((agent) =>
      agent instanceof FakeAgent ? agent.snapshot : agent,
    );
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }

  agent(id: string): FakeAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}

const SCHEMA = z.object({ ok: z.boolean() }).strict();
const CAPABILITIES = loadProviderCapabilities();
const CLAUDE_USAGE_CREDITS_LIMIT =
  "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue.";
const CLAUDE_USAGE_CREDITS_RESPONSES: ReadonlyArray<[string, AgentTurnResult]> = [
  [
    "idle last message",
    { status: "idle", error: null, lastMessage: CLAUDE_USAGE_CREDITS_LIMIT, usage: null },
  ],
  [
    "error field",
    { status: "error", error: CLAUDE_USAGE_CREDITS_LIMIT, lastMessage: null, usage: null },
  ],
];
const UNRESUMABLE_REPAIR_STATES: ReadonlyArray<
  [string, HostedAgentSnapshot["status"], HostedAgentSnapshot["attentionReason"]]
> = [
  ["running", "running", null],
  ["initializing", "initializing", null],
  ["idle without finished", "idle", null],
  ["permission pause", "idle", "permission"],
  ["closed", "closed", null],
  ["error status", "error", null],
  ["attention error", "idle", "error"],
];

function executor(
  host: FakeAgentHost,
  input: {
    capabilities?: typeof CAPABILITIES;
    recoveryBindings?: ((cwd: string) => Promise<readonly ProviderModelRef[]>) | null;
    pool?: ProviderModelRef[];
    now?: () => number;
    cooldownMs?: number;
    maxProviderAttempts?: number;
    cwd?: string;
    workspaceId?: string;
    thinkingOptionIdFor?: (binding: string, role?: string) => string | undefined;
    resultSchema?: z.ZodType | null;
    health?: ProviderHealthTracker;
    contextHandoffRecorder?: ContextHandoffRecorder;
    gamePlanSource?: import("../knowledge/game-plan-publication.shared").GamePlanPublication;
  } = {},
) {
  const pool = input.pool ?? ["codex/gpt-5.4", "claude/opus"];
  return createOpenKalsStationExecutor({
    host,
    capabilities: input.capabilities ?? CAPABILITIES,
    health:
      input.health ??
      createProviderHealthTracker({ cooldownMs: input.cooldownMs ?? 60_000, now: input.now }),
    pool,
    recoveryBindings:
      input.recoveryBindings === null ? undefined : (input.recoveryBindings ?? (async () => pool)),
    factoryId: "factory_station01",
    cwd: input.cwd ?? "/tmp/factory",
    workspaceId: input.workspaceId,
    parentAgentId: "agent_governor",
    maxProviderAttempts: input.maxProviderAttempts ?? 3,
    ...(input.resultSchema === null ? {} : { resultSchema: input.resultSchema ?? SCHEMA }),
    now: input.now,
    thinkingOptionIdFor: input.thinkingOptionIdFor,
    contextHandoffRecorder: input.contextHandoffRecorder,
    gamePlanSource: input.gamePlanSource,
  });
}

function request(overrides: Partial<StationRunRequest> = {}): StationRunRequest {
  return {
    stationId: "station_implementation",
    skillId: "implementation",
    provider: "codex/gpt-5.4",
    prompt: "Write the module",
    outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
    goal: "Start without crashing",
    commandId: "cmd_run",
    recoveryParentAttempts: { limit: 5, used: 1 },
    ...overrides,
  };
}

test.each([
  {
    stage: "goal",
    hook: "onGoalSend",
    diagnostic: "Claude stopped unexpectedly (signal SIGKILL).",
  },
  { stage: "prompt", hook: "onSend", diagnostic: "Claude stopped unexpectedly (signal SIGKILL)." },
  {
    stage: "goal with SIGTERM",
    hook: "onGoalSend",
    diagnostic: "Claude stopped unexpectedly (signal SIGTERM).",
  },
] as const)(
  "a confirmed process death during the initial $stage send restarts the selected model",
  async ({ hook, diagnostic }) => {
    const binding = "claude/claude-haiku-4-5";
    const host = new FakeAgentHost();
    host[hook] = (send) => {
      if (send.agentId === "agent_1") throw new Error("initial send failed");
    };
    host.refreshObservation = (snapshot) =>
      snapshot.id === "agent_1"
        ? {
            ...snapshot,
            status: "error",
            lastError: diagnostic,
          }
        : snapshot;
    await expect(
      executor(host, { pool: [binding], maxProviderAttempts: 1 }).run(
        request({ provider: binding, providerPin: "required" }),
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ exitStatus: "completed", binding, generation: 2 });
    expect(host.creates.map((created) => created.provider)).toEqual([binding, binding]);
    expect(host.creates.map((created) => created.labels[FACTORY_LABEL_GENERATION])).toEqual([
      "1",
      "2",
    ]);
    expect(host.stopRequests).toContain("agent_1");
  },
);

test.each([
  {
    name: "running worker",
    status: "running",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  },
  {
    name: "initializing worker",
    status: "initializing",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  },
  {
    name: "resumable closed agent",
    status: "closed",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  },
  { name: "error without a diagnostic", status: "error", lastError: undefined },
  { name: "nonterminal control error", status: "error", lastError: "Goal update refused" },
] as const)("a rejected initial send does not replay a $name", async ({ status, lastError }) => {
  const host = new FakeAgentHost();
  const failure = new Error("initial send not confirmed");
  host.initialSendError = failure;
  host.refreshObservation = (snapshot) => ({ ...snapshot, status, lastError });
  await expect(
    executor(host, { pool: ["claude/claude-haiku-4-5"], maxProviderAttempts: 1 }).run(
      request({ provider: "claude/claude-haiku-4-5", providerPin: "required" }),
      new AbortController().signal,
    ),
  ).rejects.toBe(failure);
  expect(host.creates).toHaveLength(1);
  expect(host.stopRequests).toEqual([]);
});

test("a failed diagnostic refresh does not authorize replay of an initial send", async () => {
  const host = new FakeAgentHost();
  const failure = new Error("initial send not confirmed");
  host.initialSendError = failure;
  host.refreshObservation = () => {
    throw new Error("offline");
  };
  await expect(executor(host).run(request(), new AbortController().signal)).rejects.toBe(failure);
  expect(host.creates).toHaveLength(1);
});

test("a confirmed startup crash still waits for cancellation acknowledgement before replacing its agent", async () => {
  const host = new FakeAgentHost();
  host.initialSendError = new Error("initial send failed");
  const stopFailure = new Error("Stop could not be confirmed");
  host.cancelError = stopFailure;
  host.refreshObservation = (snapshot) => ({
    ...snapshot,
    status: "error",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  });
  await expect(executor(host).run(request(), new AbortController().signal)).rejects.toBe(
    stopFailure,
  );
  expect(host.creates).toHaveLength(1);
});

test("repeated startup process crashes use one shared same-model restart budget", async () => {
  const binding = "claude/claude-haiku-4-5";
  const host = new FakeAgentHost();
  host.initialSendError = new Error("initial send failed");
  host.refreshObservation = (snapshot) => ({
    ...snapshot,
    status: "error",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  });
  await expect(
    executor(host, { pool: [binding], maxProviderAttempts: 1 }).run(
      request({ provider: binding, providerPin: "required" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_process_crash" });
  expect(host.creates.map((created) => created.provider)).toEqual([binding, binding]);
});

test("startup and turn crashes consume the same single restart budget", async () => {
  const binding = "claude/claude-haiku-4-5";
  const host = new FakeAgentHost();
  host.onGoalSend = (send) => {
    if (send.agentId === "agent_1") throw new Error("initial send failed");
  };
  host.refreshObservation = (snapshot) =>
    snapshot.id === "agent_1"
      ? { ...snapshot, status: "error", lastError: "Claude stopped unexpectedly (signal SIGKILL)." }
      : snapshot;
  host.enqueue(binding, {
    status: "error",
    error: "Claude Code process terminated by signal SIGKILL",
    lastMessage: null,
    usage: null,
  });
  await expect(
    executor(host, { pool: [binding], maxProviderAttempts: 1 }).run(
      request({ provider: binding, providerPin: "required" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_process_crash" });
  expect(host.creates.map((created) => created.provider)).toEqual([binding, binding]);
});

test("aborting during a failed initial send does not create a replacement", async () => {
  const host = new FakeAgentHost();
  host.holdInitialSends = true;
  const failure = new Error("initial send failed");
  host.initialSendError = failure;
  host.refreshObservation = (snapshot) => ({
    ...snapshot,
    status: "error",
    lastError: "Claude stopped unexpectedly (signal SIGKILL).",
  });
  const controller = new AbortController();
  const running = executor(host).run(request(), controller.signal);
  const rejected = expect(running).rejects.toBe(failure);
  await host.waitUntilInitialSend();
  controller.abort();
  host.releaseInitialSend();
  await rejected;
  expect(host.creates).toHaveLength(1);
});

test.each([
  "Agent process crashed: SIGKILL",
  "Claude Code process exited with code 1",
  "Claude Code process terminated by signal SIGTERM",
])("a crashed pinned Haiku station restarts on its selected model: %s", async (crashError) => {
  const binding = "claude/claude-haiku-4-5";
  const host = new FakeAgentHost();
  host.enqueue(binding, {
    status: "error",
    error: crashError,
    lastMessage: null,
    usage: null,
  });
  host.enqueue(binding, { status: "idle", error: null, lastMessage: '{"ok":true}', usage: null });
  const station = executor(host, { pool: [binding], maxProviderAttempts: 1 });
  await expect(
    station.run(
      request({ provider: binding, providerPin: "required" }),
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({
    exitStatus: "completed",
    binding,
    generation: 2,
  });
  expect(host.creates.map((created) => created.provider)).toEqual([binding, binding]);
  expect(host.creates.map((created) => created.labels[FACTORY_LABEL_GENERATION])).toEqual([
    "1",
    "2",
  ]);
});

test("repeated process crashes stop after one same-model restart without provider wait", async () => {
  const binding = "claude/claude-haiku-4-5";
  const host = new FakeAgentHost();
  host.enqueue(binding, {
    status: "error",
    error: "Agent process crashed: SIGKILL",
    lastMessage: null,
    usage: null,
  });
  host.enqueue(binding, {
    status: "error",
    error: "Agent process crashed: SIGKILL",
    lastMessage: null,
    usage: null,
  });
  const station = executor(host, { pool: [binding] });
  await expect(
    station.run(
      request({ provider: binding, providerPin: "required" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_process_crash" });
  expect(host.creates.map((created) => created.provider)).toEqual([binding, binding]);
});

function listedStation(input: {
  id: string;
  factoryId?: string;
  stationId?: string;
  generation?: string;
  workspaceId?: string;
  status?: HostedAgentSnapshot["status"];
  provider?: string;
  attentionReason?: HostedAgentSnapshot["attentionReason"];
}): HostedAgentSnapshot {
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    status: input.status ?? "error",
    labels: {
      [FACTORY_LABEL_FACTORY_ID]: input.factoryId ?? "factory_station01",
      [FACTORY_LABEL_STATION_ID]: input.stationId ?? "station_implementation",
      [FACTORY_LABEL_GENERATION]: input.generation ?? "2",
    },
    provider: input.provider ?? "opencode/anthropic/claude-sonnet-4",
    attentionReason: input.attentionReason === undefined ? "error" : input.attentionReason,
  };
}

describe("openKals station executor", () => {
  test("keeps Pi objectives in each task message and out of the system policy", async () => {
    const host = new FakeAgentHost();
    const binding = "pi/anthropic/claude-sonnet-5";
    const stations = createOpenKalsStationExecutor({
      host,
      capabilities: withBindingCapabilities(CAPABILITIES, { [binding]: "anthropic-claude" }),
      health: createProviderHealthTracker({ cooldownMs: 60_000 }),
      pool: [binding],
      factoryId: "factory_pigoals",
      cwd: "/same-project",
      maxProviderAttempts: 1,
      resultSchema: SCHEMA,
    });
    await Promise.all([
      stations.run(
        request({
          provider: binding,
          stationId: "station_maker",
          instructions: "Persist notes",
          goal: "Build notes",
          commandId: "pi_maker",
        }),
        new AbortController().signal,
      ),
      stations.run(
        request({
          provider: binding,
          stationId: "station_design",
          role: "design",
          instructions: "Describe the notes journey",
          goal: "Build notes",
          commandId: "pi_design",
        }),
        new AbortController().signal,
      ),
    ]);
    const maker = host.creates.find(
      (entry) => entry.labels[FACTORY_LABEL_STATION_ID] === "station_maker",
    )!;
    const design = host.creates.find(
      (entry) => entry.labels[FACTORY_LABEL_STATION_ID] === "station_design",
    )!;
    for (const agent of [maker, design]) {
      expect(agent.systemPrompt).toContain("approved Factory goal and assigned station work");
      expect(agent.systemPrompt).not.toContain("Build notes");
      expect(agent.systemPrompt).not.toContain("Persist notes");
      expect(agent.systemPrompt).not.toContain("Describe the notes journey");
    }
    expect(
      host.sends.some(
        (send) =>
          send.text.includes("Factory goal: Build notes") && send.text.includes("Persist notes"),
      ),
    ).toBe(true);
    expect(
      host.sends.some(
        (send) =>
          send.text.includes("Factory goal: Build notes") &&
          send.text.includes("Describe the notes journey"),
      ),
    ).toBe(true);
    expect(host.goalSends).toEqual([]);
  });
  test.each(["PR", "New Build"])(
    "%s workers receive the approved collision-safe Game Plan without changing their task",
    async (kind) => {
      const host = new FakeAgentHost();
      const gamePlanSource = {
        schemaVersion: 1 as const,
        intakeId: `intake_${"a".repeat(24)}`,
        approvedBriefDigest: "b".repeat(64),
        documentPath: `docs/factory-game-plan-intake_${"a".repeat(24)}.md`,
      };
      const instructions =
        "Configured Design guidance. Preserve the station checklist and contract.";
      const run = request({
        provider: "claude/opus",
        role: "design",
        sourceRole: "design",
        instructions,
        goal: `${kind}: approved complete brief`,
      });
      await executor(host, { gamePlanSource }).run(run, new AbortController().signal);
      expect(host.goalSends[0]?.text).toContain(gamePlanSource.documentPath);
      expect(host.sends[0]?.text).toContain(gamePlanSource.approvedBriefDigest);
      expect(host.sends[0]?.text).toContain(`${kind}: approved complete brief`);
      expect(host.sends[0]?.text).toContain(instructions);
      expect(host.sends[0]?.text).toContain("not new scope or authority");
      expect(run.instructions).toBe(instructions);
    },
  );
  test("binds created stations to the Factory execution workspace", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host, { workspaceId: "wks_factory" });

    await stations.run(request(), new AbortController().signal);

    expect(host.creates[0]).toMatchObject({
      cwd: "/tmp/factory",
      workspaceId: "wks_factory",
    });
  });

  test("settles an owned Codex goal before returning a completed station", async () => {
    const host = new FakeAgentHost();
    const result = await executor(host).run(
      request({ provider: "codex/gpt-5", commandId: "owned-phase" }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(host.nativeGoalCompletions).toHaveLength(1);
    expect(host.nativeGoalCompletions[0]).toMatchObject({
      agentId: result.agentId,
      objective: host.goalSends[0]!.text.slice(6),
    });
    expect(host.archives).toEqual([]);
  });

  test("does not advance or fail over when native Codex goal settlement fails", async () => {
    const host = new FakeAgentHost();
    host.nativeGoalCompletionError = new Error("newer goal was preserved");
    await expect(
      executor(host).run(
        request({ provider: "codex/gpt-5", commandId: "uncertain-phase" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "native_goal_settlement_unconfirmed" });
    expect(host.creates).toHaveLength(1);
    expect(host.archives).toEqual([]);
    expect(host.stopRequests).toEqual([]);
  });

  test("Claude uses strict JSON prompts and Codex uses native outputSchema with the author receipt contract", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host);
    await stations.run(
      request({ provider: "claude/opus", commandId: "cmd_claude" }),
      new AbortController().signal,
    );
    expect(host.creates[0]?.outputSchema).toBeUndefined();
    expect(host.creates[0]?.openkalsTools).toBe("none");
    expect(host.creates[0]?.autoArchive).toBe(false);
    expect(host.creates[0]?.parentAgentId).toBe("agent_governor");
    expect(host.goalSends[0]).toMatchObject({
      agentId: "agent_1",
      messageId: "cmd_claude:goal",
      text: "/goal Implementation goal: Start without crashing",
    });
    expect(host.sends[0]?.text).not.toContain("The Governor routes it.");
    expect(host.sends[0]?.text).toContain("do not ask another station or the human");
    expect(host.sends[0]?.text).toContain("Factory goal: Start without crashing");
    expect(host.sends[0]?.text).toContain("\n\nImplementation goal:\n\n");
    expect(host.sends[0]?.text).not.toContain("\nGoal: ");
    expect(isStrictJsonPrompt(host.sends[0]?.text ?? "")).toBe(true);

    await stations.run(
      request({ provider: "codex/gpt-5.4", stationId: "station_checking", commandId: "cmd_codex" }),
      new AbortController().signal,
    );
    const codex = host.creates.find((create) => create.provider === "codex/gpt-5.4");
    expect(codex?.outputSchema).toEqual({
      type: "object",
      properties: { ok: { type: "boolean" } },
    });
    expect(host.goalSends[1]).toMatchObject({
      agentId: "agent_2",
      messageId: "cmd_codex:goal",
      text: "/goal Check goal: Start without crashing",
    });
    expect(
      isStrictJsonPrompt(host.sends.find((send) => send.agentId === "agent_2")?.text ?? ""),
    ).toBe(true);
  });

  test("propagates typed app Checker phases to native goals and rendered prompts", async () => {
    const host = new FakeAgentHost();
    const bootstrapAtGoal: string[] = [];
    host.onGoalSend = () => bootstrapAtGoal.push(host.creates.at(-1)?.systemPrompt ?? "missing");
    const stations = executor(host);
    const instructions =
      "Configured review lens: inspect evidence independently. Tick the ## Checklist on docs/verification.md as items land. Game Plan source (read-only): docs/brief.md.";
    const goal = "# Factory brief\nKeep tasks after reload; preserve the original approved scope.";

    await stations.run(
      request({
        stationId: "station_checking",
        skillId: "app-checker",
        provider: "claude/opus",
        role: "checking",
        sourceRole: "checking",
        authority: "verify",
        instructions,
        goal,
        goalScope: "app_checker_phase_1",
        commandId: "cmd_checker_phase_1",
      }),
      new AbortController().signal,
    );
    await stations.run(
      request({
        stationId: "station_checking",
        skillId: "app-checker",
        provider: "claude/opus",
        role: "checking",
        sourceRole: "checking",
        authority: "verify",
        instructions,
        goal,
        goalScope: "app_checker_phase_2",
        freshSession: true,
        commandId: "cmd_checker_phase_2",
      }),
      new AbortController().signal,
    );

    expect(bootstrapAtGoal[0]).toContain("Do not send the accept receipt in Phase 1");
    expect(bootstrapAtGoal[1]).toContain("Never request host verification again");
    expect(bootstrapAtGoal[1]).not.toContain("Do not send the accept receipt in Phase 1");
    expect(host.goalSends.map((send) => send.text)).toEqual([
      "/goal Check goal: Complete the Phase 1 review when the last message is one valid requirement-backed reject receipt or one valid needs_host_verification request covering the approved outcomes. Either result completes the review; the product does not have to pass. Read the captured files with available tools before returning a verdict, without authoring product files. Only observed requirement failures justify rejection. Leave receipt-dependent verification items pending.",
      "/goal Check goal: Complete the Phase 2 review when the last message is one fresh evidence-backed final accept or reject receipt. A justified rejection completes the review even when the Host receipt failed or product outcomes remain unmet. Review the supplied immutable Host receipt, screenshots, and retained source, tests, and documentation without authoring product files. Do not start or restart the app or launch a browser, CDP, or Playwright. Never request Host verification again. Do not keep reviewing merely to obtain a passing product. Never mark unsupported product checks passed.",
    ]);
    for (const send of host.goalSends) {
      expect(send.text).not.toContain(instructions);
      expect(send.text).not.toContain(goal);
      expect(send.text).not.toContain("Tick");
      expect(send.text).not.toContain("Build slice");
    }
    for (const send of host.sends) {
      expect(send.text).toContain(instructions);
      expect(send.text).toContain(`Factory goal: ${goal}`);
    }
    expect(host.sends[0]?.text).toContain(
      "Complete Phase 1 only with either a requirement-backed reject receipt",
    );
    expect(host.sends[1]?.text).toContain("The supplied host receipt is immutable evidence.");
    expect(host.sends[1]?.text).not.toContain("When requesting host visual verification");
  });

  test("passes the trusted intent digest into the architecture prompt", async () => {
    const host = new FakeAgentHost();
    const digest = `sha256:${"bc".repeat(32)}`;

    const result = await executor(host).run(
      request({
        stationId: "station_architecture",
        skillId: "app-architecture",
        role: "architecture",
        sourceRole: "architecture",
        authority: "read",
        intentDigest: digest,
        commandId: "cmd_architecture_digest",
      }),
      new AbortController().signal,
    );

    expect(result.exitStatus).toBe("completed");
    expect(host.goalSends[0]?.text).toBe("/goal Architecture goal: Start without crashing");
    expect(host.sends[0]?.text).toContain(`Approved intent digest: ${digest}.`);
    expect(host.sends[0]?.text).toContain(
      "Copy this exact value into architecture-contract.v1.json",
    );
  });

  test("OpenCode keeps its nested model id and receives native outputSchema", async () => {
    const host = new FakeAgentHost();
    const binding = "opencode/anthropic/claude-sonnet-4";
    const result = await executor(host, { pool: [binding] }).run(
      request({ provider: binding, commandId: "cmd_opencode" }),
      new AbortController().signal,
    );

    expect(result.binding).toBe(binding);
    expect(result.resolvedBinding).toEqual({
      provider: binding,
      independenceClass: "opencode-agent",
      agentId: "agent_1",
      generation: 1,
    });
    expect(host.creates[0]).toMatchObject({
      provider: binding,
      outputSchema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
      },
    });
    expect(isStrictJsonPrompt(host.sends[0]?.text ?? "")).toBe(true);
    expect(host.goalSends).toEqual([]);
  });

  test("corrects a QA-shaped discovery result with the same agent instead of failing over", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-contract-"));
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[{"id":"save"}]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage:
        '{"revision":1,"originalGoal":"Save it","outcomes":[{"id":"save","statement":"Save it","observableEvidence":"The saved item remains visible"}]}',
      usage: null,
    });

    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_discovery",
        skillId: "scoped-discovery",
        provider: "codex/gpt-5.4",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_discovery_contract",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
    expect(JSON.parse(result.rawText)).toMatchObject({ outcomes: [{ id: "save" }] });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
    expect(host.sends[1]?.messageId).toBe("cmd_discovery_contract:station-contract-correction:v1");
    expect(host.creates[0]?.outputSchema).toMatchObject({
      required: ["revision", "originalGoal", "outcomes"],
      properties: { outcomes: { minItems: 1 } },
    });
  });

  test("gives a required discovery agent one same-agent contract correction", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[{"id":"save"}]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage:
        '{"revision":1,"originalGoal":"Save it","outcomes":[{"id":"save","statement":"Save it","observableEvidence":"The saved item remains visible"}]}',
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"] }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_required_discovery_contract",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "codex/gpt-5.4",
      agentId: "agent_1",
      generation: 1,
    });
    expect(host.creates).toHaveLength(1);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_required_discovery_contract",
      "cmd_required_discovery_contract:station-contract-correction:v1",
    ]);
    expect(host.sends[1]?.text).toContain(".openfactory/intent-contract.v1.json");
  });

  test("keeps Design on the same agent until its receipt and docs/design.md both exist", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-design-contract-"));
    const host = new FakeAgentHost();
    const receipt = '{"primaryJourney":"Save a clip","exercised":true}';
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: receipt,
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: receipt,
      usage: null,
    });
    host.onSend = (send) => {
      if (!send.messageId.endsWith(":station-contract-correction:v1")) return;
      mkdirSync(path.join(cwd, "docs"), { recursive: true });
      writeFileSync(path.join(cwd, "docs", "design.md"), "# Design\n\nSave flow.\n");
    };

    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_design",
        skillId: "experience-design",
        provider: "codex/gpt-5.4",
        role: "design",
        sourceRole: "design",
        authority: "read",
        commandId: "cmd_design_contract",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
    expect(host.creates).toHaveLength(1);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_design_contract",
      "cmd_design_contract:station-contract-correction:v1",
    ]);
    expect(host.sends[1]?.text).toContain(
      "Design must write substantive non-checklist content to docs/design.md",
    );
    expect(host.creates[0]?.outputSchema).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["primaryJourney", "exercised"],
      properties: {
        primaryJourney: { type: "string" },
        exercised: { type: "boolean" },
      },
    });
  });

  test("fails at Design after one malformed receipt correction", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-bad-design-contract-"));
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await writeFile(path.join(cwd, "docs", "design.md"), "# Design\n\nSave flow.\n");
    const host = new FakeAgentHost();
    for (let turn = 0; turn < 2; turn += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"primaryJourney":"Save a clip","exercised":"yes"}',
        usage: null,
      });
    }

    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_design",
        skillId: "experience-design",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "design",
        sourceRole: "design",
        authority: "read",
        commandId: "cmd_bad_design_contract",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      stationId: "station_design",
      exitStatus: "failed",
      failureCategory: "protocol",
    });
    expect(JSON.parse(result.rawText)).toEqual({
      ok: false,
      code: "incomplete_station_contract",
      message:
        "Design must write substantive non-checklist content to docs/design.md and a schema-valid .openfactory/experience-receipt.v1.json before Approach can start.",
    });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
  });

  test("fails at Design when the preseeded docs/design.md remains checklist-only", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-checklist-only-design-doc-"));
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await writeFile(
      path.join(cwd, "docs", "design.md"),
      [
        "# Design",
        "",
        "## Checklist",
        "",
        "- [ ] Primary journey, states, and visual direction",
        "- [ ] Acceptance a host can see without reading source",
        "",
      ].join("\n"),
    );
    const host = new FakeAgentHost();
    for (let turn = 0; turn < 2; turn += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"primaryJourney":"Save a clip","exercised":true}',
        usage: null,
      });
    }

    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_design",
        skillId: "experience-design",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "design",
        sourceRole: "design",
        authority: "read",
        commandId: "cmd_missing_design_doc",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      stationId: "station_design",
      exitStatus: "failed",
      failureCategory: "protocol",
    });
    expect(JSON.parse(result.rawText)).toEqual({
      ok: false,
      code: "incomplete_station_contract",
      message:
        "Design must write substantive non-checklist content to docs/design.md and a schema-valid .openfactory/experience-receipt.v1.json before Approach can start.",
    });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
  });

  test("bounds a required discovery correction and preserves the completed receipt", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"], health }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_bad_required_discovery_contract",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "failed",
      agentId: "agent_1",
      generation: 1,
      binding: "codex/gpt-5.4",
      failureCategory: "protocol",
    });
    expect(JSON.parse(result.rawText)).toEqual({
      ok: false,
      code: "incomplete_station_contract",
      message:
        "Discovery must write .openfactory/intent-contract.v1.json with only revision, originalGoal, and outcomes before completing.",
    });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
    expect(result.providerFailure).toBeUndefined();
    expect(health.isEligible("codex/gpt-5.4")).toBe(true);
  });

  test("cancels a discovery correction without another provider attempt", async () => {
    const host = new FakeAgentHost();
    const controller = new AbortController();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.onSend = (send) => {
      if (send.messageId.endsWith(":station-contract-correction:v1")) controller.abort();
    };

    const result = await executor(host, { pool: ["codex/gpt-5.4"] }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_cancel_required_discovery_contract",
      }),
      controller.signal,
    );

    expect(result).toMatchObject({ exitStatus: "canceled", agentId: "agent_1" });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("does not treat a canceled idle wait as missing station output", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: null,
      usage: null,
      canceled: { turnId: "turn-1" },
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"] }).run(
      request({ commandId: "cmd_canceled_idle" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "canceled", agentId: "agent_1" });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(1);
    expect(host.sends[0]?.messageId.endsWith(":station-contract-correction:v1")).toBe(false);
  });

  test("bounds a discovery correction when its original deadline expires", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "timeout",
      error: "Station timeout",
      lastMessage: null,
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"] }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_timeout_required_discovery_contract",
      }),
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_station_contract" });
    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(2);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("keeps a real provider error after discovery correction on normal failover", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "Not logged in. Run /login.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage:
        '{"revision":1,"originalGoal":"Save it","outcomes":[{"id":"save","statement":"Save it","observableEvidence":"The saved item remains visible"}]}',
      usage: null,
    });

    const result = await executor(host).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_discovery_contract_then_login",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.creates.map((create) => create.provider)).toEqual(["codex/gpt-5.4", "claude/opus"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_discovery_contract_then_login",
      "cmd_discovery_contract_then_login:station-contract-correction:v1",
      "cmd_discovery_contract_then_login",
    ]);
  });

  test("fails over when sending a discovery correction gets an authentication error", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage:
        '{"revision":1,"originalGoal":"Save it","outcomes":[{"id":"save","statement":"Save it","observableEvidence":"The saved item remains visible"}]}',
      usage: null,
    });
    host.onSend = (send) => {
      if (send.messageId.endsWith(":station-contract-correction:v1")) {
        throw new Error("Not logged in. Run /login.");
      }
    };

    const result = await executor(host).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_discovery_correction_send_login",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.creates.map((create) => create.provider)).toEqual(["codex/gpt-5.4", "claude/opus"]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("preserves a required discovery correction send failure instead of calling it unavailable", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.onSend = (send) => {
      if (send.messageId.endsWith(":station-contract-correction:v1")) {
        throw new Error("Provider service unavailable");
      }
    };

    const result = await executor(host, { pool: ["codex/gpt-5.4"] }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        commandId: "cmd_required_discovery_correction_send_service",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "service" });
    expect(JSON.parse(result.rawText)).toMatchObject({
      ok: false,
      code: "waiting_for_provider",
      providerFailure: {
        category: "service",
        attempts: [{ binding: "codex/gpt-5.4", category: "service" }],
      },
    });
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("re-reads a corrected discovery contract from disk without changing the richer wiki evidence", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-contract-rewrite-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    const contractPath = path.join(cwd, ".openfactory", "intent-contract.v1.json");
    const requirementsPath = path.join(cwd, "openwiki", "requirements.md");
    await writeFile(
      contractPath,
      JSON.stringify({
        revision: 1,
        originalGoal: "Save it",
        outcomes: [
          {
            id: "save",
            statement: "Save it",
            observableEvidence: "The saved item remains visible",
          },
        ],
        audience: "must not be an extra contract key",
      }),
    );
    await writeFile(requirementsPath, "# Requirements\n\nAudience: household\n");
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.onSend = (send) => {
      if (!send.messageId.endsWith(":station-contract-correction:v1")) return;
      writeFileSync(
        contractPath,
        JSON.stringify({
          revision: 1,
          originalGoal: "Save it",
          outcomes: [
            {
              id: "save",
              statement: "Save it",
              observableEvidence: "The saved item remains visible",
            },
          ],
        }),
      );
    };

    try {
      const result = await executor(host, { cwd, pool: ["codex/gpt-5.4"] }).run(
        request({
          stationId: "station_discovery",
          skillId: "product-discovery",
          role: "discovery",
          sourceRole: "discovery",
          authority: "read",
          cwd,
          commandId: "cmd_discovery_contract_disk_rewrite",
        }),
        new AbortController().signal,
      );
      expect(result).toMatchObject({ exitStatus: "completed", agentId: "agent_1" });
      expect(JSON.parse(result.rawText)).toEqual({
        revision: 1,
        originalGoal: "Save it",
        outcomes: [
          {
            id: "save",
            statement: "Save it",
            observableEvidence: "The saved item remains visible",
          },
        ],
      });
      await expect(readFile(requirementsPath, "utf8")).resolves.toBe(
        "# Requirements\n\nAudience: household\n",
      );
      expect(host.creates).toHaveLength(1);
      expect(host.sends).toHaveLength(2);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("requires Discovery requirements to retain every exact constraint from the approved goal", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-exact-constraints-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const exactConstraints = [
      "Preserve the existing Cadence identity.",
      "Redesign is out of scope.",
      "Persist the session note after reload.",
    ];
    const exactSpan = exactConstraints.join(" ");
    const goal = ensureBriefHasExactConstraints(
      "# Factory brief\n\n## Outcome\n\nAdd a saved session note.\n\n## Constraints and source material\n\nKeep the current product.\n\n## Acceptance criteria\n\nThe session note persists.",
      exactSpan,
    );
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        revision: 1,
        originalGoal: "Add a saved session note.",
        outcomes: [
          {
            id: "session_note",
            statement: "A user saves a session note.",
            observableEvidence: "The note remains after reload.",
          },
        ],
      }),
    );
    const requirementsPath = path.join(cwd, "docs", "requirements.md");
    await writeFile(
      requirementsPath,
      "# Requirements\n\n## Constraints\n\nKeep the current brand, avoid redesign, and retain notes across refresh.\n",
    );
    const host = new FakeAgentHost();
    for (let turn = 0; turn < 2; turn += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"ok":true}',
        usage: null,
      });
    }
    host.onSend = (send) => {
      if (!send.messageId.endsWith(":station-contract-correction:v1")) return;
      writeFileSync(requirementsPath, `# Requirements\n\n## Constraints\n\n${exactSpan}\n`);
    };

    try {
      const result = await executor(host, { cwd, pool: ["codex/gpt-5.4"] }).run(
        request({
          stationId: "station_discovery",
          skillId: "product-discovery",
          role: "discovery",
          sourceRole: "discovery",
          authority: "read",
          cwd,
          goal,
          commandId: "cmd_discovery_exact_constraints",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", agentId: "agent_1" });
      expect(host.sends.map((send) => send.messageId)).toEqual([
        "cmd_discovery_exact_constraints",
        "cmd_discovery_exact_constraints:station-contract-correction:v1",
      ]);
      expect(host.sends[1]?.text).toContain("docs/requirements.md");
      for (const constraint of exactConstraints) {
        expect(host.sends[1]?.text).toContain(constraint);
        expect(await readFile(requirementsPath, "utf8")).toContain(constraint);
      }
      expect(host.sends[1]?.text).not.toContain("experience receipt");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("uses one correction for both an invalid intent result and missing exact constraints", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-combined-correction-"));
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const exact = "Preserve Cadence. Redesign is out of scope. Persist after reload.";
    const goal = ensureBriefHasExactConstraints(
      "# Factory brief\n\n## Constraints and source material\n\nKeep the current product.",
      exact,
    );
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage:
        '{"revision":1,"originalGoal":"Keep Cadence","outcomes":[{"id":"note","statement":"Save a note","observableEvidence":"The note remains after reload"}]}',
      usage: null,
    });
    host.onSend = (send) => {
      if (!send.messageId.endsWith(":station-contract-correction:v1")) return;
      mkdirSync(path.join(cwd, ".openfactory"), { recursive: true });
      writeFileSync(
        path.join(cwd, ".openfactory", "intent-contract.v1.json"),
        '{"revision":1,"originalGoal":"Keep Cadence","outcomes":[{"id":"note","statement":"Save a note","observableEvidence":"The note remains after reload"}]}',
      );
      writeFileSync(path.join(cwd, "docs", "requirements.md"), `# Requirements\n\n${exact}\n`);
    };

    try {
      const result = await executor(host, { cwd, pool: ["codex/gpt-5.4"] }).run(
        request({
          stationId: "station_discovery",
          skillId: "product-discovery",
          role: "discovery",
          sourceRole: "discovery",
          authority: "read",
          cwd,
          goal,
          commandId: "cmd_discovery_combined_correction",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", agentId: "agent_1" });
      expect(host.sends.map((send) => send.messageId)).toEqual([
        "cmd_discovery_combined_correction",
        "cmd_discovery_combined_correction:station-contract-correction:v1",
      ]);
      expect(host.sends[1]?.text).toContain("intent-contract.v1.json");
      expect(host.sends[1]?.text).toContain(exact);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("fails Discovery after its one correction still omits reviewed exact constraints", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-discovery-exact-miss-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    const exact = "Preserve Cadence. Redesign is out of scope. Persist after reload.";
    const goal = ensureBriefHasExactConstraints(
      "# Factory brief\n\n## Constraints and source material\n\nKeep the current product.",
      exact,
    );
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        revision: 1,
        originalGoal: "Add a saved note.",
        outcomes: [
          {
            id: "note",
            statement: "A user saves a note.",
            observableEvidence: "The note remains after reload.",
          },
        ],
      }),
    );
    await writeFile(
      path.join(cwd, "docs", "requirements.md"),
      "# Requirements\n\nKeep the brand and persist after refresh.\n",
    );
    const host = new FakeAgentHost();
    for (let turn = 0; turn < 2; turn += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"ok":true}',
        usage: null,
      });
    }

    try {
      const result = await executor(host, { cwd, pool: ["codex/gpt-5.4"] }).run(
        request({
          stationId: "station_discovery",
          skillId: "product-discovery",
          role: "discovery",
          sourceRole: "discovery",
          authority: "read",
          cwd,
          goal,
          commandId: "cmd_discovery_exact_miss",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
      expect(JSON.parse(result.rawText)).toMatchObject({
        code: "incomplete_station_contract",
      });
      expect(host.sends.map((send) => send.messageId)).toEqual([
        "cmd_discovery_exact_miss",
        "cmd_discovery_exact_miss:station-contract-correction:v1",
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("does not send a discovery correction after its deadline has expired", async () => {
    const host = new FakeAgentHost();
    let timestamp = 0;
    const now = () => timestamp;
    const takeTurn = host.takeTurn.bind(host);
    host.takeTurn = (provider) => {
      const turn = takeTurn(provider);
      if (turn) timestamp = 100;
      return turn;
    };
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision":1,"test_cases":[]}',
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"], now }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
        goal: ensureBriefHasExactConstraints(
          "# Factory brief\n\n## Constraints and source material\n\nKeep the product.",
          "Preserve Cadence. Redesign is out of scope.",
        ),
        timeoutMs: 1,
        commandId: "cmd_expired_discovery_contract",
      }),
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_station_contract" });
    expect(host.sends.map((send) => send.messageId)).toEqual(["cmd_expired_discovery_contract"]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("idle Codex logout failovers even when dispatch omits resultSchema", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "Not logged in · Please run /login",
      usage: null,
    });
    const stations = createOpenKalsStationExecutor({
      host,
      capabilities: CAPABILITIES,
      health: createProviderHealthTracker({ cooldownMs: 60_000 }),
      pool: ["codex/gpt-5.4", "claude/opus"],
      recoveryBindings: async () => ["claude/opus"],
      factoryId: "factory_station_logout",
      cwd: "/tmp/factory",
      parentAgentId: "agent_governor",
      maxProviderAttempts: 3,
    });
    const result = await stations.run(
      request({ commandId: "cmd_logout" }),
      new AbortController().signal,
    );
    expect(result.binding).toBe("claude/opus");
    expect(result.exitStatus).toBe("completed");
    expect(result.resolvedBinding).toEqual({
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_2",
      generation: 2,
    });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("idle lastMessage fragment completes when the Shape contract is already on disk", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-disk-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      `${JSON.stringify(
        {
          revision: 1,
          originalGoal: "Hello",
          outcomes: [
            {
              id: "hello",
              statement: "Show a hello message.",
              observableEvidence: "The message is visible on launch.",
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "`.",
      usage: null,
    });
    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        role: "discovery",
        authority: "read",
        cwd,
        commandId: "cmd_discovery_disk",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(result.exitStatus).toBe("completed");
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(result.rawText).toContain('"originalGoal": "Hello"');
    expect(host.creates.filter((create) => create.provider === "claude/opus")).toHaveLength(0);
  });

  test("an idle provider error overrides a ready contract on disk", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-disk-error-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        revision: 1,
        originalGoal: "Hello",
        outcomes: [
          {
            id: "hello",
            statement: "Show a hello message.",
            observableEvidence: "The message is visible on launch.",
          },
        ],
      }),
    );
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: "401 unauthorized",
      lastMessage: "`.",
      usage: null,
    });

    const result = await executor(host, {
      cwd,
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
    }).run(
      request({
        stationId: "station_discovery",
        skillId: "product-discovery",
        role: "discovery",
        authority: "read",
        cwd,
        provider: "codex/gpt-5.4",
        providerPin: "required",
        commandId: "cmd_discovery_disk_turn_error",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });

    expect(result).toMatchObject({
      exitStatus: "failed",
      failureCategory: "authentication",
      providerFailure: { category: "authentication" },
    });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("idle review lastMessage fragment completes from the bounce file on disk", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-review-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "approach-review.v1.json"),
      `${JSON.stringify({ verdict: "bounce", blocking: ["missing transcript"] }, null, 2)}\n`,
    );
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "`.",
      usage: null,
    });
    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_approachReview",
        skillId: "approach-reviewer",
        role: "approachReview",
        authority: "verify",
        cwd,
        commandId: "cmd_approach_review_disk",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(result.exitStatus).toBe("completed");
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(result.rawText).toContain('"verdict": "bounce"');
    expect(host.creates.filter((create) => create.provider === "claude/opus")).toHaveLength(0);
  });

  test("idle author lastMessage does not complete from a contract older than the bounce review", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-stale-author-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    const approach = path.join(cwd, ".openfactory", "approach.v1.json");
    const review = path.join(cwd, ".openfactory", "approach-review.v1.json");
    await writeFile(approach, `${JSON.stringify({ revision_number: 1, jobs: ["pin-note"] })}\n`);
    await writeFile(
      review,
      `${JSON.stringify({ verdict: "bounce", blocking: [{ why: "keep-pin not falsifiable" }] })}\n`,
    );
    await utimes(approach, 1_700_000_000, 1_700_000_000);
    await utimes(review, 1_700_000_100, 1_700_000_100);
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "`.",
      usage: null,
    });
    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_approach",
        skillId: "approach-author",
        role: "approach",
        authority: "read",
        cwd,
        commandId: "cmd_approach_stale",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(result.exitStatus).toBe("failed");
    expect(result.rawText).toContain('"code":"stale_contract"');
    expect(JSON.parse(result.rawText)).toMatchObject({
      file: ".openfactory/approach.v1.json",
      message:
        ".openfactory/approach.v1.json is older than the blocking review in .openfactory/approach-review.v1.json. Rewrite .openfactory/approach.v1.json to address that review's findings.",
    });
    expect(host.creates.filter((create) => create.provider === "claude/opus")).toHaveLength(0);
  });

  test("idle review lastMessage does not complete from a bounce older than the revised author file", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-stale-review-"));
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    const approach = path.join(cwd, ".openfactory", "approach.v1.json");
    const review = path.join(cwd, ".openfactory", "approach-review.v1.json");
    await writeFile(
      review,
      `${JSON.stringify({ verdict: "bounce", blocking: [{ why: "keep-pin not falsifiable" }] })}\n`,
    );
    await writeFile(approach, `${JSON.stringify({ revision_number: 2, jobs: ["pin-note"] })}\n`);
    await utimes(review, 1_700_000_000, 1_700_000_000);
    await utimes(approach, 1_700_000_100, 1_700_000_100);
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "`.",
      usage: null,
    });
    const result = await executor(host, { cwd }).run(
      request({
        stationId: "station_approachReview",
        skillId: "approach-reviewer",
        role: "approachReview",
        authority: "verify",
        cwd,
        commandId: "cmd_approach_review_stale",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(result.exitStatus).toBe("failed");
    expect(result.rawText).toContain('"code":"stale_contract"');
    expect(JSON.parse(result.rawText)).toMatchObject({
      file: ".openfactory/approach-review.v1.json",
    });
  });

  test("a writer that repeats prose fails with an incomplete handoff without canceling partial work", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "The background workflow is still running.",
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "I will produce the receipt later.",
      usage: null,
    });
    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
    }).run(
      request({ authority: "write", commandId: "cmd_writer_fragment" }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(result.failureCategory).toBe("protocol");
    expect(JSON.parse(result.rawText)).toMatchObject({
      ok: false,
      code: "incomplete_handoff",
      message: expect.stringContaining("final JSON receipt"),
    });
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(host.sends).toHaveLength(2);
    expect(host.sends[1]).toMatchObject({
      messageId: "cmd_writer_fragment:completion-receipt",
      text: expect.stringContaining("final JSON receipt"),
    });
    expect(host.stopRequests).toEqual([]);
  });

  test("a writer that never returns a receipt walks to the next live host in the same run", async () => {
    const host = new FakeAgentHost();
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: "The implementation is ready; I will send the receipt next.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: "I will produce the receipt later.",
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });
    const result = await executor(host, {
      pool: ["claude/opus", "codex/gpt-5.4"],
    }).run(
      request({
        authority: "write",
        provider: "claude/opus",
        providerPin: "preferred",
        commandId: "cmd_writer_handoff_walk",
      }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "codex/gpt-5.4",
    });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(JSON.parse(result.rawText)).toMatchObject({ receipt: "complete" });
  });

  test("a required writer preserves incomplete work without moving to another model", async () => {
    const host = new FakeAgentHost();
    host.enqueue("opencode/opencode/big-pickle", {
      status: "idle",
      error: null,
      lastMessage: "The implementation is ready; I will send the receipt next.",
      usage: null,
    });
    host.enqueue("opencode/opencode/big-pickle", {
      status: "idle",
      error: null,
      lastMessage: "I will produce the receipt later.",
      usage: null,
    });
    host.enqueue("opencode/opencode/gpt-5.5", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });
    const result = await executor(host, {
      pool: ["opencode/opencode/big-pickle", "opencode/opencode/gpt-5.5", "claude/opus"],
    }).run(
      request({
        authority: "write",
        provider: "opencode/opencode/big-pickle",
        providerPin: "required",
        commandId: "cmd_required_handoff_walk",
      }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      exitStatus: "failed",
      outcome: "incomplete",
      binding: "opencode/opencode/big-pickle",
    });
    expect(host.creates.map((create) => create.provider)).toEqual(["opencode/opencode/big-pickle"]);
    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_handoff" });
  });

  test("a required writer keeps incomplete_handoff when no other class host remains", async () => {
    const host = new FakeAgentHost();
    host.enqueue("opencode/opencode/big-pickle", {
      status: "idle",
      error: null,
      lastMessage: "The implementation is ready; I will send the receipt next.",
      usage: null,
    });
    host.enqueue("opencode/opencode/big-pickle", {
      status: "idle",
      error: null,
      lastMessage: "I will produce the receipt later.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });
    const result = await executor(host, {
      pool: ["opencode/opencode/big-pickle", "claude/opus"],
    }).run(
      request({
        authority: "write",
        provider: "opencode/opencode/big-pickle",
        providerPin: "required",
        commandId: "cmd_required_handoff_stay",
      }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(JSON.parse(result.rawText)).toMatchObject({
      ok: false,
      code: "incomplete_handoff",
    });
    expect(host.creates.map((create) => create.provider)).toEqual(["opencode/opencode/big-pickle"]);
  });

  test("an Approach author corrects markdown that mentions authentication without provider recovery", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage:
        "# Plan\n\nAlter authentication handling and document the auth change before implementation.",
      usage: null,
    });
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision_number":1,"implementation_sequence":[]}',
      usage: null,
    });
    const result = await executor(host, {
      health,
      pool: ["opencode/anthropic/claude-sonnet-4"],
      resultSchema: null,
    }).run(
      request({
        stationId: "station_approach",
        role: "approach",
        sourceRole: "approach",
        authority: "read",
        provider: "opencode/anthropic/claude-sonnet-4",
        commandId: "cmd_approach_markdown_receipt",
      }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ exitStatus: "completed", agentId: "agent_1" });
    expect(host.stopRequests).toEqual([]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_approach_markdown_receipt",
      "cmd_approach_markdown_receipt:station-contract-correction:v1",
    ]);
    expect(health.lease("opencode/anthropic/claude-sonnet-4", "opencode-agent")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test("an Approach author corrects application prose beginning with a login phrase", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage:
        "Login required screen now works; describe the authentication change in the implementation plan.",
      usage: null,
    });
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage: '{"revision_number":1,"implementation_sequence":[]}',
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["opencode/anthropic/claude-sonnet-4"],
      resultSchema: null,
    }).run(
      request({
        stationId: "station_approach",
        role: "approach",
        sourceRole: "approach",
        authority: "read",
        provider: "opencode/anthropic/claude-sonnet-4",
        commandId: "cmd_approach_login_prose",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", agentId: "agent_1" });
    expect(host.stopRequests).toEqual([]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_approach_login_prose",
      "cmd_approach_login_prose:station-contract-correction:v1",
    ]);
    expect(health.lease("opencode/anthropic/claude-sonnet-4", "opencode-agent")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test("an Approach author stops after its one malformed-result correction", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const markdownPlan = "# Plan\n\nAlter authentication handling before implementation.";
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage: markdownPlan,
      usage: null,
    });
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage: markdownPlan,
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["opencode/anthropic/claude-sonnet-4"],
      resultSchema: null,
    }).run(
      request({
        stationId: "station_approach",
        role: "approach",
        sourceRole: "approach",
        authority: "read",
        provider: "opencode/anthropic/claude-sonnet-4",
        commandId: "cmd_approach_repeated_markdown",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_station_contract" });
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_approach_repeated_markdown",
      "cmd_approach_repeated_markdown:station-contract-correction:v1",
    ]);
    expect(health.lease("opencode/anthropic/claude-sonnet-4", "opencode-agent")).toMatchObject({
      state: "unknown",
      lastFailure: null,
    });
  });

  test("a read author's receipt correction names the missing files and the exact receipt", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-research-correction-"));
    const host = new FakeAgentHost();
    const prose = "I'll check the current state and research components.";
    for (let index = 0; index < 2; index += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: prose,
        usage: null,
      });
    }
    const result = await executor(host, { cwd, resultSchema: null }).run(
      request({
        stationId: "station_research",
        role: "research",
        sourceRole: "research",
        authority: "network_read",
        cwd,
        commandId: "cmd_research_receipt",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(host.sends[1]?.text).toBe(
      'Your turn ended without your final receipt. .openfactory/component-research.v1.json, docs/research.md are not in this workspace yet. Write them now from the work you have done; if an earlier station\'s file is missing, continue without it and say so in your page. Then reply with exactly {"ok":true} as your whole last message.',
    );
    expect(result).toMatchObject({ exitStatus: "failed" });
    expect(JSON.parse(result.rawText)).toEqual({
      ok: false,
      code: "incomplete_station_contract",
      message:
        'Station did not return its final receipt {"ok":true} after one correction. Missing from its workspace: .openfactory/component-research.v1.json, docs/research.md. Partial work was preserved.',
    });
  });

  test("a read author that wrote files gets a second receipt correction before it fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-station-research-progress-"));
    execFileSync("git", ["init", "-q"], { cwd });
    const host = new FakeAgentHost();
    const prose = "Research is written up.";
    for (let index = 0; index < 2; index += 1) {
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: prose,
        usage: null,
      });
    }
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });
    host.onSend = (send) => {
      if (send.messageId !== "cmd_research_progress") return;
      mkdirSync(path.join(cwd, "docs"), { recursive: true });
      writeFileSync(path.join(cwd, "docs", "research.md"), "# Research\n");
    };
    const result = await executor(host, { cwd, resultSchema: null }).run(
      request({
        stationId: "station_research",
        role: "research",
        sourceRole: "research",
        authority: "network_read",
        cwd,
        commandId: "cmd_research_progress",
      }),
      new AbortController().signal,
    );
    await rm(cwd, { recursive: true, force: true });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_research_progress",
      "cmd_research_progress:station-contract-correction:v1",
      "cmd_research_progress:station-contract-correction:v2",
    ]);
    expect(host.sends[2]?.text).toContain(".openfactory/component-research.v1.json is not in");
    expect(result).toMatchObject({ exitStatus: "completed", rawText: '{"ok":true}' });
  });

  test("passes the earlier stations ledger into the station prompt", async () => {
    const host = new FakeAgentHost();
    await executor(host).run(
      request({
        commandId: "cmd_ledger",
        earlierStations: [
          {
            stationId: "station_research",
            role: "research",
            state: "failed",
            reason: "Station did not return its final receipt",
          },
        ],
      }),
      new AbortController().signal,
    );
    expect(host.sends[0]?.text).toContain(
      "- research (station_research): did not finish: Station did not return its final receipt.",
    );
  });

  test("does not send an untrusted-author correction after its original deadline", async () => {
    const host = new FakeAgentHost();
    let timestamp = 0;
    const now = () => timestamp;
    const takeTurn = host.takeTurn.bind(host);
    host.takeTurn = (provider) => {
      const turn = takeTurn(provider);
      if (turn) timestamp = 100;
      return turn;
    };
    host.enqueue("opencode/anthropic/claude-sonnet-4", {
      status: "idle",
      error: null,
      lastMessage: "# Plan\n\nAlter authentication handling before implementation.",
      usage: null,
    });

    const result = await executor(host, {
      now,
      pool: ["opencode/anthropic/claude-sonnet-4"],
      resultSchema: null,
    }).run(
      request({
        stationId: "station_approach",
        role: "approach",
        sourceRole: "approach",
        authority: "read",
        provider: "opencode/anthropic/claude-sonnet-4",
        timeoutMs: 1,
        commandId: "cmd_expired_approach_contract",
      }),
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_station_contract" });
    expect(host.sends.map((send) => send.messageId)).toEqual(["cmd_expired_approach_contract"]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test.each([
    ["authentication", "Login required. Please sign in again."],
    ["quota", "Usage quota exceeded for this account."],
    [
      "model capacity",
      "[System Error] Selected model is at capacity. Please try a different model.",
    ],
    ["model overload", "The requested model is temporarily overloaded. Try again later."],
    [
      "OpenCode free-usage retry",
      "Provider retry (attempt 1): Free usage exceeded, subscribe to Go",
    ],
    [
      "model unavailable",
      "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.",
    ],
  ])(
    "a write station fails over on plaintext %s instead of requesting a receipt",
    async (_kind, providerError) => {
      const host = new FakeAgentHost();
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: providerError,
        usage: null,
      });
      host.enqueue("claude/opus", {
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: null,
      });

      const result = await executor(host).run(
        request({ authority: "write", commandId: `cmd_writer_${_kind}` }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({
        exitStatus: "completed",
        binding: "claude/opus",
        agentId: "agent_2",
      });
      expect(host.stopRequests).toEqual(["agent_1"]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        `cmd_writer_${_kind}`,
        `cmd_writer_${_kind}`,
      ]);
      expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
    },
  );

  test.each([
    [
      "plain JSON",
      JSON.stringify({
        receipt: "complete",
        tests: { passed: 42 },
        browserEvidence: "No login element present",
      }),
    ],
    [
      "complete JSON fence",
      `\`\`\`json
${JSON.stringify({
  receipt: "complete",
  tests: { passed: 42 },
  browserEvidence: "No login element present",
})}
\`\`\``,
    ],
  ])(
    "an Integration writer accepts a complete generic %s receipt that mentions login",
    async (_kind, rawText) => {
      const host = new FakeAgentHost();
      const health = createProviderHealthTracker({ cooldownMs: 60_000 });
      host.enqueue("claude/opus", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });

      const result = await executor(host, {
        health,
        pool: ["claude/opus"],
        maxProviderAttempts: 1,
        resultSchema: null,
      }).run(
        request({
          authority: "write",
          sourceRole: "integration",
          role: "integration",
          provider: "claude/opus",
          providerPin: "required",
          commandId: "cmd_integration_complete_receipt",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus", rawText });
      expect(host.stopRequests).toEqual([]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        "cmd_integration_complete_receipt",
      ]);
      expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
        state: "healthy",
        lastFailure: null,
      });
    },
  );

  test("an Integration writer accepts a fenced receipt with extra keys without poisoning provider health", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const fencedReceipt = `Integration is complete. The tested journey is ready for review.\n\n\`\`\`json\n${JSON.stringify(
      {
        ok: true,
        paths: ["server.mjs"],
        tests: { passed: 42 },
        browserEvidence: "No login step is present in the local product.",
        checks: { error: "No login step is present in the local product." },
      },
    )}\n\`\`\``;
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: fencedReceipt,
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["claude/opus"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({
        authority: "write",
        sourceRole: "integration",
        role: "integration",
        provider: "claude/opus",
        providerPin: "required",
        commandId: "cmd_integration_prose_receipt",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "claude/opus",
      agentId: "agent_1",
      rawText: fencedReceipt,
    });
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
    expect(host.sends.map((send) => send.messageId)).toEqual(["cmd_integration_prose_receipt"]);
    expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test.each([
    [
      "error envelope",
      JSON.stringify({ error: "Login required. Please sign in again." }),
      "cooldown",
    ],
    [
      "neutral error envelope",
      JSON.stringify({ error: "Provider did not complete the turn." }),
      "unknown",
    ],
    [
      "failed receipt",
      JSON.stringify({ ok: false, error: "Login required. Please sign in again." }),
      "cooldown",
    ],
    [
      "failed receipt message",
      JSON.stringify({ ok: false, message: "Provider did not complete this turn." }),
      "unknown",
    ],
    [
      "error status",
      JSON.stringify({ status: "error", message: "Usage quota exceeded." }),
      "cooldown",
    ],
  ])(
    "a generic writer %s remains a provider failure instead of a completed receipt",
    async (_kind, rawText, healthState) => {
      const host = new FakeAgentHost();
      const health = createProviderHealthTracker({ cooldownMs: 60_000 });
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });
      host.enqueue("claude/opus", {
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: null,
      });

      const result = await executor(host, {
        health,
        pool: ["codex/gpt-5.4", "claude/opus"],
        resultSchema: null,
      }).run(
        request({ authority: "write", commandId: `cmd_generic_writer_${_kind}` }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
      expect(host.stopRequests).toEqual(["agent_1"]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        `cmd_generic_writer_${_kind}`,
        `cmd_generic_writer_${_kind}`,
      ]);
      expect(health.lease("codex/gpt-5.4", "openai-codex")).toMatchObject({
        state: healthState,
        lastFailure: { source: "turn" },
      });
    },
  );

  test("a required generic writer preserves the classified category of a structural provider diagnostic", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: JSON.stringify({ error: "Login required. Please sign in again." }),
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({
        authority: "write",
        provider: "codex/gpt-5.4",
        providerPin: "required",
        commandId: "cmd_required_generic_writer_structural_auth",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "failed",
      failureCategory: "authentication",
      providerFailure: { category: "authentication" },
    });
  });

  test.each([
    ["authentication prefix", 'Login required. {"receipt":"complete"}'],
    ["authentication suffix", '{"receipt":"complete"}\nLogin required.'],
    [
      "authentication prose before a fenced receipt",
      'Login required.\n\n```json\n{"receipt":"complete"}\n```',
    ],
    [
      "model-shaped application prose",
      "Model X is not supported for this design; choose a fallback.",
    ],
    ["malformed JSON fence", 'Finished.\n\n```json\n{"receipt":\n```'],
    [
      "multiple JSON fences",
      'Finished.\n\n```json\n{"receipt":"first"}\n```\n\n```json\n{"receipt":"second"}\n```',
    ],
  ])(
    "a generic writer %s gets one same-agent receipt correction without provider recovery",
    async (_kind, rawText) => {
      const host = new FakeAgentHost();
      const health = createProviderHealthTracker({ cooldownMs: 60_000 });
      const correctedReceipt = '{"receipt":"complete"}';
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: correctedReceipt,
        usage: null,
      });

      const result = await executor(host, {
        health,
        pool: ["codex/gpt-5.4"],
        resultSchema: null,
      }).run(
        request({ authority: "write", commandId: `cmd_generic_writer_correction_${_kind}` }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({
        exitStatus: "completed",
        binding: "codex/gpt-5.4",
        agentId: "agent_1",
        rawText: correctedReceipt,
      });
      expect(host.creates).toHaveLength(1);
      expect(host.stopRequests).toEqual([]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        `cmd_generic_writer_correction_${_kind}`,
        `cmd_generic_writer_correction_${_kind}:completion-receipt`,
      ]);
      expect(health.lease("codex/gpt-5.4", "openai-codex")).toMatchObject({
        state: "healthy",
        lastFailure: null,
      });
    },
  );

  test("a generic writer fails over on a bracketed plaintext authentication diagnostic", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "Login required [401]",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["codex/gpt-5.4", "claude/opus"],
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_bracketed_auth" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_generic_writer_bracketed_auth",
      "cmd_generic_writer_bracketed_auth",
    ]);
    expect(health.lease("codex/gpt-5.4", "openai-codex")).toMatchObject({
      state: "cooldown",
      lastFailure: { source: "turn" },
    });
  });

  test("a fenced writer receipt with extra keys completes instead of incomplete_handoff", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const mixedReceipt = 'Files are on disk.\n\n```json\n{"ok":true,"paths":["server.mjs"]}\n```';
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: mixedReceipt,
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["codex/gpt-5.4"],
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_fenced_thin_receipt" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
    expect(result.rawText).toBe(mixedReceipt);
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_generic_writer_fenced_thin_receipt",
    ]);
    expect(health.lease("codex/gpt-5.4", "openai-codex")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test("a generic writer accepts one trailing naked thin receipt after brace-free prose", async () => {
    const host = new FakeAgentHost();
    const rawText =
      'Implementation and tests are complete.\n\n{"ok":true,"message":"Ready for review","paths":["server.mjs"],"meta":{"tests":6}}';
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_trailing_thin_receipt" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_generic_writer_trailing_thin_receipt",
    ]);
    expect(host.stopRequests).toEqual([]);
  });

  test.each([
    ["authentication prefix", 'Login required.\n{"ok":true}', "completed", 2],
    ["quota prefix", 'Usage quota exceeded.\n{"ok":true}', "failed", 1],
    [
      "multiple JSON fences before suffix",
      '```json\n{"ok":true}\n```\n```json\n{"ok":true}\n```\n{"ok":true}',
      "completed",
      2,
    ],
    ["prefix object", 'Earlier {"ok":true}.\n{"ok":true}', "completed", 2],
    ["nested prefix object", 'Earlier {"receipt":{"ok":true}}.\n{"ok":true}', "completed", 2],
    ["quoted escaped JSON prefix", 'Earlier "{\\"ok\\":true}".\n{"ok":true}', "completed", 2],
    [
      "unicode escaped JSON prefix",
      'Earlier \\u007b"ok":true\\u007d.\n{"ok":true}',
      "completed",
      2,
    ],
    ["prefix array", 'Earlier ["server.mjs"].\n{"ok":true}', "completed", 2],
    ["trailing prose", '{"ok":true}\nDone.', "completed", 2],
    ["multiple objects", '{"ok":true}\n{"ok":true}', "completed", 2],
    ["array receipt", 'Done.\n[{"ok":true}]', "completed", 2],
    ["provider diagnostic", 'Done.\n{"ok":true,"error":"Login required"}', "completed", 2],
    [
      "provider diagnostic message",
      'Done.\n{"ok":true,"message":"Login required"}',
      "completed",
      2,
    ],
    [
      "provider diagnostic message after inline code",
      'Implemented `server.mjs`.\n{"ok":true,"message":"Service unavailable."}',
      "completed",
      2,
    ],
    ["service diagnostic prefix", 'Service unavailable.\n{"ok":true}', "completed", 2],
    [
      "model diagnostic prefix",
      'The "retired-model" model is not supported when using Codex with a ChatGPT account.\n{"ok":true}',
      "completed",
      2,
    ],
  ])(
    "a generic writer does not accept an ambiguous trailing thin receipt with %s",
    async (_kind, rawText, exitStatus, sends) => {
      const host = new FakeAgentHost();
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"ok":true}',
        usage: null,
      });

      const result = await executor(host, {
        pool: ["codex/gpt-5.4"],
        maxProviderAttempts: 1,
        resultSchema: null,
      }).run(
        request({ authority: "write", commandId: `cmd_trailing_thin_negative_${_kind}` }),
        new AbortController().signal,
      );

      expect(result.exitStatus).toBe(exitStatus);
      if (exitStatus === "completed") expect(result.rawText).not.toBe(rawText);
      expect(host.sends).toHaveLength(sends);
    },
  );

  test("a generic writer accepts the preserved managed Pi prose with inline code before its receipt", async () => {
    const host = new FakeAgentHost();
    const rawText =
      'All work is complete and reconciled — no background processes remain, temp helpers are removed, `npm test` passes 6/6 with exit code 0, and every required file (app, tests, and all eight documented paths, plus the `openwiki/` entries) exists.\n\n{"ok":true}';
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_preserved_pi_reply" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText });
    expect(host.sends).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
  });

  test("a generic read author does not use the trailing writer receipt exception", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: 'Research is complete.\n{"ok":true}',
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({ authority: "read", commandId: "cmd_generic_read_trailing_writer_receipt" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText: '{"ok":true}' });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_generic_read_trailing_writer_receipt",
      "cmd_generic_read_trailing_writer_receipt:station-contract-correction:v1",
    ]);
  });

  test("a writer {ok:true} receipt is done even when the essay schema is missing", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });
    const essay = z
      .object({
        ok: z.boolean(),
        summary: z.string(),
        files: z.array(z.string()),
      })
      .strict();
    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      resultSchema: essay,
    }).run(
      request({ authority: "write", commandId: "cmd_writer_thin_ok_without_essay" }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "codex/gpt-5.4",
      rawText: '{"ok":true}',
    });
    expect(host.sends).toHaveLength(1);
  });

  test("a trusted writer schema is not bypassed by a nonconforming receipt that mentions login", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: JSON.stringify({
        receipt: "complete",
        browserEvidence: "No login element present",
      }),
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4", "claude/opus"] }).run(
      request({ authority: "write", commandId: "cmd_trusted_writer_schema" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_trusted_writer_schema",
      "cmd_trusted_writer_schema",
    ]);
  });

  test.each([
    ["empty", ""],
    ["malformed", '{"receipt":'],
  ])(
    "a generic writer %s result still gets its one receipt continuation",
    async (_kind, rawText) => {
      const host = new FakeAgentHost();
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: null,
      });

      const result = await executor(host, { pool: ["codex/gpt-5.4"], resultSchema: null }).run(
        request({ authority: "write", commandId: `cmd_generic_writer_${_kind}` }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
      expect(host.stopRequests).toEqual([]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        `cmd_generic_writer_${_kind}`,
        `cmd_generic_writer_${_kind}:completion-receipt`,
      ]);
    },
  );

  test("an error turn remains a provider failure even when its last message is a complete receipt", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "401 unauthorized",
      lastMessage: '{"receipt":"complete","browserEvidence":"No login element present"}',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_error_turn" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("an idle turn error remains a provider failure even when its last message is a complete receipt", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: "401 unauthorized",
      lastMessage: '{"receipt":"complete","browserEvidence":"No login element present"}',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      resultSchema: null,
    }).run(
      request({ authority: "write", commandId: "cmd_generic_writer_idle_turn_error" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_generic_writer_idle_turn_error",
      "cmd_generic_writer_idle_turn_error",
    ]);
  });

  test.each(["missing", "empty", "error"] as const)(
    "quota recovery withholds an unconfirmed destination (%s)",
    async (kind) => {
      const host = new FakeAgentHost();
      host.enqueue("claude/claude-haiku-4-5", {
        status: "error",
        error: "Usage limit reached",
        lastMessage: null,
        usage: null,
      });
      await expect(
        executor(host, {
          pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
          recoveryBindings:
            kind === "missing"
              ? null
              : async () => {
                  if (kind === "error") throw new Error("catalog unavailable");
                  return [];
                },
        }).run(request({ provider: "claude/claude-haiku-4-5" }), new AbortController().signal),
      ).rejects.toMatchObject({ code: "waiting_for_provider" });
      expect(host.creates.map((item) => item.provider)).toEqual(["claude/claude-haiku-4-5"]);
    },
  );

  test("an older host requests an update instead of starting an unchecked replacement", async () => {
    const host = new FakeAgentHost();
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, {
        pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
        recoveryBindings: async () => {
          throw new RecoveryAccessUnsupportedError();
        },
      }).run(request({ provider: "claude/claude-haiku-4-5" }), new AbortController().signal),
    ).rejects.toMatchObject({ code: "host_update_required" });
    expect(host.creates).toHaveLength(1);
  });

  test("replacement discovery cannot extend the station deadline", async () => {
    const host = new FakeAgentHost();
    let timestamp = 0;
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, {
        pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
        now: () => timestamp,
        recoveryBindings: async () => {
          timestamp = 100;
          return ["codex/gpt-6-luna"];
        },
      }).run(
        request({ provider: "claude/claude-haiku-4-5", timeoutMs: 10 }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "waiting_for_provider" });
    expect(host.creates).toHaveLength(1);
  });

  test("quota recovery checks the station workdir and keeps the approved pool", async () => {
    const host = new FakeAgentHost();
    const checks: string[] = [];
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    const run = await executor(host, {
      pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
      recoveryBindings: async (cwd) => {
        checks.push(cwd);
        return ["codex/gpt-6-luna", "claude/unapproved"];
      },
    }).run(
      request({ provider: "claude/claude-haiku-4-5", cwd: "/tmp/specific-station" }),
      new AbortController().signal,
    );
    expect(checks).toEqual(["/tmp/specific-station"]);
    expect(run).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-6-luna" });
    expect(host.creates.map((item) => item.provider)).toEqual([
      "claude/claude-haiku-4-5",
      "codex/gpt-6-luna",
    ]);
  });

  test("Stop wins while quota replacement access is being checked", async () => {
    const host = new FakeAgentHost();
    const stop = new AbortController();
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    const run = await executor(host, {
      pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
      recoveryBindings: async () => {
        stop.abort();
        return ["codex/gpt-6-luna"];
      },
    }).run(request({ provider: "claude/claude-haiku-4-5" }), stop.signal);
    expect(run).toMatchObject({ exitStatus: "canceled" });
    expect(host.creates).toHaveLength(1);
  });

  test.each(["goal", "prompt", "receipt"] as const)(
    "startup/continuation quota failure retires the exact %s request",
    async (stage) => {
      const host = new FakeAgentHost();
      const commandId = "cmd_quota_boundary";
      const fail = (send: { agentId: string; messageId: string }) => {
        if (
          send.agentId === "agent_1" &&
          send.messageId ===
            (stage === "goal"
              ? `${commandId}:goal`
              : stage === "receipt"
                ? `${commandId}:completion-receipt`
                : commandId)
        )
          throw new Error("Usage limit reached");
      };
      host.onGoalSend = fail;
      host.onSend = fail;
      if (stage === "receipt")
        host.enqueue("claude/claude-haiku-4-5", {
          status: "idle",
          error: null,
          lastMessage: "The files are ready.",
          usage: null,
        });
      const result = await executor(host, {
        pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
        resultSchema: null,
      }).run(
        request({ provider: "claude/claude-haiku-4-5", commandId, authority: "write" }),
        new AbortController().signal,
      );
      expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-6-luna" });
      expect(host.retirements).toEqual([
        {
          agentId: "agent_1",
          expectedMessageId:
            stage === "goal"
              ? `${commandId}:goal`
              : stage === "receipt"
                ? `${commandId}:completion-receipt`
                : commandId,
          expectedBinding: "claude/claude-haiku-4-5",
        },
      ]);
      expect(host.cancels).toEqual([]);
      expect(host.nativeGoalCompletions.every((item) => item.agentId !== "agent_1")).toBe(true);
    },
  );

  test("a quota replacement waits for the old worker's retirement receipt", async () => {
    const host = new FakeAgentHost();
    let entered!: () => void, release!: () => void;
    const pending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const allowed = new Promise<void>((resolve) => {
      release = resolve;
    });
    host.retirement = async () => {
      entered();
      await allowed;
      return undefined;
    };
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    const running = executor(host, { pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] }).run(
      request({ provider: "claude/claude-haiku-4-5" }),
      new AbortController().signal,
    );
    await pending;
    expect(host.creates).toHaveLength(1);
    expect(host.cancels).toEqual([]);
    release();
    await expect(running).resolves.toMatchObject({
      binding: "codex/gpt-6-luna",
      exitStatus: "completed",
    });
  });

  test.each(["changed", "unconfirmed"] as const)(
    "a $kind retirement cannot start another writer",
    async (kind) => {
      const host = new FakeAgentHost();
      host.retirement = async () => ({ kind });
      host.enqueue("claude/claude-haiku-4-5", {
        status: "error",
        error: "Usage limit reached",
        lastMessage: null,
        usage: null,
      });
      await expect(
        executor(host, { pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] }).run(
          request({ provider: "claude/claude-haiku-4-5" }),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code: kind === "changed" ? "station_recovery_changed" : "station_worker_cleanup_uncertain",
      });
      expect(host.creates).toHaveLength(1);
      expect(host.cancels).toEqual([]);
    },
  );

  test("Stop during worker retirement prevents a quota replacement", async () => {
    const host = new FakeAgentHost();
    const stop = new AbortController();
    host.retirement = async () => {
      stop.abort();
      return undefined;
    };
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, { pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] }).run(
        request({ provider: "claude/claude-haiku-4-5" }),
        stop.signal,
      ),
    ).resolves.toMatchObject({ exitStatus: "canceled" });
    expect(host.creates).toHaveLength(1);
  });

  test.each([
    { status: "error" as const, error: "Usage limit reached", lastMessage: null, usage: null },
    { status: "idle" as const, error: "Usage limit reached", lastMessage: null, usage: null },
    {
      status: "idle" as const,
      error: null,
      lastMessage: CLAUDE_USAGE_CREDITS_LIMIT,
      usage: null,
    },
  ])("Stop during the final $status retirement stays canceled", async (turn) => {
    const host = new FakeAgentHost();
    const stop = new AbortController();
    host.retirement = async () => {
      stop.abort();
      return undefined;
    };
    host.enqueue("claude/claude-haiku-4-5", turn);
    await expect(
      executor(host, {
        pool: ["claude/claude-haiku-4-5"],
        maxProviderAttempts: 1,
        resultSchema: null,
      }).run(request({ provider: "claude/claude-haiku-4-5", authority: "write" }), stop.signal),
    ).resolves.toMatchObject({ exitStatus: "canceled" });
    expect(host.creates).toHaveLength(1);
  });

  test("a host-side quota error cannot authorize a provider switch", async () => {
    const host = new FakeAgentHost();
    host.onSend = (send) => {
      if (send.agentId === "agent_1")
        Object.assign(host.agent("agent_1"), {
          onActivity: () => {
            throw new Error("Disk quota exceeded in the host watcher");
          },
        });
    };
    await expect(
      executor(host, { pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] }).run(
        request({ provider: "claude/claude-haiku-4-5" }),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Disk quota exceeded in the host watcher");
    expect(host.creates).toHaveLength(1);
    expect(host.retirements).toEqual([]);
  });

  test.each([
    "Goal token budget reached; usage limit exceeded",
    "Context window exceeded",
    "error_max_budget_usd",
    "error_max_turns",
  ])("task limit %s cannot spend through another model", async (diagnostic) => {
    const host = new FakeAgentHost();
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: diagnostic,
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, { pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"] }).run(
        request({ provider: "claude/claude-haiku-4-5" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "station_task_limit_reached" });
    expect(host.creates).toHaveLength(1);
    expect(host.retirements).toEqual([]);
  });

  test("quota recovery skips sibling models and retains the station context", async () => {
    const host = new FakeAgentHost();
    host.enqueue("claude/claude-haiku-4-5", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    host.enqueue("claude/claude-opus-5", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });
    host.enqueue("codex/gpt-6-luna", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    });
    const result = await executor(host, {
      pool: ["claude/claude-haiku-4-5", "claude/claude-opus-5", "codex/gpt-6-luna"],
      resultSchema: null,
    }).run(
      request({
        authority: "write",
        provider: "claude/claude-haiku-4-5",
        providerPin: "preferred",
        commandId: "cmd_account_quota",
      }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-6-luna" });
    expect(host.creates.map((item) => item.provider)).toEqual([
      "claude/claude-haiku-4-5",
      "codex/gpt-6-luna",
    ]);
    expect(host.creates[1]).toMatchObject({
      cwd: host.creates[0]!.cwd,
      labels: {
        [FACTORY_LABEL_FACTORY_ID]: "factory_station01",
        [FACTORY_LABEL_STATION_ID]: "station_implementation",
      },
      openkalsTools: "none",
    });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test.each(CLAUDE_USAGE_CREDITS_RESPONSES)(
    "a preferred Claude writer fails over on a usage-credit envelope in its %s without requesting a receipt",
    async (_source, providerTurn) => {
      const host = new FakeAgentHost();
      const health = createProviderHealthTracker({ cooldownMs: 60_000 });
      host.enqueue("claude/opus", providerTurn);
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: null,
      });

      const result = await executor(host, {
        health,
        pool: ["claude/opus", "codex/gpt-5.4"],
      }).run(
        request({
          authority: "write",
          provider: "claude/opus",
          providerPin: "preferred",
          commandId: "cmd_claude_usage_credit_fallback",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({
        exitStatus: "completed",
        stationId: "station_implementation",
        binding: "codex/gpt-5.4",
      });
      expect(host.creates.map((create) => create.provider)).toEqual([
        "claude/opus",
        "codex/gpt-5.4",
      ]);
      expect(host.creates[1]).toMatchObject({
        cwd: host.creates[0]?.cwd,
        parentAgentId: host.creates[0]?.parentAgentId,
        labels: {
          [FACTORY_LABEL_FACTORY_ID]: "factory_station01",
          [FACTORY_LABEL_STATION_ID]: "station_implementation",
        },
      });
      expect(host.sends.map((send) => send.messageId)).toEqual([
        "cmd_claude_usage_credit_fallback",
        "cmd_claude_usage_credit_fallback",
      ]);
      expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
      expect(host.stopRequests).toEqual(["agent_1"]);
      expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
        state: "cooldown",
        lastFailure: { category: "quota", source: "turn" },
      });
    },
  );

  test("a preferred Claude writer fails over on a console low-balance notice without requesting a receipt", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: "Your credit balance is too low to access the Anthropic API.",
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["claude/opus", "codex/gpt-5.4"],
    }).run(
      request({
        authority: "write",
        provider: "claude/opus",
        providerPin: "preferred",
        commandId: "cmd_claude_low_balance_fallback",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "codex/gpt-5.4",
    });
    expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
      state: "cooldown",
      lastFailure: { category: "quota", source: "turn" },
    });
  });

  test("a Claude usage-credit envelope after a receipt continuation fails over without another continuation", async () => {
    const host = new FakeAgentHost();
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: "The implementation is ready; I will send the receipt next.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: CLAUDE_USAGE_CREDITS_LIMIT,
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, { pool: ["claude/opus", "codex/gpt-5.4"] }).run(
      request({
        authority: "write",
        provider: "claude/opus",
        providerPin: "preferred",
        commandId: "cmd_claude_usage_credit_after_receipt",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_claude_usage_credit_after_receipt",
      "cmd_claude_usage_credit_after_receipt:completion-receipt",
      "cmd_claude_usage_credit_after_receipt",
    ]);
    expect(
      host.sends.filter((send) => send.messageId.endsWith(":completion-receipt")),
    ).toHaveLength(1);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test.each(CLAUDE_USAGE_CREDITS_RESPONSES)(
    "a required Claude writer reports quota exhaustion from a usage-credit envelope in its %s",
    async (_source, providerTurn) => {
      const host = new FakeAgentHost();
      const health = createProviderHealthTracker({ cooldownMs: 60_000 });
      host.enqueue("claude/opus", providerTurn);

      await expect(
        executor(host, {
          health,
          pool: ["claude/opus", "codex/gpt-5.4"],
          maxProviderAttempts: 2,
        }).run(
          request({
            authority: "write",
            provider: "claude/opus",
            providerPin: "required",
            commandId: "cmd_claude_usage_credit_required",
          }),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code: "waiting_for_provider",
        providerFailure: {
          category: "quota",
          attempts: [{ binding: "claude/opus", category: "quota" }],
        },
      });
      expect(host.creates.map((create) => create.provider)).toEqual(["claude/opus"]);
      expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
      expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
        state: "cooldown",
        lastFailure: { category: "quota" },
      });
    },
  );

  test("a trusted JSON product response may quote the usage-credit envelope without poisoning health", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const rawText = JSON.stringify({
      status: "blocked",
      recoveryCopy: `The product shows: ${CLAUDE_USAGE_CREDITS_LIMIT}`,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["claude/opus"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ status: z.string(), recoveryCopy: z.string() }),
    }).run(
      request({ authority: "read", provider: "claude/opus", commandId: "cmd_product_usage_copy" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "claude/opus" });
    expect(host.stopRequests).toEqual([]);
    expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test("a writer mentioning usage credits in ordinary prose remains healthy after its receipt", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: "The product copy explains where users manage usage credits.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["claude/opus"],
      maxProviderAttempts: 1,
    }).run(
      request({
        authority: "write",
        provider: "claude/opus",
        commandId: "cmd_usage_credit_product_copy",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_usage_credit_product_copy",
      "cmd_usage_credit_product_copy:completion-receipt",
    ]);
    expect(host.stopRequests).toEqual([]);
    expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
      state: "healthy",
      lastFailure: null,
    });
  });

  test("a writer stays live through one receipt continuation and then completes on its final receipt", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host);
    const abort = new AbortController();
    const running = stations.run(
      request({ authority: "write", commandId: "cmd_writer_continuation" }),
      abort.signal,
    );
    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    agent.release({
      status: "idle",
      error: null,
      lastMessage: "The background workflow is still running.",
      usage: null,
    });

    await host.waitForSendCount(2);
    expect(host.sends[1]).toMatchObject({
      agentId: "agent_1",
      messageId: "cmd_writer_continuation:completion-receipt",
      text: expect.stringContaining('{"ok":true}'),
    });
    expect(host.sends[1]?.text).toContain("Do not launch additional agents");
    expect(host.sends[1]?.text).not.toContain("nonempty JSON receipt");
    expect(stations.agentForStation?.("station_implementation")).toBe("agent_1");
    await stations.steer({
      stationId: "station_implementation",
      agentId: "agent_1",
      text: "continue the current handoff",
      commandId: "cmd_steer_continuation",
    });
    expect(host.sends.at(-1)).toMatchObject({
      messageId: "cmd_steer_continuation",
      activeTurnBehavior: "steer",
    });

    agent.release({
      status: "idle",
      error: null,
      lastMessage: '{"receipt":"complete"}',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    await expect(running).resolves.toMatchObject({
      exitStatus: "completed",
      agentId: "agent_1",
      generation: 1,
    });
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
    expect(
      host.sends.filter((send) => send.messageId.endsWith(":completion-receipt")),
    ).toHaveLength(1);
  });

  test("cancellation during a receipt continuation clears the live station without completing it", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host);
    const abort = new AbortController();
    const running = stations.run(
      request({ authority: "write", commandId: "cmd_writer_continuation_cancel" }),
      abort.signal,
    );
    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    agent.release({
      status: "idle",
      error: null,
      lastMessage: "Still reconciling the background workflow.",
      usage: null,
    });
    await host.waitForSendCount(2);

    abort.abort();
    await expect(running).resolves.toMatchObject({ exitStatus: "canceled", agentId: "agent_1" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
  });

  test("a receipt continuation respects the original station deadline", async () => {
    const host = new FakeAgentHost();
    let now = 0;
    host.onSend = (send) => {
      if (send.messageId === "cmd_writer_continuation_timeout:completion-receipt") {
        now = 2;
      }
    };
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "Still reconciling the background workflow.",
      usage: null,
    });
    const stations = executor(host, {
      now: () => now,
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
    });

    await expect(
      stations.run(
        request({
          authority: "write",
          commandId: "cmd_writer_continuation_timeout",
          timeoutMs: 1,
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "waiting_for_provider" });
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_writer_continuation_timeout",
      "cmd_writer_continuation_timeout:completion-receipt",
    ]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("authentication loss fails over to the next healthy class", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "unauthorized 401",
      lastMessage: null,
      usage: null,
    });
    const result = await executor(host).run(request(), new AbortController().signal);
    expect(result.binding).toBe("claude/opus");
    expect(result.exitStatus).toBe("completed");
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("a required model never silently fails over", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "unauthorized 401",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host).run(request({ providerPin: "required" }), new AbortController().signal),
    ).rejects.toMatchObject({ code: "waiting_for_provider" });
    expect(host.creates.map((create) => create.provider)).toEqual(["codex/gpt-5.4"]);
  });

  test("an unsupported Codex account model retains a safe typed exhaustion reason", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, { pool: ["codex/gpt-5.4"] }).run(
        request({ providerPin: "required", commandId: "cmd_unsupported_model" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "waiting_for_provider",
      providerFailure: {
        category: "model_unavailable",
        detail: "The selected model is not available for this provider account.",
      },
    });
  });

  test("a provider error returned while idle is sanitized before a failed result can persist", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage:
        "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 7th, 2026 8:48 AM.",
      usage: null,
    });
    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
    }).run(
      request({ providerPin: "required", commandId: "cmd_idle_quota" }),
      new AbortController().signal,
    );
    expect(result.providerFailure?.category).toBe("quota");
    expect(result.rawText).not.toContain("chatgpt.com");
    expect(result.rawText).toContain("The provider usage limit was reached.");
  });

  test("idle checker reject output is not mistaken for provider transport failure", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({
      verdict: "reject",
      blocking: [
        {
          issue:
            "The login flow reports browser unavailable after a provider usage quota response.",
        },
      ],
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("reject"), blocking: z.array(z.unknown()) }),
    }).run(
      request({ authority: "read", commandId: "cmd_checker_reject" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
    expect(host.stopRequests).toEqual([]);
  });

  test("idle malformed host-verification request remains domain output for later strict parsing", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({
      verdict: "needs_host_verification",
      viewport: "not-a-viewport",
      outcomes: "not-an-array",
      proseSteps: 42,
      detail: "Browser unavailable until the provider login completes.",
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({ authority: "read", commandId: "cmd_malformed_host_request" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
    expect(host.stopRequests).toEqual([]);
  });

  test.each([
    '{"verdict":"needs_host_verification","viewport":{"width":1280,"height":720},"outcomes":[{"id":"login","status":"blocked"}],"issue":"Browser unavailable while provider login refreshes."}]}}',
    '```json\n{"verdict":"needs_host_verification","viewport":{"width":1280,"height":720},"outcomes":[{"id":"login","status":"blocked"}],"issue":"Browser unavailable while provider login refreshes."}]}}\n```',
  ])(
    "a malformed checking host-verification prefix reaches bound repair unchanged",
    async (rawText) => {
      const host = new FakeAgentHost();
      host.enqueue("codex/gpt-5.4", {
        status: "idle",
        error: null,
        lastMessage: rawText,
        usage: null,
      });

      const result = await executor(host, {
        pool: ["codex/gpt-5.4"],
        maxProviderAttempts: 1,
        resultSchema: z.object({ verdict: z.literal("reject") }),
      }).run(
        request({
          authority: "verify",
          sourceRole: "checking",
          role: "checking",
          commandId: "cmd_malformed_checking_host_request",
        }),
        new AbortController().signal,
      );

      expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
      expect(host.stopRequests).toEqual([]);
    },
  );

  test("a malformed host-request fence with trailing authentication prose fails over", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage:
        '```json\n{"verdict":"needs_host_verification","viewport":"invalid"}]}}\n```\nLogin required. Please sign in again.',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"verdict":"reject","blocking":[]}',
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      maxProviderAttempts: 2,
      resultSchema: z.object({ verdict: z.literal("reject"), blocking: z.array(z.unknown()) }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_checking_fenced_trailing_authentication",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("a checking verifier still fails over on plaintext authentication", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: "Login required. Please sign in again.",
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"verdict":"reject","blocking":[]}',
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      maxProviderAttempts: 2,
      resultSchema: z.object({ verdict: z.literal("reject"), blocking: z.array(z.unknown()) }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_checking_plaintext_authentication",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("a checking verifier fails over when authentication prose embeds a host request", async () => {
    const host = new FakeAgentHost();
    const hostRequest = JSON.stringify({
      outcomes: [],
      verdict: "needs_host_verification",
      viewport: { width: 1280, height: 720 },
      proseSteps: [],
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: `Login required. Please sign in again. ${hostRequest}`,
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: hostRequest,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      maxProviderAttempts: 2,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_checking_embedded_authentication",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_checking_embedded_authentication",
      "cmd_checking_embedded_authentication",
    ]);
  });

  test.each([
    JSON.stringify({
      viewport: { width: 1280, height: 720 },
      verdict: "needs_host_verification",
      outcomes: [],
      proseSteps: [],
    }),
    `\`\`\`json\n${JSON.stringify({
      outcomes: [],
      proseSteps: [],
      verdict: "needs_host_verification",
      viewport: { width: 1280, height: 720 },
    })}\n\`\`\``,
  ])("a checking verifier accepts a complete JSON host request", async (rawText) => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_checking_complete_host_request",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
    expect(host.stopRequests).toEqual([]);
  });

  test.each([
    JSON.stringify({
      verdict: "reject",
      blocking: ["Browser unavailable while login refreshes the provider quota."],
    }),
    JSON.stringify({
      verdict: "needs_host_verification",
      viewport: { width: 1280, height: 720 },
      outcomes: [],
      proseSteps: [],
    }),
  ])("idle fenced review output bypasses lexical transport classification", async (body) => {
    const host = new FakeAgentHost();
    const rawText = `\`\`\`json\n${body}\n\`\`\``;
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: null,
    }).run(
      request({ authority: "read", commandId: `cmd_fenced_${JSON.parse(body).verdict}` }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
    expect(host.stopRequests).toEqual([]);
  });

  test("trusted discovery contract output bypasses lexical transport words", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({
      revision: 1,
      originalGoal: "Recover after a provider usage quota.",
      outcomes: [
        {
          id: "recover",
          statement: "Show a browser recovery action.",
          observableEvidence: "The login route is documented.",
        },
      ],
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, { pool: ["codex/gpt-5.4"], maxProviderAttempts: 1 }).run(
      request({
        stationId: "station_discovery",
        sourceRole: "discovery",
        role: "discovery",
        authority: "read",
        commandId: "cmd_discovery_transport_words",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
  });

  test("idle JSON error envelopes and malformed JSON still use transport/protocol handling", async () => {
    const host = new FakeAgentHost();
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: JSON.stringify({ error: "Browser unavailable: sign in again." }),
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"verdict":"reject","blocking":[]',
      usage: null,
    });
    host.enqueue("claude/opus", {
      status: "idle",
      error: null,
      lastMessage: '{"verdict":"reject","blocking":[]',
      usage: null,
    });

    const result = await executor(host, {
      health,
      pool: ["codex/gpt-5.4", "claude/opus"],
      maxProviderAttempts: 2,
      resultSchema: null,
    }).run(
      request({ authority: "read", commandId: "cmd_idle_error_envelope" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(JSON.parse(result.rawText)).toMatchObject({ code: "incomplete_station_contract" });
    expect(host.stopRequests).toEqual(["agent_1"]);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_idle_error_envelope",
      "cmd_idle_error_envelope",
      "cmd_idle_error_envelope:station-contract-correction:v1",
    ]);
    expect(health.lease("codex/gpt-5.4", "openai-codex")).toMatchObject({
      state: "cooldown",
      lastFailure: { source: "turn" },
    });
    expect(health.lease("claude/opus", "anthropic-claude")).toMatchObject({
      state: "unknown",
      lastFailure: null,
    });
  });

  test("idle neutral JSON error envelope fails over instead of passing the default schema", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: JSON.stringify({ error: "Provider failed to complete this turn." }),
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4", "claude/opus"],
      maxProviderAttempts: 2,
      resultSchema: null,
    }).run(
      request({ authority: "read", commandId: "cmd_neutral_error_envelope" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test("trusted error payload remains domain output instead of failing over", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({ error: "The checker recorded an expected app error state." });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ error: z.string() }),
    }).run(
      request({ authority: "read", commandId: "cmd_trusted_error_payload" }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed", rawText, binding: "codex/gpt-5.4" });
    expect(host.stopRequests).toEqual([]);
  });

  test("a preferred OpenCode model fails over to Claude", async () => {
    const host = new FakeAgentHost();
    const binding = "opencode/anthropic/claude-sonnet-4";
    host.enqueue(binding, {
      status: "error",
      error: "service unavailable 503",
      lastMessage: null,
      usage: null,
    });

    const result = await executor(host, { pool: [binding, "claude/opus"] }).run(
      request({ provider: binding, providerPin: "preferred", commandId: "cmd_opencode_prefer" }),
      new AbortController().signal,
    );

    expect(result.binding).toBe("claude/opus");
    expect(host.creates.map((create) => create.provider)).toEqual([binding, "claude/opus"]);
  });

  test("a required OpenCode model waits instead of falling back", async () => {
    const host = new FakeAgentHost();
    const binding = "opencode/anthropic/claude-sonnet-4";
    host.enqueue(binding, {
      status: "error",
      error: "service unavailable 503",
      lastMessage: null,
      usage: null,
    });

    await expect(
      executor(host, { pool: [binding, "claude/opus"] }).run(
        request({ provider: binding, providerPin: "required", commandId: "cmd_opencode_require" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "waiting_for_provider",
      providerFailure: {
        category: "service",
        detail: "The provider service is unavailable.",
        attempts: [{ binding }],
      },
    });
    expect(host.creates.map((create) => create.provider)).toEqual([binding]);
  });

  test("quota exhaustion opens a circuit and skips the provider", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "quota exceeded 429",
      lastMessage: null,
      usage: null,
    });
    const stations = executor(host);
    const first = await stations.run(request({ commandId: "cmd_1" }), new AbortController().signal);
    expect(first.binding).toBe("claude/opus");
    const second = await stations.run(
      request({ stationId: "station_handoff", commandId: "cmd_2", provider: "codex/gpt-5.4" }),
      new AbortController().signal,
    );
    expect(second.binding).toBe("claude/opus");
    expect(host.creates.filter((create) => create.provider === "codex/gpt-5.4")).toHaveLength(1);
  });

  test("service outage fails over and cooldown expires after the configured window", async () => {
    let clock = 1_000;
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "service unavailable 503",
      lastMessage: null,
      usage: null,
    });
    const stations = executor(host, { now: () => clock, cooldownMs: 500 });
    await stations.run(request({ commandId: "cmd_outage" }), new AbortController().signal);
    clock += 501;
    const recovered = await stations.run(
      request({ stationId: "station_docs", commandId: "cmd_later", provider: "codex/gpt-5.4" }),
      new AbortController().signal,
    );
    expect(recovered.binding).toBe("codex/gpt-5.4");
  });

  test("single-path fallback uses a fresh same-class checker", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host, { pool: ["codex/gpt-5.4"] });
    const result = await stations.run(
      request({
        stationId: "station_checking",
        freshSession: true,
        authorIndependenceClass: "openai-codex",
        provider: "codex/gpt-5.4",
        commandId: "cmd_check",
      }),
      new AbortController().signal,
    );
    expect(result.secondPass).toBe(true);
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(host.creates).toHaveLength(1);
  });

  test("verification upgrade prefers a different independence class", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host);
    const result = await stations.run(
      request({
        stationId: "station_checking",
        freshSession: true,
        authorIndependenceClass: "openai-codex",
        provider: "codex/gpt-5.4",
        commandId: "cmd_upgrade",
      }),
      new AbortController().signal,
    );
    expect(result.secondPass).toBe(false);
    expect(result.binding).toBe("claude/opus");
  });

  test("review independence prefers a distinct class without depending on freshSession", async () => {
    const host = new FakeAgentHost();
    const result = await executor(host).run(
      request({
        stationId: "station_checking",
        provider: "codex/gpt-5.4",
        authorIndependenceClass: "openai-codex",
        reviewIndependence: "prefer_different",
        commandId: "cmd_prefer_distinct",
      }),
      new AbortController().signal,
    );

    expect(result.binding).toBe("claude/opus");
    expect(host.creates).toHaveLength(1);
  });

  test("required independent review never creates a same-class pinned reviewer", async () => {
    const host = new FakeAgentHost();
    await expect(
      executor(host).run(
        request({
          stationId: "station_checking",
          provider: "codex/gpt-5.4",
          providerPin: "required",
          authorIndependenceClass: "openai-codex",
          reviewIndependence: "require_different",
          commandId: "cmd_require_distinct_pin",
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "waiting_for_provider",
      providerFailure: {
        category: "unknown",
        detail: "No eligible provider with a different execution class remains for this review.",
      },
    });
    expect(host.creates).toEqual([]);
  });

  test("required independent review blocks when the accepted author identity is absent", async () => {
    const host = new FakeAgentHost();
    await expect(
      executor(host).run(
        request({
          stationId: "station_checking",
          reviewIndependence: "require_different",
          authorIndependenceClass: "unknown",
          commandId: "cmd_require_distinct_author",
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "waiting_for_provider",
      providerFailure: {
        category: "unknown",
        detail: "No eligible provider with a different execution class remains for this review.",
      },
    });
    expect(host.creates).toEqual([]);
  });

  test("passes Claude Ultra Code thinking when the harness offers it", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host, {
      thinkingOptionIdFor: (binding, role) =>
        binding.startsWith("claude/") && role === "implementation" ? "ultracode" : undefined,
    });
    await stations.run(
      request({
        provider: "claude/opus",
        role: "implementation",
        commandId: "cmd_ultra",
      }),
      new AbortController().signal,
    );
    expect(host.creates[0]?.provider).toBe("claude/opus");
    expect(host.creates[0]?.thinkingOptionId).toBe("ultracode");
  });

  test.each(["closed", "error", "missing"] as const)(
    "a pending wait settles on the first authoritative %s observation",
    async (status) => {
      const host = new FakeAgentHost();
      host.holdWaits = true;
      let clock = 0;
      let refreshCalls = 0;
      host.refreshObservation = (snapshot) => {
        refreshCalls += 1;
        clock += 1;
        return status === "missing" ? null : { ...snapshot, status };
      };
      const work = executor(host, {
        pool: ["codex/gpt-5.4"],
        maxProviderAttempts: 1,
        now: () => clock,
      }).run(request({ timeoutMs: 20 }), new AbortController().signal);
      await expect(work).rejects.toMatchObject({
        code: "waiting_for_provider",
        providerFailure: { category: "unknown" },
      });
      expect(refreshCalls).toBe(1);
      expect(clock).toBe(1);
      expect(host.agent("agent_1").waitCalls).toBe(1);
      expect(host.stopRequests).toEqual(["agent_1"]);
    },
  );

  test("a closed pending agent can fail over without waiting out the station deadline", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    let clock = 0;
    let refreshCalls = 0;
    host.refreshObservation = (snapshot) => {
      refreshCalls += 1;
      clock += 1;
      return refreshCalls === 1 ? { ...snapshot, status: "closed" } : snapshot;
    };
    host.enqueue("claude/opus", host.defaultTurn);
    const result = await executor(host, { now: () => clock }).run(
      request({ timeoutMs: 20 }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(result.binding).toBe("claude/opus");
    expect(refreshCalls).toBe(2);
    expect(host.creates.map((entry) => entry.provider)).toEqual(["codex/gpt-5.4", "claude/opus"]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test.each(["closed", "error", "missing"] as const)(
    "a resolved provider error retains its category after %s refresh",
    async (status) => {
      const host = new FakeAgentHost();
      host.refreshObservation = (snapshot) =>
        status === "missing" ? null : { ...snapshot, status, attentionReason: "finished" };
      host.enqueue("codex/gpt-5.4", {
        status: "error",
        error: "401 unauthorized",
        lastMessage: '{"ok":true}',
        usage: null,
      });
      await expect(
        executor(host, { pool: ["codex/gpt-5.4"], maxProviderAttempts: 1 }).run(
          request(),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code: "waiting_for_provider",
        providerFailure: { category: "authentication" },
      });
      expect(host.stopRequests).toEqual(["agent_1"]);
    },
  );

  test("timeout reconciliation does not cancel a finished turn", async () => {
    const host = new FakeAgentHost();
    host.reconcileAfterTimeout = true;
    host.enqueue("codex/gpt-5.4", {
      status: "timeout",
      error: "timeout",
      lastMessage: null,
      usage: null,
    });
    const result = await executor(host).run(request(), new AbortController().signal);
    expect(result.exitStatus).toBe("completed");
    expect(host.stopRequests).toEqual([]);
  });

  test("waitForFinish error while the agent is still running does not cancel or fail over", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "turn_failed",
      lastMessage: null,
      usage: null,
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const result = await executor(host).run(
      request({ authority: "write", commandId: "cmd_error_still_running" }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(host.stopRequests).toEqual([]);
    expect(host.creates).toHaveLength(1);
    expect(host.creates[0]?.provider).toBe("codex/gpt-5.4");
  });

  test("waitForFinish error after idle finished attention completes the writer", async () => {
    const host = new FakeAgentHost();
    host.idleAfterWaitError = true;
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "turn_failed",
      lastMessage: '{"ok":true}',
      usage: null,
    });
    const result = await executor(host).run(
      request({ authority: "write", commandId: "cmd_idle_after_error" }),
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(host.stopRequests).toEqual([]);
    expect(result.binding).toBe("codex/gpt-5.4");
  });

  test("waitForFinish error keeps a complete checking host request instead of waiting_for_provider", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({
      verdict: "needs_host_verification",
      viewport: { width: 1280, height: 720 },
      outcomes: [],
      proseSteps: [],
    });
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "Browser unavailable while capturing the page.",
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_wait_error_checking_host_request",
        providerPin: "required",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      rawText,
      binding: "codex/gpt-5.4",
    });
    expect(host.stopRequests).toEqual([]);
  });

  test("Checker prose wrapping a host request with visual_inspection_unavailable is not a provider outage", async () => {
    const host = new FakeAgentHost();
    const hostRequest = JSON.stringify({
      verdict: "needs_host_verification",
      blocking: [
        {
          id: "visual_inspection_unavailable",
          issue: "A host-controlled receipt for this captured artifact is still required.",
        },
      ],
      hostVerificationRequest: {
        scenarios: [{ id: "hello_page", viewport: "wide" }],
      },
    });
    const rawText = `All my independent checks pass. Proceeding to Phase 1. ${hostRequest}`;
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: null,
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_checking_prose_host_request",
        providerPin: "required",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      rawText,
      binding: "codex/gpt-5.4",
    });
    expect(host.stopRequests).toEqual([]);
  });

  test("waitForFinish error keeps Checker prose wrapping a host request", async () => {
    const host = new FakeAgentHost();
    const hostRequest = JSON.stringify({
      verdict: "needs_host_verification",
      blocking: [
        {
          id: "visual_inspection_unavailable",
          issue: "A host-controlled receipt for this captured artifact is still required.",
        },
      ],
      viewport: { width: 1280, height: 720 },
      outcomes: [],
      proseSteps: [],
    });
    const rawText = `All my independent checks pass. Proceeding to Phase 1. ${hostRequest}`;
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error: "Browser unavailable while capturing the page.",
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_wait_error_checking_prose",
        providerPin: "required",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      rawText,
      binding: "codex/gpt-5.4",
    });
    expect(host.stopRequests).toEqual([]);
  });

  test("idle turn error keeps a settled checking host request", async () => {
    const host = new FakeAgentHost();
    const rawText = JSON.stringify({
      verdict: "needs_host_verification",
      viewport: { width: 1280, height: 720 },
      outcomes: [],
      proseSteps: [],
    });
    host.enqueue("codex/gpt-5.4", {
      status: "idle",
      error: "Browser unavailable while capturing the page.",
      lastMessage: rawText,
      usage: null,
    });

    const result = await executor(host, {
      pool: ["codex/gpt-5.4"],
      maxProviderAttempts: 1,
      resultSchema: z.object({ verdict: z.literal("needs_host_verification") }),
    }).run(
      request({
        authority: "verify",
        sourceRole: "checking",
        role: "checking",
        commandId: "cmd_idle_error_checking_host_request",
        providerPin: "required",
      }),
      new AbortController().signal,
    );

    expect(result).toMatchObject({
      exitStatus: "completed",
      rawText,
      binding: "codex/gpt-5.4",
    });
    expect(host.stopRequests).toEqual([]);
  });

  test.each([
    ["authentication", "401 unauthorized"],
    ["quota", "Usage quota exceeded for this account."],
  ])("a required writer retains a %s wait error after an idle refresh", async (category, error) => {
    const host = new FakeAgentHost();
    host.refreshObservation = (snapshot) => ({
      ...snapshot,
      status: "idle",
      attentionReason: "finished",
    });
    host.enqueue("codex/gpt-5.4", {
      status: "error",
      error,
      lastMessage: null,
      usage: null,
    });

    await expect(
      executor(host, { pool: ["codex/gpt-5.4"], maxProviderAttempts: 1 }).run(
        request({ authority: "write", providerPin: "required", commandId: `cmd_idle_${category}` }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "waiting_for_provider",
      providerFailure: { category },
    });
    expect(host.agent("agent_1").waitCalls).toBe(1);
    expect(host.sends.map((send) => send.messageId)).toEqual([`cmd_idle_${category}`]);
    expect(host.stopRequests).toEqual(["agent_1"]);
  });

  test.each(["running", "initializing"] as const)(
    "a steered writer remains attached through %s lifecycle snapshots with finished attention",
    async (status) => {
      const host = new FakeAgentHost();
      host.holdWaits = true;
      let refreshes = 0;
      host.refreshObservation = (snapshot) => {
        refreshes += 1;
        return {
          ...snapshot,
          status: refreshes < 3 ? status : "idle",
          attentionReason: "finished",
        };
      };
      const stations = executor(host);
      const running = stations.run(
        request({ authority: "write", commandId: `cmd_finished_${status}` }),
        new AbortController().signal,
      );
      const agent = await host.waitForFirstAgent();
      await agent.waitUntilWaiting();
      await stations.steer({
        stationId: "station_implementation",
        agentId: agent.id,
        text: "continue the current handoff",
        commandId: `cmd_steer_finished_${status}`,
      });
      host.enqueue("codex/gpt-5.4", {
        status: "timeout",
        error: "turn wait timed out",
        lastMessage: null,
        usage: null,
      });
      agent.release({
        status: "timeout",
        error: "turn wait timed out",
        lastMessage: null,
        usage: null,
      });

      await agent.waitForWaitCount(3);
      expect(stations.agentForStation?.("station_implementation")).toBe("agent_1");
      expect(host.creates).toHaveLength(1);
      expect(host.stopRequests).toEqual([]);
      expect(host.sends.map((send) => send.messageId)).toEqual([
        `cmd_finished_${status}`,
        `cmd_steer_finished_${status}`,
      ]);

      agent.release({
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      await expect(running).resolves.toMatchObject({
        exitStatus: "completed",
        agentId: "agent_1",
        generation: 1,
      });
      expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
    },
  );

  test.each(["running", "initializing"] as const)(
    "a stale idle result does not settle a writer while the refreshed lifecycle is %s",
    async (status) => {
      const host = new FakeAgentHost();
      host.holdWaits = true;
      let refreshes = 0;
      host.refreshObservation = (snapshot) => {
        refreshes += 1;
        return {
          ...snapshot,
          status: refreshes === 1 ? status : "idle",
          attentionReason: "finished",
        };
      };
      const stations = executor(host);
      const running = stations.run(
        request({ authority: "write", commandId: `cmd_stale_idle_${status}` }),
        new AbortController().signal,
      );
      const agent = await host.waitForFirstAgent();
      await agent.waitUntilWaiting();
      agent.release({
        status: "idle",
        error: null,
        lastMessage: "I am still preparing the final receipt.",
        usage: null,
      });

      await agent.waitForWaitCount(2);
      expect(stations.agentForStation?.("station_implementation")).toBe("agent_1");
      expect(host.creates).toHaveLength(1);
      expect(host.stopRequests).toEqual([]);
      expect(host.sends.map((send) => send.messageId)).toEqual([`cmd_stale_idle_${status}`]);

      agent.release({
        status: "idle",
        error: null,
        lastMessage: '{"receipt":"complete"}',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      await expect(running).resolves.toMatchObject({
        exitStatus: "completed",
        agentId: "agent_1",
        generation: 1,
      });
      expect(host.sends.some((send) => send.messageId.endsWith(":completion-receipt"))).toBe(false);
    },
  );

  test("does not reuse a finished listed agent after a new executor starts", async () => {
    const host = new FakeAgentHost();
    await executor(host).run(request({ commandId: "cmd_first" }), new AbortController().signal);
    expect(host.creates).toHaveLength(1);
    host.agent("agent_1").snapshot.attentionReason = "finished";
    await executor(host).run(request({ commandId: "cmd_second" }), new AbortController().signal);
    expect(host.creates).toHaveLength(2);
  });

  test("a fresh station allocates above closed and errored generations after a plugin reload", async () => {
    const host = new FakeAgentHost();
    host.listedAgents = [
      listedStation({ id: "agent_closed_g1", generation: "1", status: "closed" }),
      listedStation({ id: "agent_opencode_error_g2", generation: "2", status: "error" }),
    ];

    const result = await executor(host, { pool: ["claude/opus"] }).run(
      request({
        freshSession: true,
        provider: "claude/opus",
        commandId: "cmd_fresh_after_reload",
      }),
      new AbortController().signal,
    );

    expect(host.creates[0]?.labels[FACTORY_LABEL_GENERATION]).toBe("3");
    expect(result.resolvedBinding).toEqual({
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_1",
      generation: 3,
    });
    expect(host.listOptions).toEqual([
      {
        includeArchived: true,
        labels: {
          [FACTORY_LABEL_FACTORY_ID]: "factory_station01",
          [FACTORY_LABEL_STATION_ID]: "station_implementation",
        },
      },
    ]);
  });

  test("a fresh station includes archived history when seeding its generation floor", async () => {
    const host = new FakeAgentHost();
    host.listedAgents = [
      listedStation({ id: "agent_archived_g5", generation: "5", status: "closed" }),
    ];

    const result = await executor(host, { pool: ["claude/opus"] }).run(
      request({
        freshSession: true,
        provider: "claude/opus",
        commandId: "cmd_fresh_archived_floor",
      }),
      new AbortController().signal,
    );

    expect(host.creates[0]?.labels[FACTORY_LABEL_GENERATION]).toBe("6");
    expect(result.resolvedBinding?.generation).toBe(6);
    expect(host.listOptions).toEqual([
      {
        includeArchived: true,
        labels: {
          [FACTORY_LABEL_FACTORY_ID]: "factory_station01",
          [FACTORY_LABEL_STATION_ID]: "station_implementation",
        },
      },
    ]);
  });

  test("a finished generation still floors a fresh station allocation", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_finished_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );

    const result = await executor(host, { pool: ["claude/opus"] }).run(
      request({ freshSession: true, provider: "claude/opus", commandId: "cmd_finished_floor" }),
      new AbortController().signal,
    );

    expect(result.resolvedBinding).toMatchObject({ provider: "claude/opus", generation: 3 });
    expect(host.creates[0]?.labels[FACTORY_LABEL_GENERATION]).toBe("3");
  });

  test("fresh generation floors ignore unrelated and malformed host labels", async () => {
    const host = new FakeAgentHost();
    host.listedAgents = [
      listedStation({ id: "valid", generation: "2", workspaceId: "wks_factory" }),
      listedStation({ id: "leading-zero", generation: "02", workspaceId: "wks_factory" }),
      listedStation({ id: "fraction", generation: "2.5", workspaceId: "wks_factory" }),
      listedStation({ id: "negative", generation: "-1", workspaceId: "wks_factory" }),
      listedStation({ id: "unsafe", generation: "9007199254740992", workspaceId: "wks_factory" }),
      listedStation({ id: "wrong-factory", factoryId: "factory_other", generation: "99" }),
      listedStation({ id: "wrong-station", stationId: "station_testing", generation: "99" }),
      listedStation({ id: "wrong-workspace", workspaceId: "wks_other", generation: "99" }),
    ];

    await executor(host, { pool: ["claude/opus"], workspaceId: "wks_factory" }).run(
      request({ freshSession: true, provider: "claude/opus", commandId: "cmd_label_floor" }),
      new AbortController().signal,
    );

    expect(host.creates[0]?.labels[FACTORY_LABEL_GENERATION]).toBe("3");
  });

  test("a fresh list failure creates and sends nothing, then retries the host read", async () => {
    const host = new FakeAgentHost();
    host.listError = new Error("host list unavailable");
    const stations = executor(host, { pool: ["claude/opus"] });
    const fresh = request({
      freshSession: true,
      provider: "claude/opus",
      commandId: "cmd_list_failure",
    });

    await expect(stations.run(fresh, new AbortController().signal)).rejects.toThrow(
      "host list unavailable",
    );
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);

    const recovered = await stations.run(
      { ...fresh, commandId: "cmd_list_retry" },
      new AbortController().signal,
    );
    expect(host.listCalls).toBe(2);
    expect(recovered.resolvedBinding?.generation).toBe(1);
  });

  test("an unavailable complete-history capability creates and sends nothing", async () => {
    const host = new FakeAgentHost();
    host.listError = new StationExecutorError(
      "host_history_unavailable",
      "This host cannot provide complete archived agent history for generation allocation.",
    );

    await expect(
      executor(host).run(
        request({ commandId: "cmd_missing_history" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "host_history_unavailable" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test("a max-safe generation floor fails before creating or sending an invalid next label", async () => {
    const host = new FakeAgentHost();
    host.listedAgents = [
      listedStation({ id: "agent_max_generation", generation: String(Number.MAX_SAFE_INTEGER) }),
    ];

    await expect(
      executor(host, { pool: ["claude/opus"] }).run(
        request({ freshSession: true, provider: "claude/opus", commandId: "cmd_generation_max" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "generation_exhausted" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test("ordinary nonfresh restart reuses the highest viable exact-provider station generation", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_failed_g1",
        generation: "1",
        provider: "codex/gpt-5.4",
        status: "error",
      }),
    );
    host.addExisting(
      listedStation({
        id: "agent_running_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "running",
        attentionReason: null,
      }),
    );

    const result = await executor(host).run(
      request({ commandId: undefined }),
      new AbortController().signal,
    );

    expect(result.resolvedBinding).toMatchObject({ agentId: "agent_running_g2", generation: 2 });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toMatchObject([
      {
        agentId: "agent_running_g2",
        messageId: "factory:factory_station01:station_implementation:g2",
      },
    ]);
  });

  test("a healthy first-run nonfresh station is reused by the same executor", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host);

    const first = await stations.run(
      request({ commandId: "cmd_first_nonfresh" }),
      new AbortController().signal,
    );
    const second = await stations.run(
      request({ commandId: "cmd_second_nonfresh" }),
      new AbortController().signal,
    );

    expect(first.resolvedBinding).toMatchObject({ agentId: "agent_1", generation: 1 });
    expect(second.resolvedBinding).toMatchObject({ agentId: "agent_1", generation: 1 });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toMatchObject([
      { agentId: "agent_1", messageId: "cmd_first_nonfresh" },
      { agentId: "agent_1", messageId: "cmd_second_nonfresh" },
    ]);
  });

  test("a replayed command does not resend to the same reused station agent", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host);
    const replay = request({ commandId: "cmd_same_agent_replay" });

    await stations.run(replay, new AbortController().signal);
    await stations.run(replay, new AbortController().signal);

    expect(host.creates).toHaveLength(1);
    expect(host.sends).toEqual([
      expect.objectContaining({ agentId: "agent_1", messageId: "cmd_same_agent_replay" }),
    ]);
  });

  test("a nonfresh provider mismatch allocates above all scoped history", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_claude_g1",
        generation: "1",
        provider: "claude/opus",
        status: "running",
        attentionReason: null,
      }),
    );
    host.addExisting(
      listedStation({
        id: "agent_finished_codex_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );

    const result = await executor(host).run(
      request({ commandId: "cmd_provider_mismatch" }),
      new AbortController().signal,
    );

    expect(host.creates[0]?.labels[FACTORY_LABEL_GENERATION]).toBe("3");
    expect(result.resolvedBinding).toMatchObject({ provider: "codex/gpt-5.4", generation: 3 });
  });

  test("duplicate highest viable identities fail closed without creating or sending", async () => {
    const host = new FakeAgentHost();
    for (const id of ["agent_duplicate_one", "agent_duplicate_two"]) {
      host.addExisting(
        listedStation({
          id,
          generation: "2",
          provider: "codex/gpt-5.4",
          status: "running",
          attentionReason: null,
        }),
      );
    }

    await expect(
      executor(host).run(request({ commandId: "cmd_ambiguous" }), new AbortController().signal),
    ).rejects.toMatchObject({ code: "ambiguous_station_identity" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test("cached reuse revalidates a finished or provider-changed identity before allocating", async () => {
    const finishedHost = new FakeAgentHost();
    const finished = finishedHost.addExisting(
      listedStation({
        id: "agent_cached_finished_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "running",
        attentionReason: null,
      }),
    );
    const finishedStations = executor(finishedHost);
    await finishedStations.run(
      request({ commandId: "cmd_cached_finished_seed" }),
      new AbortController().signal,
    );
    finished.snapshot.attentionReason = "finished";

    const afterFinished = await finishedStations.run(
      request({ commandId: "cmd_cached_finished" }),
      new AbortController().signal,
    );
    expect(afterFinished.resolvedBinding?.generation).toBe(3);
    expect(finishedHost.creates).toHaveLength(1);

    const providerHost = new FakeAgentHost();
    const provider = providerHost.addExisting(
      listedStation({
        id: "agent_cached_provider_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "running",
        attentionReason: null,
      }),
    );
    const providerStations = executor(providerHost);
    await providerStations.run(
      request({ commandId: "cmd_cached_provider_seed" }),
      new AbortController().signal,
    );
    provider.snapshot.provider = "claude/opus";
    const afterProviderChange = await providerStations.run(
      request({ commandId: "cmd_cached_provider_changed" }),
      new AbortController().signal,
    );
    expect(afterProviderChange.resolvedBinding?.generation).toBe(3);
    expect(providerHost.creates).toHaveLength(1);
  });

  test("concurrent fresh command ids receive unique generation labels and resolved bindings", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host, { pool: ["claude/opus"] });
    const signal = new AbortController().signal;
    const first = stations.run(
      request({ freshSession: true, provider: "claude/opus", commandId: "cmd_fresh_one" }),
      signal,
    );
    const second = stations.run(
      request({ freshSession: true, provider: "claude/opus", commandId: "cmd_fresh_two" }),
      signal,
    );

    await host.waitForCreateCount(2);
    await Promise.all([
      host.agent("agent_1").waitUntilWaiting(),
      host.agent("agent_2").waitUntilWaiting(),
    ]);
    host.agent("agent_1").release(host.defaultTurn);
    host.agent("agent_2").release(host.defaultTurn);
    const [a, b] = await Promise.all([first, second]);

    expect(host.creates.map((create) => create.labels[FACTORY_LABEL_GENERATION]).sort()).toEqual([
      "1",
      "2",
    ]);
    expect([a.resolvedBinding?.generation, b.resolvedBinding?.generation].sort()).toEqual([1, 2]);
  });

  test("permission pause does not fail over", async () => {
    const host = new FakeAgentHost();
    host.enqueue("codex/gpt-5.4", {
      status: "permission",
      error: "permission required",
      lastMessage: null,
      usage: null,
    });
    const result = await executor(host).run(request(), new AbortController().signal);
    expect(result.exitStatus).toBe("completed");
    expect(result.binding).toBe("codex/gpt-5.4");
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
  });

  test("duplicate command ids share one in-flight send", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host);
    const signal = new AbortController().signal;
    const first = stations.run(request({ commandId: "cmd_dup" }), signal);
    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    const second = stations.run(request({ commandId: "cmd_dup" }), signal);
    agent.release(host.defaultTurn);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(host.sends).toHaveLength(1);
  });

  test("repair reuses only an idle finished scoped exact-provider identity", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_repair_g2",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );
    const stations = executor(host);
    const repaired = await stations.run(
      request({
        commandId: "cmd_repair",
        repairAgentId: "agent_repair_g2",
        repairAgentGeneration: 2,
      }),
      new AbortController().signal,
    );
    expect(repaired.resolvedBinding).toMatchObject({ agentId: "agent_repair_g2", generation: 2 });
    expect(host.creates).toHaveLength(0);

    await expect(
      stations.run(
        request({
          commandId: "cmd_bad_repair",
          repairAgentId: "unknown_agent",
          repairAgentGeneration: 2,
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_repair_agent" });
  });

  test.each([false, true])(
    "Claude's bounded host correction retains its goal; Stop=%s",
    async (stop) => {
      const host = new FakeAgentHost();
      const station = {
        provider: "claude/opus",
        role: "checking",
        sourceRole: "checking",
        authority: "verify" as const,
        goalScope: "app_checker_phase_1" as const,
      };
      const reply = {
        status: "idle" as const,
        error: null,
        lastMessage: '{"verdict":"reject","blocking":["Observed source defect"]}',
        usage: null,
      };
      host.enqueue(station.provider, reply);
      host.enqueue(station.provider, reply);
      const stations = executor(host);
      const initial = await stations.run(
        request({ ...station, freshSession: true, commandId: "initial" }),
        new AbortController().signal,
      );
      const binding = initial.resolvedBinding!;
      const checker = host.agent(binding.agentId);
      checker.snapshot.status = "idle";
      checker.snapshot.attentionReason = "finished";
      const controller = new AbortController();
      host.onSend = (send) => {
        if (stop && send.messageId === "correction") controller.abort();
      };
      const result = await stations.run(
        request({
          ...station,
          commandId: "correction",
          repairAgentId: binding.agentId,
          repairAgentGeneration: binding.generation,
          freshSession: false,
          resumeNote:
            'Use the observed full text "INTAKE_WORKS · KEEP LOOKING UP"; the earlier target failed.',
        }),
        controller.signal,
      );
      expect(host.creates).toHaveLength(1);
      expect(host.goalSends).toHaveLength(1);
      expect(host.goalSends[0]?.messageId).toBe("initial:goal");
      expect(host.sends[1]?.text).toContain(
        'Use the observed full text "INTAKE_WORKS · KEEP LOOKING UP"',
      );
      if (stop) expect(result.exitStatus).toBe("canceled");
      else expect(result.resolvedBinding).toEqual(binding);
    },
  );

  test("a correction reuses its just-completed exact Checker after a fresh inventory proof", async () => {
    const host = new FakeAgentHost();
    const stations = executor(host);
    const initial = await stations.run(
      request({ freshSession: true, commandId: "cmd_checker_initial" }),
      new AbortController().signal,
    );
    const binding = initial.resolvedBinding!;
    const checker = host.agent(binding.agentId);
    checker.snapshot.status = "idle";
    checker.snapshot.attentionReason = "finished";

    const corrected = await stations.run(
      request({
        commandId: "cmd_checker_correction",
        repairAgentId: binding.agentId,
        repairAgentGeneration: binding.generation,
        freshSession: false,
      }),
      new AbortController().signal,
    );

    expect(corrected.resolvedBinding).toEqual(binding);
    expect(host.creates).toHaveLength(1);
    expect(host.listCalls).toBe(2);
    expect(host.sends).toMatchObject([
      { agentId: binding.agentId, messageId: "cmd_checker_initial" },
      { agentId: binding.agentId, messageId: "cmd_checker_correction" },
    ]);
  });

  test.each([
    ["missing generation", undefined, "codex/gpt-5.4"],
    ["zero generation", 0, "codex/gpt-5.4"],
    ["negative generation", -1, "codex/gpt-5.4"],
    ["fractional generation", 2.5, "codex/gpt-5.4"],
    ["unsafe generation", Number.MAX_SAFE_INTEGER + 1, "codex/gpt-5.4"],
    ["changed generation", 3, "codex/gpt-5.4"],
    ["wrong provider", 2, "claude/opus"],
  ])(
    "a repair with %s creates and sends nothing",
    async (_caseName, repairAgentGeneration, provider) => {
      const host = new FakeAgentHost();
      host.addExisting(
        listedStation({
          id: "agent_repair_exact",
          generation: "2",
          provider,
          status: "idle",
          attentionReason: "finished",
        }),
      );

      await expect(
        executor(host).run(
          request({
            commandId: `cmd_repair_${_caseName}`,
            repairAgentId: "agent_repair_exact",
            repairAgentGeneration,
          }),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "invalid_repair_agent" });
      expect(host.creates).toHaveLength(0);
      expect(host.sends).toHaveLength(0);
    },
  );

  test.each(UNRESUMABLE_REPAIR_STATES)(
    "a repair rejects a %s exact identity without sending",
    async (_caseName, status, attentionReason) => {
      const host = new FakeAgentHost();
      host.addExisting(
        listedStation({
          id: "agent_repair_terminal",
          generation: "2",
          provider: "codex/gpt-5.4",
          status,
          attentionReason,
        }),
      );

      await expect(
        executor(host).run(
          request({
            commandId: `cmd_repair_terminal_${_caseName}`,
            repairAgentId: "agent_repair_terminal",
            repairAgentGeneration: 2,
          }),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "invalid_repair_agent" });
      expect(host.creates).toHaveLength(0);
      expect(host.sends).toHaveLength(0);
    },
  );

  test("duplicate scoped repair list rows fail closed before referring or sending", async () => {
    const host = new FakeAgentHost();
    const duplicate = listedStation({
      id: "agent_repair_duplicate",
      generation: "2",
      provider: "codex/gpt-5.4",
      status: "idle",
      attentionReason: "finished",
    });
    host.listedAgents = [duplicate, { ...duplicate, labels: { ...duplicate.labels } }];

    await expect(
      executor(host).run(
        request({
          commandId: "cmd_repair_duplicate",
          repairAgentId: "agent_repair_duplicate",
          repairAgentGeneration: 2,
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_repair_agent" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test("concurrent and replayed exact repair commands send only once", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    host.addExisting(
      listedStation({
        id: "agent_repair_replay",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );
    const stations = executor(host);
    const repair = request({
      commandId: "cmd_repair_replay",
      repairAgentId: "agent_repair_replay",
      repairAgentGeneration: 2,
    });
    const first = stations.run(repair, new AbortController().signal);
    await host.agent("agent_repair_replay").waitUntilWaiting();
    const concurrent = stations.run(repair, new AbortController().signal);
    host.agent("agent_repair_replay").release(host.defaultTurn);
    await Promise.all([first, concurrent]);
    host.agent("agent_repair_replay").snapshot.status = "idle";
    host.agent("agent_repair_replay").snapshot.attentionReason = "finished";
    host.holdWaits = false;
    await stations.run(repair, new AbortController().signal);

    expect(host.creates).toHaveLength(0);
    expect(host.sends).toEqual([
      expect.objectContaining({ agentId: "agent_repair_replay", messageId: "cmd_repair_replay" }),
    ]);
  });

  test("a repair identity that changes scope during revalidation creates and sends nothing", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_repair_race",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "running",
        attentionReason: null,
      }),
    );
    host.currentObservation = () => null;
    host.refreshObservation = (snapshot) => ({
      ...snapshot,
      labels: {
        ...snapshot.labels,
        [FACTORY_LABEL_STATION_ID]: "station_other",
      },
    });

    await expect(
      executor(host).run(
        request({
          commandId: "cmd_repair_race",
          repairAgentId: "agent_repair_race",
          repairAgentGeneration: 2,
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_repair_agent" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test.each([
    ["provider", (snapshot: HostedAgentSnapshot) => ({ ...snapshot, provider: "claude/opus" })],
    [
      "generation",
      (snapshot: HostedAgentSnapshot) => ({
        ...snapshot,
        labels: { ...snapshot.labels, [FACTORY_LABEL_GENERATION]: "3" },
      }),
    ],
  ])(
    "a repair identity that changes %s during authoritative refresh sends nothing",
    async (_caseName, changed) => {
      const host = new FakeAgentHost();
      host.addExisting(
        listedStation({
          id: "agent_repair_refresh",
          generation: "2",
          provider: "codex/gpt-5.4",
          status: "idle",
          attentionReason: "finished",
        }),
      );
      host.currentObservation = () => null;
      host.refreshObservation = changed;

      await expect(
        executor(host).run(
          request({
            commandId: `cmd_repair_refresh_${_caseName}`,
            repairAgentId: "agent_repair_refresh",
            repairAgentGeneration: 2,
          }),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "invalid_repair_agent" });
      expect(host.creates).toHaveLength(0);
      expect(host.sends).toHaveLength(0);
    },
  );

  test("a repair with an explicitly wrong Factory scope sends nothing", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_repair_wrong_factory",
        factoryId: "factory_other",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );

    await expect(
      executor(host).run(
        request({
          commandId: "cmd_repair_wrong_factory",
          repairAgentId: "agent_repair_wrong_factory",
          repairAgentGeneration: 2,
        }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_repair_agent" });
    expect(host.creates).toHaveLength(0);
    expect(host.sends).toHaveLength(0);
  });

  test("a repair command id rejects changed payloads before in-flight or send deduplication", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_repair_fingerprint",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );
    const stations = executor(host);
    const command = request({
      commandId: "cmd_repair_fingerprint",
      repairAgentId: "agent_repair_fingerprint",
      repairAgentGeneration: 2,
      resumeNote: "correct the original host request",
    });
    await stations.run(command, new AbortController().signal);

    await expect(
      stations.run(
        { ...command, prompt: "different correction payload" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "conflicting_station_command" });
    await expect(
      stations.run({ ...command, goal: "different goal" }, new AbortController().signal),
    ).rejects.toMatchObject({ code: "conflicting_station_command" });
    await expect(
      stations.run({ ...command, intentDigest: "sha256:different" }, new AbortController().signal),
    ).rejects.toMatchObject({ code: "conflicting_station_command" });
    await expect(
      stations.run(
        { ...command, repairAgentId: undefined, repairAgentGeneration: undefined },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "conflicting_station_command" });
    expect(host.sends).toHaveLength(1);
  });

  test("a repair replay accepts a changed timeout and reordered equivalent output schema", async () => {
    const host = new FakeAgentHost();
    host.addExisting(
      listedStation({
        id: "agent_repair_canonical",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );
    const stations = executor(host);
    const command = request({
      commandId: "cmd_repair_canonical",
      repairAgentId: "agent_repair_canonical",
      repairAgentGeneration: 2,
      timeoutMs: 500,
      outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
    });
    await stations.run(command, new AbortController().signal);
    host.agent("agent_repair_canonical").snapshot.status = "idle";
    host.agent("agent_repair_canonical").snapshot.attentionReason = "finished";

    await expect(
      stations.run(
        {
          ...command,
          // Vary the fingerprint-excluded timeout without testing timer expiry.
          timeoutMs: 1_000,
          outputSchema: { properties: { ok: { type: "boolean" } }, type: "object" },
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ agentId: "agent_repair_canonical", generation: 2 });
    expect(host.sends).toHaveLength(1);
  });

  test("an in-flight repair command id rejects a changed payload instead of sharing its turn", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    host.addExisting(
      listedStation({
        id: "agent_repair_inflight_fingerprint",
        generation: "2",
        provider: "codex/gpt-5.4",
        status: "idle",
        attentionReason: "finished",
      }),
    );
    const stations = executor(host);
    const command = request({
      commandId: "cmd_repair_inflight_fingerprint",
      repairAgentId: "agent_repair_inflight_fingerprint",
      repairAgentGeneration: 2,
    });
    const first = stations.run(command, new AbortController().signal);
    await host.agent("agent_repair_inflight_fingerprint").waitUntilWaiting();

    await expect(
      stations.run(
        { ...command, resumeNote: "different resume proof" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "conflicting_station_command" });
    expect(host.sends).toHaveLength(1);
    host.agent("agent_repair_inflight_fingerprint").release(host.defaultTurn);
    await first;
  });

  test("records usage, steers with activeTurnBehavior, and cancels", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host);
    const abort = new AbortController();
    const running = stations.run(request({ commandId: "cmd_cancel" }), abort.signal);
    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    expect(stations.usage.snapshot()).toEqual({});
    await stations.steer({
      stationId: "station_implementation",
      agentId: "agent_1",
      text: "keep going",
      commandId: "cmd_steer",
    });
    expect(host.sends.at(-1)).toMatchObject({
      messageId: "cmd_steer",
      activeTurnBehavior: "steer",
    });
    abort.abort();
    const result = await running;
    expect(result.exitStatus).toBe("canceled");
    expect(host.stopRequests).toEqual(["agent_1"]);
    await expect(
      stations.steer({
        stationId: "station_implementation",
        agentId: "agent_1",
        text: "stale steer",
        commandId: "cmd_stale_steer",
      }),
    ).rejects.toMatchObject({ code: "station_not_running" });
  });

  test("does not advertise a station until its initial send succeeds", async () => {
    const host = new FakeAgentHost();
    host.holdInitialSends = true;
    host.holdWaits = true;
    const stations = executor(host);
    const abort = new AbortController();
    const running = stations.run(request({ commandId: "cmd_held_initial_send" }), abort.signal);

    await host.waitUntilInitialSend();
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
    await expect(
      stations.steer({
        stationId: "station_implementation",
        agentId: "agent_1",
        text: "too early",
        commandId: "cmd_steer_too_early",
      }),
    ).rejects.toMatchObject({ code: "station_not_running" });

    host.releaseInitialSend();
    const agent = await host.waitForFirstAgent();
    await agent.waitUntilWaiting();
    expect(stations.agentForStation?.("station_implementation")).toBe("agent_1");
    await stations.steer({
      stationId: "station_implementation",
      agentId: "agent_1",
      text: "now live",
      commandId: "cmd_steer_live",
    });
    expect(host.sends.at(-1)).toMatchObject({
      agentId: "agent_1",
      messageId: "cmd_steer_live",
      activeTurnBehavior: "steer",
    });

    abort.abort();
    await expect(running).resolves.toMatchObject({ exitStatus: "canceled" });
  });

  test("clears a held station when its initial send rejects", async () => {
    const host = new FakeAgentHost();
    host.holdInitialSends = true;
    host.initialSendError = new Error("initial send rejected");
    const stations = executor(host, { pool: ["codex/gpt-5.4"] });
    const running = stations.run(
      request({ commandId: "cmd_rejected_initial_send" }),
      new AbortController().signal,
    );

    await host.waitUntilInitialSend();
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
    host.releaseInitialSend();
    await expect(running).rejects.toThrow("initial send rejected");
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
  });

  test("records context only after the target initial prompt is accepted", async () => {
    const accepted: Array<{ targetAgentId: string; targetMessageId: string }> = [];
    const recorder: ContextHandoffRecorder = {
      register() {},
      async accepted(_request, send) {
        accepted.push(send);
      },
    };
    const host = new FakeAgentHost();
    host.holdInitialSends = true;
    const stations = executor(host, { contextHandoffRecorder: recorder });
    const running = stations.run(
      request({ commandId: "cmd_context_accepted" }),
      new AbortController().signal,
    );
    await host.waitUntilInitialSend();
    expect(accepted).toEqual([]);
    host.releaseInitialSend();
    await running;
    expect(accepted).toMatchObject([
      { targetAgentId: "agent_1", targetMessageId: "cmd_context_accepted" },
    ]);

    const rejectedHost = new FakeAgentHost();
    rejectedHost.initialSendError = new Error("rejected");
    const rejected = executor(rejectedHost, {
      pool: ["codex/gpt-5.4"],
      contextHandoffRecorder: recorder,
    });
    await expect(
      rejected.run(request({ commandId: "cmd_context_rejected" }), new AbortController().signal),
    ).rejects.toThrow("rejected");
    expect(accepted).toHaveLength(1);
  });

  test("exposes only the newest pending station identity and conditionally clears it", async () => {
    const host = new FakeAgentHost();
    host.holdWaits = true;
    const stations = executor(host);
    const firstAbort = new AbortController();
    const first = stations.run(request({ commandId: "cmd_live_first" }), firstAbort.signal);
    const firstAgent = await host.waitForFirstAgent();
    await firstAgent.waitUntilWaiting();
    expect(stations.agentForStation?.("station_implementation")).toBe("agent_1");
    await expect(
      stations.steer({
        stationId: "station_implementation",
        agentId: "agent_other",
        text: "wrong identity",
        commandId: "cmd_wrong_steer",
      }),
    ).rejects.toMatchObject({ code: "station_not_running" });

    const secondAbort = new AbortController();
    const second = stations.run(request({ commandId: "cmd_live_second" }), secondAbort.signal);
    await host.waitForCreateCount(2);
    const secondAgent = host.agent("agent_2");
    await secondAgent.waitUntilWaiting();
    expect(stations.agentForStation?.("station_implementation")).toBe("agent_2");
    await expect(
      stations.steer({
        stationId: "station_implementation",
        agentId: "agent_1",
        text: "old identity",
        commandId: "cmd_old_steer",
      }),
    ).rejects.toMatchObject({ code: "station_not_running" });
    await stations.steer({
      stationId: "station_implementation",
      agentId: "agent_2",
      text: "new identity",
      commandId: "cmd_new_steer",
    });

    firstAbort.abort();
    await expect(first).resolves.toMatchObject({ exitStatus: "canceled" });
    expect(stations.agentForStation?.("station_implementation")).toBe("agent_2");
    secondAbort.abort();
    await expect(second).resolves.toMatchObject({ exitStatus: "canceled" });
    expect(stations.agentForStation?.("station_implementation")).toBeUndefined();
  });

  test("launch authentication failure is classified from diagnostics, not prose", async () => {
    const host = new FakeAgentHost();
    host.launchError = new Error("unauthorized 401");
    const result = await executor(host).run(request(), new AbortController().signal);
    expect(result.binding).toBe("claude/opus");
    expect(host.creates[0]?.provider).toBe("claude/opus");
  });
});

test.each(
  [
    {
      owner: "OpenCode",
      binding: "opencode/opencode/cheap-fixture",
      diagnostic: "OpenCode helper process-tree cleanup is unconfirmed. Usage limit reached.",
    },
    {
      owner: "Pi",
      binding: "pi/minimax/MiniMax-M2.7-Flash",
      diagnostic:
        "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Pi tool cleanup is unconfirmed. Usage limit reached.",
    },
  ].flatMap((row) =>
    [undefined, "required" as const].map((providerPin) => ({ ...row, providerPin })),
  ),
)(
  "an unconfirmed $owner owner cannot consume a stale receipt or fail over ($providerPin)",
  async ({ providerPin, binding, diagnostic }) => {
    const host = new FakeAgentHost();
    host.enqueue(binding, {
      status: "error",
      error: diagnostic,
      lastMessage: '{"ok":true}',
      usage: null,
    });
    await expect(
      executor(host, {
        capabilities: withBindingCapabilities(CAPABILITIES, { [binding]: "minimax" }),
        pool: [binding, "claude/claude-haiku-4-5"],
        maxProviderAttempts: 2,
      }).run(request({ provider: binding, providerPin }), new AbortController().signal),
    ).rejects.toMatchObject({
      code: "station_worker_cleanup_uncertain",
    });
    expect(host.creates.map((created) => created.provider)).toEqual([binding]);
    expect(host.archives).toEqual([]);
    expect(host.stopRequests).toEqual([]);
  },
);

test.each(["opencode/opencode/cheap-fixture", "pi/minimax/MiniMax-M2.7-Flash"])(
  "restored %s cleanup holds use provider-neutral guidance",
  async (binding) => {
    const host = new FakeAgentHost();
    host.listedAgents = [
      {
        ...listedStation({ id: "held-owner", provider: binding }),
        status: "closed",
        workerCleanupUnconfirmed: true,
      },
    ];
    await expect(
      executor(host, { pool: ["claude/claude-haiku-4-5"] }).run(
        request({ provider: "claude/claude-haiku-4-5" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "station_worker_cleanup_uncertain",
      message:
        "Station tool cleanup is unconfirmed. A shell or external tool may still be running. Inspect and stop that work before retrying.",
    });
    expect(host.creates).toEqual([]);
    expect(host.archives).toEqual([]);
    expect(host.stopRequests).toEqual([]);
  },
);

test.each([undefined, "required"] as const)(
  "an unconfirmed Claude tool owner cannot restart or fail over (%s)",
  async (providerPin) => {
    const binding = "claude/claude-haiku-4-5";
    const host = new FakeAgentHost();
    host.enqueue(binding, {
      status: "error",
      error:
        "Claude tool cleanup is unconfirmed. A shell may still be running. Claude Code process terminated by signal SIGKILL",
      lastMessage: null,
      usage: null,
    });
    await expect(
      executor(host, { pool: [binding, "codex/gpt-5.4"], maxProviderAttempts: 2 }).run(
        request({ provider: binding, providerPin }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
    expect(host.creates.map((created) => created.provider)).toEqual([binding]);
    expect(host.stopRequests).toEqual([]);
  },
);

test("uncertain cleanup survives a new command and a changed station model", async () => {
  const binding = "claude/claude-haiku-4-5";
  const host = new FakeAgentHost();
  host.enqueue(binding, {
    status: "error",
    error: "Claude tool cleanup is unconfirmed. Claude Code process terminated by signal SIGKILL",
    lastMessage: null,
    usage: null,
  });
  const station = executor(host, { pool: [binding, "codex/gpt-5.4"] });
  await expect(
    station.run(request({ provider: binding, commandId: "first" }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
  await expect(
    station.run(
      request({ provider: "codex/gpt-5.4", commandId: "next" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
  expect(host.creates.map((created) => created.provider)).toEqual([binding]);
});

test.each([
  { lastError: "Claude tool cleanup is unconfirmed. A shell may still be running." },
  { workerCleanupUnconfirmed: true },
])("a restored uncertain station owner is not replaced or archived (%j)", async (fence) => {
  const host = new FakeAgentHost();
  host.listedAgents = JSON.parse(
    JSON.stringify([
      {
        ...listedStation({ id: "old-owner", provider: "claude/claude-haiku-4-5" }),
        ...fence,
      },
    ]),
  );
  await expect(executor(host).run(request(), new AbortController().signal)).rejects.toMatchObject({
    code: "station_worker_cleanup_uncertain",
  });
  expect(host.creates).toEqual([]);
  expect(host.archives).toEqual([]);
  expect(host.stopRequests).toEqual([]);
});

test.each(["goal", "prompt"] as const)(
  "unconfirmed tools during initial %s delivery do not permit replay",
  async (stage) => {
    const host = new FakeAgentHost();
    host[stage === "goal" ? "onGoalSend" : "onSend"] = () => {
      throw new Error(
        "Request failed: Claude tool cleanup is unconfirmed. A shell may still be running.",
      );
    };
    await expect(
      executor(host, { pool: ["claude/claude-haiku-4-5"] }).run(
        request({ provider: "claude/claude-haiku-4-5" }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
  },
);

test("an uncertain owner cannot reuse an earlier valid Checker receipt", async () => {
  const host = new FakeAgentHost();
  const binding = "claude/claude-haiku-4-5";
  host.enqueue(binding, {
    status: "error",
    error: "Claude tool cleanup is unconfirmed. Claude Code process terminated by signal SIGKILL",
    lastMessage: '{"ok":true}',
    usage: null,
  });
  await expect(
    executor(host, { pool: [binding] }).run(
      request({ provider: binding, role: "checking", stationId: "station_checking" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
  expect(host.creates).toHaveLength(1);
  expect(host.stopRequests).toEqual([]);
});

test.each(["idle", "error"] as const)(
  "a fresh %s snapshot with uncertain cleanup cannot confirm success",
  async (status) => {
    const host = new FakeAgentHost();
    host.refreshObservation = (snapshot) => ({
      ...snapshot,
      status,
      lastError: "Claude tool cleanup is unconfirmed. A shell may still be running.",
    });
    await expect(executor(host).run(request(), new AbortController().signal)).rejects.toMatchObject(
      { code: "station_worker_cleanup_uncertain" },
    );
    expect(host.creates).toHaveLength(1);
    expect(host.stopRequests).toEqual([]);
  },
);

test.each(["claude/claude-haiku-4-5", "codex/gpt-6-luna"])(
  "%s receives complete context before its native goal can start work",
  async (provider) => {
    const host = new FakeAgentHost();
    const cwd = "/tmp/factory/.git/openkals-worktrees/assigned-maker";
    const goal = "Build the approved Mini Counter without changing the parent checkout.";
    const instructions = "Implement the reviewed counter and return its writer receipt.";
    const observed: Array<{ systemPrompt: string | undefined; ordinaryPrompts: number }> = [];
    host.onGoalSend = ({ agentId }) => {
      const create = host.creates.find((_, index) => agentId === `agent_${index + 1}`);
      observed.push({ systemPrompt: create?.systemPrompt, ordinaryPrompts: host.sends.length });
    };
    await executor(host).run(
      request({ provider, cwd, goal, instructions }),
      new AbortController().signal,
    );
    expect(observed).toHaveLength(1);
    expect(observed[0]?.ordinaryPrompts).toBe(0);
    expect(observed[0]?.systemPrompt).toContain(cwd);
    expect(observed[0]?.systemPrompt).toContain(`Factory goal: ${goal}`);
    expect(observed[0]?.systemPrompt).toContain(instructions);
    expect(observed[0]?.systemPrompt).toContain('"ok":true');
    expect(host.goalSends[0]?.text).not.toContain(goal);
  },
);

test("quota fallback cannot create another worker after the deadline expires during preparation", async () => {
  let clock = 0,
    preparations = 0;
  const host = new FakeAgentHost();
  host.enqueue("claude/claude-haiku-4-5", {
    status: "error",
    error: "Usage limit reached",
    lastMessage: null,
    usage: null,
  });
  const pool: ProviderModelRef[] = ["claude/claude-haiku-4-5", "codex/gpt-6-luna"];
  const runner = createOpenKalsStationExecutor({
    host,
    capabilities: CAPABILITIES,
    health: createProviderHealthTracker({ cooldownMs: 60_000, now: () => clock }),
    pool,
    recoveryBindings: async () => pool,
    factoryId: "factory_station01",
    cwd: "/tmp/factory",
    maxProviderAttempts: 2,
    resultSchema: SCHEMA,
    now: () => clock,
    stationGuidance: async () => {
      if (++preparations === 2) clock = 51;
      return { verification: "", handoff: "", skills: [] };
    },
  });
  await expect(
    runner.run(request({ provider: pool[0]!, timeoutMs: 50 }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "station_recovery_budget_exhausted" });
  expect(host.creates).toHaveLength(1);
  expect(host.retirements).toHaveLength(1);
});

test("an expired restored deadline cannot create a worker with a fresh relative timeout", async () => {
  const host = new FakeAgentHost();
  const runner = createOpenKalsStationExecutor({
    host,
    capabilities: CAPABILITIES,
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    pool: ["claude/claude-haiku-4-5"],
    factoryId: "factory_station01",
    cwd: "/tmp/factory",
    maxProviderAttempts: 2,
    resultSchema: SCHEMA,
    now: () => 100,
    stationGuidance: async () => ({ verification: "", handoff: "", skills: [] }),
  });
  await expect(
    runner.run(
      request({
        provider: "claude/claude-haiku-4-5",
        timeoutMs: 60_000,
        recoveryDeadline: { kind: "recorded", at: 99 },
      }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_recovery_budget_exhausted" });
  expect(host.creates).toHaveLength(0);
  expect(host.goalSends).toHaveLength(0);
});

test("missing restored deadline evidence cannot authorize another worker", async () => {
  const host = new FakeAgentHost();
  host.enqueue("claude/claude-haiku-4-5", {
    status: "error",
    error: "Usage limit reached",
    lastMessage: null,
    usage: null,
  });
  const pool: ProviderModelRef[] = ["claude/claude-haiku-4-5", "codex/gpt-6-luna"];
  const runner = createOpenKalsStationExecutor({
    host,
    capabilities: CAPABILITIES,
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    pool,
    recoveryBindings: async () => pool,
    factoryId: "factory_station01",
    cwd: "/tmp/factory",
    maxProviderAttempts: 2,
    resultSchema: SCHEMA,
    stationGuidance: async () => ({ verification: "", handoff: "", skills: [] }),
  });
  await expect(
    runner.run(
      request({
        provider: pool[0]!,
        recoveryDeadline: { kind: "not_recorded" },
      }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_recovery_budget_not_recorded" });
  expect(host.creates).toHaveLength(0);
});

test("a station without a native goal registers its actual task and revokes owner admission when it finishes", async () => {
  const host = new FakeAgentHost();
  host.holdWaits = true;
  const runner = executor(host, {
    pool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
    workspaceId: "workspace_one",
  });
  const stop = new AbortController();
  const running = runner.run(
    request({ provider: "claude/claude-haiku-4-5", commandId: "owner_task", goal: "" }),
    stop.signal,
  );
  const agent = await host.waitForFirstAgent();
  await agent.waitUntilWaiting();
  const create = host.creates[0]!;
  const input = {
    scope: "factory" as const,
    operation: "inspect" as const,
    ownerId: create.labels["openkals.recovery.owner-id"]!,
    agentId: agent.id,
    failureId: "scripted-quota",
    workspaceId: "workspace_one",
    cwd: create.cwd,
    sourceModel: create.provider,
    sourceRequestId: "owner_task",
    systemPromptSha256: createHash("sha256")
      .update(create.systemPrompt ?? "")
      .digest("hex"),
  };
  expect(create.labels["openkals.recovery.scope"]).toBe("factory");
  expect(stationRecoveryOwners.handle(input)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
  expect(
    stationRecoveryOwners.handle({ ...input, sourceRequestId: "newer-user-goal" }),
  ).toMatchObject({ kind: "blocked", reason: "context_not_recorded" });
  agent.release({ status: "idle", error: null, lastMessage: '{"ok":true}', usage: null });
  expect((await running).exitStatus).toBe("completed");
  expect(stationRecoveryOwners.handle(input)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
});

test.each(["model", "provider", undefined] as const)(
  "daemon coordination adopts the replacement and retains %s quota scope without another dispatch",
  async (quotaScope) => {
    const host = new FakeAgentHost();
    const coordinatedHost: AgentHost = host;
    coordinatedHost.recoveryCoordination = "daemon";
    host.enqueue("codex/gpt-6-luna", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    const create = host.create.bind(host);
    let recoveries = 0;
    host.create = async (input) => {
      const agent = await create(input);
      agent.recoverQuota = async ({ expectedMessageId }) => {
        expect(expectedMessageId).toBe("cmd_run");
        recoveries++;
        const fake = host.ref(agent.id) as FakeAgent;
        fake.request.provider = "claude/claude-haiku-4-5";
        fake.snapshot.provider = "claude/claude-haiku-4-5";
        fake.snapshot.labels = {
          ...fake.snapshot.labels,
          "openkals.factory.generation": "2",
          "openkals.factory.class": "anthropic-claude",
        };
        // This send represents the daemon's acknowledged dispatch, outside the executor.
        await fake.send("Continue the retained task", { messageId: "daemon-admitted-message" });
        return {
          kind: "healed",
          agentId: agent.id,
          binding: "claude/claude-haiku-4-5",
          messageId: "daemon-admitted-message",
          ...(quotaScope
            ? { sourceQuota: { binding: "codex/gpt-6-luna", scope: quotaScope } }
            : {}),
        };
      };
      return agent;
    };
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const runner = executor(host, {
      pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
      workspaceId: "workspace_one",
      health,
    });
    const result = await runner.run(
      request({ provider: "codex/gpt-6-luna", goal: "" }),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      exitStatus: "completed",
      binding: "claude/claude-haiku-4-5",
      generation: 2,
    });
    expect(recoveries).toBe(1);
    expect(host.creates).toHaveLength(1);
    expect(host.sends.map((send) => send.messageId)).toEqual([
      "cmd_run",
      "daemon-admitted-message",
    ]);
    expect(host.goalSends).toEqual([]);
    expect(health.isEligible("codex/gpt-6-luna")).toBe(false);
    expect(health.isEligible("codex/gpt-6-mini")).toBe(quotaScope === "model");
  },
);

test.each(["pin_required", "budget_exhausted", "limits_not_checked"])(
  "a daemon %s refusal cannot fall through to the old provider loop",
  async (reason) => {
    const host = new FakeAgentHost();
    (host as AgentHost).recoveryCoordination = "daemon";
    host.enqueue("codex/gpt-6-luna", {
      status: "error",
      error: "Usage limit reached",
      lastMessage: null,
      usage: null,
    });
    const create = host.create.bind(host);
    host.create = async (input) => {
      const agent = await create(input);
      agent.recoverQuota = async () => ({
        kind: "blocked",
        reason,
        message: "Original constraints remain binding.",
        sourceQuota: { binding: "codex/gpt-6-luna", scope: "model" },
      });
      return agent;
    };
    const health = createProviderHealthTracker({ cooldownMs: 60_000 });
    const runner = executor(host, {
      pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
      workspaceId: "workspace_one",
      health,
    });
    await expect(
      runner.run(request({ provider: "codex/gpt-6-luna", goal: "" }), new AbortController().signal),
    ).rejects.toMatchObject({ code: `station_recovery_${reason}` });
    expect(host.creates).toHaveLength(1);
    expect(host.sends).toHaveLength(1);
    expect(health.isEligible("codex/gpt-6-luna")).toBe(false);
    expect(health.isEligible("codex/gpt-6-mini")).toBe(true);
  },
);

test("a quota receipt for another source fences the station and cannot narrow its cooldown", async () => {
  const host = new FakeAgentHost();
  (host as AgentHost).recoveryCoordination = "daemon";
  host.enqueue("codex/gpt-6-luna", {
    status: "error",
    error: "Usage limit reached",
    lastMessage: null,
    usage: null,
  });
  const create = host.create.bind(host);
  host.create = async (input) => {
    const agent = await create(input);
    agent.recoverQuota = async () => ({
      kind: "healed",
      agentId: agent.id,
      binding: "claude/claude-haiku-4-5",
      messageId: "mismatched-receipt",
      sourceQuota: { binding: "codex/gpt-6-mini", scope: "model" },
    });
    return agent;
  };
  const health = createProviderHealthTracker({ cooldownMs: 60_000 });
  const runner = executor(host, {
    pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
    workspaceId: "workspace_one",
    health,
  });
  await expect(
    runner.run(request({ provider: "codex/gpt-6-luna", goal: "" }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "station_recovery_continuation_unconfirmed" });
  await expect(
    runner.run(
      request({ provider: "codex/gpt-6-luna", commandId: "retry-wrong-scope", goal: "" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
  expect(health.isEligible("codex/gpt-6-mini")).toBe(false);
  expect(host.creates).toHaveLength(1);
  expect(host.sends).toHaveLength(1);
});

test("a lost daemon dispatch acknowledgement fences the station instead of creating another worker", async () => {
  const host = new FakeAgentHost();
  (host as AgentHost).recoveryCoordination = "daemon";
  host.enqueue("codex/gpt-6-luna", {
    status: "error",
    error: "Usage limit reached",
    lastMessage: null,
    usage: null,
  });
  const create = host.create.bind(host);
  host.create = async (input) => {
    const agent = await create(input);
    agent.recoverQuota = async () => {
      throw new Error("Lost recovery response");
    };
    return agent;
  };
  const runner = executor(host, {
    pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
    workspaceId: "workspace_one",
  });
  await expect(
    runner.run(request({ provider: "codex/gpt-6-luna", goal: "" }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "station_recovery_continuation_unconfirmed" });
  await expect(
    runner.run(
      request({ provider: "codex/gpt-6-luna", commandId: "retry-after-lost-ack", goal: "" }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "station_worker_cleanup_uncertain" });
  expect(host.creates).toHaveLength(1);
});

test("production authentication failure keeps its sign-in handling without switching models", async () => {
  const host = new FakeAgentHost();
  (host as AgentHost).recoveryCoordination = "daemon";
  host.enqueue("codex/gpt-6-luna", {
    status: "error",
    error: "Login required. Please sign in again.",
    lastMessage: null,
    usage: null,
  });
  const runner = executor(host, {
    pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
    workspaceId: "workspace_one",
  });
  await expect(
    runner.run(request({ provider: "codex/gpt-6-luna", goal: "" }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "waiting_for_provider" });
  expect(host.creates).toHaveLength(1);
});

test("a lost initial station creation acknowledgement cannot trigger another automatic create", async () => {
  const host = new FakeAgentHost();
  (host as AgentHost).recoveryCoordination = "daemon";
  const create = host.create.bind(host);
  let calls = 0;
  host.create = async (input) => {
    const agent = await create(input);
    if (++calls === 1) throw new Error("Creation response lost after native startup");
    return agent;
  };
  const runner = executor(host, {
    pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
    workspaceId: "workspace_one",
  });
  await expect(
    runner.run(request({ provider: "codex/gpt-6-luna", goal: "" }), new AbortController().signal),
  ).rejects.toMatchObject({ code: "station_recovery_continuation_unconfirmed" });
  expect(host.creates).toHaveLength(1);
});

test.each([
  { scope: "app_checker_phase_1" as const, schema: CHECKER_PHASE_1_OUTPUT_SCHEMA },
  { scope: "app_checker_phase_2" as const, schema: CHECKER_PHASE_2_OUTPUT_SCHEMA },
])(
  "native $scope work and continuation carry the phase schema on the actual send",
  async ({ scope, schema }) => {
    const host = new FakeAgentHost();
    const runner = executor(host, {
      pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
      workspaceId: "workspace_one",
    });
    const input = request({
      provider: "codex/gpt-6-luna",
      role: "checking",
      sourceRole: "checking",
      authority: "verify",
      goalScope: scope,
      goal: "",
    });
    await runner.run(input, new AbortController().signal);
    expect(host.creates[0]?.provider).toBe("codex/gpt-6-luna");
    expect(host.creates[0]?.outputSchema).toEqual(schema);
    const agent = host.ref(host.sends[0]!.agentId) as FakeAgent;
    agent.snapshot = {
      ...agent.snapshot,
      workspaceId: "workspace_one",
      cwd: "/tmp/factory",
      attentionReason: "finished",
    };
    await runner.run(
      {
        ...input,
        commandId: "bounded-correction",
        repairAgentId: agent.id,
        repairAgentGeneration: 1,
      },
      new AbortController().signal,
    );
    expect(host.sends).toHaveLength(2);
    expect(host.sends.map((send) => send.outputSchema)).toEqual([schema, schema]);
  },
);

test("an unsupported host cannot turn a structured Checker send into a provider retry", async () => {
  const host = new FakeAgentHost();
  host.assertPromptOutputSchemaSupport = () => {
    throw new StationExecutorError(
      "host_update_required",
      "Update the host to send structured prompts.",
    );
  };
  const runner = executor(host, {
    pool: ["codex/gpt-6-luna", "claude/claude-haiku-4-5"],
    workspaceId: "workspace_one",
  });
  await expect(
    runner.run(
      request({
        provider: "codex/gpt-6-luna",
        role: "checking",
        authority: "verify",
        goalScope: "app_checker_phase_1",
        goal: "Review the approved goal",
      }),
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "host_update_required" });
  expect(host.creates).toHaveLength(0);
  expect(host.sends).toHaveLength(0);
  expect(host.goalSends).toHaveLength(0);
});

test.each(["station", "app_checker_phase_1", "app_checker_phase_2"] as const)(
  "only structured Codex Checker startup is deferred (%s)",
  async (goalScope) => {
    const host = new FakeAgentHost();
    await executor(host).run(
      request({
        provider: "codex/gpt-6-luna",
        goalScope,
        role: goalScope === "station" ? "implementation" : "checking",
        goal: "Perform the approved station task",
      }),
      new AbortController().signal,
    );
    expect(host.nativeGoalStarts).toHaveLength(1);
    expect(host.nativeGoalStarts[0]?.deferActivation).toBe(
      goalScope === "station" ? undefined : true,
    );
  },
);
