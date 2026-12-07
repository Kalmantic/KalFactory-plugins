import { executionLimits, limitReached } from "../execution-limits.shared";
import { isVerificationEnvironmentBlock } from "../execution/host-browser-verification.shared";
import { bindingIndependenceClass } from "../harness/provider-binding-identity.shared";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { structuredResultDigest } from "../context-provenance.server";
import {
  ArchitectureContractSchema,
  EngineFactSchema,
  type ArchitectureContractV1,
  type EngineFact,
  type FactoryAssemblyV1,
  type FactoryPlan,
} from "../contracts.shared";
import type { FactoryId } from "../ids.shared";
import {
  STATION_FAILURE_HISTORY_LIMIT,
  type StationFailureRecord,
  type StationHistory,
  type StationTiming,
} from "./native-checkpoint.shared";
import { sanitizeModuleId, splitParallelWriters } from "../governor/split-writers.shared";
import { parseStationResult, extractJsonObject } from "../policy/structured-result.shared";
import type { FactoryRunContract } from "../execution/run-contract.shared";
import { FactoryPolicyError } from "../policy/factory-policy.shared";
import { resolveReviewIndependenceRequirement } from "../policy/review-independence.shared";
import { receiptFacts, stationLeaves } from "../execution/earlier-stations.shared";
import { STATION_CONTRACT_FILES } from "../execution/station-contracts.shared";
import type {
  EarlierStation,
  EngineContext,
  ResolvedStationBinding,
  StationExecutor,
  StationOutcome,
  StationRunResult,
  WorkflowCommand,
  WorkflowEngine,
  WorkflowResult,
  WorkflowRunHandle,
  WorkflowSnapshot,
} from "../ports.shared";
import { compileStationGraph } from "./compile-graph.shared";
import { formatNamedMiss } from "../packs/named-miss.shared";
import { NativeEngineError } from "./errors.shared";
import {
  planManagedPiRecovery,
  managedPiRecoveryRequired,
  reconcileManagedPiRecovery,
} from "./managed-pi-recovery.server";
import { managedPiAttemptId, managedPiCompletionId } from "./managed-pi-attempt.server";
import {
  acknowledgeManagedPiCreation,
  prepareManagedPiHandoff,
  acknowledgeManagedPiHandoffPause,
  confirmManagedPiHandoff,
  prepareManagedPiResume,
  acknowledgeManagedPiResume,
  acknowledgeManagedPiCompletion,
  acknowledgeManagedPiDispatch,
  acceptManagedPiReceipt,
  prepareManagedPiDispatch,
  reserveManagedPiAttempt,
  settleManagedPiTurn,
  type ManagedPiAttempt,
} from "./managed-pi-attempt.shared";
import type { ManagedPiJournal } from "../ports.shared";

/** Factory Medic's commands carry this id prefix; any other command is yours. */
export const MEDIC_COMMAND_PREFIX = "cmd_medic_";

interface TaskRecord {
  id: string;
  role: string;
  sourceRole?: string;
  name?: string;
  instructions?: string;
  skillId: string;
  provider: string;
  independenceClass?: string;
  providerPin?: FactoryPlan["stations"][number]["providerPin"];
  authority: FactoryPlan["stations"][number]["authority"];
  parallelizable: boolean;
  dependsOn: string[];
  status: EngineFact;
  generation: number;
  attempts: number;
  resumeNote?: string;
  lastRawText?: string;
  resolvedBinding?: ResolvedStationBinding;
  /** Engine generation of the completed response that entered review classification. */
  lastResultGeneration?: number;
  /** Semantic result of the latest station attempt. */
  lastOutcome?: StationOutcome;
  freshSession?: boolean;
  controlState?: "pausing" | "paused";
  pauseError?: string;
  /** Who paused the station: Factory Medic's commands carry a `cmd_medic_` id; anything else is you. */
  pausedBy?: "you" | "medic";
  timing?: StationTiming;
  recoveryDeadline?: import("./native-checkpoint.shared").StationRecoveryDeadline;
}

function taskSourceRole(task: Pick<TaskRecord, "role" | "sourceRole">): string {
  return task.sourceRole ?? task.role;
}

function integrationWriterStationIdsFor(state: RunState): string[] {
  return state.tasks
    .filter((candidate) => taskSourceRole(candidate) === "implementation")
    .map((candidate) => candidate.id);
}

export interface NativeCheckpoint {
  factoryId: FactoryId;
  epoch: number;
  revision: number;
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
  goal: string;
  cwd: string;
  recoveryDeadline?: import("./native-checkpoint.shared").StationRecoveryDeadline;
  intentDigest?: string;
  runContract?: FactoryRunContract;
  tasks: TaskRecord[];
  managedPiAttempts?: import("./managed-pi-attempt.shared").ManagedPiAttempt[];
  commandIds: string[];
  providerSwitchReceipts?: Array<{
    commandId: string;
    requestDigest: string;
    resultingRevision: number;
  }>;
  independentReviewRetry?: {
    commandId: string;
    authorStationId: string;
    authorGeneration: number;
    reviewerStationIds: string[];
    commit: string;
    digest: string;
  };
  engineFacts: EngineFact[];
  stallCycles?: number;
  /** Stalls and failed attempts per station; absent on checkpoints that predate it. */
  stationHistory?: Record<string, StationHistory>;
}

export interface NativeReviewEvent {
  authorRole: string;
  reviewerRole: string;
  reviewerStationId: string;
  reviewerGeneration: number;
  outcome: "bounce" | "exhausted" | "environment_blocked";
  summary: string;
  generation: number;
}

export interface ExhaustedReviewCheckpointFinding {
  reviewerStationId: string;
  authorStationId: string;
  detail: string;
}

interface RunState extends NativeCheckpoint {
  stallCycles: number;
  controller: AbortController;
  context: EngineContext;
  settleDone: (result: WorkflowResult) => void;
  done: Promise<WorkflowResult>;
  settled: boolean;
  detached: boolean;
  chain: Promise<void>;
  persist: () => void;
  reviewEvents: NativeReviewEvent[];
  taskControllers: Map<string, { generation: number; controller: AbortController }>;
  pauseCheckpoints: Map<string, Promise<unknown>>;
  managedPiFailure?: string;
  persistManagedPi?: (attempts: ManagedPiAttempt[]) => void;
  managedPiBarriers: Set<string>;
  managedPiRecoveries: Map<string, ManagedPiAttempt>;
}

const engineSlots = new WeakMap<WorkflowEngine, { runs: Map<FactoryId, RunState> }>();

export function createNativeWorkflowEngine(options?: {
  checkpoints?: Map<FactoryId, NativeCheckpoint>;
  persistCheckpoint?: (checkpoint: NativeCheckpoint) => void;
  persistManagedPiCheckpoint?: (checkpoint: NativeCheckpoint) => void;
  onRunOpened?: (handle: WorkflowRunHandle) => undefined;
}): WorkflowEngine {
  const checkpoints = options?.checkpoints ?? new Map<FactoryId, NativeCheckpoint>();
  const runs = new Map<FactoryId, RunState>();
  const persistCheckpoint = options?.persistCheckpoint;

  const opened = (state: RunState) => {
    const handle = createHandle(state, runs);
    try {
      options?.onRunOpened?.(handle);
    } catch (error) {
      detachNativeEngineRun(engine, state.factoryId);
      throw error;
    }
    return handle;
  };
  const engine: WorkflowEngine = {
    id: "native.v1",
    version: "1",
    async start(input, context) {
      if (runs.has(input.factoryId)) {
        throw new NativeEngineError(
          "already_running",
          `Factory ${input.factoryId} already has an engine run`,
        );
      }
      const state = openRun({
        factoryId: input.factoryId,
        epoch: 1,
        revision: 0,
        assembly: input.assembly,
        plan: input.plan,
        goal: input.goal ?? "",
        cwd: input.cwd ?? "",
        recoveryDeadline:
          executionLimits(input.assembly).maxWallTimeMinutes === null
            ? { kind: "unbounded" }
            : {
                kind: "recorded",
                at: Date.now() + executionLimits(input.assembly).maxWallTimeMinutes! * 60_000,
              },
        intentDigest: input.intentDigest,
        runContract: input.runContract,
        tasks: initialTasks(input.plan, input.customDependenciesByStation),
        commandIds: [],
        providerSwitchReceipts: [],
        engineFacts: [],
        stallCycles: 0,
        stationHistory: {},
        context,
      });
      state.persist = () => {
        writeCheckpoint(checkpoints, state, persistCheckpoint, options?.persistManagedPiCheckpoint);
      };
      if (options?.persistManagedPiCheckpoint)
        state.persistManagedPi = (attempts) =>
          writeManagedPiCheckpoint(
            checkpoints,
            state,
            attempts,
            options.persistManagedPiCheckpoint!,
          );
      runs.set(input.factoryId, state);
      recordFact(state, "accepted");
      if (input.plan.resolvedAssurance === "waiting_for_provider") {
        for (const task of state.tasks) {
          setStatus(state, task, "waiting");
        }
        state.persist();
        return opened(state);
      }
      for (const task of state.tasks) {
        setStatus(state, task, "queued");
      }
      state.persist();
      const handle = opened(state);
      enqueue(state, () => dispatchReady(state));
      return handle;
    },
    async restore(input, context) {
      if (runs.has(input.factoryId)) {
        throw new NativeEngineError(
          "already_running",
          `Factory ${input.factoryId} already has an engine run`,
        );
      }
      const checkpoint = checkpoints.get(input.factoryId);
      if (!checkpoint) {
        throw new NativeEngineError(
          "missing_checkpoint",
          `No native.v1 checkpoint for ${input.factoryId}`,
        );
      }
      const recovery = planManagedPiRecovery(checkpoint);
      const reconciled = new Map<string, ManagedPiAttempt>();
      const resumedCommandIds: string[] = [];
      if (recovery.length) {
        if (!options?.persistManagedPiCheckpoint || !context.executor.recoverManagedPiAttempts)
          throw managedPiRecoveryRequired();
        const before = JSON.stringify(checkpoint);
        try {
          const verified = await context.executor.recoverManagedPiAttempts(recovery);
          for (const [id, attempt] of reconcileManagedPiRecovery(recovery, verified))
            reconciled.set(id, attempt);
          for (const request of recovery) {
            const attempt = reconciled.get(request.attempt.attemptId) ?? request.attempt;
            if (attempt.phase === "receipt_accepted") {
              if (!context.executor.completeManagedPiAttempt) throw managedPiRecoveryRequired();
              const goal = await context.executor.completeManagedPiAttempt(attempt);
              reconciled.set(attempt.attemptId, acknowledgeManagedPiCompletion(attempt, goal));
              continue;
            }
            if (!attempt.resume) continue;
            if (!context.executor.resumeManagedPiAttempt) throw managedPiRecoveryRequired();
            const goal = await context.executor.resumeManagedPiAttempt(attempt);
            reconciled.set(attempt.attemptId, acknowledgeManagedPiResume(attempt, goal));
            resumedCommandIds.push(attempt.resume.commandId);
          }
        } catch {
          throw managedPiRecoveryRequired();
        }
        if (
          runs.has(input.factoryId) ||
          checkpoints.get(input.factoryId) !== checkpoint ||
          JSON.stringify(checkpoint) !== before
        )
          throw managedPiRecoveryRequired();
      }
      const tasks = restoreTasks(checkpoint);
      const retainedAttempts = recovery
        .filter(({ attempt, status }) => attempt.phase === "active" || status === "handoff_pending")
        .map(({ attempt, status }) => ({
          attempt: reconciled.get(attempt.attemptId) ?? attempt,
          status,
        }));
      for (const { attempt } of retainedAttempts) {
        const task = tasks.find((candidate) => candidate.id === attempt.stationId)!;
        task.generation = attempt.engineGeneration;
        if (reconciled.has(attempt.attemptId)) {
          task.controlState = undefined;
          task.pausedBy = undefined;
          task.pauseError = undefined;
          task.freshSession = undefined;
          task.status = "queued";
        }
      }
      const state = openRun({
        factoryId: checkpoint.factoryId,
        epoch: input.epoch,
        revision: checkpoint.revision,
        assembly: checkpoint.assembly,
        plan: checkpoint.plan,
        goal: checkpoint.goal,
        cwd: checkpoint.cwd,
        recoveryDeadline: checkpoint.recoveryDeadline,
        intentDigest: checkpoint.intentDigest,
        runContract: checkpoint.runContract,
        tasks,
        managedPiAttempts: checkpoint.managedPiAttempts?.map(
          (attempt) => reconciled.get(attempt.attemptId) ?? attempt,
        ),
        commandIds: [...checkpoint.commandIds, ...resumedCommandIds],
        providerSwitchReceipts: [...(checkpoint.providerSwitchReceipts ?? [])],
        independentReviewRetry: checkpoint.independentReviewRetry,
        engineFacts: [...checkpoint.engineFacts],
        stallCycles: checkpoint.stallCycles ?? 0,
        stationHistory: checkpoint.stationHistory,
        context,
      });
      state.persist = () => {
        writeCheckpoint(checkpoints, state, persistCheckpoint, options?.persistManagedPiCheckpoint);
      };
      if (options?.persistManagedPiCheckpoint)
        state.persistManagedPi = (attempts) =>
          writeManagedPiCheckpoint(
            checkpoints,
            state,
            attempts,
            options.persistManagedPiCheckpoint!,
          );
      if (reconciled.size) bumpRevision(state);
      state.managedPiRecoveries = new Map(
        retainedAttempts.map(({ attempt }) => [attempt.stationId, attempt]),
      );
      // Reconciled host terminal evidence must reach durable storage before any job opens.
      if (reconciled.size) state.persistManagedPi!(state.managedPiAttempts!);
      runs.set(input.factoryId, state);
      state.persist();
      const handle = opened(state);
      enqueue(state, () => dispatchReady(state));
      finishIfIdle(state);
      return handle;
    },
  };
  engineSlots.set(engine, { runs });
  return engine;
}

