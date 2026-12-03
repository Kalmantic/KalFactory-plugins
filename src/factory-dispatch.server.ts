import { planManagedPiRecovery } from "./engine/managed-pi-recovery.server";
import {
  LastStationProviderIssueSchema,
  type LastStationProviderIssue,
} from "./provider-retry.shared";
import { loadMachineSettings } from "./harness/machine-instances.server";
import type {
  FactoryAgentAccess,
  FactoryThinkingDefault,
} from "./harness/machine-instances.shared";
import { bindingIndependenceClass } from "./harness/provider-binding-identity.shared";
import { reviewReadyBranch } from "./recovery/review-branch.shared";
import { verifyOwnedReviewWorkspace } from "./recovery/owned-review-workspace.server";
import type {
  PendingDispatchLease,
  PreparedDispatchResource,
} from "./execution/pending-dispatch.server";
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { openKalsApi } from "@openkals/client";
import type {
  EngineFact,
  FactoryAssemblyV1,
  FactoryPlan,
  FactoryStatus,
  RunnableHandoffReceipt,
} from "./contracts.shared";
import { EngineFactSchema, stationSourceRole } from "./contracts.shared";
import {
  createEngineContext,
  detachNativeEngineRun,
  createNativeWorkflowEngine,
  nativeCheckpointReviewVerdicts,
  nativeReviewAssurance,
  nativeCheckpointReviewState,
  nativeReviewEvents,
  nativeReviewGatesSatisfied,
  nativeReviewVerdicts,
  nativeTaskGeneration,
  recordNativeStationStall,
  type NativeCheckpoint,
  type NativeReviewEvent,
} from "./engine/native-engine.server";
import {
  prepareIndependentReviewRetry,
  type IndependentReviewRetryRequest,
  validateIndependentReviewRetryCapture,
} from "./engine/independent-review-retry.server";
import {
  loadNativeCheckpoint,
  inspectNativeCheckpoint,
  persistNativeCheckpointSync,
  persistNativeCheckpointDurablySync,
} from "./engine/native-checkpoint-io.server";
import type { StationTiming } from "./engine/native-checkpoint.shared";
import type { AgentHost } from "./execution/agent-host.shared";
import {
  createBoundStationExecutor,
  readStoredStationCaptures,
  type BoundStationExecutor,
  type HostBrowserVerificationService,
} from "./execution/bound-executor.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { resolveStartCommand } from "./execution/start-command.server";
import { runLaunchPrep } from "./execution/launch-prep.server";
import { freePort } from "./execution/free-port.server";
import {
  advertisedFactoryModeId,
  resolveProviderModeIds,
  type ResolvedModeIds,
} from "./execution/mode-ids.server";
import { createOpenKalsStationExecutor } from "./execution/openkals-station.server";
import { createContextHandoffRecorder } from "./execution/context-handoffs.server";
import {
  assertRunContractMatchesPlan,
  factoryRunContractDigest,
  type FactoryRunContract,
} from "./execution/run-contract.shared";
import { readFactoryRunContract } from "./execution/run-contract.server";
import { proveWorkingApp } from "./execution/prove-working-app.server";
import { resolveProviderThinkingCatalog } from "./execution/thinking-options.server";
import type { FactoryService } from "./factory-service.server";
import {
  archivedRestartDecision,
  exhaustedReviewDecision,
  knowledgeGapDecision,
  modesMissingDecision,
  paidDependencyDecision,
  damagedIntentDecision,
  legacyIntentReviewDecision,
  mismatchedIntentDecision,
  managedPiRecoveryDecision,
  stationFailedDecision,
  waitingForProviderDecision,
} from "./governor/decisions.shared";
import { scanDependencies } from "./governor/dependency-policy.server";
import { judgeDelivery } from "./governor/delivery-judge.server";
import {
  emitGovernorPlan,
  emitGovernorRecovery,
  governorRecoveryPool,
} from "./governor/governor-agent.server";
import type { ProviderExhaustion } from "./harness/failure-class.shared";
import {
  loadProviderCapabilities,
  checkpointBindings,
  runProviderClasses,
  withBindingCapabilities,
} from "./harness/provider-capabilities.server";
import { createProviderHealthTracker } from "./harness/provider-health.server";
import { uniqueBindings } from "./harness/factory-pool.shared";
import { exhaustedBindingsFromAutomaticSwitches } from "./harness/automatic-provider-switch.shared";
import {
  rebindCheckpointTasksToLive,
  rebindFactoryDispatchToLiveCatalog,
  validateRuntimePlanTranslation,
} from "./harness/live-factory-rebind.shared";
import { stationsYouSwitched } from "./factory-station-switch-receipts.server";
import { eligibleFactoryBindings, observedCatalogBindings } from "./harness/provider-quota.shared";
import {
  loadHostProviderCatalog,
  loadHostProviderUsage,
  loadRecoveryBindings,
} from "./templates/providers.server";
import {
  thinkingOptionForBinding,
  type CatalogThinkingModel,
} from "./harness/thinking-option.shared";
import type { FactoryId, ProviderModelRef } from "./ids.shared";
import { createOpenWikiProvider } from "./knowledge/openwiki.server";
import type { LoadedPack } from "./packs/pack-io.server";
import type {
  GitArtifactStore,
  KnowledgeProvider,
  WorkflowEngine,
  WorkflowRunHandle,
  StationExecutor,
  ResolvedStationBinding,
} from "./ports.shared";
import {
  applyOverlay,
  emptyReceipts,
  receiptsFromCompletedRoles,
  type FloorOverlay,
} from "./projections/floor-overlay.shared";
import { writeFactoryRunReport, writeFloorOverlay } from "./projections/floor-overlay-io.server";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import {
  builderNodes,
  customDependenciesByStation,
  normalizeCustomEdges,
  planFingerprint,
  withoutSystemEdges,
} from "./builder/graph.shared";
import { activeBuilderCommandId, loadActiveBuilderGraph } from "./builder/graph-io.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import { replicateFactoryRemote } from "./recovery/git-remote.server";
import { archiveFactoryAgents } from "./execution/archive-factory-agents.server";
import { formatNamedMiss } from "./packs/product-look-gate.server";
import { reviewCapturedUi, reviewProductLook } from "./packs/visual-review.shared";
import { extractJsonObject } from "./policy/structured-result.shared";
import { docsEvidence } from "./projections/docs-evidence.server";
import { materializeVisibleFactoryDocs } from "./knowledge/visible-docs.server";
import { materializeHostScenarioEvidence } from "./execution/host-scenario-presentation.server";
import { APP_MAKER_CHECKER_PROFILE } from "./execution/app-maker-checker-verification.server";
import {
  prepareAppMakerCheckerRetryCheckpoint,
  prepareOptionalHostBrowserRetryCheckpoint,
} from "./execution/app-maker-checker-retry.server";
import {
  inspectApprovedIntent,
  loadApprovedIntent,
  materializeApprovedIntent,
  type ApprovedIntentV1,
} from "./execution/approved-intent.server";
import {
  validateApprovedAppHostBrowserVerification,
  validateRequiredHostBrowserVerification,
  validateStampedHostBrowserVerification,
  type HostBrowserVerificationResult,
} from "./execution/host-browser-verification.server";
import type { HostBrowserEvidenceStore } from "./execution/host-browser-evidence-store.server";
import { stagedDocumentProvenanceExpectation } from "./intake/brief-provenance.server";
import { deliveredChanges, stationSkillFiles } from "./execution/delivered-changes.server";
import { checkpointTestRun } from "./execution/checkpoint-test-run.server";
import {
  readSealedProductCapture,
  validateSealedProductCapture,
  validateSealedProductCaptureReference,
} from "./execution/sealed-artifact-verification.server";
import {
  readStrictHostReproofDecision,
  startCommandDigest,
  type HostReproofDecision,
} from "./readiness-recovery.server";
import { actualReviewAssuranceSatisfiesPlan } from "./policy/review-independence.shared";
import {
  FactoryRunReportSchema,
  buildRunReport,
  refreshProductLookEvidence,
  RUN_REPORT_RELATIVE,
  runReportRelative,
  type FactoryRunReport,
  type PageProof,
  type VerifiedProductLookEvidence,
  type HostScenarioEvidence,
  type RunChangedFiles,
  type RunSkillFile,
  type RunTestRun,
  hostTestRun,
  refreshHostEvidence,
  enrichRunGateOutcomes,
} from "./projections/run-report.shared";

export interface DispatchSession {
  factoryId: FactoryId;
  overlay: FloorOverlay;
  handle: WorkflowRunHandle;
  engine: WorkflowEngine;
  bound: BoundStationExecutor;
  artifacts: GitArtifactStore;
  finished: Promise<void>;
  plan: FactoryPlan;
  cwd: string;
  goal: string;
  abandoned?: boolean;
  settled?: boolean;
  preservationFailed?: boolean;
  productLookEvidence?: VerifiedProductLookEvidence;
  hostScenarioEvidence?: HostScenarioEvidence[];
  /** The run's diff for the last capture, worked out when the overlay is sealed. */
  changedFiles?: RunChangedFiles;
  /** Skill files stations wrote, worked out with the run's diff for the same capture. */
  skillFiles?: { commit: string | null; files: RunSkillFile[] | null };
  /** The host's test run from the accepted host checks; null when they run no tests. */
  testRun?: RunTestRun | null;
  checkpointRoot: string;
  approvedIntent?: ApprovedIntentV1;
}

export type TerminalFailureProjection =
  | { kind: "review_exhausted"; detail: string }
  | { kind: "waiting_for_provider"; detail: string }
  | { kind: "station_failed"; detail: string };

const MAX_PROJECTED_FAILURE_TEXT = 320;

type FailedTaskForProjection = {
  id: string;
  status: string;
  generation: number | null;
  lastRawText?: string;
};

function boundedFailureText(value: string): string {
  const normalized = value
    // Diagnostics become a single UI line; strip terminal control characters.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= MAX_PROJECTED_FAILURE_TEXT) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_PROJECTED_FAILURE_TEXT - 1).trimEnd()}…`;
}

function structuredTaskFailure(
  task: FailedTaskForProjection,
): { code: string; message: string } | null {
  if (task.status !== "failed" || !task.lastRawText) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(task.lastRawText));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.ok !== false ||
    typeof record.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,79}$/.test(record.code) ||
    typeof record.message !== "string"
  ) {
    return null;
  }
  const message = boundedFailureText(record.message);
  return message.length > 0 ? { code: record.code, message } : null;
}

/**
 * A native review event only lives for the current engine handle. An exhausted
 * review also terminalizes its matching reviewer task, so pairing those facts
 * keeps an old or unrelated executor error from changing the recovery action.
 */
export function projectTerminalFailure(input: {
  plan: FactoryPlan;
  tasks: ReadonlyArray<FailedTaskForProjection>;
  reviewEvents: readonly NativeReviewEvent[];
  lastError: { code: string; message: string; providerFailure?: ProviderExhaustion } | null;
  fallbackDetail: string;
}): TerminalFailureProjection {
  const terminalReviewTasks = new Map(
    input.tasks
      .filter((task) => task.status === "failed")
      .filter((task) =>
        input.plan.stations.some(
          (station) => station.stationId === task.id && Boolean(station.reviewsOutput),
        ),
      )
      .map((task) => [task.id, task.generation]),
  );
  const exhausted = [...input.reviewEvents]
    .reverse()
    .find(
      (event) =>
        event.outcome === "exhausted" &&
        terminalReviewTasks.get(event.reviewerStationId) === event.reviewerGeneration,
    );
  if (exhausted) {
    return { kind: "review_exhausted", detail: exhausted.summary };
  }
  const environmentBlocked = [...input.reviewEvents]
    .reverse()
    .find(
      (event) =>
        event.outcome === "environment_blocked" &&
        terminalReviewTasks.get(event.reviewerStationId) === event.reviewerGeneration,
    );
  if (environmentBlocked) {
    return { kind: "station_failed", detail: environmentBlocked.summary };
  }
  const structuredFailure = input.tasks
    .filter((task) => task.status === "failed")
    .map((task) => ({ task, failure: structuredTaskFailure(task) }))
    .find((item) => item.failure !== null);
  if (structuredFailure?.failure?.code === "waiting_for_provider") {
    return {
      kind: "waiting_for_provider",
      detail:
        input.lastError?.code === "waiting_for_provider"
          ? input.lastError.message
          : structuredFailure.failure.message,
    };
  }
  if (structuredFailure?.failure) {
    const station = input.plan.stations.find(
      (candidate) => candidate.stationId === structuredFailure.task.id,
    );
    const role = station ? stationSourceRole(station) : structuredFailure.task.id;
    return {
      kind: "station_failed",
      detail: [
        `Station failed: ${role} — ${structuredFailure.failure.code}:`,
        structuredFailure.failure.message,
      ].join(" "),
    };
  }
  if (input.lastError?.code === "waiting_for_provider") {
    return { kind: "waiting_for_provider", detail: input.lastError.message };
  }
  if (input.tasks.some((task) => task.status === "failed")) {
    return { kind: "station_failed", detail: input.fallbackDetail };
  }
  return { kind: "station_failed", detail: input.lastError?.message ?? input.fallbackDetail };
}

export type TerminalDeliveryProjection =
  | { kind: "failure"; roles: string[]; failure: TerminalFailureProjection }
  | { kind: "canceled"; roles: string[]; detail: string }
  | { kind: "continue" };

/**
 * Selects the terminal delivery branch from the live task statuses and the
 * checkpoint diagnostics persisted at the same engine revision. A checkpoint
 * from another Factory or revision may not contribute raw provider output.
 */
