import type { FactoryAssemblyV1, FactoryEvent, FactoryPlan } from "./contracts.shared";
import type { StationRecoveryDeadline, StationTiming } from "./engine/native-checkpoint.shared";
import type {
  ManagedPiAttempt,
  ManagedPiAttemptReservation,
  ManagedPiGoalState,
} from "./engine/managed-pi-attempt.shared";
import type { ProviderExhaustion } from "./harness/failure-class.shared";
import type { FactoryId, ProviderModelRef } from "./ids.shared";
import type { FactoryRunContract } from "./execution/run-contract.shared";

export interface EngineStart {
  factoryId: FactoryId;
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
  goal?: string;
  cwd?: string;
  intentDigest?: string;
  runContract?: FactoryRunContract;
  customDependenciesByStation?: Readonly<Record<string, readonly string[]>>;
}

export interface EngineRestore {
  factoryId: FactoryId;
  epoch: number;
}

export interface EngineContext {
  executor: StationExecutor;
  artifacts: GitArtifactStore;
  knowledge: KnowledgeProvider;
}

export interface WorkflowSnapshot {
  factoryId: FactoryId;
  revision: number;
  tasks: Array<{
    id: string;
    status: string;
    dependsOn: string[];
    resolvedBinding?: ResolvedStationBinding;
    timing?: StationTiming;
  }>;
}

export interface WorkflowCommand {
  id: string;
  expectedRevision: number;
  kind: string;
  stationId?: string;
  expectedGeneration?: number;
  text?: string;
  provider?: ProviderModelRef;
  independenceClass?: string;
  requestDigest?: string;
  timeoutMs?: number;
}

export interface WorkflowResult {
  engineFacts: string[];
  managedPiFailure?: string;
}

/** A station may only use this when the engine offers a strict checkpoint writer. */
export interface ManagedPiJournal {
  prepareHandoff(
    attemptId: string,
    input: import("./engine/managed-pi-attempt.shared").ManagedPiHandoffInput,
    failure: import("./engine/managed-pi-attempt.shared").ManagedPiHandoffFailure,
  ): Promise<ManagedPiAttempt>;
  pausedHandoff(attemptId: string, state: ManagedPiGoalState): Promise<ManagedPiAttempt>;
  confirmedHandoff(
    attemptId: string,
    receipt: import("./engine/managed-pi-attempt.shared").ManagedPiHandoffContinuation,
  ): Promise<ManagedPiAttempt>;
  reserve(input: ManagedPiAttemptReservation): Promise<ManagedPiAttempt>;
  created(attemptId: string, agentId: string, goal: ManagedPiGoalState): Promise<ManagedPiAttempt>;
  prepareTurn(
    attemptId: string,
    dispatchId: string,
    promptDigest: string,
  ): Promise<ManagedPiAttempt>;
  admitted(attemptId: string, dispatchId: string, turnId: string): Promise<ManagedPiAttempt>;
  settled(attemptId: string, dispatchId: string, turnId: string): Promise<ManagedPiAttempt>;
  acceptPhase(
    attemptId: string,
    evidenceDigest: string,
    captureCommit: string,
    captureDigest: string,
  ): Promise<ManagedPiAttempt>;
  completedPhase(attemptId: string, state: ManagedPiGoalState): Promise<ManagedPiAttempt>;
}

export interface WorkflowRunHandle {
  snapshot(): WorkflowSnapshot;
  command(command: WorkflowCommand): Promise<void>;
  readonly done: Promise<WorkflowResult>;
  dispose(): Promise<void>;
}

export interface WorkflowEngine {
  readonly id: string;
  readonly version: string;
  start(input: EngineStart, context: EngineContext): Promise<WorkflowRunHandle>;
  restore(input: EngineRestore, context: EngineContext): Promise<WorkflowRunHandle>;
}

export type StationGoalScope =
  | "station"
  | "app_maker"
  | "app_checker_phase_1"
  | "app_checker_phase_2";

/** One row of the handoff ledger a station sees. Serializable; paths are workspace-relative. */
export interface EarlierStation {
  stationId: string;
  role: string;
  name?: string;
  state: "finished" | "failed" | "canceled" | "running";
  /** Why a failed station did not finish. */
  reason?: string;
  /** Receipt verdict: ok, accept, reject, or contract. */
  verdict?: string;
  summary?: string;
  /** Contract file and docs pages this role leaves. */
  leaves?: string[];
  /** Files its captured tree changed. */
  changed?: string[];
  /** Expected paths not present in the receiving station's workspace. */
  missing?: string[];
}