export function detachNativeEngineRun(engine: WorkflowEngine, factoryId: FactoryId): void {
  const slot = engineSlots.get(engine);
  const state = slot?.runs.get(factoryId);
  if (!slot || !state) {
    return;
  }
  const now = Date.now();
  let banked = false;
  for (const task of state.tasks) {
    if (task.status === "started") {
      bankStartedInterval(task, now);
      banked = true;
    }
  }
  // A settled run with nothing in flight already wrote its last checkpoint. The file may
  // have moved on since (your provider switch on a failed station edits it with no live
  // run), and writing this copy again would put the old one back.
  if (!state.settled || banked) {
    try {
      // Persist the final station-run interval before the detached guard rejects writes.
      state.persist();
    } catch {
      // Teardown must still release the executor. The prior durable checkpoint remains
      // recoverable, though its final in-flight interval may be missing.
      console.warn("Factory detach could not persist the final station timing checkpoint");
    }
  }
  state.detached = true;
  if (!state.controller.signal.aborted) {
    state.controller.abort();
  }
  slot.runs.delete(factoryId);
}

function writeCheckpoint(
  checkpoints: Map<FactoryId, NativeCheckpoint>,
  state: RunState,
  persistCheckpoint?: (checkpoint: NativeCheckpoint) => void,
  persistManagedPiCheckpoint?: (checkpoint: NativeCheckpoint) => void,
): void {
  if (state.detached) {
    return;
  }
  recordFact(state, "checkpointed");
  const checkpoint = cloneCheckpoint(state);
  if (checkpoint.managedPiAttempts?.length) {
    if (!persistManagedPiCheckpoint)
      throw new NativeEngineError(
        "managed_pi_writer_unavailable",
        "A strict Pi checkpoint writer is required.",
      );
    try {
      persistManagedPiCheckpoint(checkpoint);
    } catch (error) {
      poisonManagedPi(state);
      throw error;
    }
  } else {
    persistCheckpoint?.(checkpoint);
  }
  checkpoints.set(state.factoryId, checkpoint);
}

function poisonManagedPi(state: RunState): void {
  haltManagedPi(
    state,
    "Pi goal checkpoint persistence could not be confirmed. Manual recovery is required before this Factory can run again.",
  );
}

function haltManagedPi(state: RunState, detail: string): void {
  if (state.managedPiFailure) return;
  state.managedPiFailure = detail;
  state.controller.abort();
  for (const active of state.taskControllers.values()) active.controller.abort();
  if (!state.settled) {
    state.settled = true;
    state.settleDone({ engineFacts: ["failed"], managedPiFailure: state.managedPiFailure });
  }
}

function writeManagedPiCheckpoint(
  checkpoints: Map<FactoryId, NativeCheckpoint>,
  state: RunState,
  attempts: ManagedPiAttempt[],
  persist: (checkpoint: NativeCheckpoint) => void,
): void {
  if (state.detached || state.controller.signal.aborted || state.managedPiFailure)
    throw new NativeEngineError(
      "managed_pi_unavailable",
      "Factory is no longer accepting Pi goal changes.",
    );
  const checkpoint = cloneCheckpoint(state);
  checkpoint.managedPiAttempts = attempts;
  try {
    persist(checkpoint);
  } catch (error) {
    poisonManagedPi(state);
    throw error;
  }
  state.managedPiAttempts = attempts;
  checkpoints.set(state.factoryId, checkpoint);
}

function createHandle(state: RunState, runs: Map<FactoryId, RunState>): WorkflowRunHandle {
  return {
    snapshot() {
      return snapshotOf(state);
    },
    async command(command) {
      await enqueue(state, () => applyCommand(state, command));
    },
    get done() {
      return state.done;
    },
    async dispose() {
      await enqueue(state, () => {
        abortRun(state);
      });
      runs.delete(state.factoryId);
    },
  };
}

function openRun(input: NativeCheckpoint & { context: EngineContext }): RunState {
  let settleDone!: (result: WorkflowResult) => void;
  const done = new Promise<WorkflowResult>((resolve) => {
    settleDone = resolve;
  });
  done.catch(() => undefined);
  return {
    factoryId: input.factoryId,
    epoch: input.epoch,
    revision: input.revision,
    assembly: input.assembly,
    plan: input.plan,
    goal: input.goal,
    cwd: input.cwd,
    recoveryDeadline:
      executionLimits(input.assembly).maxWallTimeMinutes === null
        ? { kind: "unbounded" }
        : input.recoveryDeadline
          ? { ...input.recoveryDeadline }
          : { kind: "not_recorded" },
    intentDigest: input.intentDigest,
    runContract: input.runContract,
    tasks: input.tasks.map((task) => ({
      ...task,
      dependsOn: [...task.dependsOn],
      resumeNote: task.resumeNote,
      timing: task.timing ? { ...task.timing } : undefined,
      recoveryDeadline:
        task.status !== "completed" &&
        executionLimits(input.assembly).stationTimeoutMinutes === null
          ? { kind: "unbounded" }
          : task.recoveryDeadline,
    })),
    managedPiAttempts: input.managedPiAttempts?.map((attempt) => ({
      ...attempt,
      turns: attempt.turns.map((turn) => ({ ...turn })),
    })),
    commandIds: [...input.commandIds],
    providerSwitchReceipts: [...(input.providerSwitchReceipts ?? [])],
    independentReviewRetry: input.independentReviewRetry
      ? {
          ...input.independentReviewRetry,
          reviewerStationIds: [...input.independentReviewRetry.reviewerStationIds],
        }
      : undefined,
    engineFacts: [...input.engineFacts],
    stallCycles: input.stallCycles ?? 0,
    stationHistory: cloneStationHistory(input.stationHistory),
    controller: new AbortController(),
    context: input.context,
    settleDone,
    done,
    settled: false,
    detached: false,
    chain: Promise.resolve(),
    persist: () => undefined,
    reviewEvents: [],
    taskControllers: new Map(),
    pauseCheckpoints: new Map(),
    managedPiBarriers: new Set(),
    managedPiRecoveries: new Map(),
  };
}

export function nativeReviewEvents(
  engine: WorkflowEngine,
  factoryId: FactoryId,
): NativeReviewEvent[] {
  return engineSlots.get(engine)?.runs.get(factoryId)?.reviewEvents ?? [];
}

export function nativeTaskGeneration(
  engine: WorkflowEngine,
  factoryId: FactoryId,
  stationId: string,
): number | null {
  return (
    engineSlots
      .get(engine)
      ?.runs.get(factoryId)
      ?.tasks.find((task) => task.id === stationId)?.generation ?? null
  );
}

export interface NativeStationControlState {
  stationId: string;
  generation: number;
  status: EngineFact;
  controlState: "pausing" | "paused" | null;
  pauseError: string | null;
  pausedBy: "you" | "medic" | "interrupted" | null;
  provider: string;
  /** Stall watch actions; absent when the run does not record them. */
  stalls?: number;
  /** The last few failed attempts, oldest first; absent when the run does not record them. */
  failures?: StationFailureRecord[];
}

/**
 * The stall watch nudged a silent station or moved it on. Counted on the station's history and
 * checkpointed, so the Bottleneck Inspector reads stalls after the run as well as during it.
 */
export function recordNativeStationStall(
  engine: WorkflowEngine,
  factoryId: FactoryId,
  stationId: string,
): void {
  const state = engineSlots.get(engine)?.runs.get(factoryId);
  if (!state) return;
  void enqueue(state, () => {
    if (state.detached || !state.tasks.some((task) => task.id === stationId)) return;
    const history = stationHistoryFor(state, stationId);
    if (!history) return;
    history.stalls += 1;
    state.persist();
  });
}

/** A station's stalls and failures as the controls carry them; empty when the run predates them. */
export function stationHistoryControl(
  history: Record<string, StationHistory> | undefined,
  stationId: string,
): Pick<NativeStationControlState, "stalls" | "failures"> {
  if (!history) return {};
  const entry = history[stationId];
  return {
    stalls: entry?.stalls ?? 0,
    failures: entry?.failures.map((failure) => ({ ...failure })) ?? [],
  };
}

export function nativeStationControlStates(
  engine: WorkflowEngine,
  factoryId: FactoryId,
): NativeStationControlState[] {
  const state = engineSlots.get(engine)?.runs.get(factoryId);
  return (
    state?.tasks.map((task) => ({
      stationId: task.id,
      generation: task.generation,
      status: task.status,
      controlState: task.controlState ?? null,
      pauseError: task.pauseError ?? null,
      pausedBy: stationPausedBy(task),
      provider: task.provider,
      ...stationHistoryControl(state.stationHistory, task.id),
    })) ?? []
  );
}

export function nativeReviewGatesSatisfied(engine: WorkflowEngine, factoryId: FactoryId): boolean {
  const state = engineSlots.get(engine)?.runs.get(factoryId);
  if (!state) {
    return false;
  }
  return (
    nativeCheckpointReviewState(state).gatesSatisfied &&
    !state.reviewEvents.some((event) => event.outcome === "exhausted")
  );
}

export function nativeReviewAssurance(
  engine: WorkflowEngine,
  factoryId: FactoryId,
): "independent" | "single_path" {
  const state = engineSlots.get(engine)?.runs.get(factoryId);
  if (!state) {
    return "single_path";
  }
  return nativeCheckpointReviewState(state).actualIndependent ? "independent" : "single_path";
}

export interface NativeCheckpointReviewState {
  gatesSatisfied: boolean;
  actualIndependent: boolean;
}

export type NativeReviewVerdict = "accept" | "reject" | "pending" | "canceled" | "failed";

export function nativeReviewVerdicts(
  engine: WorkflowEngine,
  factoryId: FactoryId,
): Readonly<Record<string, NativeReviewVerdict>> {
  const state = engineSlots.get(engine)?.runs.get(factoryId);
  return state ? nativeCheckpointReviewVerdicts(state) : {};
}