export function projectTerminalDelivery(input: {
  plan: FactoryPlan;
  factoryId: string;
  liveRevision: number;
  liveTasks: ReadonlyArray<{ id: string; status: string; generation?: number | null }>;
  checkpoint: {
    factoryId: string;
    revision: number;
    tasks: ReadonlyArray<FailedTaskForProjection>;
  } | null;
  reviewEvents: readonly NativeReviewEvent[];
  lastError: { code: string; message: string; providerFailure?: ProviderExhaustion } | null;
}): TerminalDeliveryProjection {
  const failedRoles = new Set(
    input.plan.stations
      .filter((station) =>
        input.liveTasks.some((task) => task.id === station.stationId && task.status === "failed"),
      )
      .map((station) => stationSourceRole(station)),
  );
  const canceledRoles = new Set(
    input.plan.stations
      .filter((station) =>
        input.liveTasks.some((task) => task.id === station.stationId && task.status === "canceled"),
      )
      .map((station) => stationSourceRole(station)),
  );
  const productBlocked = [...failedRoles].filter(
    (role) => role !== "documentation" && role !== "handoff",
  );
  const productCanceled = [...canceledRoles].filter(
    (role) => role !== "documentation" && role !== "handoff",
  );
  if (productBlocked.length === 0 && productCanceled.length > 0) {
    return {
      kind: "canceled",
      roles: productCanceled,
      detail: `The Factory stopped before completing: ${productCanceled.join(", ")}.`,
    };
  }
  if (productBlocked.length === 0) {
    return { kind: "continue" };
  }
  const checkpointTasks =
    input.checkpoint?.factoryId === input.factoryId &&
    input.checkpoint.revision === input.liveRevision
      ? input.checkpoint.tasks
      : [];
  // Live state decides terminal status. A checkpoint can only contribute a
  // diagnostic to the exact failed station generation it persisted.
  const tasks = input.liveTasks.map((liveTask) => {
    const checkpointTask =
      liveTask.status === "failed" && liveTask.generation != null
        ? checkpointTasks.find(
            (candidate) =>
              candidate.id === liveTask.id &&
              candidate.status === "failed" &&
              candidate.generation === liveTask.generation,
          )
        : undefined;
    return {
      id: liveTask.id,
      status: liveTask.status,
      generation: liveTask.generation ?? null,
      lastRawText: checkpointTask?.lastRawText,
    };
  });
  return {
    kind: "failure",
    roles: productBlocked,
    failure: projectTerminalFailure({
      plan: input.plan,
      tasks,
      reviewEvents: input.reviewEvents,
      lastError: input.lastError,
      fallbackDetail: `Station failed: ${productBlocked.join(", ")}`,
    }),
  };
}

/** Internal pending ownership, not a workflow/SDK seam. Phases are resources,
 * opened, stopping, then either strict cleanup or one-way attached handoff.
 * The runtime attempt remains the sole owner; this record retains its exact
 * executor/dispose promises and never joins that attempt's own completion. */
export interface PendingDispatchResources {
  readonly resource: PreparedDispatchResource;
  readonly transferred: boolean;
  readonly completionAdmission: Promise<boolean>;
  setBound(bound: BoundStationExecutor): StationExecutor;
  setEngine(engine: WorkflowEngine): undefined;
  onOpened(session: DispatchSession): undefined;
}
export function createPendingDispatchResources(input: {
  factoryId: FactoryId;
  artifacts: GitArtifactStore;
  lease?: PendingDispatchLease;
  onPendingStopped?: (session: DispatchSession) => Promise<void>;
}): PendingDispatchResources {
  const { artifacts } = input;
  let admitCompletion!: (allowed: boolean) => void;
  const completionAdmission = new Promise<boolean>((resolve) => {
    admitCompletion = resolve;
  });
  if (!input.lease) admitCompletion(true);
  // One prepared owner covers restore awaits and the synchronous engine-open gap.
  let bound: BoundStationExecutor | undefined;
  let session: DispatchSession | undefined, engine: WorkflowEngine | undefined;
  let transferred = !input.lease,
    stopped = false,
    stoppedSnapshot: ReturnType<WorkflowRunHandle["snapshot"]> | undefined;
  let capture: ReturnType<BoundStationExecutor["captureStoppedWrites"]> | undefined;
  let disposal: Promise<void> | undefined, cleanup: Promise<void> | undefined;
  let captureFailed = false,
    disposalFailed = false,
    cleanupFailed = false;
  const executions = new Set<Promise<unknown>>();
  const prepared: PreparedDispatchResource = {
    stop(deadline) {
      if (transferred) return;
      // Denial is terminal and precedes every capture/detach side effect.
      admitCompletion(false);
      if (stopped && !cleanupFailed) return;
      const retry = stopped;
      if (retry) {
        cleanup = undefined;
        cleanupFailed = false;
      }
      stopped = true;
      if (session) {
        session.abandoned = true;
        session.preservationFailed = true;
        stoppedSnapshot = session.handle.snapshot();
      }
      // Capture admission precedes synchronous abort/detach, as in attached Stop.
      if (!capture || captureFailed) {
        captureFailed = false;
        capture = bound
          ? bound!.captureStoppedWrites(Math.max(0, deadline - Date.now()))
          : Promise.resolve({ writerCount: 0, artifactCommit: null, artifactDigest: null });
        void capture.catch(() => {
          captureFailed = true;
        });
      }
      if (engine) detachNativeEngineRun(engine, input.factoryId);
      if (session && (!disposal || disposalFailed)) {
        disposalFailed = false;
        disposal = session.handle.dispose();
        void disposal.catch(() => {
          disposalFailed = true;
        });
      }
    },
    cleanup() {
      if (transferred) return Promise.resolve();
      if (!stopped) prepared.stop(Date.now() + 10_000);
      cleanup ??= (async () => {
        const captured = await capture!;
        if (disposal) await disposal;
        // Admission is revoked first. Retain every original read/write run, not
        // just writer capture or engine.done, before deleting its worktrees.
        let count = -1;
        while (count !== executions.size) {
          count = executions.size;
          await Promise.all(executions);
        }
        if (session && stoppedSnapshot) {
          session.overlay = {
            ...stoppedOverlayFromCheckpoint(stoppedSnapshot, session.overlay),
            artifactCommit: captured.artifactCommit ?? session.overlay.artifactCommit,
          };
          await input.onPendingStopped?.(session);
        }
        await artifacts.disposeFactory(input.factoryId);
        if (session) session.preservationFailed = false;
      })();
      void cleanup.catch(() => {
        cleanupFailed = true;
      });
      return cleanup;
    },
    transfer() {
      if (stopped) return;
      transferred = true;
      executions.clear();
      admitCompletion(true);
    },
  };
  input.lease?.registerPrepared(prepared);
  const executor: StationExecutor = {
    run(request, signal) {
      if (signal.aborted || (!transferred && stopped))
        return Promise.resolve({
          stationId: request.stationId,
          rawText: "",
          exitStatus: "canceled",
          outcome: "blocked",
        });
      if (!transferred) input.lease?.assertActive();
      const operation = bound!.run(request, signal).then((result) => {
        const binding = result.resolvedBinding?.provider ?? result.binding;
        const provider = binding?.includes("/") ? binding.slice(0, binding.indexOf("/")) : null;
        // Sending a turn, starting an agent, or success on another provider is
        // not evidence that the provider which reported auth failure recovered.
        if (
          result.exitStatus === "completed" &&
          session &&
          !session.abandoned &&
          !signal.aborted &&
          session.overlay.lastStationProviderIssue?.providerId &&
          provider === session.overlay.lastStationProviderIssue.providerId
        ) {
          session.overlay = { ...session.overlay, lastStationProviderIssue: null };
        }
        return result;
      });
      if (!transferred) {
        executions.add(operation);
        void operation.catch(() => undefined);
      }
      return operation;
    },
    steer: (request) => bound!.steer(request),
    agentForStation: (id) => bound!.agentForStation?.(id),
    async recoverManagedPiAttempts(requests) {
      if (!transferred) input.lease?.assertActive();
      if (stopped || !bound?.recoverManagedPiAttempts)
        throw new Error("Pi recovery is unavailable");
      const operation = bound.recoverManagedPiAttempts(requests);
      if (!transferred) executions.add(operation);
      const verified = await operation;
      if (stopped) throw new Error("Factory stopped during Pi recovery");
      if (!transferred) input.lease?.assertActive();
      return verified;
    },
    async completeManagedPiAttempt(attempt) {
      if (!transferred) input.lease?.assertActive();
      if (stopped || !bound?.completeManagedPiAttempt)
        throw new Error("Pi completion recovery is unavailable");
      const operation = bound.completeManagedPiAttempt(attempt);
      if (!transferred) executions.add(operation);
      const goal = await operation;
      if (stopped) throw new Error("Factory stopped during Pi completion recovery");
      if (!transferred) input.lease?.assertActive();
      return goal;
    },
    async resumeManagedPiAttempt(attempt) {
      if (!transferred) input.lease?.assertActive();
      if (stopped || !bound?.resumeManagedPiAttempt) throw new Error("Pi resume is unavailable");
      const operation = bound.resumeManagedPiAttempt(attempt);
      if (!transferred) executions.add(operation);
      const goal = await operation;
      if (stopped) throw new Error("Factory stopped during Pi resume");
      if (!transferred) input.lease?.assertActive();
      return goal;
    },
    checkpointForPause: (request) => bound!.checkpointForPause!(request),
  };
  return {
    resource: prepared,
    completionAdmission,
    get transferred() {
      return transferred;
    },
    setBound(value: BoundStationExecutor): StationExecutor {
      bound = value;
      return executor;
    },
    setEngine(value: WorkflowEngine): undefined {
      engine = value;
      return undefined;
    },
    onOpened(value: DispatchSession): undefined {
      session = value;
      if (stopped) {
        session.abandoned = true;
        session.preservationFailed = true;
        stoppedSnapshot = session.handle.snapshot();
        if (engine) detachNativeEngineRun(engine, input.factoryId);
        if (!disposal) {
          disposal = session.handle.dispose();
          void disposal.catch(() => {
            disposalFailed = true;
          });
        }
      }
      return undefined;
    },
  };
}

export function assertDispatchRunContract(
  receipt: { contractId: string; digest: string },
  contract: FactoryRunContract | null,
  plan: FactoryPlan | null,
): FactoryRunContract {
  if (!contract) throw new Error("The sealed Factory run contract is missing.");
  if (
    contract.contractId !== receipt.contractId ||
    factoryRunContractDigest(contract) !== receipt.digest
  ) {
    throw new Error("The sealed Factory run contract does not match its ledger receipt.");
  }
  if (plan) assertRunContractMatchesPlan(contract, plan);
  return contract;
}