export interface StationRunRequest {
  /** Original station deadline, retained across provider changes and cold restore. */
  recoveryDeadline?: StationRecoveryDeadline;
  /** Persisted engine allowance; provider switches cannot replenish it. */
  recoveryParentAttempts?: { limit: number; used: number } | { kind: "unbounded" };
  /** Captured owner limits; absence means this station's existing host deadline/attempt policy. */
  recoveryConstraints?: import("@openkals/plugin/server").RecoveryConstraints;
  managedPiJournal?: ManagedPiJournal;
  /** Internal, live-only continuation of the same Factory-owned Pi goal. */
  managedPiContinuationId?: string;
  /** Live engine authorization to continue an acknowledged attempt with no admitted turns. */
  managedPiRecoveryAttemptId?: string;
  managedPiCheckerFinalSource?: NonNullable<ManagedPiAttempt["checkerFinalSource"]>;
  stationId: string;
  /** Current engine attempt. Handoff receipts are fenced to this generation. */
  targetTaskGeneration?: number;
  /** Completed prerequisite attempts; serializable graph topology, not a callback. */
  contextDependencies?: Array<{
    sourceStationId: string;
    sourceRole: string;
    sourceGeneration: number;
    /** Provider generation that named this station's captured Git ref, if known. */
    sourceProviderGeneration?: number;
    /** Canonical JSON identity of this completed source result, when available. */
    sourceResultDigest?: string;
  }>;
  /** Named bytes verified in this station's cwd before the initial prompt is sent. */
  contextHandoffNote?: string;
  /** Every earlier station in the plan, in plan order; rendered as the "Earlier stations" block. */
  earlierStations?: EarlierStation[];
  skillId: string;
  provider: string;
  providerPin?: "preferred" | "required";
  prompt: string;
  outputSchema: Record<string, unknown>;
  factoryId?: string;
  cwd?: string;
  parentAgentId?: string;
  role?: string;
  sourceRole?: string;
  name?: string;
  /** The station's person ("Kai"), shown before its name in the agent's tab title. */
  displayName?: string;
  instructions?: string;
  authority?: "read" | "network_read" | "write" | "verify";
  independenceClass?: string;
  authorIndependenceClass?: string;
  authorProvider?: string;
  authorStationId?: string;
  authorGeneration?: number;
  authorHost?: string;
  runContract?: {
    contractId: string;
    revision: number;
    stationId: string;
    generation: number;
    requestId: string;
  };
  /** Reviewer selection policy derived from the accepted author's execution identity. */
  reviewIndependence?: "prefer_different" | "require_different";
  timeoutMs?: number;
  repairAgentId?: string;
  /** Exact execution generation required when resuming a bounded repair on an existing agent. */
  repairAgentGeneration?: number;
  freshSession?: boolean;
  commandId?: string;
  goal?: string;
  /** Runtime-owned station phase. Never derive this from skill or resume prose. */
  goalScope?: StationGoalScope;
  /** Canonical digest of the server-approved intent. Stations must not derive this from file bytes. */
  intentDigest?: string;
  resumeNote?: string;
  writeScopes?: string[];
  moduleBrief?: string;
  /**
   * Current canonical Implementation task IDs required to assemble an Integration workspace.
   * This is membership topology; named artifact application follows the architecture integration order.
   */
  integrationWriterStationIds?: string[];
}

/**
 * The provider identity accepted for a completed station attempt. This is
 * execution evidence, not the provider assignment that was proposed in a plan.
 */
export interface ResolvedStationBinding {
  provider: ProviderModelRef;
  independenceClass: string;
  agentId: string;
  generation: number;
}

export type StationOutcome = "completed" | "incomplete" | "blocked" | "quota" | "failed";

export interface StationRunResult {
  stationId: string;
  rawText: string;
  /**
   * The station's semantic result. `exitStatus` remains the executor lifecycle
   * signal used for cancellation and compatibility; engine decisions use this
   * discriminant.
   */
  outcome: StationOutcome;
  exitStatus: "completed" | "failed" | "canceled";
  agentId?: string;
  generation?: number;
  binding?: string;
  resolvedBinding?: ResolvedStationBinding;
  secondPass?: boolean;
  usage?: { inputTokens: number | null; outputTokens: number | null };
  failureCategory?: string;
  providerFailure?: ProviderExhaustion;
  managedPiFailure?: string;
  /** Internal callback; only hashes and artifact identities enter the checkpoint. */
  managedPi?: {
    attemptId: string;
    artifactCommit?: string;
    artifactDigest?: string;
    /** Validate that all saved turns reached the normal result gate before capture. */
    assertResultReady?(): void;
    completeGoal(input: {
      goalId: string;
      generation: number;
      expectedRevision: number;
      commandId: string;
      status: "completed";
    }): Promise<ManagedPiGoalState>;
    /** Called only after the acknowledged completion has been checkpointed. */
    onConfirmed?(): void;
  };
  /** Internal evidence fence for a non-Pi final Checker after a Pi first phase. */
  managedPiHandoff?: {
    source: NonNullable<ManagedPiAttempt["checkerFinalSource"]>;
    onAccepted(): void;
  };
}

export interface StationSteerRequest {
  stationId: string;
  agentId: string;
  text: string;
  commandId: string;
}

export interface StationPauseCheckpointRequest {
  stationId: string;
  generation: number;
  timeoutMs: number;
}