export function nativeCheckpointReviewVerdicts(
  checkpoint: NativeCheckpoint,
): Readonly<Record<string, NativeReviewVerdict>> {
  const exhausted = exhaustedReviewFromCheckpoint(checkpoint);
  return Object.fromEntries(
    checkpoint.plan.stations
      .filter((station) => station.reviewsOutput)
      .map((reviewer) => {
        const task = checkpoint.tasks.find((candidate) => candidate.id === reviewer.stationId);
        let verdict: NativeReviewVerdict = "pending";
        if (task?.status === "failed") {
          verdict = exhausted?.reviewerStationId === reviewer.stationId ? "reject" : "failed";
        } else if (task?.status === "canceled") verdict = "canceled";
        else if (task?.status === "completed") {
          if (reviewExplicitlyAccepted(task.lastRawText)) verdict = "accept";
          else if (reviewRejected(task.lastRawText ?? "")) verdict = "reject";
        }
        return [reviewer.stationId, verdict];
      }),
  );
}

/** Projects persisted review truth without starting or restoring an engine run. */
export function nativeCheckpointReviewState(
  checkpoint: NativeCheckpoint,
): NativeCheckpointReviewState {
  const reviewers = checkpoint.plan.stations.filter((station) => station.reviewsOutput);
  const gates = reviewers.map((reviewer) => {
    const reviewerTask = checkpoint.tasks.find((task) => task.id === reviewer.stationId);
    const directAuthors = checkpoint.plan.stations.filter(
      (station) =>
        station.role === reviewer.reviewsOutput &&
        reviewerTask?.dependsOn.includes(station.stationId) === true,
    );
    const author = directAuthors.length === 1 ? directAuthors[0] : undefined;
    const authorTask = author
      ? checkpoint.tasks.find((task) => task.id === author.stationId)
      : undefined;
    const authorBinding = authorTask?.resolvedBinding;
    const reviewerBinding = reviewerTask?.resolvedBinding;
    const identitiesRecorded = Boolean(authorBinding && reviewerBinding);
    return {
      satisfied:
        authorTask?.status === "completed" &&
        reviewerTask?.status === "completed" &&
        identitiesRecorded &&
        reviewExplicitlyAccepted(reviewerTask.lastRawText),
      independent:
        authorBinding !== undefined &&
        reviewerBinding !== undefined &&
        authorBinding.independenceClass !== reviewerBinding.independenceClass,
    };
  });
  return {
    gatesSatisfied: gates.every((gate) => gate.satisfied),
    actualIndependent: reviewers.length > 0 && gates.every((gate) => gate.independent),
  };
}

function initialTasks(
  plan: FactoryPlan,
  customDependenciesByStation?: Readonly<Record<string, readonly string[]>>,
): TaskRecord[] {
  return compileStationGraph(plan.stations, { customDependenciesByStation }).map((station) => ({
    id: station.id,
    role: station.role,
    sourceRole: station.sourceRole,
    name: station.name,
    instructions: station.instructions,
    skillId: station.skillId,
    provider: station.provider,
    independenceClass: plan.stations.find((candidate) => candidate.stationId === station.id)
      ?.independenceClass,
    providerPin: station.providerPin,
    authority: station.authority,
    parallelizable: station.parallelizable,
    dependsOn: station.dependsOn,
    status: "accepted",
    generation: 0,
    attempts: 0,
  }));
}

function snapshotOf(state: RunState): WorkflowSnapshot {
  return {
    factoryId: state.factoryId,
    revision: state.revision,
    tasks: state.tasks.map((task) => ({
      id: task.id,
      status: task.status,
      dependsOn: [...task.dependsOn],
      resolvedBinding: task.resolvedBinding,
      timing: task.timing ? { ...task.timing } : undefined,
    })),
  };
}

function cloneCheckpoint(state: NativeCheckpoint): NativeCheckpoint {
  return {
    factoryId: state.factoryId,
    epoch: state.epoch,
    revision: state.revision,
    assembly: state.assembly,
    plan: state.plan,
    goal: state.goal,
    cwd: state.cwd,
    recoveryDeadline: state.recoveryDeadline ? { ...state.recoveryDeadline } : undefined,
    intentDigest: state.intentDigest,
    runContract: state.runContract,
    tasks: state.tasks.map((task) => ({
      ...task,
      dependsOn: [...task.dependsOn],
      resumeNote: task.resumeNote,
      timing: task.timing ? { ...task.timing } : undefined,
    })),
    managedPiAttempts: state.managedPiAttempts?.map((attempt) => ({
      ...attempt,
      turns: attempt.turns.map((turn) => ({ ...turn })),
    })),
    commandIds: [...state.commandIds],
    providerSwitchReceipts: [...(state.providerSwitchReceipts ?? [])],
    independentReviewRetry: state.independentReviewRetry
      ? {
          ...state.independentReviewRetry,
          reviewerStationIds: [...state.independentReviewRetry.reviewerStationIds],
        }
      : undefined,
    engineFacts: [...state.engineFacts],
    stallCycles: state.stallCycles,
    stationHistory: cloneStationHistory(state.stationHistory),
  };
}

function cloneStationHistory(
  history: Record<string, StationHistory> | undefined,
): Record<string, StationHistory> | undefined {
  if (!history) return undefined;
  return Object.fromEntries(
    Object.entries(history).map(([stationId, entry]) => [
      stationId,
      { stalls: entry.stalls, failures: entry.failures.map((failure) => ({ ...failure })) },
    ]),
  );
}

/** The station's history entry, created on first use. Null when the run does not record it. */
function stationHistoryFor(state: RunState, stationId: string): StationHistory | null {
  if (!state.stationHistory) return null;
  const existing = state.stationHistory[stationId];
  if (existing) return existing;
  const created: StationHistory = { stalls: 0, failures: [] };
  state.stationHistory[stationId] = created;
  return created;
}

/** Keeps the failed attempt's code; the outcome stands in when the station returned no code. */
function noteStationFailure(
  state: RunState,
  task: TaskRecord,
  generation: number,
  result: StationRunResult,
): void {
  const history = stationHistoryFor(state, task.id);
  if (!history) return;
  const code = failureCode(result.rawText);
  const failure: StationFailureRecord = {
    code: code && FAILURE_CODE.test(code) ? code : result.outcome,
    at: new Date().toISOString(),
    generation,
  };
  history.failures = [...history.failures, failure].slice(-STATION_FAILURE_HISTORY_LIMIT);
}

const FAILURE_CODE = /^[a-z][a-z0-9_.-]{0,79}$/;

function recordFact(state: RunState, fact: EngineFact): void {
  EngineFactSchema.parse(fact);
  if (!state.engineFacts.includes(fact)) {
    state.engineFacts.push(fact);
  }
}

function bumpRevision(state: RunState): void {
  state.revision += 1;
}

function setStatus(state: RunState, task: TaskRecord, status: EngineFact): void {
  const now = Date.now();
  if (task.status === "started" && status !== "started") {
    bankStartedInterval(task, now);
  }
  if (status === "started" && task.status !== "started") {
    task.timing = { activeMs: task.timing?.activeMs ?? 0, activeSince: now };
  } else if (status === "completed") {
    task.timing = { activeMs: task.timing?.activeMs ?? 0, completedAt: now };
  } else if (task.status === "completed" && task.timing) {
    task.timing = { activeMs: task.timing.activeMs };
  }
  task.status = status;
  recordFact(state, status);
  bumpRevision(state);
}

function bankStartedInterval(task: TaskRecord, now: number): void {
  const timing = task.timing;
  if (timing?.activeSince === undefined) return;
  task.timing = {
    activeMs: timing.activeMs + Math.max(0, now - timing.activeSince),
    completedAt: timing.completedAt,
  };
}

function enqueue(state: RunState, work: () => Promise<void> | void): Promise<void> {
  const next = state.chain.then(work);
  state.chain = next.catch(() => undefined);
  return next;
}

function managedPiJournal(state: RunState, task: TaskRecord, generation: number): ManagedPiJournal {
  const transact = async (
    change: (attempts: ManagedPiAttempt[]) => {
      attempts: ManagedPiAttempt[];
      result: ManagedPiAttempt;
    },
  ) => {
    let result: ManagedPiAttempt | undefined;
    await enqueue(state, () => {
      if (
        !state.persistManagedPi ||
        state.detached ||
        state.controller.signal.aborted ||
        state.managedPiFailure ||
        task.generation !== generation ||
        task.status !== "started"
      ) {
        throw new NativeEngineError(
          "managed_pi_unavailable",
          "Factory cannot admit this Pi attempt.",
        );
      }
      const changed = change(state.managedPiAttempts ?? []);
      state.persistManagedPi(changed.attempts);
      result = changed.result;
    });
    if (!result)
      throw new NativeEngineError("managed_pi_unavailable", "Factory did not save the Pi attempt.");
    return result;
  };
  const update = (attemptId: string, change: (attempt: ManagedPiAttempt) => ManagedPiAttempt) =>
    transact((attempts) => {
      const index = attempts.findIndex(
        (attempt) =>
          attempt.attemptId === attemptId &&
          attempt.stationId === task.id &&
          attempt.engineGeneration === generation,
      );
      if (index < 0)
        throw new NativeEngineError(
          "managed_pi_attempt_missing",
          "The Pi attempt does not match this station generation.",
        );
      const next = change(attempts[index]!);
      return {
        attempts: attempts.map((attempt, i) => (i === index ? next : attempt)),
        result: next,
      };
    });
  return {
    reserve: (input) =>
      transact((attempts) => {
        if (
          input.factoryId !== state.factoryId ||
          input.stationId !== task.id ||
          input.engineGeneration !== generation ||
          input.authority !== task.authority ||
          !input.provider.startsWith("pi/") ||
          input.attemptId !== managedPiAttemptId(input)
        ) {
          throw new NativeEngineError(
            "managed_pi_attempt_mismatch",
            "The Pi attempt identity does not match this Factory station.",
          );
        }
        const next = reserveManagedPiAttempt(input);
        const existing = attempts.find((attempt) => attempt.attemptId === input.attemptId);
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(next))
            throw new NativeEngineError(
              "managed_pi_attempt_conflict",
              "The Pi attempt identity was already used.",
            );
          return { attempts, result: existing };
        }
        if (
          attempts.some((attempt) => attempt.stationId === task.id && attempt.phase !== "completed")
        )
          throw new NativeEngineError(
            "managed_pi_attempt_uncertain",
            "A prior Pi attempt is not settled.",
          );
        if (input.checkerFinalSource) {
          const source = attempts.find(
            (attempt) => attempt.attemptId === input.checkerFinalSource!.phase1AttemptId,
          );
          if (
            task.authority !== "verify" ||
            !source ||
            source.stationId !== task.id ||
            source.engineGeneration !== generation ||
            source.phase !== "completed" ||
            source.checkerFinalSource ||
            source.artifactCommit !== input.checkerFinalSource.captureCommit ||
            source.artifactDigest !== input.checkerFinalSource.captureDigest ||
            source.receiptDigest !== input.checkerFinalSource.evidenceDigest ||
            attempts.some(
              (attempt) => attempt.checkerFinalSource?.phase1AttemptId === source.attemptId,
            )
          ) {
            throw new NativeEngineError(
              "managed_pi_phase_mismatch",
              "The final Checker goal is not bound to the accepted phase and host evidence.",
            );
          }
        }
        return { attempts: [...attempts, next], result: next };
      }),
    prepareHandoff: (id, input, failure) =>
      update(id, (attempt) => prepareManagedPiHandoff(attempt, input, failure)),
    pausedHandoff: (id, goal) =>
      update(id, (attempt) => acknowledgeManagedPiHandoffPause(attempt, goal)),
    confirmedHandoff: (id, receipt) =>
      update(id, (attempt) => confirmManagedPiHandoff(attempt, receipt)),
    created: (id, agentId, goal) =>
      update(id, (attempt) => acknowledgeManagedPiCreation(attempt, agentId, goal)),
    prepareTurn: (id, dispatchId, digest) =>
      update(id, (attempt) => prepareManagedPiDispatch(attempt, dispatchId, digest)),
    admitted: (id, dispatchId, turnId) =>
      update(id, (attempt) => acknowledgeManagedPiDispatch(attempt, dispatchId, turnId)),
    settled: (id, dispatchId, turnId) =>
      update(id, (attempt) => settleManagedPiTurn(attempt, dispatchId, turnId)),
    acceptPhase: (id, evidenceDigest, captureCommit, captureDigest) =>
      update(id, (attempt) => {
        if (task.authority !== "verify" || attempt.checkerFinalSource)
          throw new NativeEngineError(
            "managed_pi_phase_mismatch",
            "Only the first Checker phase may accept host evidence.",
          );
        return acceptManagedPiReceipt(attempt, {
          receiptDigest: evidenceDigest,
          artifactCommit: captureCommit,
          artifactDigest: captureDigest,
          completionCommandId: managedPiCompletionId(
            attempt,
            evidenceDigest,
            captureCommit,
            captureDigest,
          ),
        });
      }),
    completedPhase: (id, goal) =>
      update(id, (attempt) => {
        if (task.authority !== "verify" || attempt.checkerFinalSource)
          throw new NativeEngineError(
            "managed_pi_phase_mismatch",
            "Only the first Checker phase may complete host evidence.",
          );
        return acknowledgeManagedPiCompletion(attempt, goal);
      }),
  };
}