export async function startDispatch(input: {
  lease?: PendingDispatchLease;
  onPendingStopped?: (session: DispatchSession) => Promise<void>;
  service: FactoryService;
  factoryId: FactoryId;
  cwd: string;
  host: AgentHost;
  pack: LoadedPack;
  openkals?: openKalsApi;
  knowledge?: KnowledgeProvider;
  stationTimeoutMs?: number;
  hostBrowserVerification?: HostBrowserVerificationService;
  skipLiveModes?: boolean;
  restore?: boolean;
  independentReviewRetry?: IndependentReviewRetryRequest;
  lastStationProviderIssue?: LastStationProviderIssue | null;
  /** The run stopped to wait for a provider; the runtime decides whether to retry by itself. */
  onWaitingForProvider?: (failure: ProviderExhaustion | undefined) => void;
  /** The stall watch nudged a silent station, or moved it on. */
  onStationStalled?: (event: { stationId: string; binding: string; nudged: boolean }) => void;
}): Promise<DispatchSession | { overlay: FloorOverlay }> {
  const preparation = async <T>(operation: () => Promise<T>): Promise<T> => {
    input.lease?.assertActive();
    try {
      return await operation();
    } finally {
      input.lease?.assertActive();
    }
  };
  input.lease?.assertActive();
  const ledger = await preparation(() => input.service.ledger(input.factoryId));
  input.lease?.assertActive();
  if (ledger.status === "archived") throw new Error("Archived Factory cannot dispatch");
  const checkpointRoot = factoryRoot(ledger.gitCommonDir, input.factoryId);
  let runContract: FactoryRunContract | null = null;
  if (ledger.runContract) {
    runContract = await preparation(() => readFactoryRunContract(checkpointRoot));
    assertDispatchRunContract(ledger.runContract, runContract, ledger.plan ?? null);
  }
  const checkpointInspection = await preparation(() => inspectNativeCheckpoint(checkpointRoot));
  const delivered =
    ledger.status === "verified" ||
    ledger.status === "verified_with_gaps" ||
    ledger.status === "delivered_single_path";
  if (
    checkpointInspection.kind === "invalid" ||
    checkpointInspection.kind === "incompatible" ||
    checkpointInspection.kind === "managed_checkpoint_missing"
  ) {
    const detail =
      "The Factory checkpoint cannot be safely read. Its previous work and running processes need review before this Factory can continue.";
    if (!delivered)
      await preparation(() =>
        input.service.updateStatus(input.factoryId, "needs_attention", "checkpoint_unreadable"),
      );
    return { overlay: { error: detail, pendingDecision: stationFailedDecision(detail) } };
  }
  const diskCheckpoint =
    checkpointInspection.kind === "valid" ? checkpointInspection.checkpoint : null;
  let managedPiRecoveryInvalid = false;
  if (diskCheckpoint?.managedPiAttempts?.length) {
    try {
      planManagedPiRecovery(diskCheckpoint);
    } catch {
      managedPiRecoveryInvalid = true;
    }
  }
  if (managedPiRecoveryInvalid) {
    const detail =
      "This Pi goal was interrupted, and the previous process cannot be proven stopped. Manual recovery is required before this Factory can run again.";
    if (!delivered)
      await preparation(() =>
        input.service.updateStatus(
          input.factoryId,
          "needs_attention",
          "managed_pi_recovery_required",
        ),
      );
    return { overlay: { error: detail, pendingDecision: managedPiRecoveryDecision(detail) } };
  }
  if (input.pack.pack.completion.primaryOutcome === "review_ready_change") {
    try {
      if (!ledger.reviewWorkspaceOwnership) throw new Error("Missing ownership proof");
      await preparation(() =>
        verifyOwnedReviewWorkspace({ cwd: input.cwd, ownership: ledger.reviewWorkspaceOwnership! }),
      );
    } catch {
      input.lease?.assertActive();
      const detail =
        "Factory cannot verify an isolated workspace for this review. Start a new review run to protect the original project files.";
      await preparation(() =>
        input.service.updateStatus(
          input.factoryId,
          "needs_attention",
          "review_workspace_unverified",
        ),
      );
      return { overlay: { error: detail, pendingDecision: stationFailedDecision(detail) } };
    }
  }
  if (!ledger.plan) {
    return { overlay: { error: "No accepted plan to dispatch" } };
  }
  const requiredHostBrowserEvidence = ledger.plan.hostBrowserEvidence === "required";
  const waitForProviderTranslation = async (detail: string) => {
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "waiting_for_provider", "provider_preflight"),
    );
    const decision = waitingForProviderDecision({
      category: "model_unavailable",
      detail,
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    return { overlay: { error: decision.question, pendingDecision: decision } };
  };
  let approvedIntent: ApprovedIntentV1 | undefined;
  if (
    input.pack.pack.id === APP_MAKER_CHECKER_PROFILE ||
    input.pack.pack.id === "pull-request-shaped.v1" ||
    requiredHostBrowserEvidence
  ) {
    const inspected = await preparation(() =>
      inspectApprovedIntent({ cwd: input.cwd, factoryId: input.factoryId }),
    );
    if (inspected.kind !== "ok") {
      const overlay =
        inspected.kind === "missing"
          ? {
              error: legacyIntentReviewDecision().whyNow,
              pendingDecision: legacyIntentReviewDecision(),
            }
          : inspected.kind === "damaged"
            ? {
                error: damagedIntentDecision(inspected.message).whyNow,
                pendingDecision: damagedIntentDecision(inspected.message),
              }
            : {
                error: mismatchedIntentDecision(inspected.message).whyNow,
                pendingDecision: mismatchedIntentDecision(inspected.message),
              };
      await preparation(() =>
        input.service.updateStatus(
          input.factoryId,
          "needs_attention",
          inspected.kind === "missing"
            ? "approved_intent_required"
            : inspected.kind === "damaged"
              ? "approved_intent_damaged"
              : "approved_intent_mismatched",
        ),
      );
      return { overlay };
    }
    approvedIntent = inspected.record;
    await preparation(() =>
      materializeApprovedIntent({ cwd: input.cwd, approved: inspected.record }),
    );
  }
  if (input.openkals && !ledger.executionWorkspaceId) {
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "needs_attention", "execution_workspace_missing"),
    );
    return {
      overlay: {
        error:
          "This Factory is not bound to its openKals workspace. Reopen it from the project workspace and retry.",
      },
    };
  }
  if (
    !input.restore &&
    (ledger.status === "waiting_for_provider" ||
      ledger.plan.resolvedAssurance === "waiting_for_provider")
  ) {
    return {
      overlay: {
        error: waitingForProviderDecision().question,
        pendingDecision: waitingForProviderDecision(),
      },
    };
  }

  let assembly = ledger.assembly;
  let formedPlan = ledger.plan;
  const liveModes = await preparation(() => maybeResolveModes(input, assembly, input.cwd));
  if (liveModes && "missing" in liveModes) {
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "needs_attention", "modes_missing"),
    );
    return {
      overlay: {
        error: modesMissingDecision(liveModes.missing).question,
        pendingDecision: modesMissingDecision(liveModes.missing),
      },
    };
  }

  input.lease?.assertActive();
  const artifacts = await createGitArtifactStore({ repoRoot: input.cwd });
  const preparedOwner = createPendingDispatchResources({
    factoryId: input.factoryId,
    artifacts,
    lease: input.lease,
    onPendingStopped: input.onPendingStopped,
  });
  input.lease?.assertActive();
  const knowledge = input.knowledge ?? createOpenWikiProvider();
  const live = liveModes && !("missing" in liveModes) ? liveModes : undefined;
  const thinking = await preparation(() => maybeResolveThinking(input, assembly, input.cwd));
  let capabilities = withBindingCapabilities(
    loadProviderCapabilities(),
    assembly.resolvedProviderClasses,
  );
  const health = createProviderHealthTracker({
    cooldownMs: assembly.failover.providerCooldownSeconds * 1000,
  });
  let catalogBindings: ReturnType<typeof observedCatalogBindings> = null;
  if (input.openkals && !input.skipLiveModes) {
    const catalog = await preparation(() =>
      loadHostProviderCatalog(input.openkals, {
        cwd: input.cwd,
        supportedProviderIds: capabilities.map((provider) => provider.id),
      }),
    );
    const usage = await preparation(() => loadHostProviderUsage(input.openkals));
    catalogBindings = observedCatalogBindings(catalog);
    capabilities = withBindingCapabilities(loadProviderCapabilities(), {
      ...assembly.resolvedProviderClasses,
      ...catalog.bindingClasses,
    });
    assembly = {
      ...assembly,
      resolvedProviderClasses: { ...assembly.resolvedProviderClasses, ...catalog.bindingClasses },
    };
    const frozenPool = assembly.providerPool;
    // A reviewed selection is exact launch authority. Dynamic default
    // translation belongs to explicit Retry, never fresh or restored dispatch.
    const rebound = assembly.providerSelection
      ? { assembly, plan: formedPlan }
      : rebindFactoryDispatchToLiveCatalog({
          assembly,
          plan: formedPlan,
          catalogBindings,
          catalogDefaultBindings: catalog.defaultBindings,
        });
    if (
      !input.restore &&
      !validateRuntimePlanTranslation(
        formedPlan,
        rebound.plan,
        ledger.assembly.resolvedProviderClasses,
      )
    ) {
      return waitForProviderTranslation(
        "The available providers cannot preserve the approved assurance boundary.",
      );
    }
    assembly = rebound.assembly;
    formedPlan = runContract ? formedPlan : rebound.plan;
    const eligible = eligibleFactoryBindings({
      pool: assembly.providerPool,
      catalogBindings,
      usage,
    });
    if (
      assembly.providerSelection &&
      formedPlan.stations.some(
        (station) =>
          !eligible.bindings.includes(station.provider) ||
          bindingIndependenceClass(station.provider, assembly.resolvedProviderClasses) !==
            station.independenceClass,
      )
    ) {
      return waitForProviderTranslation(
        "A reviewed provider model changed before dispatch. Review the Factory brief again before starting.",
      );
    }
    if (eligible.bindings.length === 0) {
      await preparation(() =>
        input.service.updateStatus(input.factoryId, "waiting_for_provider", "provider_preflight"),
      );
      const decision = waitingForProviderDecision(
        eligible.quotaExhausted
          ? {
              category: "quota",
              detail: "The provider usage limit was reached.",
              retryAt: null,
              retryHint: null,
              attempts: [],
            }
          : catalogBindings
            ? {
                category: "model_unavailable",
                detail: "The selected model is not available for this provider account.",
                retryAt: null,
                retryHint: null,
                attempts: [],
              }
            : undefined,
      );
      return { overlay: { error: decision.question, pendingDecision: decision } };
    }
    for (const binding of uniqueBindings([...frozenPool, ...assembly.providerPool])) {
      if (!eligible.bindings.includes(binding)) {
        health.observeFailure({
          binding,
          independenceClass: "unknown",
          category: "model_unavailable",
          source: "snapshot",
          evidenceRef: "provider_preflight",
        });
      }
    }
  }
  const governed =
    input.restore || formedPlan.templateOrigin
      ? null
      : await preparation(() =>
          emitGovernorPlan({
            lease: input.lease,
            host: input.host,
            factoryId: input.factoryId,
            cwd: input.cwd,
            workspaceId: ledger.executionWorkspaceId ?? undefined,
            assembly,
            pack: input.pack.pack,
            goal: ledger.goal,
            formed: formedPlan,
            timeoutMs: input.skipLiveModes ? 5_000 : 60_000,
            pool: assembly.providerPool,
            health,
            capabilities,
            maxProviderAttempts: assembly.failover.maxProviderAttemptsPerStation,
            modeIdFor: (binding) => modeFor(binding, "read", assembly, live),
            // A sealed contract owns the graph. The Governor still holds the
            // seat, but it cannot rewrite the approved stations.
            sealed: Boolean(runContract),
          }),
        );
  input.lease?.assertActive();
  if (input.restore && !diskCheckpoint) {
    return { overlay: {} };
  }
  const persistCheckpoint = (checkpoint: NativeCheckpoint) => {
    try {
      persistNativeCheckpointSync(checkpointRoot, checkpoint);
    } catch {
      // Best-effort disk resume. The in-memory map still holds the clone.
    }
  };
  const plan = governed?.plan ?? diskCheckpoint?.plan ?? formedPlan;
  const requiredHostBrowserStationId = requiredHostBrowserEvidence
    ? finalCheckingStation(plan)?.stationId
    : undefined;
  if (requiredHostBrowserEvidence && !requiredHostBrowserStationId) {
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "needs_attention", "host_verification_required"),
    );
    return {
      overlay: {
        error: "This Factory requires Host browser evidence but its plan has no final Checker.",
        pendingDecision: stationFailedDecision(
          "This Factory requires Host browser evidence but its plan has no final Checker.",
        ),
      },
    };
  }
  let customDependencies: Record<string, string[]> | undefined;
  if (runContract) {
    // The sealed contract owns the approved graph, including the builder's
    // own edges. Dispatch never re-reads a mutable builder graph.
    customDependencies = runContract.customDependencies
      ? Object.fromEntries(
          Object.entries(runContract.customDependencies).map(([stationId, edges]) => [
            stationId,
            [...edges],
          ]),
        )
      : undefined;
    if (customDependencies) {
      compileStationGraph(plan.stations, { customDependenciesByStation: customDependencies });
    }
  } else if (!input.restore) {
    const activeBuilderId = activeBuilderCommandId(ledger.commandIds);
    const graph = await preparation(() =>
      loadActiveBuilderGraph(checkpointRoot, ledger.commandIds),
    );
    if (activeBuilderId && !graph) {
      await preparation(() =>
        input.service.updateStatus(input.factoryId, "needs_attention", "builder_graph_missing"),
      );
      return {
        overlay: {
          error: "The saved workflow graph is missing. Reopen Factory Builder to save it.",
        },
      };
    }
    if (graph) {
      const expectedFingerprint = planFingerprint(ledger.packDigest, plan);
      if (graph.factoryId !== input.factoryId || graph.planFingerprint !== expectedFingerprint) {
        await preparation(() =>
          input.service.updateStatus(input.factoryId, "needs_attention", "builder_graph_stale"),
        );
        return {
          overlay: {
            error:
              "The saved workflow no longer matches the Governor plan. Reopen Factory Builder to review it.",
          },
        };
      }
      try {
        const systemEdges = compileStationGraph(plan.stations).flatMap((station) =>
          station.dependsOn.map((from) => ({ from, to: station.id })),
        );
        const customEdges = withoutSystemEdges(
          normalizeCustomEdges(builderNodes(plan), graph.customEdges),
          systemEdges,
        );
        customDependencies = customDependenciesByStation(customEdges);
        compileStationGraph(plan.stations, { customDependenciesByStation: customDependencies });
      } catch (error) {
        await preparation(() =>
          input.service.updateStatus(input.factoryId, "needs_attention", "builder_graph_invalid"),
        );
        return {
          overlay: {
            error: error instanceof Error ? error.message : "The saved workflow graph is invalid.",
          },
        };
      }
    }
  }
  const parentAgentId = governed?.agentId;
  // Settings → Factory: how much every agent may do without asking, and how hard it thinks.
  const machine = await loadMachineSettings();
  // The stall watch runs inside the executor, which exists before the engine it reports to.
  let stallEngine: WorkflowEngine | null = null;
  const contextHandoffRecorder = createContextHandoffRecorder({
    root: checkpointRoot,
    factoryId: input.factoryId,
  });
  const inner = createOpenKalsStationExecutor({
    ...(plan.gamePlanSource ? { gamePlanSource: plan.gamePlanSource } : {}),
    host: input.host,
    capabilities,
    health,
    pool: assembly.providerPool,
    recoveryBindings: (cwd) => loadRecoveryBindings(input.openkals, cwd),
    factoryId: input.factoryId,
    cwd: input.cwd,
    workspaceId: ledger.executionWorkspaceId ?? undefined,
    parentAgentId,
    contextHandoffRecorder,
    maxProviderAttempts: assembly.failover.maxProviderAttemptsPerStation,
    modeIdFor: (binding, authority) =>
      modeFor(binding, authority, assembly, live, machine.agentAccess),
    thinkingOptionIdFor: (binding, role) =>
      thinkingFor(binding, role, thinking, assembly.modelEffort ?? "default", machine.thinking),
    onStall: (event) => {
      if (stallEngine) recordNativeStationStall(stallEngine, input.factoryId, event.stationId);
      input.onStationStalled?.(event);
    },
  });
  const bound = createBoundStationExecutor({
    inner,
    artifacts,
    knowledge,
    pack: input.pack.pack,
    packRoot: input.pack.root,
    factoryId: input.factoryId,
    repoRoot: input.cwd,
    contextHandoffRecorder,
    timeoutMs: input.stationTimeoutMs,
    ...(input.hostBrowserVerification
      ? { hostBrowserVerification: input.hostBrowserVerification }
      : {}),
    ...(approvedIntent ? { approvedIntent } : {}),
    ...(requiredHostBrowserStationId ? { requiredHostBrowserStationId } : {}),
    ...(plan.hostBrowserEvidence ? { hostBrowserEvidence: plan.hostBrowserEvidence } : {}),
  });
  const executor = preparedOwner.setBound(bound);
  input.lease?.assertActive();
  let checkpointForRestore = diskCheckpoint as NativeCheckpoint | null;
  if (checkpointForRestore && catalogBindings) {
    const restoreClasses = runProviderClasses(
      ledger.assembly.resolvedProviderClasses,
      checkpointBindings(checkpointForRestore.tasks),
    );
    const reboundTasks = rebindCheckpointTasksToLive(
      checkpointForRestore.tasks,
      catalogBindings,
      restoreClasses,
    );
    if (
      !validateRuntimePlanTranslation(
        ledger.plan,
        checkpointForRestore.plan,
        restoreClasses,
        reboundTasks,
        stationsYouSwitched(checkpointForRestore, ledger.assembly),
      )
    ) {
      return waitForProviderTranslation(
        "The available providers cannot preserve the approved assurance boundary.",
      );
    }
    checkpointForRestore = {
      ...checkpointForRestore,
      tasks: reboundTasks,
    };
  }
  if (checkpointForRestore) {
    const classes = Object.fromEntries(
      capabilities.map((capability) => [capability.id, capability.independenceClass]),
    );
    for (const binding of exhaustedBindingsFromAutomaticSwitches(checkpointForRestore)) {
      health.observeFailure({
        binding,
        independenceClass: bindingIndependenceClass(binding, classes) ?? "unknown",
        category: "quota",
        source: "snapshot",
        evidenceRef: "automatic_provider_switch",
      });
    }
  }
  let retryCapture: { commit: string; digest: string } | null = null;
  if (checkpointForRestore && input.independentReviewRetry) {
    const prepared = await prepareIndependentReviewRetry({
      checkpoint: checkpointForRestore!,
      request: input.independentReviewRetry,
      artifacts,
      repoRoot: input.cwd,
    });
    input.lease?.assertActive();
    checkpointForRestore = prepared.checkpoint;
    retryCapture = prepared.capture;
    if (prepared.prepared) {
      persistNativeCheckpointSync(checkpointRoot, checkpointForRestore);
    }
  }
  if (checkpointForRestore?.independentReviewRetry && !retryCapture) {
    retryCapture = await preparation(() =>
      validateIndependentReviewRetryCapture({
        checkpoint: checkpointForRestore!,
        artifacts,
        repoRoot: input.cwd,
      }),
    );
  }
  const shouldRestore = Boolean(input.restore && checkpointForRestore);
  if (shouldRestore) {
    await preparation(() => bound!.restoreCaptures());
  }
  const restoredCapture = shouldRestore ? bound!.lastCapture() : null;
  if (
    retryCapture &&
    (!restoredCapture ||
      restoredCapture.commit !== retryCapture.commit ||
      restoredCapture.digest !== retryCapture.digest)
  ) {
    throw new Error(
      "The restored Maker capture does not match the sealed review artifact. Start a new Factory to reprove it.",
    );
  }
  const rejectRestoredHostEvidence = async (detail: string) => {
    const retainedReport = await preparation(() =>
      readExistingRunReportForReproof(input.cwd, input.factoryId),
    );
    const overlay = retainedReport
      ? failedHostEvidenceOverlay({ factoryId: input.factoryId }, retainedReport, [detail])
      : {
          factoryId: input.factoryId,
          productLook: "failed" as const,
          error: detail,
          pendingDecision: stationFailedDecision(detail),
        };
    if (overlay.runReport) {
      await preparation(() =>
        writeFactoryRunReport(input.cwd, overlay.runReport!, input.factoryId),
      );
    }
    overlay.lastStationProviderIssue = input.lastStationProviderIssue;
    await preparation(() => writeFloorOverlay(input.cwd, overlay, input.factoryId));
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "needs_attention", "host_capture_invalid"),
    );
    return { overlay };
  };
  if (checkpointForRestore && restoredCapture && input.pack.pack.id === APP_MAKER_CHECKER_PROFILE) {
    checkpointForRestore = await preparation(() =>
      prepareAppMakerCheckerRetryCheckpoint({
        checkpoint: checkpointForRestore!,
        repoRoot: input.cwd,
        captureDigest: restoredCapture.digest,
        approvedIntent: approvedIntent!,
      }),
    );
  } else if (checkpointForRestore) {
    const restoredHostEvidence = await preparation(() =>
      validateOptionalCheckpointHostBrowserEvidence({
        checkpoint: checkpointForRestore!,
        plan,
        factoryId: input.factoryId,
        required: requiredHostBrowserEvidence,
        ...(approvedIntent ? { approvedIntent } : {}),
        ...(restoredCapture ? { captureDigest: restoredCapture.digest } : {}),
      }),
    );
    if (requiredHostBrowserEvidence && !restoredHostEvidence.ok) {
      return await preparation(() =>
        rejectRestoredHostEvidence(restoredHostEvidence.findings.join("; ")),
      );
    }
    const restoredHostEvidencePresent =
      !restoredHostEvidence.ok || restoredHostEvidence.checks.length > 0;
    if (restoredHostEvidencePresent) {
      const sealedCapture = await preparation(() => readSealedProductCapture(input.cwd));
      if (
        !restoredCapture ||
        !sealedCapture ||
        sealedCapture.commit !== restoredCapture.commit ||
        sealedCapture.digest !== restoredCapture.digest
      ) {
        return await preparation(() =>
          rejectRestoredHostEvidence(
            "The restored Host receipt is not bound to the recorded sealed product capture. Retry from needs-attention after restoring the Factory artifact.",
          ),
        );
      }
      const sealed = await preparation(() =>
        validateSealedProductCaptureReference({
          cwd: input.cwd,
          factoryId: input.factoryId,
          capture: sealedCapture,
        }),
      );
      if (!sealed.ok) return await preparation(() => rejectRestoredHostEvidence(sealed.finding));
    }
    if (restoredCapture) {
      checkpointForRestore = await preparation(() =>
        prepareOptionalHostBrowserRetryCheckpoint({
          checkpoint: checkpointForRestore!,
          captureDigest: restoredCapture.digest,
        }),
      );
    }
  }
  input.lease?.assertActive();
  let session: DispatchSession | undefined;
  // Transfer intentionally releases the setup lease. From then on the attached
  // engine and live session own durable-journal fencing; abandonment remains a
  // hard stop, but the ended setup lease must not reject admitted callbacks.
  const assertManagedPiPersistenceAdmission = () => {
    if (session?.abandoned) {
      throw new Error("Factory session no longer owns managed Pi checkpoint persistence");
    }
    if (!preparedOwner.transferred) input.lease?.assertActive();
  };
  const managedPiAvailable = await preparation(async () => {
    try {
      return (await input.host.supportsManagedPiGoals?.()) === true;
    } catch {
      return false;
    }
  });
  const piGoalNotice =
    !managedPiAvailable && assembly.providerPool.some((binding) => binding.startsWith("pi/"))
      ? "Native Pi goal mode is unavailable. Pi stations will use the existing goal context."
      : null;
  if (!managedPiAvailable && assembly.providerPool.some((binding) => binding.startsWith("pi/"))) {
    console.warn(
      "Factory native Pi goal mode is unavailable for this host or Pi installation; stations will use the existing Pi goal context.",
    );
  }
  const engine = createNativeWorkflowEngine({
    checkpoints: checkpointForRestore
      ? new Map([[input.factoryId, checkpointForRestore]])
      : undefined,
    persistCheckpoint,
    ...(managedPiAvailable
      ? {
          persistManagedPiCheckpoint(checkpoint: NativeCheckpoint) {
            assertManagedPiPersistenceAdmission();
            persistNativeCheckpointDurablySync(checkpointRoot, checkpoint);
            assertManagedPiPersistenceAdmission();
          },
        }
      : {}),
    onRunOpened(handle) {
      session = {
        factoryId: input.factoryId,
        overlay: {
          receipts: emptyReceipts(),
          lastStationProviderIssue: input.lastStationProviderIssue,
          piGoalNotice,
        },
        handle,
        engine: engine!,
        bound: bound!,
        artifacts,
        finished: Promise.resolve(),
        plan,
        cwd: input.cwd,
        goal: ledger.goal,
        settled: false,
        checkpointRoot,
        ...(approvedIntent ? { approvedIntent } : {}),
      };
      preparedOwner.onOpened(session);
      const openedSession = session;
      openedSession.overlay = overlayForSession(session, {
        receipts: emptyReceipts(),
        lastStationProviderIssue: input.lastStationProviderIssue,
        piGoalNotice,
      });
      openedSession.finished = handle.done
        .then(async (result) => {
          if (!(await preparedOwner.completionAdmission) || openedSession.abandoned) {
            return;
          }
          if (result.managedPiFailure) {
            await input.service.updateStatus(
              input.factoryId,
              "needs_attention",
              "managed_pi_checkpoint_uncertain",
            );
            openedSession.overlay = {
              ...openedSession.overlay,
              error: result.managedPiFailure,
              pendingDecision: managedPiRecoveryDecision(result.managedPiFailure),
            };
            return;
          }
          return finishDelivery({
            service: input.service,
            session: openedSession,
            pack: input.pack,
            plan,
            engineFacts: result.engineFacts,
            cwd: input.cwd,
            host: input.host,
            assembly,
            onWaitingForProvider: input.onWaitingForProvider,
          });
        })
        .catch(async (error: unknown) => {
          if (!(await preparedOwner.completionAdmission) || openedSession.abandoned) {
            return;
          }
          try {
            const ledger = await input.service.ledger(input.factoryId);
            if (
              openedSession.abandoned ||
              (!preparedOwner.transferred && input.lease?.signal.aborted)
            )
              return;
            if (ledger.status === "archived") {
              return;
            }
          } catch {
            return;
          }
          openedSession.overlay = {
            ...openedSession.overlay,
            error: error instanceof Error ? error.message : "Factory dispatch failed",
          };
          try {
            await input.service.updateStatus(input.factoryId, "needs_attention", "dispatch_failed");
          } catch {
            // Archive or plugin shutdown can land while the engine is still settling.
          }
        })
        .finally(() => {
          openedSession.settled = true;
        });
      return undefined;
    },
  });
  preparedOwner.setEngine(engine);
  stallEngine = engine;
  const handle = shouldRestore
    ? await preparation(() =>
        engine.restore(
          { factoryId: input.factoryId, epoch: ledger.epoch },
          createEngineContext(executor, { artifacts, knowledge }),
        ),
      )
    : await preparation(() =>
        engine.start(
          {
            factoryId: input.factoryId,
            assembly,
            plan,
            goal: ledger.goal,
            cwd: input.cwd,
            intentDigest: approvedIntent?.digest,
            ...(runContract ? { runContract } : {}),
            customDependenciesByStation: customDependencies,
          },
          createEngineContext(executor, { artifacts, knowledge }),
        ),
      );
  input.lease?.assertActive();
  if (!shouldRestore) {
    await preparation(() =>
      input.service.updateStatus(input.factoryId, "running", "engine_started"),
    );
    input.lease?.assertActive();
  }

  if (!session || session.handle !== handle) throw new Error("Missing prepared engine handle");
  input.lease?.assertActive();
  return session;
}