export interface StationPauseCheckpointReceipt {
  writerCount: number;
  artifactCommit: string | null;
  artifactDigest: string | null;
}

export interface SteerReceipt {
  commandId: string;
  accepted: boolean;
}

export type ManagedPiRecoveryRequest =
  | { attempt: ManagedPiAttempt; status: "active" | "paused" | "completed" | "completion_pending" }
  | { attempt: ManagedPiAttempt; status: "handoff_completed"; binding: ResolvedStationBinding }
  | { attempt: ManagedPiAttempt; status: "handoff_pending" };

export interface StationExecutor {
  /** Host-verified reattachment only; never creates or dispatches a replacement turn. */
  recoverManagedPiAttempts?(
    requests: readonly ManagedPiRecoveryRequest[],
  ): Promise<readonly ManagedPiAttempt[] | void>;
  /** Original host directory, available only after successful managed recovery preflight. */
  managedPiRecoveryDirectory?(attemptId: string): string | null;
  /** Acknowledge the durably recorded resume command; never dispatch a turn here. */
  resumeManagedPiAttempt?(attempt: ManagedPiAttempt): Promise<ManagedPiGoalState>;
  /** Reconcile the saved completion command for an already accepted result; never dispatch work. */
  completeManagedPiAttempt?(attempt: ManagedPiAttempt): Promise<ManagedPiGoalState>;
  run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult>;
  steer(request: StationSteerRequest): Promise<SteerReceipt>;
  agentForStation?(stationId: string): string | undefined;
  checkpointForPause?(
    request: StationPauseCheckpointRequest,
  ): Promise<StationPauseCheckpointReceipt>;
}

export interface GitArtifactStore {
  openGenerationWorktree(input: {
    factoryId: FactoryId;
    generationId: string;
    base?: string;
  }): Promise<{ cwd: string }>;
  capture(input: {
    cwd: string;
    revision: string;
    factoryId?: FactoryId;
    writeScopes?: string[];
    verifyStable?: boolean;
  }): Promise<{ commit: string; digest: string }>;
  /**
   * `undefined` replaces the ref unconditionally, `null` creates it or confirms an exact
   * same-commit replay, and a commit SHA performs compare-and-swap against that exact value.
   */
  promote(input: { commit: string; branch: string; expectedOld?: string | null }): Promise<void>;
  openCheckerWorktree(artifact: { commit: string }): Promise<{ cwd: string }>;
  verifyUnchanged(input: { cwd: string; digest: string }): Promise<{ unchanged: boolean }>;
  verifyFinalCheckerUnchanged(input: {
    cwd: string;
    digest: string;
  }): Promise<{ unchanged: boolean }>;
  verifyWriterOutputUnchanged(input: {
    cwd: string;
    digest: string;
  }): Promise<{ unchanged: boolean }>;
  applyCommits(input: { cwd: string; commits: string[] }): Promise<void>;
  /** Call only after station writers are quiescent; displaced product state is recoverable. */
  syncWorkingTree(input: { cwd: string; commit: string }): Promise<void>;
  listCaptures(factoryId: FactoryId): Promise<Array<{ revision: string; commit: string }>>;
  disposeFactory(factoryId: string): Promise<void>;
}

export interface KnowledgeProvider {
  generate(input: { cwd: string }, signal: AbortSignal): Promise<{ revision: string }>;
  list(input: { cwd: string }): Promise<Array<{ path: string }>>;
  read(input: { path: string }): Promise<{ body: string }>;
}

export interface RecoveryStore {
  append(event: FactoryEvent): Promise<void>;
  writeSnapshot(snapshot: unknown): Promise<void>;
  load(factoryId: string): Promise<unknown | null>;
  quarantine(input: { path: string; digest: string }): Promise<{ receiptId: string }>;
}

export interface ProjectEvidenceScanner {
  scan(input: { cwd: string }): Promise<{ files: string[] }>;
}

export interface WorkingAppProver {
  prove(input: WorkingAppProofInput): Promise<WorkingAppProof>;
}

export interface WorkingAppProofInput {
  cwd: string;
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  readyUrl: string | null;
  /** A bounded alternate readiness URL for an inferred, missing /health route. */
  fallbackReadyUrl?: string | null;
  timeoutMs: number;
  pageUrl?: string | null;
}

export interface WorkingAppProof {
  crashed: boolean;
  ready: boolean;
  exitCode: number | null;
  signal: string | null;
  httpStatus: number | null;
  pageStatus: number | null;
  pageBody: string | null;
  screenshotPng: Buffer | null;
  /** The URL path that actually returned the successful readiness response. */
  primaryPath?: string | null;
}

export function createEngineRegistry(
  engines: Record<string, () => WorkflowEngine>,
): (id: string) => WorkflowEngine {
  return function createWorkflowEngine(id: string): WorkflowEngine {
    const create = engines[id];
    if (!create) {
      throw new Error(`Unknown workflow engine: ${id}`);
    }
    return create();
  };
}