async function applyCommand(state: RunState, command: WorkflowCommand): Promise<void> {
  if (state.detached) {
    return;
  }
  if (state.commandIds.includes(command.id)) {
    return;
  }
  if (command.expectedRevision !== state.revision) {
    throw new NativeEngineError(
      "stale_revision",
      `Engine command ${command.id} expected revision ${command.expectedRevision}, snapshot is ${state.revision}`,
    );
  }
  if (command.kind === "abort") {
    acceptCommand(state, command.id);
    abortRun(state);
    return;
  }
  if (command.kind === "checkpoint") {
    acceptCommand(state, command.id);
    state.persist();
    return;
  }
  if (command.kind === "pause_station") {
    pauseStation(state, command);
    return;
  }
  if (command.kind === "resume_station") {
    await resumeStation(state, command);
    return;
  }
  if (command.kind === "steer_station") {
    await steerStation(state, command);
    return;
  }
  if (command.kind === "switch_station_provider") {
    switchStationProvider(state, command);
    return;
  }
  throw new NativeEngineError("unknown_command", `Unsupported engine command ${command.kind}`);
}

function acceptCommand(state: RunState, commandId: string): void {
  state.commandIds.push(commandId);
  bumpRevision(state);
}

function controlledTask(state: RunState, command: WorkflowCommand): TaskRecord {
  if (!command.stationId || command.expectedGeneration === undefined) {
    throw new NativeEngineError(
      "invalid_station_command",
      `Engine command ${command.id} needs a station and generation`,
    );
  }
  const task = state.tasks.find((candidate) => candidate.id === command.stationId);
  if (!task) {
    throw new NativeEngineError("unknown_station", `Unknown station ${command.stationId}`);
  }
  if (task.generation !== command.expectedGeneration) {
    throw new NativeEngineError(
      "stale_station_generation",
      `Station ${task.id} is generation ${task.generation}, not ${command.expectedGeneration}`,
    );
  }
  return task;
}

function pauseStation(state: RunState, command: WorkflowCommand): void {
  const task = controlledTask(state, command);
  if (task.controlState || (task.status !== "started" && task.status !== "queued")) {
    throw new NativeEngineError(
      "station_not_pausable",
      `Station ${task.id} cannot be paused from ${task.controlState ?? task.status}`,
    );
  }
  acceptCommand(state, command.id);
  task.pauseError = undefined;
  task.pausedBy = command.id.startsWith(MEDIC_COMMAND_PREFIX) ? "medic" : "you";
  if (task.status === "queued") {
    task.controlState = "paused";
    setStatus(state, task, "waiting");
    state.persist();
    return;
  }

  task.controlState = "pausing";
  bumpRevision(state);
  const timeoutMs = command.timeoutMs ?? 10_000;
  const key = pauseKey(task.id, task.generation);
  let capture: Promise<unknown>;
  try {
    capture =
      state.context.executor.checkpointForPause?.({
        stationId: task.id,
        generation: task.generation,
        timeoutMs,
      }) ?? Promise.resolve();
  } catch (error) {
    capture = Promise.reject(error);
  }
  state.pauseCheckpoints.set(key, capture);
  void capture.catch((error) =>
    enqueue(state, () => {
      if (task.generation !== command.expectedGeneration || task.controlState !== "pausing") {
        return;
      }
      task.pauseError = pauseFailureMessage(error);
      bumpRevision(state);
      state.persist();
    }),
  );
  state.taskControllers.get(task.id)?.controller.abort();
  state.persist();
}

async function resumeStation(state: RunState, command: WorkflowCommand): Promise<void> {
  const task = controlledTask(state, command);
  if (task.controlState !== "paused" || task.status !== "waiting") {
    throw new NativeEngineError("station_not_paused", `Station ${task.id} is not safely paused`);
  }
  const retained = state.managedPiRecoveries.get(task.id);
  if (retained?.phase === "handed_off") {
    if (
      retained.authority !== task.authority ||
      retained.engineGeneration !== task.generation ||
      state.detached ||
      state.controller.signal.aborted
    )
      throw managedPiRecoveryRequired();
    acceptCommand(state, command.id);
    task.controlState = undefined;
    task.pauseError = undefined;
    task.pausedBy = undefined;
    task.freshSession = undefined;
    setStatus(state, task, "queued");
    state.persist();
    dispatchReady(state);
    return;
  }
  if (retained) {
    if (
      !state.persistManagedPi ||
      !state.context.executor.resumeManagedPiAttempt ||
      state.detached ||
      state.controller.signal.aborted
    )
      throw new NativeEngineError(
        "managed_pi_resume_unavailable",
        "This host cannot resume the retained Pi goal.",
      );
    if (
      retained.provider !== task.provider ||
      retained.authority !== task.authority ||
      retained.engineGeneration !== task.generation
    )
      throw new NativeEngineError(
        "managed_pi_resume_mismatch",
        "The saved Pi goal no longer matches this station or its selected model. Work was retained; no older model was resumed.",
      );
    const pending = prepareManagedPiResume(retained, command.id);
    if (
      state.managedPiAttempts?.some(
        (other) =>
          other.attemptId !== pending.attemptId &&
          other.resume?.commandId === pending.resume!.commandId,
      )
    )
      throw new NativeEngineError(
        "managed_pi_resume_conflict",
        "The resume command belongs to another station.",
      );
    state.persistManagedPi(
      (state.managedPiAttempts ?? []).map((attempt) =>
        attempt.attemptId === pending.attemptId ? pending : attempt,
      ),
    );
    state.managedPiRecoveries.set(task.id, pending);
    let resumed: ManagedPiAttempt;
    try {
      const goal = await state.context.executor.resumeManagedPiAttempt(pending);
      resumed = acknowledgeManagedPiResume(pending, goal);
    } catch {
      if (
        !state.detached &&
        !state.controller.signal.aborted &&
        task.generation === command.expectedGeneration &&
        task.controlState === "paused"
      ) {
        task.pauseError =
          "Resume could not be confirmed. Its saved request is retained; retry Resume after checking the host.";
        bumpRevision(state);
        state.persist();
      }
      throw new NativeEngineError(
        "managed_pi_resume_unconfirmed",
        "Resume could not be confirmed. Its saved request is retained; retry Resume after checking the host.",
      );
    }
    if (
      state.detached ||
      state.controller.signal.aborted ||
      task.generation !== command.expectedGeneration ||
      task.controlState !== "paused"
    )
      throw new NativeEngineError(
        "managed_pi_resume_canceled",
        "Factory stopped before Pi resume could be acknowledged.",
      );
    state.managedPiAttempts = (state.managedPiAttempts ?? []).map((attempt) =>
      attempt.attemptId === resumed.attemptId ? resumed : attempt,
    );
    state.managedPiRecoveries.set(task.id, resumed);
    acceptCommand(state, pending.resume!.commandId);
    if (command.id !== pending.resume!.commandId) acceptCommand(state, command.id);
    task.controlState = undefined;
    task.pauseError = undefined;
    task.pausedBy = undefined;
    task.freshSession = undefined;
    setStatus(state, task, "queued");
    state.persist();
    dispatchReady(state);
    return;
  }
  acceptCommand(state, command.id);
  task.controlState = undefined;
  task.pauseError = undefined;
  task.pausedBy = undefined;
  task.freshSession = true;
  setStatus(state, task, "queued");
  state.persist();
  dispatchReady(state);
}

async function steerStation(state: RunState, command: WorkflowCommand): Promise<void> {
  const task = controlledTask(state, command);
  const text = command.text?.trim();
  if (!text) {
    throw new NativeEngineError("empty_station_steer", "Station guidance cannot be empty");
  }
  if (task.controlState === "paused" && task.status === "waiting") {
    acceptCommand(state, command.id);
    task.resumeNote = [task.resumeNote, `User guidance: ${text}`].filter(Boolean).join("\n");
    state.persist();
    return;
  }
  if (task.status !== "started" || task.controlState) {
    throw new NativeEngineError(
      "station_not_steerable",
      `Station ${task.id} is not accepting guidance`,
    );
  }
  const agentId = state.context.executor.agentForStation?.(task.id);
  if (!agentId) {
    throw new NativeEngineError(
      "station_agent_unavailable",
      `Station ${task.id} has not opened its agent yet`,
    );
  }
  const receipt = await state.context.executor.steer({
    stationId: task.id,
    agentId,
    text,
    commandId: command.id,
  });
  if (!receipt.accepted || receipt.commandId !== command.id) {
    throw new NativeEngineError("station_steer_rejected", `Station ${task.id} rejected guidance`);
  }
  acceptCommand(state, command.id);
  state.persist();
}

function switchStationProvider(state: RunState, command: WorkflowCommand): void {
  const task = controlledTask(state, command);
  const pausedWaiting = task.controlState === "paused" && task.status === "waiting";
  const failed = task.status === "failed";
  if (!pausedWaiting && !failed) {
    throw new NativeEngineError(
      "station_not_paused",
      `Pause ${task.id} before changing its provider`,
    );
  }
  if (!command.provider || !command.independenceClass) {
    throw new NativeEngineError(
      "invalid_provider_override",
      "Provider changes need a binding and independence class",
    );
  }
  acceptCommand(state, command.id);
  task.provider = command.provider;
  task.independenceClass = command.independenceClass;
  // Your switch pins the station to the provider you chose. Medic's switch is a heal, not your
  // choice: the station keeps its planned pin, so a later failure can still move it on.
  task.providerPin = command.id.startsWith(MEDIC_COMMAND_PREFIX)
    ? state.plan.stations.find((station) => station.stationId === task.id)?.providerPin
    : "required";
  task.resolvedBinding = undefined;
  task.freshSession = true;
  if (command.requestDigest) {
    state.providerSwitchReceipts ??= [];
    state.providerSwitchReceipts.push({
      commandId: command.id,
      requestDigest: command.requestDigest,
      resultingRevision: state.revision,
    });
  }
  state.persist();
}

function pauseKey(stationId: string, generation: number): string {
  return `${stationId}:${generation}`;
}

function pauseFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : "The station did not quiesce";
  return `Pause could not be confirmed: ${detail}. Work was retained; Retry Stop or wait for the provider.`;
}