type CheckpointProgress = {
  revision: number;
  tasks: ReadonlyArray<{
    id: string;
    status: string;
    dependsOn: readonly string[];
    resolvedBinding?: ResolvedStationBinding;
    controlState?: "pausing" | "paused" | null;
    instructions?: string;
    timing?: StationTiming;
  }>;
};

/**
 * The persisted checkpoint is the only activity authority after a session has
 * gone away. Keep its Floor projection identical to a live handle so an
 * explicit retry remains revision-fenced after reopen or host reproof.
 */
export function overlayFromCheckpoint(
  snapshot: CheckpointProgress,
  extra: FloorOverlay = {},
): FloorOverlay {
  return {
    ...extra,
    activityRevision: snapshot.revision,
    // This is a complete checkpoint inventory, including an empty map after a reset.
    // Replacing it prevents cleared/retried stations from inheriting an old author's identity.
    recordedBindings: Object.fromEntries(
      snapshot.tasks.flatMap((task) =>
        task.resolvedBinding ? [[task.id, task.resolvedBinding]] : [],
      ),
    ),
    tasks: snapshot.tasks.map((task) => ({
      id: task.id,
      status: parseFact(task.status),
      dependsOn: [...task.dependsOn],
      ...(task.controlState ? { controlState: task.controlState } : {}),
      ...(task.instructions?.trim() ? { instructions: task.instructions.trim() } : {}),
      ...(task.timing ? { timing: task.timing } : {}),
    })),
    ran: snapshot.tasks
      .filter((task) => task.status === "completed" || task.status === "started")
      .map((task) => task.id),
    activeStationId: extra.activeStationId ?? null,
    steerTarget: extra.steerTarget ?? null,
  };
}

export function overlayFrom(
  handle: WorkflowRunHandle,
  bound: BoundStationExecutor,
  extra: FloorOverlay = {},
): FloorOverlay {
  const snapshot = handle.snapshot();
  const started = snapshot.tasks.find((task) => task.status === "started");
  const agentId = started ? bound.agentForStation?.(started.id) : undefined;
  return {
    ...overlayFromCheckpoint(snapshot, extra),
    activeStationId: started?.id ?? null,
    steerTarget: started && agentId ? { stationId: started.id, agentId } : null,
  };
}

/** Stop changes presentation, not the checkpoint used to resume interrupted work. */
export function stoppedOverlayFromCheckpoint(
  snapshot: CheckpointProgress,
  extra: FloorOverlay = {},
): FloorOverlay {
  const overlay = overlayFromCheckpoint(snapshot, extra);
  return {
    ...overlay,
    tasks: overlay.tasks?.map((task) => ({
      ...task,
      status:
        task.status === "completed" || task.status === "failed" || task.status === "canceled"
          ? task.status
          : "canceled",
    })),
    activeStationId: null,
    steerTarget: null,
  };
}

export function snapshotWithSession(
  snapshot: FactorySnapshot,
  session: DispatchSession | undefined,
): FactorySnapshot {
  if (!session) {
    return snapshot;
  }
  session.overlay = overlayForSession(session, session.overlay);
  return applyOverlay(snapshot, session.overlay);
}

