import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  type NativeCheckpoint,
} from "../engine/native-engine.server";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointDurablySync,
} from "../engine/native-checkpoint-io.server";
import {
  loadProviderCapabilities,
  withBindingCapabilities,
} from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type {
  AgentCreateRequest,
  AgentHost,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";
import { createOpenKalsStationExecutor } from "./openkals-station.server";
import { createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";

const binding = "pi/anthropic/model";
const objective = "Review the local product and report what you found.";

function hostFixture(
  root: string,
  failure?:
    | "create"
    | "start"
    | "wait"
    | "interrupt"
    | "pending"
    | "complete-before"
    | "complete-after",
  writeProduct = false,
  responses?: string[],
  recoverable = false,
) {
  const agents = new Map<string, HostedAgent>();
  const snapshots: HostedAgentSnapshot[] = [];
  const calls: string[] = [];
  const prompts: string[] = [];
  const providers: string[] = [];
  const cancels: string[] = [];
  const archives: string[] = [];
  let creations = 0;
  let totalTurns = 0;
  let completionFailureConsumed = false;
  const observedWaits: Array<{ dispatchId: string; expectedTurnId: string; timeoutMs: number }> =
    [];
  let releaseWait!: () => void;
  const waitGate = new Promise<void>((resolve) => {
    releaseWait = resolve;
  });
  const host: AgentHost = {
    async list() {
      return recoverable ? snapshots : [];
    },
    ref(id) {
      if (recoverable && agents.has(id)) return agents.get(id)!;
      throw new Error("Managed Pi must not reuse agents");
    },
    async create(request: AgentCreateRequest) {
      calls.push("create");
      providers.push(request.provider);
      expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.at(-1)?.phase).toBe("reserved");
      if (failure === "create") throw new Error("unknown create outcome");
      if (!request.factorySessionGoal || !request.factorySessionAttempt || request.systemPrompt)
        throw new Error("missing scoped goal reservation");
      const goal = request.factorySessionGoal;
      creations += 1;
      const agentId = `agent-${creations}`;
      let state: import("../engine/managed-pi-attempt.shared").ManagedPiGoalState = {
        version: 1 as const,
        goalId: goal.goalId,
        generation: goal.generation,
        objectiveDigest: goal.objectiveDigest,
        sessionId: `session-${creations}`,
        status: "active" as const,
        revision: 0,
        visibility: "branch-visible" as const,
      };
      let count = 0;
      const snapshot: HostedAgentSnapshot = {
        id: agentId,
        workspaceId: request.workspaceId,
        cwd: request.cwd,
        status: "idle",
        provider: request.provider,
        labels: request.labels,
        attentionReason: null,
      };
      const agent: HostedAgent = {
        id: agentId,
        async send() {
          throw new Error("generic send must not be used");
        },
        async waitForFinish() {
          throw new Error("generic wait must not be used");
        },
        async cancel() {
          cancels.push(agentId);
          throw new Error("generic cancel must not be used");
        },
        async archive() {
          archives.push(agentId);
          throw new Error("generic archive must not be used");
        },
        async refresh() {
          return recoverable ? snapshot : null;
        },
        current() {
          return recoverable ? snapshot : null;
        },
        managedPi: {
          async getGoal() {
            calls.push("goal-ack");
            return state;
          },
          async transitionGoal(input) {
            calls.push("complete");
            expect(input.status).toBe("completed");
            const checkpoint = await loadNativeCheckpoint(root);
            expect(
              checkpoint?.managedPiAttempts?.find((attempt) => attempt.goalId === input.goalId)
                ?.phase,
            ).toBe("receipt_accepted");
            if (state.status === "completed") return state;
            if (failure === "complete-before" && !completionFailureConsumed) {
              completionFailureConsumed = true;
              throw Error("Controlled failure before native completion");
            }
            state = { ...state, status: "completed", revision: state.revision + 1 };
            if (failure === "complete-after" && !completionFailureConsumed) {
              completionFailureConsumed = true;
              throw Error("Controlled lost native completion acknowledgement");
            }
            return state;
          },
          async startTurn(input) {
            calls.push("start");
            expect(
              (await loadNativeCheckpoint(root))?.managedPiAttempts
                ?.find((attempt) => attempt.goalId === goal.goalId)
                ?.turns.at(-1)?.phase,
            ).toBe("pending");
            if (failure === "start") throw new Error("unknown start outcome");
            if (writeProduct)
              await writeFile(path.join(request.cwd, "server.mjs"), "export const ready = true;\n");
            prompts.push(input.prompt);
            count += 1;
            totalTurns += 1;
            return { turnId: `${agentId}-turn-${count}` };
          },
          async waitTurn(input) {
            if (!input.expectedTurnId)
              throw new Error("This fixture requires an acknowledged turn");
            calls.push("wait");
            observedWaits.push({
              dispatchId: input.dispatchId,
              expectedTurnId: input.expectedTurnId,
              timeoutMs: input.timeoutMs,
            });
            expect(
              (await loadNativeCheckpoint(root))?.managedPiAttempts
                ?.find((attempt) => attempt.goalId === goal.goalId)
                ?.turns.at(-1)?.phase,
            ).toMatch(/^(running|settled)$/);
            if (failure === "wait") throw new Error("unknown wait outcome");
            if (failure === "pending" && observedWaits.length === 1) return { status: "pending" };
            if (failure === "interrupt") await waitGate;
            return {
              status: "settled",
              receipt: {
                version: 1,
                dispatchId: input.dispatchId,
                goalId: input.goalId,
                generation: input.generation,
                turnId: input.expectedTurnId,
                outcome: "completed",
                resultText:
                  responses?.[totalTurns - 1] ??
                  (totalTurns === 1 ? "I am looking into it." : '{"ok":true}'),
                error: null,
              },
            };
          },
          async stopTurn() {
            throw new Error("not a quiescence proof");
          },
        },
      };
      agents.set(agentId, agent);
      snapshots.push(snapshot);
      return agent;
    },
  };
  return {
    host,
    calls,
    prompts,
    providers,
    cancels,
    archives,
    releaseWait,
    observedWaits,
    snapshots,
  };
}

async function runFactory(
  failure?: "create" | "start" | "wait" | "interrupt" | "pending",
  responses?: string[],
  role = "research",
  authority: "read" | "write" | "verify" = "read",
) {
  const root = await mkdtemp(path.join(tmpdir(), "factory-managed-pi-integration-"));
  const fixture = hostFixture(root, failure, false, responses);
  const writes: string[] = [];
  const capabilities = withBindingCapabilities(loadProviderCapabilities(), {
    [binding]: "anthropic-claude",
  });
  const executor = createOpenKalsStationExecutor({
    host: fixture.host,
    capabilities,
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    pool: [binding, "codex/gpt-5.4"],
    factoryId: "factory_piintegration",
    cwd: root,
    maxProviderAttempts: 2,
  });
  const engine = createNativeWorkflowEngine({
    persistManagedPiCheckpoint(checkpoint) {
      writes.push(checkpoint.managedPiAttempts?.[0]?.phase ?? "none");
      persistNativeCheckpointDurablySync(root, checkpoint);
    },
  });
  const assembly = softwareApplicationPreset({
    packDigest: `sha256:${"ab".repeat(32)}`,
    defaultMakerProvider: binding,
    documentationProvider: binding,
    providerPool: [binding, "codex/gpt-5.4"],
    resolvedProviderClasses: { [binding]: "anthropic-claude", codex: "openai-codex" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const handle = await engine.start(
    {
      factoryId: "factory_piintegration",
      assembly,
      goal: objective,
      cwd: root,
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: `station_${role}`,
            role,
            skillId: role,
            provider: binding,
            independenceClass: "anthropic-claude",
            providerPin: "preferred",
            authority,
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
    },
    createEngineContext(executor),
  );
  return { root, handle, fixture, writes };
}

test("Factory journals a Pi correction turn and commits its receipt before completing the goal", async () => {
  const { root, handle, fixture, writes } = await runFactory();
  try {
    const done = await handle.done;
    expect(done.managedPiFailure).toBeUndefined();
    expect(fixture.calls).toEqual([
      "create",
      "goal-ack",
      "start",
      "wait",
      "start",
      "wait",
      "complete",
    ]);
    expect(fixture.prompts).toHaveLength(2);
    const checkpoint = await loadNativeCheckpoint(root);
    expect(checkpoint?.managedPiAttempts?.[0]).toMatchObject({
      phase: "completed",
      turns: [{ phase: "settled" }, { phase: "settled" }],
    });
    expect(writes.lastIndexOf("receipt_accepted")).toBeLessThan(writes.lastIndexOf("completed"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("two settled invalid managed Pi writer replies fail on the same attempt without fallback or cancel", async () => {
  const { root, handle, fixture } = await runFactory(
    undefined,
    [
      "Implementation is complete and tests passed, but the receipt is missing.",
      "The required receipt is still unavailable.",
    ],
    "implementation",
    "write",
  );
  try {
    const done = await handle.done;
    expect(done.managedPiFailure).toBe(
      "The managed Pi station did not return its required final receipt after the allowed correction. Manual recovery is required.",
    );
    expect(fixture.calls.filter((call) => call === "create")).toHaveLength(1);
    expect(fixture.calls.filter((call) => call === "start")).toHaveLength(2);
    expect(fixture.calls.filter((call) => call === "wait")).toHaveLength(2);
    expect(fixture.calls).not.toContain("complete");
    expect(fixture.prompts).toHaveLength(2);
    expect(fixture.providers).toEqual([binding]);
    expect(fixture.cancels).toEqual([]);
    expect(fixture.archives).toEqual([]);
    const checkpoint = await loadNativeCheckpoint(root);
    expect(checkpoint?.managedPiAttempts).toHaveLength(1);
    expect(checkpoint?.managedPiAttempts?.[0]).toMatchObject({
      phase: "active",
      agentId: "agent-1",
      turns: [
        { phase: "settled", turnId: "agent-1-turn-1" },
        { phase: "settled", turnId: "agent-1-turn-2" },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed Pi station-contract correction exhaustion returns the fixed failure without cancel", async () => {
  const { root, handle, fixture } = await runFactory(undefined, ["{}", "{}"], "discovery");
  try {
    expect((await handle.done).managedPiFailure).toBe(
      "The managed Pi station did not return its required final receipt after the allowed correction. Manual recovery is required.",
    );
    expect(fixture.providers).toEqual([binding]);
    expect(fixture.cancels).toEqual([]);
    expect(fixture.archives).toEqual([]);
    expect(fixture.calls.filter((call) => call === "complete")).toHaveLength(0);
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts).toMatchObject([
      {
        phase: "active",
        agentId: "agent-1",
        turns: [{ phase: "settled" }, { phase: "settled" }],
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["create", "start", "wait"] as const)(
  "unknown Pi %s outcome requires attention without provider failover",
  async (failure) => {
    const { root, handle, fixture } = await runFactory(failure);
    try {
      expect((await handle.done).managedPiFailure).toContain("Manual recovery");
      expect(fixture.calls.filter((call) => call === "create")).toHaveLength(1);
      expect(fixture.calls).not.toContain("complete");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("a pending exact-turn poll waits again without starting another turn", async () => {
  const { root, handle, fixture } = await runFactory("pending");
  try {
    expect((await handle.done).managedPiFailure).toBeUndefined();
    expect(fixture.calls.filter((call) => call === "start")).toHaveLength(2);
    expect(fixture.observedWaits).toHaveLength(3);
    expect(fixture.observedWaits[0]).toMatchObject({
      dispatchId: fixture.observedWaits[1]?.dispatchId,
      expectedTurnId: fixture.observedWaits[1]?.expectedTurnId,
    });
    expect(fixture.observedWaits.every((entry) => entry.timeoutMs <= 30_000)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("host-browser repair stays on phase one, then a fresh Pi goal takes the validated handoff", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-managed-pi-followup-"));
  const fixture = hostFixture(root, undefined, false, [
    '{"ok":true}',
    '{"ok":true}',
    '{"ok":true}',
  ]);
  let executorError: unknown;
  const station = createOpenKalsStationExecutor({
    host: fixture.host,
    capabilities: withBindingCapabilities(loadProviderCapabilities(), {
      [binding]: "anthropic-claude",
    }),
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    pool: [binding],
    factoryId: "factory_pifollow",
    cwd: root,
    maxProviderAttempts: 1,
  });
  const executor: import("../ports.shared").StationExecutor = {
    async run(request, signal) {
      try {
        const first = await station.run(request, signal);
        expect(first.managedPi).toBeDefined();
        const repair = await station.run(
          {
            ...request,
            commandId: "host-repair",
            managedPiContinuationId: first.managedPi!.attemptId,
            repairAgentId: first.agentId,
            repairAgentGeneration: first.generation,
            resumeNote: "Repair the host verification request",
          },
          signal,
        );
        expect(repair.managedPi?.attemptId).toBe(first.managedPi?.attemptId);
        const phase1 = await request.managedPiJournal!.acceptPhase(
          first.managedPi!.attemptId,
          "c".repeat(64),
          "d".repeat(40),
          "e".repeat(40),
        );
        const ack = await repair.managedPi!.completeGoal({
          goalId: phase1.goalId,
          generation: phase1.providerGeneration,
          expectedRevision: phase1.goalRevision!,
          commandId: phase1.completionCommandId!,
          status: "completed",
        });
        await request.managedPiJournal!.completedPhase(phase1.attemptId, ack);
        repair.managedPi!.onConfirmed?.();
        return await station.run(
          {
            ...request,
            managedPiCheckerFinalSource: {
              phase1AttemptId: phase1.attemptId,
              evidenceDigest: "c".repeat(64),
              captureCommit: "d".repeat(40),
              captureDigest: "e".repeat(40),
            },
            freshSession: true,
            goalScope: "app_checker_phase_2",
            resumeNote: "The trusted host receipt passed",
          },
          signal,
        );
      } catch (error) {
        executorError = error;
        throw error;
      }
    },
    async steer() {
      return { commandId: "unused", accepted: false };
    },
  };
  const assembly = softwareApplicationPreset({
    packDigest: `sha256:${"ab".repeat(32)}`,
    defaultMakerProvider: binding,
    documentationProvider: binding,
    providerPool: [binding],
    resolvedProviderClasses: { [binding]: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const engine = createNativeWorkflowEngine({
    persistManagedPiCheckpoint(checkpoint) {
      persistNativeCheckpointDurablySync(root, checkpoint);
    },
  });
  try {
    const handle = await engine.start(
      {
        factoryId: "factory_pifollow",
        assembly,
        goal: objective,
        cwd: root,
        plan: {
          revision: 1,
          resolvedAssurance: "single_path",
          stations: [
            {
              stationId: "station_research",
              role: "research",
              skillId: "research",
              provider: binding,
              independenceClass: "anthropic-claude",
              providerPin: "preferred",
              authority: "verify",
              parallelizable: false,
              reviewsOutput: null,
            },
          ],
        },
      },
      createEngineContext(executor),
    );
    const done = await handle.done;
    expect(executorError).toBeUndefined();
    expect(done.managedPiFailure).toBeUndefined();
    const attempts = (await loadNativeCheckpoint(root))?.managedPiAttempts ?? [];
    expect(attempts.map((attempt) => attempt.phase)).toEqual(["completed", "completed"]);
    expect(attempts.map((attempt) => attempt.turns.length)).toEqual([2, 1]);
    expect(attempts[1]?.checkerFinalSource).toMatchObject({
      phase1AttemptId: attempts[0]?.attemptId,
      evidenceDigest: "c".repeat(64),
    });
    expect(attempts[1]?.agentId).not.toBe(attempts[0]?.agentId);
    expect(attempts[1]?.sessionId).not.toBe(attempts[0]?.sessionId);
    expect(fixture.calls.filter((call) => call === "create")).toHaveLength(2);
    expect(fixture.calls.filter((call) => call === "complete")).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("interrupting a managed Pi turn fences a later terminal event", async () => {
  const { root, handle, fixture } = await runFactory("interrupt");
  try {
    const deadline = Date.now() + 1_000;
    while (!fixture.calls.includes("wait") && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fixture.calls).toContain("wait");
    await handle.command({
      id: "interrupt",
      kind: "abort",
      expectedRevision: handle.snapshot().revision,
    });
    expect((await handle.done).managedPiFailure).toContain("Manual recovery");
    fixture.releaseWait();
    expect(fixture.calls).not.toContain("complete");
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.turns.at(-1)?.phase).toBe(
      "running",
    );
  } finally {
    fixture.releaseWait();
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  { label: "live", restore: false, completionFault: undefined, damage: undefined },
  {
    label: "missing original directory",
    restore: "settled" as const,
    completionFault: undefined,
    damage: "workspace-directory" as const,
  },
  {
    label: "missing writer comparison",
    restore: "settled" as const,
    completionFault: undefined,
    damage: "workspace-comparison" as const,
  },
  {
    label: "restored settled result",
    restore: "settled" as const,
    completionFault: undefined,
    damage: undefined,
  },
  {
    label: "restored before first turn",
    restore: true,
    completionFault: undefined,
    damage: undefined,
  },
  {
    label: "completion request never applied",
    restore: false,
    completionFault: "complete-before" as const,
    damage: undefined,
  },
  {
    label: "completion acknowledgement lost",
    restore: false,
    completionFault: "complete-after" as const,
    damage: undefined,
  },
  {
    label: "missing accepted capture map",
    restore: false,
    completionFault: "complete-after" as const,
    damage: "map",
  },
  {
    label: "mismatched accepted tree",
    restore: false,
    completionFault: "complete-after" as const,
    damage: "tree",
  },
  {
    label: "missing immutable capture ref",
    restore: false,
    completionFault: "complete-after" as const,
    damage: "ref",
  },
  {
    label: "capture removed after preflight",
    restore: false,
    completionFault: "complete-after" as const,
    damage: "map-after-preflight",
  },
])(
  "a Pi writer preserves its accepted Git capture: $label",
  async ({ restore, completionFault, damage }) => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-managed-pi-writer-"));
    const repo = path.join(root, "repo");
    const checkpointRoot = path.join(root, "checkpoint");
    await mkdir(repo);
    await mkdir(checkpointRoot);
    await initEmptyGitDirectory(repo);
    const fixture = hostFixture(
      checkpointRoot,
      completionFault,
      true,
      restore || completionFault ? ['{"ok":true}'] : undefined,
      Boolean(restore || completionFault),
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const makeStation = () =>
      createOpenKalsStationExecutor({
        host: fixture.host,
        capabilities: withBindingCapabilities(loadProviderCapabilities(), {
          [binding]: "anthropic-claude",
        }),
        health: createProviderHealthTracker({ cooldownMs: 60_000 }),
        pool: [binding],
        factoryId: "factory_piwriter",
        cwd: repo,
        maxProviderAttempts: 1,
      });
    const makeBound = (store = artifacts) =>
      createBoundStationExecutor({
        inner: makeStation(),
        artifacts: store,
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
        pack: pack.pack,
        packRoot: pack.root,
        factoryId: "factory_piwriter",
        repoRoot: repo,
      });
    const firstArtifacts =
      restore === "settled"
        ? {
            ...artifacts,
            openGenerationWorktree: (
              input: Parameters<typeof artifacts.openGenerationWorktree>[0],
            ) =>
              artifacts.openGenerationWorktree({
                ...input,
                generationId: "original-host-directory",
              }),
          }
        : artifacts;
    let bound = makeBound(firstArtifacts);
    let releaseCreation: (() => void) | undefined;
    let reservationReady!: () => void;
    const reserved = new Promise<void>((resolve) => {
      reservationReady = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseCreation = resolve;
    });
    let firstOperation: Promise<unknown> | undefined;
    const initialExecutor: import("../ports.shared").StationExecutor = restore
      ? {
          ...bound,
          run(request, signal) {
            const journal = request.managedPiJournal!;
            firstOperation = bound.run(
              {
                ...request,
                managedPiJournal: {
                  ...journal,
                  async created(...args) {
                    const saved = await journal.created(...args);
                    if (restore === true) {
                      reservationReady();
                      await gate;
                    }
                    return saved;
                  },
                  async settled(...args) {
                    const saved = await journal.settled(...args);
                    if (restore === "settled") {
                      reservationReady();
                      await gate;
                    }
                    return saved;
                  },
                },
              },
              signal,
            );
            return firstOperation as Promise<import("../ports.shared").StationRunResult>;
          },
        }
      : bound;
    let restartedArtifacts: Awaited<ReturnType<typeof createGitArtifactStore>> | undefined;
    const assembly = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: binding,
      documentationProvider: binding,
      providerPool: [binding],
      resolvedProviderClasses: { [binding]: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const engine = createNativeWorkflowEngine({
      persistManagedPiCheckpoint(checkpoint) {
        persistNativeCheckpointDurablySync(checkpointRoot, checkpoint);
      },
    });
    try {
      let handle = await engine.start(
        {
          factoryId: "factory_piwriter",
          assembly,
          goal: objective,
          cwd: repo,
          plan: {
            revision: 1,
            resolvedAssurance: "single_path",
            stations: [
              {
                stationId: "station_implementation",
                role: "implementation",
                skillId: "implementation",
                provider: binding,
                independenceClass: "anthropic-claude",
                providerPin: "preferred",
                authority: "write",
                parallelizable: false,
                reviewsOutput: null,
              },
            ],
          },
        },
        createEngineContext(initialExecutor, { artifacts }),
      );
      if (restore) {
        await reserved;
        const saved = await loadNativeCheckpoint(checkpointRoot);
        if (restore === "settled") {
          expect(saved?.managedPiAttempts?.[0]?.turns).toMatchObject([{ phase: "settled" }]);
          expect(fixture.calls.filter((call) => call === "start")).toHaveLength(1);
        } else {
          expect(saved?.managedPiAttempts?.[0]?.turns).toEqual([]);
          expect(fixture.calls.filter((call) => call === "start")).toHaveLength(0);
        }
        detachNativeEngineRun(engine, "factory_piwriter");
        if (restore === "settled") {
          const original = fixture.snapshots[0]!.cwd!;
          execFileSync("git", ["add", "server.mjs"], { cwd: original });
          execFileSync(
            "git",
            [
              "-c",
              "user.name=Fixture",
              "-c",
              "user.email=fixture@local",
              "commit",
              "-qm",
              "Retain completed native output",
            ],
            { cwd: original },
          );
          if (damage === "workspace-comparison")
            await rm(path.join(original, ".openfactory/station-workspace.v1.json"));
          if (damage === "workspace-directory") fixture.snapshots[0]!.cwd = null;
        }
        restartedArtifacts = await createGitArtifactStore({ repoRoot: repo });
        bound = makeBound(restartedArtifacts);
        await bound.restoreCaptures();
        const recovered = createNativeWorkflowEngine({
          checkpoints: new Map([["factory_piwriter", saved as NativeCheckpoint]]),
          persistManagedPiCheckpoint(checkpoint) {
            persistNativeCheckpointDurablySync(checkpointRoot, checkpoint);
          },
        });
        const restoring = recovered.restore(
          { factoryId: "factory_piwriter", epoch: 2 },
          createEngineContext(bound, { artifacts: restartedArtifacts }),
        );
        if (damage === "workspace-directory" || damage === "workspace-comparison") {
          await expect(restoring).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
          expect(fixture.calls.filter((call) => call === "start")).toHaveLength(1);
          expect(fixture.calls.filter((call) => call === "create")).toHaveLength(1);
          return;
        }
        handle = await restoring;
      }
      if (completionFault) {
        expect((await handle.done).managedPiFailure).toContain("completion could not be confirmed");
        const saved = await loadNativeCheckpoint(checkpointRoot);
        expect(saved?.managedPiAttempts?.[0]?.phase).toBe("receipt_accepted");
        expect(saved?.tasks[0]?.status).toBe("completed");
        const acceptedBytes = JSON.stringify(saved);
        detachNativeEngineRun(engine, "factory_piwriter");
        if (damage === "map") await rm(path.join(repo, ".openfactory/module-captures.json"));
        if (damage === "tree") {
          const captureFile = path.join(repo, ".openfactory/module-captures.json");
          const stored = JSON.parse(await readFile(captureFile, "utf8"));
          stored.station_implementation.digest = "0".repeat(40);
          await writeFile(captureFile, JSON.stringify(stored));
        }
        restartedArtifacts = await createGitArtifactStore({ repoRoot: repo });
        if (damage === "ref") restartedArtifacts.listCaptures = async () => [];
        bound = makeBound(restartedArtifacts);
        await bound.restoreCaptures();
        const recovered = createNativeWorkflowEngine({
          checkpoints: new Map([["factory_piwriter", saved as NativeCheckpoint]]),
          persistManagedPiCheckpoint(checkpoint) {
            persistNativeCheckpointDurablySync(checkpointRoot, checkpoint);
          },
        });
        if (damage === "map-after-preflight") {
          const native = fixture.host.ref(saved!.managedPiAttempts![0]!.agentId!).managedPi!;
          const readGoal = native.getGoal.bind(native);
          let removed = false;
          native.getGoal = async () => {
            const goal = await readGoal();
            if (!removed) {
              removed = true;
              await rm(path.join(repo, ".openfactory/module-captures.json"));
            }
            return goal;
          };
        }
        const restoring = recovered.restore(
          { factoryId: "factory_piwriter", epoch: 2 },
          createEngineContext(bound, { artifacts: restartedArtifacts }),
        );
        if (damage) {
          await expect(restoring).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
          expect(JSON.stringify(await loadNativeCheckpoint(checkpointRoot))).toBe(acceptedBytes);
          expect(fixture.calls.filter((call) => call === "complete")).toHaveLength(1);
          expect(fixture.calls.filter((call) => call === "start")).toHaveLength(1);
          return;
        }
        handle = await restoring;
      }
      expect((await handle.done).managedPiFailure).toBeUndefined();
      const capture = bound.lastCapture();
      expect(capture).not.toBeNull();
      if (restore === "settled") expect(capture?.cwd).toBe(fixture.snapshots[0]?.cwd);
      const attempt = (await loadNativeCheckpoint(checkpointRoot))?.managedPiAttempts?.[0];
      expect(attempt).toMatchObject({
        phase: "completed",
        artifactCommit: capture?.commit,
        artifactDigest: capture?.digest,
      });
      await expect(bound.captureStoppedWrites(50)).resolves.toMatchObject({ writerCount: 0 });
      if (restore || completionFault) {
        expect(fixture.calls.filter((call) => call === "create")).toHaveLength(1);
        expect(fixture.calls.filter((call) => call === "start")).toHaveLength(1);
        expect(attempt?.turns).toHaveLength(1);
        expect(attempt?.engineGeneration).toBe(1);
        expect(attempt?.providerGeneration).toBe(1);
        if (completionFault)
          expect(fixture.calls.filter((call) => call === "complete")).toHaveLength(2);
      } else
        expect(fixture.calls).toEqual([
          "create",
          "goal-ack",
          "start",
          "wait",
          "start",
          "wait",
          "complete",
        ]);
    } finally {
      releaseCreation?.();
      await firstOperation?.catch(() => undefined);
      await restartedArtifacts?.disposeFactory("factory_piwriter");
      await artifacts.disposeFactory("factory_piwriter");
      await rm(root, { recursive: true, force: true });
    }
  },
);