function abortRun(state: RunState): void {
  if (state.detached) {
    return;
  }
  if (!state.settled && state.managedPiAttempts?.length) {
    haltManagedPi(
      state,
      "Pi work was stopped before its process could be confirmed quiescent. Manual recovery is required.",
    );
    return;
  }
  if (!state.controller.signal.aborted) {
    state.controller.abort();
  }
  for (const active of state.taskControllers.values()) {
    active.controller.abort();
  }
  state.taskControllers.clear();
  for (const task of state.tasks) {
    if (
      task.status === "started" ||
      task.status === "queued" ||
      task.status === "waiting" ||
      task.status === "accepted"
    ) {
      task.generation += 1;
      task.controlState = undefined;
      task.pauseError = undefined;
      setStatus(state, task, "canceled");
    }
  }
  state.persist();
  finishIfIdle(state);
}

function remainingWork(state: RunState): boolean {
  return state.tasks.some(
    (task) =>
      task.status === "queued" ||
      task.status === "started" ||
      task.status === "waiting" ||
      task.status === "accepted",
  );
}

export const INTERRUPTED_TURN_NOTE =
  "The previous turn was interrupted. Resume from the last saved work. Do not start over or invent missing output.";

/**
 * Who a paused station waits on. Your Pause and Medic's record themselves; a pause with neither
 * is a turn that was cut off (a daemon that went down under it, an interrupted agent), which
 * nobody chose, so it is not yours to resume.
 */
export function stationPausedBy(task: {
  controlState?: "pausing" | "paused";
  pausedBy?: "you" | "medic";
  resumeNote?: string;
}): "you" | "medic" | "interrupted" | null {
  if (!task.controlState) return null;
  if (task.pausedBy) return task.pausedBy;
  return task.resumeNote?.includes(INTERRUPTED_TURN_NOTE) ? "interrupted" : "you";
}

function restoreTasks(checkpoint: NativeCheckpoint): TaskRecord[] {
  const hasInFlight = checkpoint.tasks.some((task) => task.status === "started");
  return checkpoint.tasks.map((task) => {
    const dependsOn = [...task.dependsOn];
    // The old process is gone; its activeSince must never count detached downtime.
    const timing = task.timing
      ? { activeMs: task.timing.activeMs, completedAt: task.timing.completedAt }
      : undefined;
    if (task.controlState === "pausing") {
      return {
        ...task,
        dependsOn,
        timing,
        status: "waiting" as const,
        pauseError:
          task.pauseError ??
          "Pause was interrupted before agent quiescence was confirmed. Stop this Factory before reloading it.",
      };
    }
    if (task.controlState === "paused" && stationPausedBy(task) === "interrupted") {
      // Cut off when the run stopped, like a station that was working: it carries on.
      return {
        ...task,
        dependsOn,
        timing,
        controlState: undefined,
        pauseError: undefined,
        status: "queued" as const,
        generation: task.generation + 1,
      };
    }
    if (task.controlState === "paused") {
      return { ...task, dependsOn, timing, status: "waiting" as const };
    }
    if (task.status === "started") {
      return {
        ...task,
        dependsOn,
        timing,
        status: "queued" as const,
        generation: task.generation + 1,
      };
    }
    if (!hasInFlight && (task.status === "failed" || task.status === "canceled")) {
      return {
        ...task,
        dependsOn,
        timing,
        status: "queued" as const,
        ...(needsFreshSessionOnRestore(task.lastRawText ?? "") ? { freshSession: true } : {}),
      };
    }
    return { ...task, dependsOn, timing };
  });
}

function finishIfIdle(state: RunState): void {
  if (state.detached || state.settled || state.managedPiBarriers.size || remainingWork(state)) {
    return;
  }
  state.settled = true;
  state.settleDone({ engineFacts: [...state.engineFacts] });
}

function readyTasks(state: RunState): TaskRecord[] {
  return state.tasks.filter((task) => {
    if (task.status !== "queued") {
      return false;
    }
    return task.dependsOn.every((dependency) => {
      const parent = state.tasks.find((item) => item.id === dependency);
      return parent?.status === "completed";
    });
  });
}

function startedCount(state: RunState): number {
  return state.tasks.filter((task) => task.status === "started").length;
}

function startedWriters(state: RunState): number {
  return state.tasks.filter((task) => task.status === "started" && task.authority === "write")
    .length;
}

function canStart(state: RunState, task: TaskRecord): boolean {
  if (startedCount(state) >= state.assembly.limits.maxConcurrentStations) {
    return false;
  }
  if (
    task.authority === "write" &&
    startedWriters(state) >=
      Math.min(
        state.assembly.limits.maxConcurrentWriters,
        state.plan.executionStrategy?.requestedWriterConcurrency ??
          state.assembly.limits.maxConcurrentWriters,
      )
  ) {
    return false;
  }
  return true;
}

function dispatchReady(state: RunState): void {
  if (state.detached || state.controller.signal.aborted || state.managedPiBarriers.size) {
    return;
  }
  if (
    state.tasks.some((task) => task.controlState === "pausing" || task.controlState === "paused")
  ) {
    finishIfIdle(state);
    return;
  }
  for (const task of readyTasks(state)) {
    if (isUnexpandedParallelPlaceholder(state, task)) {
      rejectUnexpandedParallelPlaceholder(state, task);
      continue;
    }
    if (!canStart(state, task)) {
      continue;
    }
    launch(state, task);
  }
  finishIfIdle(state);
}

function intersectRecoveryDeadlines(
  station: NonNullable<TaskRecord["recoveryDeadline"]>,
  run: NativeCheckpoint["recoveryDeadline"],
): NonNullable<TaskRecord["recoveryDeadline"]> {
  if (station.kind === "unbounded") return run ?? { kind: "not_recorded" };
  if (run?.kind === "unbounded") return station;
  if (station.kind !== "recorded" || run?.kind !== "recorded") return { kind: "not_recorded" };
  return { kind: "recorded", at: Math.min(station.at, run.at) };
}

function launch(state: RunState, task: TaskRecord): void {
  const limits = executionLimits(state.assembly);
  // Explicit limits retain their original deadline; the normal policy is saved as unbounded.
  task.recoveryDeadline ??=
    limits.stationTimeoutMinutes === null
      ? { kind: "unbounded" }
      : task.attempts === 0
        ? { kind: "recorded", at: Date.now() + limits.stationTimeoutMinutes * 60_000 }
        : { kind: "not_recorded" };
  task.recoveryDeadline = intersectRecoveryDeadlines(task.recoveryDeadline, state.recoveryDeadline);
  if (!state.managedPiRecoveries.has(task.id)) {
    task.attempts += 1;
    task.generation += 1;
  }
  task.resolvedBinding = undefined;
  const generation = task.generation;
  setStatus(state, task, "started");
  const controller = followController(state.controller.signal);
  state.taskControllers.set(task.id, { generation, controller });
  state.persist();
  void runStation(state, task, generation, controller.signal);
}

async function runStation(
  state: RunState,
  task: TaskRecord,
  generation: number,
  signal: AbortSignal,
): Promise<void> {
  if (isUnexpandedParallelPlaceholder(state, task)) {
    await enqueue(state, () => rejectUnexpandedParallelPlaceholder(state, task));
    return;
  }
  const recovery = state.managedPiRecoveries.get(task.id);
  state.managedPiRecoveries.delete(task.id);
  const freshSession = Boolean(task.freshSession);
  task.freshSession = undefined;
  try {
    const author = authorStationFor(state, task);
    const authorTask = author
      ? state.tasks.find((candidate) => candidate.id === author.stationId)
      : undefined;
    const authorIdentity = author
      ? recordedAuthorIdentity(state.assembly, author, authorTask)
      : undefined;
    const contractStation = state.runContract?.stations.find(
      (station) => station.stationId === task.id,
    );
    const reviewIndependence = reviewIndependenceFor(state, task);
    const architecture = await loadArchitectureContract(state);
    const result = await state.context.executor.run(
      {
        stationId: task.id,
        targetTaskGeneration: generation,
        ...(recovery ? { managedPiRecoveryAttemptId: recovery.attemptId } : {}),
        ...(state.persistManagedPi
          ? { managedPiJournal: managedPiJournal(state, task, generation) }
          : {}),
        contextDependencies: task.dependsOn.flatMap((sourceStationId) => {
          const source = state.tasks.find((candidate) => candidate.id === sourceStationId);
          return source && source.status === "completed"
            ? [
                {
                  sourceStationId,
                  sourceRole: source.sourceRole ?? source.role,
                  sourceGeneration: source.generation,
                  sourceProviderGeneration: source.resolvedBinding?.generation,
                  sourceResultDigest: source.lastRawText
                    ? (structuredResultDigest(source.lastRawText) ?? undefined)
                    : undefined,
                },
              ]
            : [];
        }),
        earlierStations: earlierStationsFor(state, task),
        skillId: task.skillId,
        provider: task.provider,
        providerPin: task.providerPin,
        prompt: task.skillId,
        outputSchema: { type: "object" },
        factoryId: state.factoryId,
        cwd: state.cwd || undefined,
        role: task.role,
        sourceRole: task.sourceRole,
        name: task.name,
        displayName: state.plan.stations.find((station) => station.stationId === task.id)?.identity
          ?.name,
        instructions: task.instructions,
        authority: task.authority,
        independenceClass: task.independenceClass,
        goal: state.goal,
        intentDigest: state.intentDigest,
        timeoutMs:
          executionLimits(state.assembly).stationTimeoutMinutes === null
            ? undefined
            : executionLimits(state.assembly).stationTimeoutMinutes! * 60_000,
        recoveryDeadline: task.recoveryDeadline,
        recoveryParentAttempts:
          executionLimits(state.assembly).maxGenerationsPerRole === null
            ? { kind: "unbounded" }
            : {
                limit: executionLimits(state.assembly).maxGenerationsPerRole!,
                used: task.attempts,
              },
        resumeNote: task.resumeNote,
        writeScopes: writeScopesFor(task, architecture),
        moduleBrief: moduleBriefFor(task, architecture),
        ...(taskSourceRole(task) === "integration"
          ? { integrationWriterStationIds: integrationWriterStationIdsFor(state) }
          : {}),
        freshSession,
        authorIndependenceClass: authorIdentity?.independenceClass,
        authorProvider: authorIdentity?.provider,
        ...(author
          ? {
              authorStationId: author.stationId,
              authorGeneration: authorTask?.generation ?? 1,
            }
          : {}),
        ...(authorIdentity?.provider ? { authorHost: authorIdentity.provider.split("/")[0] } : {}),
        ...(contractStation
          ? {
              runContract: {
                contractId: state.runContract!.contractId,
                revision: state.runContract!.revision,
                stationId: contractStation.stationId,
                generation,
                requestId: contractStation.requestId,
              },
            }
          : {}),
        reviewIndependence,
      },
      signal,
    );
    if (result.managedPi) await acceptAndCompleteManagedPi(state, task, generation, result);
    else if (result.managedPiHandoff)
      await acceptMixedManagedPiHandoff(state, task, generation, result);
    else await enqueue(state, () => acceptResult(state, task, generation, result));
  } catch (error) {
    if (state.managedPiFailure) return;
    await enqueue(state, () => {
      return acceptResult(state, task, generation, {
        ...(recovery?.phase === "handed_off" && !signal.aborted
          ? {
              managedPiFailure:
                error instanceof Error
                  ? error.message
                  : "The retained successor could not be confirmed. Its result and workspace were preserved.",
            }
          : {}),
        stationId: task.id,
        rawText: "",
        exitStatus: signal.aborted ? "canceled" : "failed",
        outcome: signal.aborted ? "blocked" : "failed",
      });
    });
  }
}