function overlayForSession(
  session: DispatchSession,
  extra: FloorOverlay = {},
  productLookEvidence?: VerifiedProductLookEvidence,
): FloorOverlay {
  const overlay = overlayFrom(session.handle, session.bound, extra);
  overlay.factoryId = session.factoryId;
  overlay.artifactCommit = session.bound.lastCapture()?.commit ?? extra.artifactCommit;
  const charges = new Map(
    session.plan.stations.flatMap((station) => {
      const instructions = station.instructions?.trim();
      return instructions ? ([[station.stationId, instructions]] as const) : [];
    }),
  );
  overlay.tasks = overlay.tasks?.map((task) => {
    const instructions = charges.get(task.id);
    return instructions ? { ...task, instructions } : task;
  });
  const report = buildRunReport({
    plan: session.plan,
    engineTasks: session.handle.snapshot().tasks,
    reviewVerdicts: nativeReviewVerdicts(session.engine, session.factoryId),
    events: nativeReviewEvents(session.engine, session.factoryId).flatMap((event) =>
      event.outcome === "bounce" || event.outcome === "exhausted"
        ? [
            {
              authorRole: event.authorRole,
              reviewerRole: event.reviewerRole,
              outcome: event.outcome,
              summary: event.summary,
              generation: event.generation,
            },
          ]
        : [],
    ),
    receipts: overlay.receipts ?? extra.receipts,
    runnable: overlay.runnable ?? extra.runnable ?? null,
    cwd: session.cwd,
    pageProof: extra.pageProof ?? overlay.pageProof ?? null,
    screenshotCaptured:
      extra.screenshotCaptured ||
      Boolean(extra.screenshotPng?.length) ||
      extra.runReport?.visual.some((item) => item.id === "shot" && Boolean(item.path)) ||
      existsSync(
        path.join(
          session.cwd,
          ".openfactory",
          "artifacts",
          session.bound.lastCapture()?.digest ?? extra.factoryId ?? "unbound",
          "primary.png",
        ),
      ),
    digest: session.bound.lastCapture()?.digest ?? null,
    docs: docsEvidence(session.cwd),
    hostScenarioEvidence: session.hostScenarioEvidence,
    changedFiles:
      session.changedFiles?.commit === session.bound.lastCapture()?.commit
        ? session.changedFiles
        : null,
    ...(session.testRun !== undefined ? { testRun: session.testRun } : {}),
    skillFiles:
      session.skillFiles &&
      session.skillFiles.commit === (session.bound.lastCapture()?.commit ?? null)
        ? session.skillFiles.files
        : null,
  });
  const validatedLook = productLookEvidence ?? session.productLookEvidence;
  overlay.runReport = validatedLook ? refreshProductLookEvidence(report, validatedLook) : report;
  return overlay;
}

async function sealOverlay(
  session: DispatchSession,
  extra: FloorOverlay,
  productLookEvidence?: VerifiedProductLookEvidence,
): Promise<void> {
  session.productLookEvidence = productLookEvidence;
  const captured = session.bound.lastCapture()?.commit;
  const captureDigest = session.bound.lastCapture()?.digest;
  const checkpoint = await loadNativeCheckpoint(session.checkpointRoot);
  if (checkpoint && captureDigest) {
    const testRun = await checkpointTestRun({
      tasks: checkpoint.tasks,
      factoryId: session.factoryId,
      captureDigest,
    });
    if (testRun !== undefined) session.testRun = testRun;
  }
  if (captured && session.changedFiles?.commit !== captured) {
    session.changedFiles = (await deliveredChanges(session.cwd, captured)) ?? undefined;
  }
  const captures = session.bound.stationCaptures?.();
  if (captures && session.skillFiles?.commit !== (captured ?? null)) {
    session.skillFiles = {
      commit: captured ?? null,
      files: await stationSkillFiles({
        repoRoot: session.cwd,
        captures,
        changed: session.changedFiles?.commit === captured ? session.changedFiles : null,
      }),
    };
  }
  session.overlay = overlayForSession(
    session,
    {
      ...extra,
      piGoalNotice:
        extra.piGoalNotice !== undefined ? extra.piGoalNotice : session.overlay.piGoalNotice,
      lastStationProviderIssue:
        extra.lastStationProviderIssue !== undefined
          ? extra.lastStationProviderIssue
          : session.overlay.lastStationProviderIssue,
    },
    productLookEvidence,
  );
  await writeFloorOverlay(session.cwd, session.overlay, session.factoryId);
  const report = session.overlay.runReport;
  if (!report) {
    return;
  }
  const digest = session.bound.lastCapture()?.digest ?? "unbound";
  await persistRunEvidence({
    cwd: session.cwd,
    factoryId: session.factoryId,
    goal: session.goal,
    intent: session.approvedIntent,
    report,
    pageProof: extra.pageProof ?? session.overlay.pageProof ?? null,
    screenshotPng: extra.screenshotPng ?? session.overlay.screenshotPng ?? null,
    runnable: extra.runnable ?? session.overlay.runnable ?? null,
    digest,
  });
}

function hostProductLookEvidence(
  result: HostBrowserVerificationResult,
): VerifiedProductLookEvidence {
  return {
    id: "look",
    title: "Real product look (layout, CSS, and graphics)",
    status: "verified",
    detail: result.receipt.appBaseline
      ? `Trusted host verification validated capture ${result.receipt.captureDigest}, every approved outcome, the app tests and docs, and the rendered product look.`
      : `Trusted host verification validated capture ${result.receipt.captureDigest} and the rendered product look.`,
    path: result.evidence.receipt.path,
  };
}

function failedHostEvidenceOverlay(
  overlay: FloorOverlay,
  report: FactoryRunReport,
  findings: readonly string[],
): FloorOverlay {
  const detail = findings.join("; ");
  const failedLook: FactoryRunReport["visual"][number] = {
    id: "look",
    title: "Real product look (layout, CSS, and graphics)",
    status: "failed",
    detail,
    path: null,
  };
  const visual = [
    ...report.visual.filter((item) => item.id !== "look" && !item.id.startsWith("host:")),
    failedLook,
  ];
  return {
    ...overlay,
    productLook: "failed",
    error: detail,
    pendingDecision: stationFailedDecision(detail),
    runReport: refreshHostEvidence(report, visual, report.docs ?? []),
  };
}

function reportClaimsHostReceipt(report: FactoryRunReport): boolean {
  return report.visual.some((item) => {
    if (item.id !== "look" || item.status !== "verified" || typeof item.path !== "string") {
      return false;
    }
    return path.basename(item.path.trim()) === "receipt.v1.json";
  });
}

function hostReceiptFailureDetail(
  detail: string,
  validation: Awaited<ReturnType<typeof validateOptionalCheckpointHostBrowserEvidence>> | null,
): string {
  if (!validation?.ok) return detail;
  const receiptPaths = [...new Set(validation.checks.map((check) => check.result.receiptPath))];
  return receiptPaths.length === 1 ? `${detail}\nHost receipt: ${receiptPaths[0]}` : detail;
}

const REQUIRED_HOST_BROWSER_EVIDENCE_FINDING =
  "The final Checker accepted this Factory without the required Host browser receipt.";

function finalCheckingStation(plan: FactoryPlan): FactoryPlan["stations"][number] | undefined {
  return plan.stations
    .filter((station) => station.reviewsOutput && stationSourceRole(station) === "checking")
    .at(-1);
}