async function acceptMixedManagedPiHandoff(
  state: RunState,
  task: TaskRecord,
  generation: number,
  result: StationRunResult,
): Promise<void> {
  const handoff = result.managedPiHandoff!;
  try {
    await enqueue(state, async () => {
      const source = state.managedPiAttempts?.find(
        (attempt) => attempt.attemptId === handoff.source.phase1AttemptId,
      );
      if (
        state.detached ||
        state.controller.signal.aborted ||
        task.generation !== generation ||
        task.status !== "started" ||
        task.controlState ||
        result.exitStatus !== "completed" ||
        !result.resolvedBinding ||
        result.resolvedBinding.provider.startsWith("pi/") ||
        !source ||
        source.phase !== "completed" ||
        source.authority !== "verify" ||
        source.checkerFinalSource ||
        source.stationId !== task.id ||
        source.engineGeneration !== generation ||
        source.receiptDigest !== handoff.source.evidenceDigest ||
        source.artifactCommit !== handoff.source.captureCommit ||
        source.artifactDigest !== handoff.source.captureDigest
      ) {
        throw new NativeEngineError(
          "managed_pi_handoff_mismatch",
          "The final Checker does not match the accepted Pi evidence.",
        );
      }
      const barrier = `handoff:${source.attemptId}`;
      state.managedPiBarriers.add(barrier);
      await acceptResult(state, task, generation, result);
      if (state.managedPiFailure)
        throw new NativeEngineError("managed_pi_uncertain", state.managedPiFailure);
      handoff.onAccepted();
      state.managedPiBarriers.delete(barrier);
      dispatchReady(state);
    });
  } catch {
    haltManagedPi(
      state,
      "The final Checker handoff could not be durably confirmed. The workspace was retained for manual recovery.",
    );
  }
}

async function acceptAndCompleteManagedPi(
  state: RunState,
  task: TaskRecord,
  generation: number,
  result: StationRunResult,
): Promise<void> {
  const managed = result.managedPi!;
  let pending: ManagedPiAttempt | undefined;
  let acceptedTaskStatus: EngineFact | undefined;
  try {
    await enqueue(state, async () => {
      if (
        state.detached ||
        state.controller.signal.aborted ||
        task.generation !== generation ||
        task.status !== "started" ||
        task.controlState !== undefined ||
        result.exitStatus !== "completed"
      ) {
        // The station already attached its upstream cause to the failed result;
        // surface it instead of hiding it behind this structural refusal.
        const upstream = result.managedPiFailure
          ? ` Upstream failure: ${result.managedPiFailure}`
          : ` Station outcome: ${result.exitStatus}${
              result.rawText ? ` Station result: ${result.rawText.slice(0, 400)}` : ""
            }`;
        throw new NativeEngineError(
          "managed_pi_result_unavailable",
          `The Pi result cannot be accepted for this station.${upstream}`,
        );
      }
      const attempts = state.managedPiAttempts ?? [];
      const index = attempts.findIndex(
        (attempt) =>
          attempt.attemptId === managed.attemptId &&
          attempt.stationId === task.id &&
          attempt.engineGeneration === generation,
      );
      const attempt = attempts[index];
      if (!attempt || attempt.goalRevision === undefined)
        throw new NativeEngineError("managed_pi_attempt_missing", "The Pi attempt is missing.");
      const receiptDigest = createHash("sha256").update(result.rawText, "utf8").digest("hex");
      const commandId = managedPiCompletionId(
        attempt,
        receiptDigest,
        managed.artifactCommit,
        managed.artifactDigest,
      );
      const accepted = acceptManagedPiReceipt(attempt, {
        receiptDigest,
        artifactCommit: managed.artifactCommit,
        artifactDigest: managed.artifactDigest,
        completionCommandId: commandId,
      });
      state.managedPiAttempts = attempts.map((value, i) => (i === index ? accepted : value));
      state.managedPiBarriers.add(attempt.attemptId);
      await acceptResult(state, task, generation, result);
      if (state.managedPiFailure)
        throw new NativeEngineError("managed_pi_uncertain", state.managedPiFailure);
      pending = accepted;
      acceptedTaskStatus = task.status;
    });
    if (!pending || pending.goalRevision === undefined || !pending.completionCommandId)
      throw new Error("Pi completion intent was not saved.");
    const expected = pending;
    const acknowledgement = await managed.completeGoal({
      goalId: expected.goalId,
      generation: expected.providerGeneration,
      expectedRevision: expected.goalRevision!,
      commandId: expected.completionCommandId!,
      status: "completed",
    });
    await enqueue(state, () => {
      const attempts = state.managedPiAttempts ?? [];
      const index = attempts.findIndex((attempt) => attempt.attemptId === expected.attemptId);
      const current = attempts[index];
      if (
        state.detached ||
        state.controller.signal.aborted ||
        state.managedPiFailure ||
        !state.managedPiBarriers.has(expected.attemptId) ||
        task.generation !== generation ||
        task.status !== acceptedTaskStatus ||
        !current ||
        JSON.stringify(current) !== JSON.stringify(expected)
      ) {
        throw new NativeEngineError(
          "managed_pi_completion_uncertain",
          "Pi completion no longer matches the accepted Factory result.",
        );
      }
      const completed = acknowledgeManagedPiCompletion(current, acknowledgement);
      state.managedPiAttempts = attempts.map((value, i) => (i === index ? completed : value));
      state.persist();
      managed.onConfirmed?.();
      state.managedPiBarriers.delete(expected.attemptId);
      dispatchReady(state);
    });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    haltManagedPi(
      state,
      `Pi goal completion could not be confirmed against the accepted result. Manual recovery is required. Completion step failed: ${cause}`,
    );
  }
}

// Retirement is ownership evidence, never a successful Pi product receipt.
function confirmedPiSuccessor(attempt: ManagedPiAttempt, result: StationRunResult): boolean {
  if (attempt.phase !== "handed_off" || attempt.handoff?.phase !== "confirmed") return false;
  const continuation = attempt.handoff.continuation;
  const resolved = result.resolvedBinding;
  return Boolean(
    resolved &&
    resolved.agentId === continuation.agentId &&
    resolved.generation >= continuation.providerGeneration &&
    (resolved.generation > continuation.providerGeneration ||
      resolved.provider === continuation.targetBinding),
  );
}

async function acceptResult(
  state: RunState,
  task: TaskRecord,
  generation: number,
  result: StationRunResult,
): Promise<void> {
  if (
    state.detached ||
    task.generation !== generation ||
    (task.status !== "started" && task.controlState !== "pausing")
  ) {
    return;
  }
  if (result.managedPiFailure) {
    haltManagedPi(state, result.managedPiFailure);
    return;
  }
  if (
    !result.managedPi &&
    !result.managedPiHandoff &&
    state.managedPiAttempts?.some(
      (attempt) =>
        attempt.stationId === task.id &&
        attempt.engineGeneration === generation &&
        attempt.phase === "completed" &&
        attempt.artifactCommit &&
        attempt.artifactDigest &&
        attempt.receiptDigest,
    )
  ) {
    haltManagedPi(
      state,
      "The final Checker result did not carry its verified Pi evidence. Manual recovery is required.",
    );
    return;
  }
  if (
    state.managedPiAttempts?.some(
      (attempt) =>
        attempt.stationId === task.id &&
        attempt.engineGeneration === generation &&
        attempt.phase !== "completed" &&
        !confirmedPiSuccessor(attempt, result) &&
        !(attempt.phase === "receipt_accepted" && state.managedPiBarriers.has(attempt.attemptId)),
    )
  ) {
    haltManagedPi(
      state,
      result.managedPiFailure ??
        "The Pi goal result has not been durably accepted and synchronized. Manual recovery is required before this Factory can continue.",
    );
    return;
  }
  const controller = state.taskControllers.get(task.id);
  if (controller?.generation === generation) {
    state.taskControllers.delete(task.id);
  }
  if (task.controlState === "pausing") {
    const key = pauseKey(task.id, generation);
    const capture = state.pauseCheckpoints.get(key) ?? Promise.resolve();
    try {
      await capture;
      state.pauseCheckpoints.delete(key);
      task.controlState = "paused";
      task.pauseError = undefined;
      setStatus(state, task, "waiting");
      state.persist();
      dispatchReady(state);
    } catch (error) {
      task.pauseError = pauseFailureMessage(error);
      bumpRevision(state);
      state.persist();
    }
    return;
  }
  task.lastOutcome = result.outcome;
  if (result.outcome !== "completed" && result.exitStatus !== "canceled") {
    noteStationFailure(state, task, generation, result);
  }
  if (result.outcome === "completed" && !state.controller.signal.aborted) {
    // A completed review is a durable receipt even when its verdict changes task state.
    // reviewGate can requeue or fail this task, so record the current execution before it runs.
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    task.lastResultGeneration = generation;
    const gate = reviewGate(state, task, result.rawText);
    if (gate === "bounce") {
      state.persist();
      dispatchReady(state);
      return;
    }
    if (gate === "environment_blocked") {
      failTask(state, task);
      return;
    }
    if (gate === "fail") {
      failTask(state, task);
      return;
    }
    setStatus(state, task, "completed");
    await maybeExpandWriters(state, task);
    state.persist();
    dispatchReady(state);
    return;
  }
  if (result.outcome === "incomplete") {
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    // Preserve the partial work. An incomplete result is not a failed
    // station, but it must not spin forever on the same missing receipt.
    task.lastResultGeneration = undefined;
    if (limitReached(task.attempts, executionLimits(state.assembly).maxGenerationsPerRole)) {
      failTask(state, task);
      return;
    }
    task.resumeNote = incompleteStationResumeNote(task, result.rawText);
    task.freshSession = true;
    setStatus(state, task, "queued");
    state.persist();
    dispatchReady(state);
    return;
  }
  if (result.outcome === "quota") {
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    task.lastResultGeneration = undefined;
    failTask(state, task);
    return;
  }
  if (result.exitStatus === "canceled" && !state.controller.signal.aborted) {
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    task.lastResultGeneration = undefined;
    task.controlState = "paused";
    task.pauseError = undefined;
    task.resumeNote = [task.resumeNote, INTERRUPTED_TURN_NOTE].filter(Boolean).join("\n");
    setStatus(state, task, "waiting");
    state.persist();
    return;
  }
  if (result.outcome === "blocked") {
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    task.lastResultGeneration = undefined;
    failTask(state, task);
    return;
  }
  if (result.outcome === "failed") {
    task.lastRawText = result.rawText;
    task.resolvedBinding = result.resolvedBinding;
    // Retain recovery output without treating an executor failure as a review verdict.
    task.lastResultGeneration = undefined;
    if (bounceEmptyWriter(state, task, result.rawText)) {
      state.persist();
      dispatchReady(state);
      return;
    }
    if (bounceFailedStation(state, task, result.rawText)) {
      state.persist();
      dispatchReady(state);
      return;
    }
    failTask(state, task);
    return;
  }
  setStatus(state, task, "canceled");
  state.persist();
  finishIfIdle(state);
}

async function maybeExpandWriters(state: RunState, completed: TaskRecord): Promise<void> {
  const explicitParallel = state.plan.executionStrategy?.kind === "parallel_modules";
  const templateParallel =
    explicitParallel &&
    state.plan.templateOrigin !== undefined &&
    state.assembly.pack === "app-maker-checker.v1";
  if (
    taskSourceRole(completed) !== "architectureReview" ||
    (state.plan.templateOrigin !== undefined && !templateParallel)
  ) {
    return;
  }
  if (state.tasks.some((task) => isModuleWriter(task.id))) {
    return;
  }
  const architecture = await loadArchitectureContract(state);
  if (!architecture) {
    if (explicitParallel) {
      failParallelExpansion(
        state,
        "missing_architecture_contract",
        "Parallel work needs the accepted architecture contract before Makers can start.",
      );
    }
    return;
  }
  if (
    templateParallel &&
    (!state.intentDigest || architecture.intentDigest !== state.intentDigest)
  ) {
    failParallelExpansion(
      state,
      "architecture_intent_mismatch",
      "The architecture contract does not match the reviewed Factory intent.",
    );
    return;
  }
  let nextPlan: FactoryPlan;
  try {
    nextPlan = splitParallelWriters(state.plan, architecture);
  } catch (error) {
    if (error instanceof FactoryPolicyError) {
      if (explicitParallel) {
        failParallelExpansion(state, error.code, error.message);
      }
      return;
    }
    throw error;
  }
  const nextIds = nextPlan.stations.map((station) => station.stationId);
  const currentIds = state.plan.stations.map((station) => station.stationId);
  if (nextIds.join("\0") === currentIds.join("\0")) {
    if (explicitParallel) {
      failParallelExpansion(
        state,
        "parallel_modules_missing",
        "Parallel work needs at least two disjoint modules in the accepted architecture contract.",
      );
    }
    return;
  }
  state.plan = nextPlan;
  const compiled = compileStationGraph(nextPlan.stations);
  const previous = new Map(state.tasks.map((task) => [task.id, task]));
  const removedIds = currentIds.filter((id) => !nextIds.includes(id));
  const writerIds = nextIds.filter((id) => !currentIds.includes(id));
  const replacements = new Map(removedIds.map((id) => [id, writerIds]));
  state.tasks = compiled.map((station) => {
    const existing = previous.get(station.id);
    const carried = existing ? replaceExpandedDependencies(existing.dependsOn, replacements) : [];
    if (existing) {
      return {
        ...existing,
        role: station.role,
        sourceRole: station.sourceRole,
        name: station.name,
        instructions: station.instructions,
        skillId: station.skillId,
        provider: station.provider,
        independenceClass: nextPlan.stations.find((candidate) => candidate.stationId === station.id)
          ?.independenceClass,
        providerPin: station.providerPin,
        authority: station.authority,
        parallelizable: station.parallelizable,
        dependsOn: uniqueDependencies([...station.dependsOn, ...carried]),
      };
    }
    return {
      id: station.id,
      role: station.role,
      sourceRole: station.sourceRole,
      name: station.name,
      instructions: station.instructions,
      skillId: station.skillId,
      provider: station.provider,
      independenceClass: nextPlan.stations.find((candidate) => candidate.stationId === station.id)
        ?.independenceClass,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: uniqueDependencies([
        ...station.dependsOn,
        ...removedIds.flatMap((id) => previous.get(id)?.dependsOn ?? []),
      ]),
      status: "queued" as const,
      generation: 0,
      attempts: 0,
    };
  });
}

function failParallelExpansion(state: RunState, code: string, message: string): void {
  const placeholder = state.tasks.find(
    (task) => taskSourceRole(task) === "implementation" && task.parallelizable,
  );
  if (!placeholder || placeholder.status !== "queued") {
    return;
  }
  placeholder.lastRawText = JSON.stringify({ ok: false, code, message });
  failTask(state, placeholder);
}

function replaceExpandedDependencies(
  dependencies: readonly string[],
  replacements: ReadonlyMap<string, readonly string[]>,
): string[] {
  return uniqueDependencies(
    dependencies.flatMap((dependency) => replacements.get(dependency) ?? [dependency]),
  );
}

function uniqueDependencies(dependencies: readonly string[]): string[] {
  return [...new Set(dependencies)];
}

async function loadArchitectureContract(state: RunState): Promise<ArchitectureContractV1 | null> {
  const author = state.tasks.find((task) => taskSourceRole(task) === "architecture");
  if (author?.lastRawText) {
    try {
      return parseStationResult(author.lastRawText, ArchitectureContractSchema);
    } catch {
      // Architecture authors often write the contract file instead of echoing it.
    }
  }
  if (!state.cwd) {
    return null;
  }
  try {
    const raw = await readFile(
      path.join(state.cwd, ".openfactory", "architecture-contract.v1.json"),
      "utf8",
    );
    return ArchitectureContractSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function isModuleWriter(stationId: string): boolean {
  return stationId.startsWith("station_implementation_");
}

function isUnexpandedParallelPlaceholder(state: RunState, task: TaskRecord): boolean {
  return (
    state.plan.executionStrategy?.kind === "parallel_modules" &&
    taskSourceRole(task) === "implementation" &&
    task.parallelizable &&
    !isModuleWriter(task.id)
  );
}

function rejectUnexpandedParallelPlaceholder(state: RunState, task: TaskRecord): void {
  if (task.status !== "queued" && task.status !== "started") return;
  task.lastRawText = JSON.stringify({
    ok: false,
    code: "parallel_expansion_unproven",
    message:
      "Parallel implementation cannot start until a renewed Architecture contract passes review and expands into disjoint modules.",
  });
  failTask(state, task);
}

function writeScopesFor(
  task: TaskRecord,
  architecture: ArchitectureContractV1 | null,
): string[] | undefined {
  if (!architecture || !isModuleWriter(task.id)) {
    return undefined;
  }
  const suffix = task.id.slice("station_implementation_".length);
  const module = architecture.modules.find((item) => sanitizeModuleId(item.id) === suffix);
  return module?.writeScopes;
}

function moduleBriefFor(
  task: TaskRecord,
  architecture: ArchitectureContractV1 | null,
): string | undefined {
  if (!architecture || !isModuleWriter(task.id)) {
    return undefined;
  }
  const suffix = task.id.slice("station_implementation_".length);
  const module = architecture.modules.find((item) => sanitizeModuleId(item.id) === suffix);
  if (!module) {
    return undefined;
  }
  return [
    `This station is module ${module.id}.`,
    `Responsibility: ${module.responsibility}.`,
    `Interfaces: ${module.interfaces.join(", ")}.`,
    `Acceptance: ${module.acceptanceChecks.join("; ")}.`,
  ].join(" ");
}

function failTask(state: RunState, task: TaskRecord): void {
  setStatus(state, task, "failed");
  for (const blocked of blockedBy(state, task.id)) {
    if (
      blocked.status === "queued" ||
      blocked.status === "accepted" ||
      blocked.status === "waiting"
    ) {
      setStatus(state, blocked, "canceled");
    }
  }
  state.persist();
  dispatchReady(state);
}

/**
 * The handoff ledger: every station before this one in plan order, plus any
 * upstream station listed later, never a station that depends on this one.
 */
function earlierStationsFor(state: RunState, task: TaskRecord): EarlierStation[] {
  const index = state.tasks.indexOf(task);
  return state.tasks
    .filter(
      (candidate, candidateIndex) =>
        candidate !== task &&
        (dependsOnTransitively(state, task, candidate.id) ||
          (candidateIndex < index && !dependsOnTransitively(state, candidate, task.id))),
    )
    .map((candidate) => {
      const role = taskSourceRole(candidate);
      const facts = receiptFacts(candidate.lastRawText);
      const stateWord: EarlierStation["state"] =
        candidate.status === "completed"
          ? "finished"
          : candidate.status === "failed"
            ? "failed"
            : candidate.status === "canceled"
              ? "canceled"
              : "running";
      const leaves = stationLeaves(role);
      return {
        stationId: candidate.id,
        role,
        ...(candidate.name ? { name: candidate.name } : {}),
        state: stateWord,
        ...(stateWord === "failed" && facts.reason ? { reason: facts.reason } : {}),
        ...(stateWord === "finished" && facts.verdict ? { verdict: facts.verdict } : {}),
        ...(stateWord === "finished" && facts.summary ? { summary: facts.summary } : {}),
        ...(leaves.length > 0 ? { leaves } : {}),
      };
    });
}

function reviewsOutputFor(state: RunState, task: TaskRecord): string | null {
  const station = state.plan.stations.find((item) => item.stationId === task.id);
  return station?.reviewsOutput ?? null;
}

function authorStationFor(
  state: RunState,
  task: TaskRecord,
): FactoryPlan["stations"][number] | undefined {
  const output = reviewsOutputFor(state, task);
  if (!output) {
    return undefined;
  }
  return state.plan.stations.find((item) => item.role === output);
}

function recordedAuthorIdentity(
  assembly: FactoryAssemblyV1,
  author: FactoryPlan["stations"][number],
  authorTask: TaskRecord | undefined,
): { provider: string; independenceClass: string } {
  const resolved = authorTask?.resolvedBinding;
  const provider = recordedProvider(resolved?.provider, authorTask?.provider, author.provider);
  if (provider.startsWith("pi/") || provider.startsWith("factory-goose/")) {
    const canonical = bindingIndependenceClass(provider, assembly.resolvedProviderClasses);
    const recorded =
      resolved?.independenceClass ?? authorTask?.independenceClass ?? author.independenceClass;
    return {
      provider,
      independenceClass: canonical && recorded === canonical ? canonical : "unknown",
    };
  }
  return {
    provider,
    independenceClass:
      recordedClass(resolved?.independenceClass) ??
      recordedClass(authorTask?.independenceClass) ??
      recordedClass(author.independenceClass) ??
      recordedClass(
        bindingIndependenceClass(provider, assembly.resolvedProviderClasses) ?? undefined,
      ) ??
      "unknown",
  };
}

function recordedProvider(...candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    if (candidate && candidate !== "unknown") {
      return candidate;
    }
  }
  return "unknown";
}

function recordedClass(value: string | undefined): string | undefined {
  return value && value !== "unknown" ? value : undefined;
}

function reviewIndependenceFor(
  state: RunState,
  task: TaskRecord,
): "prefer_different" | "require_different" | undefined {
  if (!reviewsOutputFor(state, task)) {
    return undefined;
  }
  return resolveReviewIndependenceRequirement(state.assembly, state.plan) ?? undefined;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const VERDICT_WORD = /^(bounce|reject|rejected|changes_requested|block|accept|pass)$/i;

function reviewExplicitlyAccepted(rawText: string | undefined): boolean {
  if (!rawText) return false;
  if (reviewRejected(rawText)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return false;
  }
  if (!isJsonObject(parsed)) return false;
  const accepted = [parsed.verdict, parsed.status, parsed.decision].some(
    (value) => value === "accept" || value === "pass" || value === "approved",
  );
  return accepted;
}

function reviewRejected(rawText: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return false;
  }
  if (!isJsonObject(parsed)) {
    return false;
  }
  if (
    [parsed.verdict, parsed.status, parsed.decision].some(
      (value) =>
        value === "reject" ||
        value === "rejected" ||
        value === "changes_requested" ||
        value === "block" ||
        value === "blocked",
    )
  ) {
    return true;
  }
  if (parsed.safe_to_start_parallel_writers === false) {
    return true;
  }
  return Array.isArray(parsed.blocking) && parsed.blocking.length > 0;
}

function bounceEmptyWriter(state: RunState, task: TaskRecord, rawText: string): boolean {
  if (task.authority !== "write") {
    return false;
  }
  const payload = emptyGenerationPayload(rawText);
  if (!payload) {
    return false;
  }
  if (limitReached(task.attempts, executionLimits(state.assembly).maxGenerationsPerRole)) {
    return false;
  }
  const discarded = listedPaths(payload.discarded);
  const allowed = listedPaths(payload.writeScopes);
  task.resumeNote = [
    "You wrote no in-scope product files in this working directory.",
    discarded.length > 0 ? `Discarded out-of-scope writes: ${discarded.join(", ")}.` : "",
    allowed.length > 0 ? `Write only these paths: ${allowed.join(", ")}.` : "",
    "This working directory is this module. Sibling modules land later at Integration.",
    "The JSON object is a receipt after those files exist, not a substitute.",
  ]
    .filter(Boolean)
    .join(" ");
  task.freshSession = true;
  setStatus(state, task, "queued");
  return true;
}

function bounceFailedStation(state: RunState, task: TaskRecord, rawText: string): boolean {
  if (taskSourceRole(task) === "documentation") {
    return false;
  }
  const code = failureCode(rawText);
  if (
    code?.startsWith("station_recovery_") ||
    code === "station_task_limit_reached" ||
    code === "native_goal_settlement_unconfirmed" ||
    code === "station_worker_cleanup_uncertain" ||
    code === "managed_pi_uncertain" ||
    code === "station_process_crash" ||
    code === "host_update_required" ||
    code === "waiting_for_provider" ||
    failureCode(rawText) === "host_verification_request_exhausted" ||
    failureCode(rawText) === "incomplete_station_contract" ||
    failureCode(rawText) === "incomplete_handoff"
  ) {
    return false;
  }
  if (limitReached(task.attempts, executionLimits(state.assembly).maxGenerationsPerRole)) {
    return false;
  }
  const file = failureFile(rawText, taskSourceRole(task));
  task.resumeNote = [
    `The last attempt failed before a verdict: ${receiptFacts(rawText).reason ?? failureCode(rawText) ?? "no reason was recorded"}`,
    file ? `Rewrite ${file} before your receipt.` : "",
    "Start again from the captured product. Do not expand scope.",
    keptReviewFindings(task.resumeNote),
  ]
    .filter(Boolean)
    .join("\n");
  task.freshSession = true;
  setStatus(state, task, "queued");
  return true;
}

const REVIEW_FINDINGS_MARKER = "A reviewer sent this back.";

/** A retry note replaces the previous one; the reviewer's findings must survive it. */
function keptReviewFindings(note: string | undefined): string {
  const at = note?.indexOf(REVIEW_FINDINGS_MARKER) ?? -1;
  return note && at >= 0 ? note.slice(at).trim() : "";
}

/** The workspace file a failure names, or the role's own contract when that contract went stale. */
function failureFile(rawText: string, role: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed)) return null;
  if (typeof parsed.file === "string" && parsed.file.trim()) return parsed.file.trim();
  return parsed.code === "stale_contract" ? (STATION_CONTRACT_FILES[role] ?? null) : null;
}