export async function validateOptionalCheckpointHostBrowserEvidence(input: {
  checkpoint: NativeCheckpoint;
  plan: FactoryPlan;
  factoryId: FactoryId;
  required?: boolean;
  approvedIntent?: ApprovedIntentV1;
  captureDigest?: string;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<
  | {
      ok: true;
      checks: Array<{ checkerStationId: string; result: HostBrowserVerificationResult }>;
    }
  | { ok: false; findings: string[] }
> {
  const verdicts = nativeCheckpointReviewVerdicts(input.checkpoint);
  const checks: Array<{ checkerStationId: string; result: HostBrowserVerificationResult }> = [];
  const checker = finalCheckingStation(input.plan);
  if (checker) {
    if (verdicts[checker.stationId] !== "accept") return { ok: true, checks };
    if (input.required && !input.approvedIntent) {
      return {
        ok: false,
        findings: ["The required Host browser receipt has no current reviewed intent."],
      };
    }
    if (
      input.required &&
      input.approvedIntent &&
      input.checkpoint.intentDigest !== input.approvedIntent.digest
    ) {
      return {
        ok: false,
        findings: ["The required Host browser receipt no longer matches its reviewed intent."],
      };
    }
    if (input.required && !input.captureDigest) {
      return {
        ok: false,
        findings: ["The required Host browser receipt has no valid sealed product capture."],
      };
    }
    const task = input.checkpoint.tasks.find((candidate) => candidate.id === checker.stationId);
    if (!task?.lastRawText) {
      return input.required
        ? { ok: false, findings: [REQUIRED_HOST_BROWSER_EVIDENCE_FINDING] }
        : { ok: true, checks };
    }
    if (input.required && input.approvedIntent && input.captureDigest) {
      const validation = await validateRequiredHostBrowserVerification({
        rawText: task.lastRawText,
        approvedIntent: input.approvedIntent.intent,
        factoryId: input.factoryId,
        stationId: checker.stationId,
        captureDigest: input.captureDigest,
        ...(input.evidenceStore ? { evidenceStore: input.evidenceStore } : {}),
      });
      if (!validation.ok) return validation;
      checks.push({ checkerStationId: checker.stationId, result: validation.result });
    } else {
      const validation = await validateStampedHostBrowserVerification({
        rawText: task.lastRawText,
        factoryId: input.factoryId,
        stationId: checker.stationId,
        ...(input.captureDigest ? { captureDigest: input.captureDigest } : {}),
        ...(input.evidenceStore ? { evidenceStore: input.evidenceStore } : {}),
      });
      if (validation.kind === "invalid") return { ok: false, findings: validation.findings };
      if (validation.kind === "valid") {
        checks.push({ checkerStationId: checker.stationId, result: validation.result });
      }
    }
  }
  if (
    input.required &&
    checker &&
    verdicts[checker.stationId] === "accept" &&
    checks.length === 0
  ) {
    return {
      ok: false,
      findings: [REQUIRED_HOST_BROWSER_EVIDENCE_FINDING],
    };
  }
  return { ok: true, checks };
}

async function validateAppCheckerEvidence(input: {
  session: DispatchSession;
  captureDigest: string;
}): Promise<
  | {
      ok: true;
      checks: Array<{ checkerStationId: string; result: HostBrowserVerificationResult }>;
    }
  | { ok: false; findings: string[] }
> {
  if (!input.session.approvedIntent) {
    return { ok: false, findings: ["The Factory has no reviewed app intent contract."] };
  }
  const checkpoint = await loadNativeCheckpoint(input.session.checkpointRoot);
  if (!checkpoint) {
    return { ok: false, findings: ["The Checker checkpoint is missing."] };
  }
  return validateAppCheckpointEvidence({
    checkpoint,
    plan: input.session.plan,
    approvedIntent: input.session.approvedIntent,
    factoryId: input.session.factoryId,
    captureDigest: input.captureDigest,
  });
}

async function validateAppCheckpointEvidence(input: {
  checkpoint: NativeCheckpoint;
  plan: FactoryPlan;
  approvedIntent: ApprovedIntentV1;
  factoryId: FactoryId;
  captureDigest: string;
}): Promise<
  | {
      ok: true;
      checks: Array<{ checkerStationId: string; result: HostBrowserVerificationResult }>;
    }
  | { ok: false; findings: string[] }
> {
  let provenanceExpectation: ReturnType<typeof stagedDocumentProvenanceExpectation>;
  try {
    provenanceExpectation = stagedDocumentProvenanceExpectation(input.checkpoint.goal);
  } catch {
    return {
      ok: false,
      findings: ["The Checker checkpoint has invalid attached requirement provenance."],
    };
  }
  const checkers = input.plan.stations.filter(
    (station) => stationSourceRole(station) === "checking",
  );
  if (checkers.length === 0) {
    return { ok: false, findings: ["The approved app team has no Checker."] };
  }
  const checks: Array<{ checkerStationId: string; result: HostBrowserVerificationResult }> = [];
  for (const checker of checkers) {
    const task = input.checkpoint.tasks.find((candidate) => candidate.id === checker.stationId);
    if (task?.status !== "completed" || !task.lastRawText) {
      return { ok: false, findings: [`Checker ${checker.stationId} did not complete.`] };
    }
    const validation = await validateApprovedAppHostBrowserVerification({
      rawText: task.lastRawText,
      approvedIntent: input.approvedIntent.intent,
      factoryId: input.factoryId,
      stationId: checker.stationId,
      captureDigest: input.captureDigest,
      ...(provenanceExpectation ? { expectedProvenanceDigest: provenanceExpectation.digest } : {}),
    });
    if (!validation.ok) return validation;
    checks.push({ checkerStationId: checker.stationId, result: validation.result });
  }
  return checks.length > 0
    ? { ok: true, checks }
    : { ok: false, findings: ["The approved app team has no Checker evidence."] };
}

async function readLegacyProductCaptureDigest(cwd: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const product = (parsed as Record<string, unknown>).$productCapture;
    if (!product || typeof product !== "object" || Array.isArray(product)) return null;
    const digest = (product as Record<string, unknown>).digest;
    return typeof digest === "string" && /^[a-f0-9]{40,64}$/.test(digest) ? digest : null;
  } catch {
    return null;
  }
}

async function persistRunEvidence(input: {
  cwd: string;
  factoryId: FactoryId;
  goal: string;
  intent?: ApprovedIntentV1 | null;
  report: FactoryRunReport;
  pageProof: PageProof | null;
  screenshotPng?: Buffer | null;
  runnable: FloorOverlay["runnable"];
  digest: string;
}): Promise<void> {
  await writeFactoryRunReport(input.cwd, input.report, input.factoryId);
  await materializeVisibleFactoryDocs({
    cwd: input.cwd,
    goal: input.goal ?? "",
    intent: input.intent?.intent,
    report: input.report,
  });
  const artifactDir = path.join(input.cwd, ".openfactory", "artifacts", input.digest);
  await mkdir(artifactDir, { recursive: true });
  if (input.runnable) {
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify(
        {
          path: input.runnable.primaryPath,
          httpStatus: input.runnable.httpStatus,
          crashed: input.runnable.crashed,
          ready: input.runnable.ready,
          startCommand: input.runnable.startCommand,
        },
        null,
        2,
      )}\n`,
    );
  }
  if (input.pageProof?.body) {
    await writeFile(path.join(artifactDir, "primary.html"), input.pageProof.body);
  }
  if (input.screenshotPng && input.screenshotPng.length > 0) {
    await writeFile(path.join(artifactDir, "primary.png"), input.screenshotPng);
  }
  const pixels = reviewCapturedUi(input.pageProof);
  await writeFile(
    path.join(artifactDir, "visual-review.v1.json"),
    `${JSON.stringify(
      {
        status: pixels.status,
        detail: pixels.detail,
        pageStatus: input.pageProof?.status ?? null,
      },
      null,
      2,
    )}\n`,
  );
  const look = reviewProductLook(input.pageProof);
  await writeFile(
    path.join(artifactDir, "product-look.v1.json"),
    `${JSON.stringify(
      {
        status: look.status,
        detail: look.detail,
        pageStatus: input.pageProof?.status ?? null,
      },
      null,
      2,
    )}\n`,
  );
}

async function finishDelivery(input: {
  service: FactoryService;
  session: DispatchSession;
  pack: LoadedPack;
  plan: FactoryPlan;
  engineFacts: string[];
  cwd: string;
  host: AgentHost;
  assembly: FactoryAssemblyV1;
  onWaitingForProvider?: (failure: ProviderExhaustion | undefined) => void;
}): Promise<void> {
  if (input.session.abandoned) {
    return;
  }
  const ledger = await input.service.ledger(input.session.factoryId);
  if (ledger.status === "archived") {
    return;
  }
  // Do not overwrite an incompatible historical report on any delivery branch.
  await readExistingRunReportForReproof(input.cwd);
  const engineTasks = input.session.handle.snapshot().tasks;
  const completedRoles = input.plan.stations
    .filter((station) =>
      engineTasks.some((task) => task.id === station.stationId && task.status === "completed"),
    )
    .map((station) => stationSourceRole(station));
  let receipts = receiptsFromCompletedRoles(completedRoles);
  const liveSnapshot = input.session.handle.snapshot();
  const checkpoint = await loadNativeCheckpoint(input.session.checkpointRoot);
  const terminal = projectTerminalDelivery({
    plan: input.plan,
    factoryId: input.session.factoryId,
    liveRevision: liveSnapshot.revision,
    liveTasks: engineTasks.map((task) => ({
      id: task.id,
      status: task.status,
      generation: nativeTaskGeneration(input.session.engine, input.session.factoryId, task.id),
    })),
    checkpoint,
    reviewEvents: nativeReviewEvents(input.session.engine, input.session.factoryId),
    lastError: input.session.bound.lastError(),
  });
  async function stayArchived(): Promise<boolean> {
    if (input.session.abandoned) {
      return true;
    }
    const current = await input.service.ledger(input.session.factoryId);
    return current.status === "archived";
  }
  if (terminal.kind === "canceled") {
    if (await stayArchived()) {
      return;
    }
    await sealOverlay(input.session, {
      receipts,
      error: terminal.detail,
      pendingDecision: archivedRestartDecision(),
    });
    await input.service.updateStatus(
      input.session.factoryId,
      "needs_attention",
      "stations_canceled",
    );
    return;
  }
  if (terminal.kind === "failure") {
    if (await stayArchived()) {
      return;
    }
    const failure = terminal.failure;
    if (failure.kind === "waiting_for_provider") {
      const providerFailure = input.session.bound.lastError()?.providerFailure;
      const decision = waitingForProviderDecision(providerFailure);
      const latest = providerFailure?.attempts.at(-1);
      const authIssue =
        providerFailure?.category === "authentication" && latest?.category === "authentication"
          ? LastStationProviderIssueSchema.safeParse({
              code: "authentication",
              phase: "station",
              providerId: latest.binding.split("/")[0],
            })
          : null;
      await sealOverlay(input.session, {
        receipts,
        error: decision.question,
        providerRetryIssue: authIssue?.success ? authIssue.data : null,
        lastStationProviderIssue: authIssue?.success
          ? authIssue.data
          : input.session.overlay.lastStationProviderIssue,
        pendingDecision: decision,
      });
      await input.service.updateStatus(
        input.session.factoryId,
        "waiting_for_provider",
        "waiting_for_provider",
      );
      input.onWaitingForProvider?.(providerFailure);
      const attempted = new Set(
        (input.session.bound.lastError()?.providerFailure?.attempts ?? []).map(
          (attempt) => attempt.binding,
        ),
      );
      void emitGovernorRecovery({
        host: input.host,
        factoryId: input.session.factoryId,
        cwd: input.cwd,
        assembly: input.assembly,
        pack: input.pack.pack,
        goal: ledger.goal,
        plan: input.plan,
        timeoutMs: 20_000,
        pool: governorRecoveryPool(input.plan, input.assembly.providerPool),
        modeIdFor: (binding) => modeFor(binding, "read", input.assembly),
        reason: "waiting_for_provider",
        remainingEligibleCount: input.assembly.providerPool.filter(
          (binding) => !attempted.has(binding),
        ).length,
      }).catch(() => {
        // Floor already has the provider overlay. Recovery is advisory.
      });
      return;
    }
    const decision =
      failure.kind === "review_exhausted"
        ? exhaustedReviewDecision(failure.detail)
        : stationFailedDecision(failure.detail);
    await sealOverlay(input.session, {
      receipts,
      error: failure.detail,
      pendingDecision: decision,
    });
    await input.service.updateStatus(input.session.factoryId, "needs_attention", failure.kind);
    return;
  }

  const capture = input.session.bound.lastCapture();
  if (input.pack.pack.completion.primaryOutcome === "review_ready_change" && !capture) {
    const detail =
      "No captured change is available for the review branch. Retry this Factory after the worker produces a captured result.";
    await sealOverlay(input.session, {
      receipts,
      error: detail,
      pendingDecision: stationFailedDecision(detail),
    });
    await input.service.updateStatus(
      input.session.factoryId,
      "needs_attention",
      "missing_review_capture",
    );
    return;
  }
  if (input.pack.pack.completion.primaryOutcome === "review_ready_change") {
    try {
      if (!ledger.reviewWorkspaceOwnership) throw new Error("No ownership proof");
      await verifyOwnedReviewWorkspace({
        cwd: input.cwd,
        ownership: ledger.reviewWorkspaceOwnership,
      });
    } catch {
      const detail =
        "Factory cannot verify that this checkout is isolated and owned by this run. Delivery stopped to protect your project files.";
      await sealOverlay(input.session, {
        receipts,
        error: detail,
        pendingDecision: stationFailedDecision(detail),
      });
      await input.service.updateStatus(
        input.session.factoryId,
        "needs_attention",
        "review_workspace_unverified",
      );
      return;
    }
  }
  const genericHostVerification =
    input.pack.pack.id !== APP_MAKER_CHECKER_PROFILE && checkpoint
      ? await validateOptionalCheckpointHostBrowserEvidence({
          checkpoint,
          plan: input.plan,
          factoryId: input.session.factoryId,
          required: input.plan.hostBrowserEvidence === "required",
          ...(input.session.approvedIntent ? { approvedIntent: input.session.approvedIntent } : {}),
          ...(capture ? { captureDigest: capture.digest } : {}),
        })
      : null;
  const genericHostEvidencePresent =
    genericHostVerification !== null &&
    (!genericHostVerification.ok || genericHostVerification.checks.length > 0);
  const rejectHostCapture = async (detail: string): Promise<void> => {
    const evidenceDetail = hostReceiptFailureDetail(detail, genericHostVerification);
    await sealOverlay(input.session, {
      receipts,
      productLook: "failed",
      pendingDecision: stationFailedDecision(evidenceDetail),
      error: evidenceDetail,
    });
    await input.service.updateStatus(
      input.session.factoryId,
      "needs_attention",
      "host_verification_failed",
    );
  };
  let sealedGenericCapture: Awaited<ReturnType<typeof readSealedProductCapture>> = null;
  if (genericHostEvidencePresent) {
    sealedGenericCapture = await readSealedProductCapture(input.cwd);
    if (
      !capture ||
      !sealedGenericCapture ||
      capture.commit !== sealedGenericCapture.commit ||
      capture.digest !== sealedGenericCapture.digest
    ) {
      await rejectHostCapture(
        "The stamped Checker Host receipt is not bound to the recorded sealed product capture.",
      );
      return;
    }
    const sealedReference = await validateSealedProductCaptureReference({
      cwd: input.cwd,
      factoryId: input.session.factoryId,
      capture: sealedGenericCapture,
    });
    if (!sealedReference.ok) {
      await rejectHostCapture(sealedReference.finding);
      return;
    }
  }
  if (capture) {
    await input.session.artifacts.syncWorkingTree({
      cwd: input.cwd,
      commit: capture.commit,
    });
  }
  if (sealedGenericCapture) {
    const sealedCurrent = await validateSealedProductCapture({
      cwd: input.cwd,
      factoryId: input.session.factoryId,
      capture: sealedGenericCapture,
    });
    if (!sealedCurrent.ok) {
      await rejectHostCapture(sealedCurrent.finding);
      return;
    }
  }
  const proveCwd = input.cwd;
  const hostReproof = await readStrictHostReproofDecision(
    factoryRoot(ledger.gitCommonDir, input.session.factoryId),
  );
  const inferredStart = hostReproof ? null : await resolveStartCommand(proveCwd);
  const start = hostReproof
    ? {
        command: hostReproof.startCommand[0]!,
        args: hostReproof.startCommand.slice(1),
        readyPath: hostReproof.readyPath,
      }
    : inferredStart;
  if (!start) {
    await sealOverlay(input.session, {
      receipts,
      error: "No start command was found on the captured artifact",
    });
    await input.service.updateStatus(
      input.session.factoryId,
      "needs_attention",
      "missing_runnable",
    );
    return;
  }
  const startCommand = [start.command, ...start.args];
  if (hostReproof) {
    await validateHostReproofCapture(input.cwd, input.session.factoryId, hostReproof);
  }
  await runLaunchPrep(proveCwd, startCommand);
  if (hostReproof) {
    await validateHostReproofCapture(input.cwd, input.session.factoryId, hostReproof);
  }
  const port = await freePort();
  const proof = await proveWorkingApp({
    cwd: proveCwd,
    command: start.command,
    args: start.args,
    env: { PORT: String(port) },
    readyUrl: `http://127.0.0.1:${port}${start.readyPath}`,
    fallbackReadyUrl: inferredStart?.fallbackReadyPath
      ? `http://127.0.0.1:${port}${inferredStart.fallbackReadyPath}`
      : null,
    pageUrl: `http://127.0.0.1:${port}/`,
    timeoutMs: 8_000,
  });
  const fromProof: RunnableHandoffReceipt = {
    startCommand,
    cwd: proveCwd,
    crashed: proof.crashed,
    ready: proof.ready,
    exitCode: proof.exitCode,
    signal: proof.signal,
    httpStatus: proof.httpStatus,
    primaryPath: proof.primaryPath ?? start.readyPath,
  };
  if (hostReproof) {
    await validateHostReproofCapture(input.cwd, input.session.factoryId, hostReproof);
  }
  const runnable = fromProof;
  const pageProof: PageProof | null =
    !fromProof.crashed && fromProof.ready
      ? { status: proof.pageStatus, body: proof.pageBody }
      : null;
  const screenshotCaptured = Boolean(proof.screenshotPng && proof.screenshotPng.length > 0);
  const shot = { screenshotCaptured, screenshotPng: proof.screenshotPng };
  const documentation = docsEvidence(proveCwd);
  const documentedProduct =
    documentation.some((item) => item.id === "readme" && item.status === "verified") &&
    documentation.some(
      (item) => (item.id === "wiki" || item.id === "docs") && item.status === "verified",
    );
  receipts = {
    ...receipts,
    runnable: !fromProof.crashed && fromProof.ready,
    dependency: receipts.dependency || true,
    knowledge: receipts.knowledge || documentedProduct,
  };

  const hostVerification =
    input.pack.pack.id === APP_MAKER_CHECKER_PROFILE && capture
      ? await validateAppCheckerEvidence({
          session: input.session,
          captureDigest: capture.digest,
        })
      : input.pack.pack.id === APP_MAKER_CHECKER_PROFILE
        ? ({
            ok: false as const,
            findings: ["Host app verification has no Maker capture."],
          } as const)
        : genericHostVerification
          ? genericHostVerification
          : checkpoint
            ? await validateOptionalCheckpointHostBrowserEvidence({
                checkpoint,
                plan: input.plan,
                factoryId: input.session.factoryId,
                required: input.plan.hostBrowserEvidence === "required",
                ...(input.session.approvedIntent
                  ? { approvedIntent: input.session.approvedIntent }
                  : {}),
                ...(capture ? { captureDigest: capture.digest } : {}),
              })
            : capture
              ? ({
                  ok: false as const,
                  findings: ["The Checker checkpoint is missing."],
                } as const)
              : ({ ok: true as const, checks: [] } as const);
  if (!hostVerification.ok) {
    const detail = hostVerification.findings.join("; ");
    await sealOverlay(input.session, {
      receipts,
      runnable,
      pageProof,
      ...shot,
      productLook: "failed",
      pendingDecision: stationFailedDecision(detail),
      error: detail,
    });
    await input.service.updateStatus(
      input.session.factoryId,
      "needs_attention",
      input.pack.pack.id === APP_MAKER_CHECKER_PROFILE
        ? "app_verification_failed"
        : "host_verification_failed",
    );
    return;
  }
  input.session.testRun = hostTestRun(hostVerification.checks);
  if (
    input.pack.pack.id === APP_MAKER_CHECKER_PROFILE &&
    hostVerification.ok &&
    input.session.approvedIntent &&
    capture
  ) {
    input.session.hostScenarioEvidence = await materializeHostScenarioEvidence({
      cwd: input.session.cwd,
      captureDigest: capture.digest,
      approvedIntent: input.session.approvedIntent,
      checks: hostVerification.checks,
    });
  }
  const trustedHostCheck = hostVerification.ok ? hostVerification.checks.at(-1) : undefined;
  const productLookStatus = trustedHostCheck
    ? "verified"
    : input.pack.pack.completion.primaryOutcome === "working_application"
      ? reviewHostProductLook({ pageProof, screenshotCaptured }).status
      : reviewProductLook(pageProof).status;
  const productLookEvidence = trustedHostCheck
    ? hostProductLookEvidence(trustedHostCheck.result)
    : undefined;

  const wikiError = input.session.bound.lastError();
  const documentationIncomplete = input.plan.stations.some(
    (station) =>
      stationSourceRole(station) === "documentation" &&
      engineTasks.some(
        (task) =>
          task.id === station.stationId && (task.status === "failed" || task.status === "canceled"),
      ),
  );
  const knowledgeMissing =
    (input.pack.pack.completion.requiredReceipts.includes("knowledge") && !receipts.knowledge) ||
    documentationIncomplete ||
    wikiError?.code === "openwiki_missing" ||
    wikiError?.code === "openwiki_failed" ||
    wikiError?.code === "openwiki_incomplete";
  if (knowledgeMissing) {
    receipts = { ...receipts, knowledge: false };
    await sealOverlay(
      input.session,
      {
        receipts,
        runnable,
        pageProof,
        ...shot,
        productLook: productLookStatus,
        pendingDecision: knowledgeGapDecision(),
        error: wikiError?.message ?? "OpenWiki docs could not be written",
      },
      productLookEvidence,
    );
    await input.service.updateStatus(input.session.factoryId, "needs_attention", "knowledge_gap");
    return;
  }

  const deps = await scanDependencies(proveCwd);
  if (deps.paidOrNonMit) {
    await sealOverlay(
      input.session,
      {
        receipts,
        runnable,
        pageProof,
        ...shot,
        productLook: productLookStatus,
        pendingDecision: paidDependencyDecision(deps.names),
        error: "Paid or non-MIT license requires a user decision",
      },
      productLookEvidence,
    );
    await input.service.updateStatus(input.session.factoryId, "needs_attention", "paid_dependency");
    return;
  }

  const actualAssurance = nativeReviewAssurance(input.session.engine, input.session.factoryId);
  const proposed: FactoryStatus =
    actualAssurance === "independent" ? "verified" : "delivered_single_path";
  const assuranceSatisfied = actualReviewAssuranceSatisfiesPlan(
    ledger.assembly,
    input.plan,
    actualAssurance === "independent",
  );
  const judged = judgeDelivery({
    pack: input.pack.pack,
    receipts,
    runnable: fromProof,
    proposedLabel: proposed,
    engineFacts: input.engineFacts,
    reviewGatesSatisfied: nativeReviewGatesSatisfied(input.session.engine, input.session.factoryId),
    assuranceSatisfied,
    productLook: productLookStatus,
  });
  if (judged.ok && input.pack.pack.completion.primaryOutcome === "review_ready_change" && capture) {
    const branch = reviewReadyBranch(input.session.factoryId, ledger.reviewBranch);
    await input.session.artifacts.promote({
      commit: capture.commit,
      branch,
      expectedOld: null,
    });
    await input.service.recordReviewPromotion(input.session.factoryId, branch, capture.commit);
  }
  await sealOverlay(
    input.session,
    {
      receipts,
      runnable,
      pageProof,
      ...shot,
      productLook: productLookStatus,
      error: judged.ok ? null : namedDeliveryError(judged, input.plan, input.cwd),
    },
    productLookEvidence,
  );
  await input.service.updateStatus(
    input.session.factoryId,
    judged.ok ? judged.status : "needs_attention",
    judged.ok ? "delivery_judged" : "delivery_blocked",
  );
  if (judged.ok) {
    const latest = await input.service.ledger(input.session.factoryId);
    await replicateFactoryRemote({
      cwd: input.cwd,
      factoryId: input.session.factoryId,
      sequence: latest.sequence,
      snapshot: latest,
      artifactCommit: capture?.commit,
    });
    // Delivered: each idle station session would keep its provider process alive in a worktree
    // that is removed after delivery (six Goose processes lingered after two runs). Archive the
    // run's agents; their conversations stay readable from storage.
    try {
      await archiveFactoryAgents({
        host: input.host,
        factoryId: input.session.factoryId,
        force: true,
      });
    } catch {
      // Delivery stands; an agent left idle is reclaimed when the daemon next restarts.
    }
  }
}

async function maybeResolveModes(
  input: {
    openkals?: openKalsApi;
    skipLiveModes?: boolean;
  },
  assembly: FactoryAssemblyV1,
  cwd: string,
): Promise<Map<string, ResolvedModeIds> | { missing: string } | undefined> {
  if (input.skipLiveModes || !input.openkals) {
    return undefined;
  }
  const byProvider = new Map<string, ResolvedModeIds>();
  const ids = [...new Set(assembly.providerPool.map((ref) => ref.slice(0, ref.indexOf("/"))))];
  for (const provider of ids) {
    const modes = await resolveProviderModeIds(input.openkals, provider, cwd);
    if (!modes.read && !modes.write && !modes.verify) {
      continue;
    }
    byProvider.set(provider, modes);
  }
  if (byProvider.size === 0) {
    return { missing: ids[0] ?? "provider" };
  }
  return byProvider;
}

async function maybeResolveThinking(
  input: {
    openkals?: openKalsApi;
    skipLiveModes?: boolean;
  },
  assembly: FactoryAssemblyV1,
  cwd: string,
): Promise<Map<string, CatalogThinkingModel[]> | undefined> {
  if (input.skipLiveModes || !input.openkals) {
    return undefined;
  }
  const byProvider = new Map<string, CatalogThinkingModel[]>();
  const ids = [...new Set(assembly.providerPool.map((ref) => ref.slice(0, ref.indexOf("/"))))];
  for (const provider of ids) {
    const models = await resolveProviderThinkingCatalog(input.openkals, provider, cwd);
    if (models.length === 0) {
      continue;
    }
    byProvider.set(provider, models);
  }
  return byProvider.size > 0 ? byProvider : undefined;
}

function thinkingFor(
  binding: ProviderModelRef,
  role: string | undefined,
  live?: Map<string, CatalogThinkingModel[]>,
  effort: FactoryAssemblyV1["modelEffort"] = "default",
  machine?: FactoryThinkingDefault,
): string | undefined {
  const models = live?.get(binding.slice(0, binding.indexOf("/")));
  if (!models) {
    return undefined;
  }
  return thinkingOptionForBinding({
    binding,
    role,
    models,
    effort,
    ...(machine ? { machine } : {}),
  });
}

function modeFor(
  binding: ProviderModelRef,
  authority: "read" | "network_read" | "write" | "verify" | undefined,
  assembly: FactoryAssemblyV1,
  live?: Map<string, ResolvedModeIds>,
  access: FactoryAgentAccess = "full",
): string | undefined {
  const mapped = authority === "network_read" || authority === undefined ? "read" : authority;
  const provider = binding.slice(0, binding.indexOf("/"));
  const advertised = advertisedFactoryModeId(provider, mapped, live?.get(provider), access);
  if (advertised) {
    return advertised;
  }
  if (provider === "opencode") {
    return undefined;
  }
  if (mapped === "write") {
    return assembly.authority.makerModeId;
  }
  if (mapped === "verify") {
    return assembly.authority.checkerModeId;
  }
  return assembly.authority.governorModeId;
}

export function namedDeliveryError(
  judged: { code: string; message: string },
  plan: FactoryPlan | null | undefined,
  cwd: string,
): string {
  if (judged.code !== "product_look_failed") {
    return judged.message;
  }
  const author =
    plan?.stations.find((station) => stationSourceRole(station) === "integration") ??
    plan?.stations.find((station) => station.authority === "write");
  return formatNamedMiss({
    authorProvider: author?.provider,
    cwd,
    detail: judged.message,
  });
}

function parseFact(value: string): EngineFact {
  const parsed = EngineFactSchema.safeParse(value);
  return parsed.success ? parsed.data : "queued";
}

export { applyOverlay };