function incompleteStationResumeNote(task: TaskRecord, rawText: string): string {
  let message = "The station did not finish its receipt. Continue from the preserved partial work.";
  try {
    const parsed = JSON.parse(extractJsonObject(rawText)) as { message?: unknown };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      message = parsed.message.trim();
    }
  } catch {
    // Keep the stable wording.
  }
  return [message, keptReviewFindings(task.resumeNote)].filter(Boolean).join("\n");
}

function failureCode(rawText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || typeof parsed.code !== "string" || parsed.code.length === 0) {
    return null;
  }
  return parsed.code;
}

function listedPaths(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function emptyGenerationPayload(rawText: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || parsed.code !== "empty_generation") {
    return null;
  }
  return parsed;
}

function emptyGenerationFailed(rawText: string): boolean {
  return emptyGenerationPayload(rawText) !== null;
}

/** Failures that must drop leftover writer worktrees/sessions on Retry restore. */
function needsFreshSessionOnRestore(rawText: string): boolean {
  return emptyGenerationFailed(rawText) || failureCode(rawText) === "incomplete_handoff";
}

function reviewGate(
  state: RunState,
  task: TaskRecord,
  rawText: string,
): "pass" | "bounce" | "fail" | "environment_blocked" {
  const output = reviewsOutputFor(state, task);
  if (!output || !reviewRejected(rawText)) {
    return "pass";
  }
  const author = state.tasks.find((item) => item.role === output);
  if (!author) {
    return "pass";
  }
  const environmentBlock = reviewEnvironmentBlockDetail(rawText);
  if (environmentBlock) {
    state.reviewEvents.push({
      authorRole: author.role,
      reviewerRole: task.role,
      reviewerStationId: task.id,
      reviewerGeneration: task.generation,
      outcome: "environment_blocked",
      summary: environmentBlock,
      generation: author.generation,
    });
    return "environment_blocked";
  }
  const summary = reviewSummary(rawText, author.provider, state.cwd);
  if (limitReached(author.attempts, executionLimits(state.assembly).maxGenerationsPerRole)) {
    state.reviewEvents.push({
      authorRole: author.role,
      reviewerRole: task.role,
      reviewerStationId: task.id,
      reviewerGeneration: task.generation,
      outcome: "exhausted",
      summary,
      generation: author.generation,
    });
    return "fail";
  }
  state.reviewEvents.push({
    authorRole: author.role,
    reviewerRole: task.role,
    reviewerStationId: task.id,
    reviewerGeneration: task.generation,
    outcome: "bounce",
    summary,
    generation: author.generation,
  });
  author.resumeNote = `A reviewer sent this back. Fix the blocking findings. Do not expand scope.\n${rawText.trim()}`;
  author.freshSession = true;
  task.resumeNote =
    "The author revised after your last review. Check the new output against the same bar.";
  task.freshSession = true;
  setStatus(state, author, "queued");
  setStatus(state, task, "queued");
  return "bounce";
}

/**
 * Reconstruct an exhausted product-review rejection from a checkpoint when no
 * live engine event remains. Old checkpoints deliberately return null: their
 * raw receipt cannot prove it belongs to the task's current engine generation.
 */
export function exhaustedReviewFromCheckpoint(
  checkpoint: NativeCheckpoint,
): ExhaustedReviewCheckpointFinding | null {
  const reviewers = checkpoint.tasks.filter((task) => {
    if (
      task.status !== "failed" ||
      task.lastResultGeneration !== task.generation ||
      !task.lastRawText ||
      reviewEnvironmentBlockDetail(task.lastRawText) ||
      !reviewRejected(task.lastRawText)
    ) {
      return false;
    }
    return checkpoint.plan.stations.some(
      (station) => station.stationId === task.id && Boolean(station.reviewsOutput),
    );
  });
  for (const reviewerPlan of checkpoint.plan.stations) {
    const reviewer = reviewers.find((task) => task.id === reviewerPlan.stationId);
    const reviewedRole = reviewerPlan.reviewsOutput;
    const rawText = reviewer?.lastRawText;
    if (!reviewer || !reviewedRole || !rawText) continue;
    const authors = checkpoint.plan.stations.filter(
      (station) => station.role === reviewedRole && reviewer.dependsOn.includes(station.stationId),
    );
    if (authors.length !== 1) continue;
    const authorPlan = authors[0];
    if (!authorPlan) continue;
    const author = checkpoint.tasks.find((task) => task.id === authorPlan.stationId);
    if (
      !author ||
      author.status !== "completed" ||
      !limitReached(author.attempts, executionLimits(checkpoint.assembly).maxGenerationsPerRole)
    ) {
      continue;
    }
    return {
      reviewerStationId: reviewer.id,
      authorStationId: author.id,
      detail: reviewSummary(rawText, author.provider, checkpoint.cwd),
    };
  }
  return null;
}

function reviewEnvironmentBlockDetail(rawText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return null;
  }
  if (!isJsonObject(parsed) || !Array.isArray(parsed.blocking) || parsed.blocking.length === 0) {
    return null;
  }
  if (
    (Array.isArray(parsed.findings) && parsed.findings.length > 0) ||
    parsed.safe_to_start_parallel_writers === false ||
    (Array.isArray(parsed.intentCheck) &&
      parsed.intentCheck.some(
        (item) =>
          isJsonObject(item) &&
          (item.verifyCanFail === false || item.approachCovers === false || item.covers === false),
      ))
  ) {
    return null;
  }
  const environmentOnly = parsed.blocking.every(isVerificationEnvironmentBlock);
  if (!environmentOnly) {
    return null;
  }
  return (
    reviewFindingTexts(parsed).join("; ") ||
    "Independent browser verification is unavailable in this environment."
  );
}

function reviewSummary(rawText: string, authorProvider?: string, cwd?: string): string {
  const named = (detail: string) =>
    formatNamedMiss({
      authorProvider,
      cwd: cwd && cwd.length > 0 ? cwd : undefined,
      detail,
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(rawText));
  } catch {
    return named("Reviewer rejected the maker output.");
  }
  if (!isJsonObject(parsed)) {
    return named("Reviewer rejected the maker output.");
  }
  const findings = reviewFindingTexts(parsed);
  if (findings.length > 0) {
    return named(findings.join("; "));
  }
  const fallback =
    (typeof parsed.reason === "string" && parsed.reason.trim()) ||
    (typeof parsed.summary === "string" && parsed.summary.trim()) ||
    "";
  if (fallback.length === 0 || VERDICT_WORD.test(fallback)) {
    return named("Reviewer rejected the maker output.");
  }
  return named(fallback);
}

function reviewFindingTexts(parsed: Record<string, unknown>): string[] {
  const collected: string[] = [];
  for (const value of [parsed.blocking, parsed.findings]) {
    if (!Array.isArray(value)) {
      continue;
    }
    for (const item of value) {
      const text = findingText(item);
      if (text) {
        collected.push(text);
      }
    }
  }
  if (Array.isArray(parsed.intentCheck)) {
    for (const item of parsed.intentCheck) {
      if (!isJsonObject(item)) {
        continue;
      }
      const failed =
        item.verifyCanFail === false || item.approachCovers === false || item.covers === false;
      if (!failed) {
        continue;
      }
      const text = findingText(item);
      if (text) {
        collected.push(text);
      }
    }
  }
  return collected;
}

function findingText(item: unknown): string | null {
  if (typeof item === "string") {
    const trimmed = item.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!isJsonObject(item)) {
    return null;
  }
  let text: string | null = null;
  for (const key of [
    "issue",
    "finding",
    "message",
    "text",
    "title",
    "summary",
    "reason",
    "why",
    "unmetIntent",
    "detail",
    "whatWouldClearIt",
  ]) {
    const value = item[key];
    if (typeof value === "string" && value.trim().length > 0) {
      text = value.trim();
      break;
    }
  }
  if (!text) {
    return null;
  }
  const hostRaw = item.host ?? item.makerHost;
  const host = typeof hostRaw === "string" ? hostRaw.trim() : "";
  if (
    (host === "Claude" || host === "Codex" || host === "Cursor") &&
    !/^(Claude|Codex|Cursor|Maker) missed\b/i.test(text)
  ) {
    return `${host} missed ${text}`;
  }
  return text;
}

function blockedBy(state: RunState, stationId: string): TaskRecord[] {
  return state.tasks.filter((task) => dependsOnTransitively(state, task, stationId));
}

function dependsOnTransitively(state: RunState, task: TaskRecord, stationId: string): boolean {
  const seen = new Set<string>();
  const stack = [...task.dependsOn];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current)) {
      continue;
    }
    if (current === stationId) {
      return true;
    }
    seen.add(current);
    const parent = state.tasks.find((item) => item.id === current);
    if (parent) {
      stack.push(...parent.dependsOn);
    }
  }
  return false;
}

function followController(parent: AbortSignal): AbortController {
  const child = new AbortController();
  if (parent.aborted) {
    child.abort();
    return child;
  }
  parent.addEventListener("abort", () => child.abort(), { once: true });
  return child;
}

export function createEngineContext(
  executor: StationExecutor,
  ports?: { artifacts?: EngineContext["artifacts"]; knowledge?: EngineContext["knowledge"] },
): EngineContext {
  return {
    executor,
    artifacts: ports?.artifacts ?? unusedArtifacts(),
    knowledge: ports?.knowledge ?? unusedKnowledge(),
  };
}

function unusedArtifacts(): EngineContext["artifacts"] {
  return {
    async openGenerationWorktree() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not open worktrees");
    },
    async capture() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not capture artifacts");
    },
    async promote() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not promote artifacts");
    },
    async openCheckerWorktree() {
      throw new NativeEngineError(
        "unused_port",
        "native.v1 dispatch does not open checker worktrees",
      );
    },
    async verifyUnchanged() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not verify artifacts");
    },
    async verifyFinalCheckerUnchanged() {
      throw new NativeEngineError(
        "unused_port",
        "native.v1 dispatch does not verify final Checker artifacts",
      );
    },
    async verifyWriterOutputUnchanged() {
      throw new NativeEngineError(
        "unused_port",
        "native.v1 dispatch does not verify writer output",
      );
    },
    async applyCommits() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not apply commits");
    },
    async syncWorkingTree() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not sync working trees");
    },
    async listCaptures() {
      return [];
    },
    async disposeFactory() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not dispose artifacts");
    },
  };
}

function unusedKnowledge(): EngineContext["knowledge"] {
  return {
    async generate() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not generate knowledge");
    },
    async list() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not list knowledge");
    },
    async read() {
      throw new NativeEngineError("unused_port", "native.v1 dispatch does not read knowledge");
    },
  };
}