/** Reprojects retained, accepted proof only. Never runs agents or a host probe. */
export async function enrichVerifiedFactoryPresentation(input: {
  cwd: string;
  factoryId: FactoryId;
  service: FactoryService;
  overlay: FloorOverlay;
}): Promise<FloorOverlay> {
  const presentationRoot = path.join(await realpath(input.cwd), ".openfactory");
  const presentationStat = await lstat(presentationRoot);
  if (!presentationStat.isDirectory() || presentationStat.isSymbolicLink()) return input.overlay;
  const namedReportPath = path.join(
    presentationRoot,
    path.basename(runReportRelative(input.factoryId)),
  );
  const reportPath = path.join(presentationRoot, "run-report.json");
  for (const candidate of [namedReportPath, reportPath]) {
    const reportStat = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (reportStat && (!reportStat.isFile() || reportStat.isSymbolicLink())) return input.overlay;
  }
  // Persisted Floor overlays intentionally omit reports. On reload, seed only
  // presentation from the separate report; acceptance is revalidated below.
  const persistedReport = await readExistingRunReportForReproof(input.cwd, input.factoryId);
  const report = input.overlay.runReport ?? persistedReport;
  if (!report) return input.overlay;
  const ledger = await input.service.ledger(input.factoryId);
  if (ledger.status !== "verified" || !ledger.plan) return input.overlay;
  const appProfile = ledger.packId === APP_MAKER_CHECKER_PROFILE;
  const genericEvidenceRequired = !appProfile && ledger.plan.hostBrowserEvidence === "required";
  const genericReceiptClaim = !appProfile && reportClaimsHostReceipt(report);
  const unstampedReceiptFinding =
    "The retained report claims Host receipt evidence that is not stamped by the final Checker.";
  const checkpoint = await loadNativeCheckpoint(factoryRoot(ledger.gitCommonDir, input.factoryId));
  if (
    !checkpoint ||
    checkpoint.factoryId !== input.factoryId ||
    !isDeepStrictEqual(checkpoint.plan, ledger.plan)
  )
    return genericReceiptClaim || genericEvidenceRequired
      ? failedHostEvidenceOverlay(input.overlay, report, [unstampedReceiptFinding])
      : input.overlay;
  const reviewState = nativeCheckpointReviewState(checkpoint);
  if (!reviewState.gatesSatisfied || !reviewState.actualIndependent) {
    return genericReceiptClaim || genericEvidenceRequired
      ? failedHostEvidenceOverlay(input.overlay, report, [unstampedReceiptFinding])
      : input.overlay;
  }
  const approvedIntent =
    appProfile || genericEvidenceRequired
      ? await loadApprovedIntent({ cwd: input.cwd, factoryId: input.factoryId })
      : null;
  const capture = await readSealedProductCapture(input.cwd);
  const author = capture && checkpoint.tasks.find((task) => task.id === capture.stationId);
  const genericValidation = appProfile
    ? null
    : await validateOptionalCheckpointHostBrowserEvidence({
        checkpoint,
        plan: ledger.plan,
        factoryId: input.factoryId,
        required: genericEvidenceRequired,
        ...(approvedIntent ? { approvedIntent } : {}),
        ...(capture ? { captureDigest: capture.digest } : {}),
      });
  const genericEvidencePresent =
    genericValidation !== null && (!genericValidation.ok || genericValidation.checks.length > 0);
  if ((appProfile || genericEvidenceRequired) && !approvedIntent) {
    return failedHostEvidenceOverlay(input.overlay, report, [
      "The retained Host evidence has no current reviewed intent.",
    ]);
  }
  if (!capture || author?.status !== "completed" || author.generation < 1) {
    if (
      genericValidation &&
      (genericEvidencePresent || genericReceiptClaim || genericEvidenceRequired)
    ) {
      const findings = genericValidation.ok
        ? [
            genericValidation.checks.length > 0
              ? "The stamped Checker host evidence has no valid sealed product capture."
              : unstampedReceiptFinding,
          ]
        : [
            ...genericValidation.findings,
            "The stamped Checker host evidence has no valid sealed product capture.",
          ];
      return failedHostEvidenceOverlay(input.overlay, report, findings);
    }
    return input.overlay;
  }
  const sealed = await validateSealedProductCapture({
    cwd: input.cwd,
    factoryId: input.factoryId,
    capture,
    // Retained capture refs use provider result generations, not engine attempts.
    // The factory/station ref, commit, tree and accepted Checker receipt bind this proof.
  });
  if (!sealed.ok) {
    return genericEvidencePresent || genericReceiptClaim || genericEvidenceRequired
      ? failedHostEvidenceOverlay(input.overlay, report, [
          hostReceiptFailureDetail(sealed.finding, genericValidation),
        ])
      : input.overlay;
  }
  const validated = appProfile
    ? await validateAppCheckpointEvidence({
        checkpoint,
        plan: ledger.plan,
        approvedIntent: approvedIntent!,
        factoryId: input.factoryId,
        captureDigest: capture.digest,
      })
    : genericValidation!;
  if (!validated.ok) {
    return failedHostEvidenceOverlay(input.overlay, report, validated.findings);
  }
  if (validated.checks.length === 0) {
    return genericReceiptClaim || genericEvidenceRequired
      ? failedHostEvidenceOverlay(input.overlay, report, [unstampedReceiptFinding])
      : input.overlay;
  }
  const hostScenarioEvidence =
    appProfile && approvedIntent
      ? await materializeHostScenarioEvidence({
          cwd: input.cwd,
          captureDigest: capture.digest,
          approvedIntent,
          checks: validated.checks,
        })
      : undefined;
  const rebuilt = buildRunReport({
    plan: ledger.plan,
    engineTasks: checkpoint.tasks,
    reviewVerdicts: nativeCheckpointReviewVerdicts(checkpoint),
    events: [],
    cwd: input.cwd,
    hostScenarioEvidence,
  });
  const visual = [
    ...report.visual.filter((item) => !item.id.startsWith("host:") && item.id !== "look"),
    hostProductLookEvidence(validated.checks.at(-1)!.result),
    ...rebuilt.visual.filter((item) => item.id.startsWith("host:")),
  ];
  const nextReport = {
    ...refreshHostEvidence(enrichRunGateOutcomes(report, rebuilt), visual, report.docs ?? []),
    testRun: hostTestRun(validated.checks),
  };
  const next = { ...input.overlay, runReport: nextReport };
  await writeFloorOverlay(input.cwd, next, input.factoryId);
  // This file is the existing user-facing report, not the acceptance authority.
  const temporary = `${reportPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(nextReport, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, reportPath);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  return next;
}

export async function reproveSealedFactory(input: {
  cwd: string;
  factoryId: FactoryId;
  service: FactoryService;
  pack: LoadedPack;
  plan: FactoryPlan;
  hostReproof?: HostReproofDecision;
  ports?: {
    proveWorkingApp?: typeof proveWorkingApp;
    hostBrowserEvidenceStore?: HostBrowserEvidenceStore;
  };
}): Promise<FloorOverlay> {
  const ledger = await input.service.ledger(input.factoryId);
  // Preserve unreadable reports by failing before any new proof or write.
  await readExistingRunReportForReproof(input.cwd);
  const persistedHostReproof = await readStrictHostReproofDecision(
    factoryRoot(ledger.gitCommonDir, input.factoryId),
  );
  if (
    input.hostReproof &&
    (!persistedHostReproof ||
      JSON.stringify(input.hostReproof) !== JSON.stringify(persistedHostReproof))
  ) {
    throw new Error("Host reproof decision was not persisted for this Factory.");
  }
  const hostReproof = persistedHostReproof;
  const inferredStart = hostReproof ? null : await resolveStartCommand(input.cwd);
  const start = hostReproof
    ? {
        command: hostReproof.startCommand[0]!,
        args: hostReproof.startCommand.slice(1),
        readyPath: hostReproof.readyPath,
      }
    : inferredStart;
  if (!start) {
    throw new Error("No start command was found on the captured artifact");
  }
  const checkpoint = await loadNativeCheckpoint(factoryRoot(ledger.gitCommonDir, input.factoryId));
  if (
    !checkpoint ||
    checkpoint.factoryId !== input.factoryId ||
    !ledger.plan ||
    !isDeepStrictEqual(checkpoint.plan, input.plan) ||
    !isDeepStrictEqual(checkpoint.plan, ledger.plan)
  ) {
    throw new Error("The current checkpoint does not match the sealed Factory plan.");
  }
  const startCommand = [start.command, ...start.args];
  if (hostReproof) {
    if (hostReproof.factoryId !== input.factoryId) {
      throw new Error("Host reproof is bound to a different Factory.");
    }
    if (startCommandDigest(startCommand) !== hostReproof.startCommandDigest) {
      throw new Error("Host reproof start command no longer matches its approved decision.");
    }
    await validateHostReproofCapture(input.cwd, input.factoryId, hostReproof);
  }
  await runLaunchPrep(input.cwd, startCommand);
  if (hostReproof) {
    await validateHostReproofCapture(input.cwd, input.factoryId, hostReproof);
  }
  const port = await freePort();
  const proof = await (input.ports?.proveWorkingApp ?? proveWorkingApp)({
    cwd: input.cwd,
    command: start.command,
    args: start.args,
    env: { PORT: String(port) },
    readyUrl: `http://127.0.0.1:${port}${start.readyPath}`,
    fallbackReadyUrl: inferredStart?.fallbackReadyPath
      ? `http://127.0.0.1:${port}${inferredStart.fallbackReadyPath}`
      : null,
    pageUrl: `http://127.0.0.1:${port}/`,
    timeoutMs: 8_000,
  });
  if (hostReproof) {
    await validateHostReproofCapture(input.cwd, input.factoryId, hostReproof);
  }
  const fromProof: RunnableHandoffReceipt = {
    startCommand,
    cwd: input.cwd,
    crashed: proof.crashed,
    ready: proof.ready,
    exitCode: proof.exitCode,
    signal: proof.signal,
    httpStatus: proof.httpStatus,
    primaryPath: proof.primaryPath ?? start.readyPath,
  };
  const runnable = fromProof;
  const pageProof: PageProof | null =
    !fromProof.crashed && fromProof.ready
      ? { status: proof.pageStatus, body: proof.pageBody }
      : null;
  const screenshotCaptured = Boolean(proof.screenshotPng && proof.screenshotPng.length > 0);
  const checkpointTasks = checkpoint.tasks;
  const completedRoles = checkpointTasks
    .filter((task) => task.status === "completed")
    .map((task) => task.sourceRole ?? task.role);
  const receipts = {
    ...emptyReceipts(),
    ...receiptsFromCompletedRoles(completedRoles),
    runnable: !fromProof.crashed && fromProof.ready,
    dependency: true,
    knowledge:
      existsSync(path.join(input.cwd, "docs")) ||
      existsSync(path.join(input.cwd, "openwiki")) ||
      completedRoles.includes("documentation"),
  };
  const appProfile = input.pack.pack.id === APP_MAKER_CHECKER_PROFILE;
  const genericEvidenceRequired = !appProfile && input.plan.hostBrowserEvidence === "required";
  const approvedIntent =
    appProfile || genericEvidenceRequired
      ? await loadApprovedIntent({ cwd: input.cwd, factoryId: input.factoryId })
      : null;
  const storedCapture = await readSealedProductCapture(input.cwd);
  const legacyCaptureDigest = appProfile ? null : await readLegacyProductCaptureDigest(input.cwd);
  const capturedTask = storedCapture
    ? checkpoint.tasks.find((task) => task.id === storedCapture.stationId)
    : null;
  const expectedCaptureRevision =
    capturedTask?.status === "completed" && capturedTask.generation > 0
      ? `${capturedTask.id}-${capturedTask.generation}`
      : null;
  const sealedCapture =
    storedCapture && expectedCaptureRevision
      ? await validateSealedProductCapture({
          cwd: input.cwd,
          factoryId: input.factoryId,
          capture: storedCapture,
          expectedRevision: expectedCaptureRevision,
        })
      : null;
  const storedCaptureDigest = hostReproof
    ? hostReproof.captureDigest
    : appProfile
      ? sealedCapture?.ok === true
        ? sealedCapture.capture.digest
        : null
      : sealedCapture?.ok === true
        ? sealedCapture.capture.digest
        : legacyCaptureDigest;
  const digest = storedCaptureDigest ?? input.factoryId;
  const genericValidation = appProfile
    ? null
    : await validateOptionalCheckpointHostBrowserEvidence({
        checkpoint,
        plan: input.plan,
        factoryId: input.factoryId,
        required: genericEvidenceRequired,
        ...(approvedIntent ? { approvedIntent } : {}),
        ...(storedCapture ? { captureDigest: storedCapture.digest } : {}),
        ...(input.ports?.hostBrowserEvidenceStore
          ? { evidenceStore: input.ports.hostBrowserEvidenceStore }
          : {}),
      });
  const genericEvidencePresent =
    genericValidation !== null && (!genericValidation.ok || genericValidation.checks.length > 0);
  const hostVerification = appProfile
    ? approvedIntent && storedCaptureDigest && sealedCapture?.ok === true
      ? await validateAppCheckpointEvidence({
          checkpoint,
          plan: input.plan,
          approvedIntent,
          factoryId: input.factoryId,
          captureDigest: storedCaptureDigest,
        })
      : {
          ok: false as const,
          findings: [
            sealedCapture?.ok === false
              ? sealedCapture.finding
              : "Verification needs refresh because the reviewed app intent, Maker capture, or trusted Checker evidence is missing.",
          ],
        }
    : !genericValidation!.ok
      ? genericValidation!
      : genericEvidenceRequired && genericValidation!.checks.length === 0
        ? {
            ok: false as const,
            findings: [REQUIRED_HOST_BROWSER_EVIDENCE_FINDING],
          }
        : genericValidation!.checks.length === 0
          ? genericValidation!
          : sealedCapture?.ok === true
            ? genericValidation!
            : {
                ok: false as const,
                findings: [
                  sealedCapture?.ok === false
                    ? sealedCapture.finding
                    : "The stamped Checker host evidence has no valid sealed product capture.",
                ],
              };
  const trustedHostCheck = hostVerification.ok ? hostVerification.checks.at(-1) : undefined;
  const productLookEvidence = trustedHostCheck
    ? hostProductLookEvidence(trustedHostCheck.result)
    : undefined;
  const hostScenarioEvidence =
    appProfile && hostVerification.ok && approvedIntent
      ? await materializeHostScenarioEvidence({
          cwd: input.cwd,
          captureDigest: storedCaptureDigest!,
          approvedIntent,
          checks: hostVerification.checks,
        })
      : undefined;
  const productLookStatus = trustedHostCheck
    ? "verified"
    : !hostVerification.ok
      ? "failed"
      : input.pack.pack.completion.primaryOutcome === "working_application"
        ? reviewHostProductLook({ pageProof, screenshotCaptured }).status
        : reviewProductLook(pageProof).status;
  const changedFiles = storedCapture
    ? await deliveredChanges(input.cwd, storedCapture.commit)
    : null;
  const testRun = storedCaptureDigest
    ? await checkpointTestRun({
        tasks: checkpoint.tasks,
        factoryId: input.factoryId,
        captureDigest: storedCaptureDigest,
        evidenceStore: input.ports?.hostBrowserEvidenceStore,
      })
    : undefined;
  const rebuilt = buildRunReport({
    plan: input.plan,
    engineTasks: checkpointTasks,
    reviewVerdicts: nativeCheckpointReviewVerdicts(checkpoint),
    events: [],
    receipts,
    runnable,
    cwd: input.cwd,
    pageProof,
    screenshotCaptured,
    digest,
    docs: docsEvidence(input.cwd),
    hostScenarioEvidence,
    changedFiles,
    testRun,
    skillFiles: await stationSkillFiles({
      repoRoot: input.cwd,
      captures: await readStoredStationCaptures(input.cwd),
      changed: changedFiles,
    }),
  });
  const reviewState = nativeCheckpointReviewState(checkpoint);
  const proposed: FactoryStatus = reviewState.actualIndependent
    ? "verified"
    : "delivered_single_path";
  const judged = judgeDelivery({
    pack: input.pack.pack,
    receipts,
    runnable: fromProof,
    proposedLabel: proposed,
    engineFacts: ["accepted", "queued", "checkpointed", "started", "completed"],
    reviewGatesSatisfied: hostVerification.ok && reviewState.gatesSatisfied,
    assuranceSatisfied: actualReviewAssuranceSatisfiesPlan(
      ledger.assembly,
      input.plan,
      reviewState.actualIndependent,
    ),
    productLook: productLookStatus,
  });
  let report = rebuilt;
  if (productLookEvidence) {
    report = refreshProductLookEvidence(report, productLookEvidence);
  }
  const baseOverlay = overlayFromCheckpoint(checkpoint, {
    factoryId: input.factoryId,
    receipts,
    runnable,
    productLook: productLookStatus,
    pendingDecision: null,
    error: judged.ok ? null : namedDeliveryError(judged, input.plan, input.cwd),
    runReport: report,
  });
  const overlay =
    !appProfile && genericEvidencePresent && !hostVerification.ok
      ? failedHostEvidenceOverlay(baseOverlay, report, hostVerification.findings)
      : baseOverlay;
  report = overlay.runReport ?? report;
  await writeFloorOverlay(input.cwd, overlay, input.factoryId);
  await persistRunEvidence({
    cwd: input.cwd,
    factoryId: input.factoryId,
    goal: ledger.goal,
    intent: approvedIntent,
    report,
    pageProof,
    screenshotPng: proof.screenshotPng,
    runnable,
    digest,
  });
  await input.service.updateStatus(
    input.factoryId,
    judged.ok ? judged.status : "needs_attention",
    judged.ok ? "delivery_judged" : "delivery_blocked",
  );
  return overlay;
}

export async function readExistingRunReportForReproof(
  cwd: string,
  factoryId?: FactoryId,
): Promise<FactoryRunReport | null> {
  const candidates = factoryId
    ? [path.join(cwd, runReportRelative(factoryId)), path.join(cwd, RUN_REPORT_RELATIVE)]
    : [path.join(cwd, RUN_REPORT_RELATIVE)];
  let sawExisting = false;
  let lastReadError: unknown;
  for (const reportPath of candidates) {
    let body: string;
    try {
      body = await readFile(reportPath, "utf8");
      sawExisting = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw new Error(
        `The existing Factory report could not be read and was preserved: ${error instanceof Error ? error.message : "unknown read failure"}`,
      );
    }
    try {
      return FactoryRunReportSchema.parse(JSON.parse(body));
    } catch (error) {
      lastReadError = error;
    }
  }
  if (!sawExisting) {
    return null;
  }
  throw new Error(
    `The existing Factory report is incompatible and was preserved: ${lastReadError instanceof Error ? lastReadError.message : "invalid report"}`,
  );
}

async function validateHostReproofCapture(
  cwd: string,
  factoryId: FactoryId,
  decision: HostReproofDecision,
): Promise<void> {
  if (decision.factoryId !== factoryId) {
    throw new Error("Host reproof is bound to a different Factory.");
  }
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const checkpoint = await loadNativeCheckpoint(factoryRoot(gitCommonDir, factoryId));
  const station = checkpoint?.tasks.find((task) => task.id === decision.stationId);
  if (station?.status !== "completed" || station.generation !== decision.generation) {
    throw new Error("Host reproof is no longer bound to the current completed station.");
  }
  const currentStart = await resolveStartCommand(cwd);
  if (
    !currentStart ||
    startCommandDigest([currentStart.command, ...currentStart.args]) !== decision.startCommandDigest
  ) {
    throw new Error("The app start command changed. Refresh Host check before retrying.");
  }
  const sealed = await validateSealedProductCapture({
    cwd,
    factoryId,
    capture: {
      stationId: decision.stationId,
      commit: decision.artifactCommit,
      digest: decision.captureDigest,
    },
    expectedRevision: `${decision.stationId}-${String(decision.generation)}`,
  });
  if (!sealed.ok) {
    throw new Error(sealed.finding);
  }
}

export function reviewHostProductLook(input: {
  pageProof: PageProof | null;
  screenshotCaptured: boolean;
}): ReturnType<typeof reviewProductLook> {
  if (!input.screenshotCaptured) {
    return {
      status: "failed",
      detail: "Independent browser review is missing a host Chrome screenshot of the running app.",
    };
  }
  return reviewProductLook(input.pageProof);
}
