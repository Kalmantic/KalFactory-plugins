import { executionLimits } from "./execution-limits.shared";
import { isFactoryObserver } from "./factory-request-access.server";
import { isWorkerCleanupUnconfirmed } from "./harness/failure-class.shared";
import { bindingIndependenceClass } from "./harness/provider-binding-identity.shared";
import { readMedicLine } from "./medic/record.server";
import { access, realpath, stat } from "node:fs/promises";
import {
  PendingDispatchAttempt,
  type PendingDispatchLease,
} from "./execution/pending-dispatch.server";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { captureRolePromptSnapshot } from "./role-prompts/store.server";
import type { GamePlanPublication } from "./knowledge/game-plan-publication.shared";
import type { openKalsApi } from "@openkals/client";
import {
  appMakerCheckerPreset,
  softwareApplicationPreset,
  softwarePrPreset,
  softwarePrShapedPreset,
} from "./assemblies/presets.shared";
import type {
  FactoryAssemblyV1,
  FactoryCommand,
  FactoryExecutionStrategy,
  FactoryModelEffort,
  FactoryPlan,
  FactoryStatus,
} from "./contracts.shared";
import { stationSourceRole, type HostBrowserEvidenceRequirement } from "./contracts.shared";
import { displayNameForStation } from "./projections/watch-squads.shared";
import { factoryProviderSelectionSnapshot } from "./provider-selection.server";
import type { FactoryProviderSelectionSnapshotV1 } from "./provider-selection.shared";
import {
  namedDeliveryError,
  overlayFrom,
  overlayFromCheckpoint,
  reproveSealedFactory,
  enrichVerifiedFactoryPresentation,
  snapshotWithSession,
  startDispatch,
  stoppedOverlayFromCheckpoint,
  type DispatchSession,
} from "./factory-dispatch.server";
import { goalWithAttachedSpecs } from "./factory-start-attachments.shared";
import { materializeStartAttachments } from "./factory-start-attachments.server";
import {
  detachNativeEngineRun,
  exhaustedReviewFromCheckpoint,
  MEDIC_COMMAND_PREFIX,
  nativeStationControlStates,
  stationPausedBy,
  stationHistoryControl,
  type NativeStationControlState,
} from "./engine/native-engine.server";
import type { IndependentReviewRetryRequest } from "./engine/independent-review-retry.server";
import { planManagedPiRecovery } from "./engine/managed-pi-recovery.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import {
  ENGINE_CHECKPOINT_FILE,
  inspectNativeCheckpoint,
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import {
  createFactoryService,
  wrapServiceError,
  FactoryServiceError,
  type FactoryService,
} from "./factory-service.server";
import type { AgentHost } from "./execution/agent-host.shared";
import { archiveFactoryAgents } from "./execution/archive-factory-agents.server";
import { interruptFactoryConversations } from "./execution/interrupt-factory-conversations.server";
import {
  createGitArtifactStore,
  ensureFactoryGitRepository,
} from "./execution/git-artifact.server";
import { createOpenKalsAgentHost } from "./execution/openkals-agent-host.server";
import { sidebarWorkerAgentStatuses } from "./sidebar-worker-status.server";
import { createOpenKalsStationExecutor } from "./execution/openkals-station.server";
import { currentContextHandoffs } from "./execution/context-handoffs.server";
import { projectFactoryRecoveryEvidence } from "./projections/factory-recovery.shared";
import type { HostBrowserVerificationService } from "./execution/bound-executor.server";
import { APP_MAKER_CHECKER_PROFILE } from "./execution/app-maker-checker-verification.server";
import { isDeliveredStatus } from "./factory-output-actions.shared";
import { runLaunchPrep } from "./execution/launch-prep.server";
import { freePort } from "./execution/free-port.server";
import type { proveWorkingApp } from "./execution/prove-working-app.server";
import {
  PreviewError,
  startPreviewApp,
  stopPreviewProcess,
} from "./execution/start-preview.server";
import type { HealthyBinding } from "./formation/form-team.shared";
import {
  archivedRestartDecision,
  exhaustedReviewDecision,
  knowledgeGapDecision,
  continuationApprovalDecision,
  managedPiRecoveryDecision,
  managedPiCompletionDecision,
  recoveryDecision,
  repairApprovalDecision,
  startApprovalDecision,
  stationFailedDecision,
  waitingForProviderDecision,
} from "./governor/decisions.shared";
import {
  factoryReloadBlockedReason,
  factoryReloadBlockers,
  type FactoryReloadGuardResult,
} from "./factory-reload.shared";
import { measureFactoryDisk, type FactoryDiskUsage } from "./factory-disk-usage.shared";
import { bindingForProvider } from "./factory-planning-provider.shared";
import { planFactoryFileDeletion, removeFactoryDirectory } from "./factory-file-delete.shared";
import {
  applyFactoryArchive,
  classifyFactoryStorage,
  countFactoryAgents,
  ledgerWorkspaceCount,
  type FactoryStorageScan,
} from "./factory-storage-scan.shared";
import {
  EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
  EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
  EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE,
  createFactoryBindLogger,
  type FactoryBindCause,
  type FactoryBindKind,
} from "./factory-workspace-bind.shared";
import { createFactoryDiagLogger, factoryCwdName } from "./factory-diag.shared";
import {
  INCOMPATIBLE_CHECKPOINT_MESSAGE,
  MISMATCHED_CHECKPOINT_MESSAGE,
  UNREADABLE_CHECKPOINT_MESSAGE,
  checkpointProgressRequiresNewFactory,
} from "./factory-checkpoint-progress.shared";
import { inspectProject, projectHasGit } from "./governor/evidence-scanner.server";
import { diagnoseFloorRecover, gitErrorIsAutoFixable } from "./factory-recover.shared";
import { healFailedStationPresentation } from "./factory-self-heal.shared";
import { acceptPlanCommand, replacementRunCommand } from "./factory-resume.shared";
import { createAutomaticRetry } from "./recovery/automatic-retry.shared";
import { goalWithLocalPrSize } from "./modes/pull-request-size.server";
import {
  factoryProviderPool,
  bindingProvider,
  rebaseFactoryPoolToLive,
  selectLiveMaker,
  uniqueBindings,
} from "./harness/factory-pool.shared";
import {
  assignInstanceBindings,
  independentPinnedCheckerMissing,
  listsLiveFactory,
  occupyingFactoryLabel,
  occupancyAgentStatus,
  occupiesLiveWorkerSlot,
  parallelInstanceLimitMessage,
  type LiveFactoryBinding,
  type OccupyingFactory,
} from "./harness/machine-instances.shared";
import { loadMachineSettings } from "./harness/machine-instances.server";
import {
  automaticProviderSwitchCommandId,
  planAutomaticStationProviderRecovery,
  stationFailedFromProvider,
  withAutomaticStationProviders,
} from "./harness/automatic-provider-switch.shared";
import {
  rebindFactoryDispatchToLiveCatalog,
  validateRuntimePlanTranslation,
} from "./harness/live-factory-rebind.shared";
import { eligibleFactoryBindings, observedCatalogBindings } from "./harness/provider-quota.shared";
import { createProviderHealthTracker } from "./harness/provider-health.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
  checkpointBindings,
  runProviderClasses,
  withBindingCapabilities,
} from "./harness/provider-capabilities.server";
import type { FactoryId, ProviderModelRef } from "./ids.shared";
import type { FactoryPreviewPatch } from "./factory-rpc.shared";
import type { FactoryStationControlCommand } from "./factory-station-control.shared";
import {
  latestStationSwitch,
  providerSwitchDigest,
  receiptSwitchedStation,
  stationSwitchReceipts,
  stationsYouSwitched,
} from "./factory-station-switch-receipts.server";
import {
  overlayAllowsFailedProviderSwitch,
  providerSwitchCollapsesIndependentReview,
} from "./factory-station-controls-view.shared";
import type { KnowledgeProvider } from "./ports.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { isPullRequestPackId } from "./packs/pack.shared";
import { authorizeDelivery } from "./policy/factory-policy.shared";
import { reviewProductLook } from "./packs/visual-review.shared";
import { seatsFromSnapshot, type FactorySeat } from "./projections/factory-seats.shared";
import { readStationPlans } from "./projections/station-plan.server";
import type { StationPlanRecord } from "./projections/station-plan.shared";
import { readIntentOutcomes } from "./knowledge/station-checklist.server";
import { applyDeliveryReviewIntegrity } from "./projections/project-floor.shared";
import {
  applyOverlay,
  emptyReceipts,
  mergeFloorOverlays,
  mergeReceipts,
  overlayAfterAcceptPlan,
  overlayForLiveRun,
  overlayWithSalvagedRunnable,
  type FloorOverlay,
} from "./projections/floor-overlay.shared";
import {
  loadFloorOverlay,
  readFactoryRunReport,
  reconstructFloorOverlay,
  writeFactoryRunReport,
  writeFloorOverlay,
} from "./projections/floor-overlay-io.server";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type { FactoryBuilderEdge, FactoryBuilderState } from "./builder/graph.shared";
import {
  builderNodes,
  customDependenciesByStation,
  normalizeCustomEdges,
  planFingerprint,
  withoutSystemEdges,
} from "./builder/graph.shared";
import { activeBuilderCommandId, loadActiveBuilderGraph } from "./builder/graph-io.server";
import { loadFactoryKnowledge } from "./projections/factory-knowledge.server";
import { withRunnableSteps } from "./projections/run-report.shared";
import {
  attachWatchAgentIds,
  withUnavailableWatchAgentActivity,
} from "./projections/watch-agent-ids.shared";
import { resolveGitCommonDir, factoryRoot } from "./recovery/git-common-dir.server";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { assertWriter, loadFactory, replayEvents } from "./recovery/local-fs.server";
import { refreshGitRemoteRecovery } from "./recovery/git-remote.server";
import type {
  FactorySavedRunSummary,
  FactoryQuarantineReceipt,
  LedgerSnapshot,
  PreflightResult,
} from "./recovery/ledger-state.shared";
import type { ReviewSource } from "./recovery/review-branch.shared";
import type { OwnedReviewWorkspaceOwnership } from "./recovery/owned-review-workspace.shared";
import {
  prepareOwnedReviewWorkspaceFromPromotion,
  resolveOwnedReviewWorkspaceProject,
} from "./recovery/owned-review-workspace.server";
import { runUpgradeVerification } from "./recovery/upgrade-verification.server";
import { providerRetryMessage } from "./provider-retry.shared";
import { compileFactoryTemplate, withRequiredSlotBindings } from "./templates/compiler.server";
import {
  claimPendingFactoryTemplate,
  loadPendingFactoryTemplate,
} from "./templates/snapshot.server";
import type { FactoryTemplateV1 } from "./templates/template.shared";
import { resolvedPackIdForTemplate } from "./templates/validate.shared";
import {
  loadHostProviderCatalog,
  loadRecoveryBindings,
  signedOutProviders,
  loadHostProviderUsage,
  loadInteractiveHostProviderCatalog,
  loadInteractiveHostProviderPreflight,
  refreshWaitingProviderCatalog,
  ProviderRetryError,
  type HostProviderCatalog,
  type HostProviderCatalogClock,
  type HostProviderUsage,
} from "./templates/providers.server";
import {
  inspectApprovedIntent,
  intentContractDigest,
  pinApprovedIntent,
  reviewedContinuationIntent,
} from "./execution/approved-intent.server";
import type {
  FactoryHostReproofContext,
  FactoryHostReproofInput,
} from "./readiness-recovery.shared";
import { prepareHostReproof, readHostReproofContext } from "./readiness-recovery.server";

const STOP_CAPTURE_TIMEOUT_MS = 10_000;

async function pinContinuationIntentIfNeeded(input: {
  cwd: string;
  factoryId: string;
  service: FactoryService;
  lease?: PendingDispatchLease;
}): Promise<void> {
  input.lease?.assertActive();
  const ledger = await input.service.ledger(input.factoryId);
  input.lease?.assertActive();
  if (ledger.packId !== "app-maker-checker.v1" || !ledger.linkedFromFactoryId) {
    return;
  }
  const inspected = await inspectApprovedIntent({ cwd: input.cwd, factoryId: input.factoryId });
  input.lease?.assertActive();
  if (inspected.kind === "ok") {
    return;
  }
  if (inspected.kind !== "missing") {
    throw new FactoryServiceError(
      inspected.kind === "damaged" ? "approved_intent_damaged" : "approved_intent_mismatched",
      inspected.message,
    );
  }
  const intent = reviewedContinuationIntent(ledger.goal);
  input.lease?.assertActive();
  await pinApprovedIntent({
    cwd: input.cwd,
    factoryId: input.factoryId,
    intent,
    digest: intentContractDigest(intent),
  });
}

export interface FactoryRuntime {
  withHost(api: openKalsApi): FactoryRuntime;
  sidebarLiveState(
    factoryId: FactoryId,
    cwd: string,
    status: FactoryStatus,
  ): Promise<{ engineAttached: boolean; occupiesSlot: boolean | null }>;
  start(input: {
    gamePlanSource?: GamePlanPublication;
    cwd: string;
    workspaceId?: string;
    launchFingerprint?: string;
    hostBrowserEvidence?: HostBrowserEvidenceRequirement;
    goal: string;
    reviewSource?: ReviewSource;
    reviewWorkspaceOwnership?: OwnedReviewWorkspaceOwnership;
    packId: string;
    defaultMakerProvider?: ProviderModelRef;
    defaultCheckerProvider?: ProviderModelRef;
    preferredMakerProviderId?: string;
    providerPool?: ProviderModelRef[];
    expectedProviderSelection?: FactoryProviderSelectionSnapshotV1;
    modelEffort?: FactoryModelEffort;
    executionStrategy?: FactoryExecutionStrategy;
    attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }>;
  }): Promise<FactorySnapshot>;
  snapshot(input: {
    cwd: string;
    workspaceId?: string;
    factoryId: FactoryId;
  }): Promise<FactorySnapshot>;
  adoptWorkspace(input: {
    cwd: string;
    workspaceId: string;
    factoryId: FactoryId;
    expectedRevision: number;
  }): Promise<FactorySnapshot>;
  hostReproofContext(input: {
    cwd: string;
    workspaceId: string;
    factoryId: FactoryId;
  }): Promise<FactoryHostReproofContext>;
  hostReproof(input: FactoryHostReproofInput): Promise<{
    snapshot: FactorySnapshot;
    context: FactoryHostReproofContext;
  }>;
  stationControl(input: {
    cwd: string;
    workspaceId: string;
    factoryId: FactoryId;
    command: FactoryStationControlCommand;
  }): Promise<{
    snapshot: FactorySnapshot;
    controls: NativeStationControlState[];
    providerOptions: ProviderModelRef[];
  }>;
  /** The workspace a run is bound to, from its ledger; Medic asks when a summary row has none. */
  executionWorkspaceId(input: { cwd: string; factoryId: FactoryId }): Promise<string | undefined>;
  stationControls(input: { cwd: string; workspaceId: string; factoryId: FactoryId }): Promise<{
    snapshot: FactorySnapshot;
    controls: NativeStationControlState[];
    providerOptions: ProviderModelRef[];
  }>;
  builder(input: { cwd: string; workspaceId?: string; factoryId: FactoryId }): Promise<{
    snapshot: FactorySnapshot;
    editable: boolean;
    state: FactoryBuilderState | null;
    diagnostic: { code: string; message: string } | null;
  }>;
  saveBuilder(input: {
    cwd: string;
    workspaceId?: string;
    factoryId: FactoryId;
    commandId: string;
    expectedRevision: number;
    planFingerprint: string;
    customEdges: FactoryBuilderEdge[];
  }): Promise<{
    snapshot: FactorySnapshot;
    editable: boolean;
    state: FactoryBuilderState | null;
    diagnostic: { code: string; message: string } | null;
  }>;
  command(input: {
    cwd: string;
    workspaceId?: string;
    factoryId: FactoryId;
    command: FactoryCommand;
  }): Promise<FactorySnapshot>;
  seats(input: { cwd: string; workspaceId?: string; factoryId: FactoryId }): Promise<FactorySeat[]>;
  /** Read-only: each station's recorded plan (agent task list, else its checklist rows). */
  stationPlans(input: {
    cwd: string;
    workspaceId?: string;
    factoryId: FactoryId;
  }): Promise<StationPlanRecord[]>;
  run(input: { cwd: string; workspaceId?: string; factoryId: FactoryId }): Promise<FactorySnapshot>;
  previewStop(input: {
    cwd: string;
    workspaceId: string;
    factoryId: FactoryId;
  }): Promise<FactoryPreviewPatch>;
  preflight(input: { cwd: string; workspaceId?: string }): Promise<
    PreflightResult & {
      pendingPackId:
        | "app-maker-checker.v1"
        | "software-application.v1"
        | "pull-request.v1"
        | "pull-request-shaped.v1"
        | null;
      unboundFactories?: Array<{
        factoryId: FactoryId;
        status: FactorySnapshot["status"];
        goal: string;
        revision: number;
      }>;
      damagedFactories?: Array<{
        factoryId: FactoryId;
        health: "corrupt" | "incomplete" | "unsupported_version";
        ownership: "unknown";
      }>;
      cleanupCandidateIds?: FactoryId[];
      primaryFactoryId?: FactoryId;
      savedRuns?: FactorySavedRunSummary[];
      quarantinedRuns?: FactoryQuarantineReceipt[];
    }
  >;
  cleanupSavedRuns(input: {
    cwd: string;
    workspaceId: string;
    runs: Array<{ factoryId: FactoryId; expectedRevision: number }>;
  }): Promise<Array<FactoryQuarantineReceipt & { reason: "saved_run_cleanup" }>>;
  restoreSavedRun(input: {
    cwd: string;
    workspaceId: string;
    quarantineId: string;
    expectedRevision: number;
  }): Promise<FactoryQuarantineReceipt>;
  reloadGuard(): Promise<FactoryReloadGuardResult>;
  storageScan(nowMs: number): Promise<FactoryStorageScan>;
  archiveStorage(factoryIds: readonly string[]): Promise<{
    completed: string[];
    untouched: Array<{ factoryId: string; reason: "not_selectable" | "unknown" | "unchanged" }>;
  }>;
  deleteStorage(factoryIds: readonly string[]): Promise<{
    completed: string[];
    untouched: Array<{
      factoryId: string;
      reason: "not_archived" | "outside_root" | "active_reference" | "missing_path" | "failed";
    }>;
  }>;
  storageUsage(factoryId: string): Promise<FactoryDiskUsage & { factoryId: string }>;
  cancelStorageUsage(factoryId: string): void;
  occupyingState(): Promise<{
    count: number;
    makers: ProviderModelRef[];
    factories: OccupyingFactory[];
  }>;
  parallelCapacity(): Promise<{ ok: boolean; message: string | null }>;
  shutdown(): Promise<void>;
}

export interface FactoryRuntimeOptions {
  /** Deterministic timing port for read-only formation/provider controls. */
  providerPreflightClock?: HostProviderCatalogClock;
  /** Construction-only scheduling port for permission and recovery checks. */
  automaticRetryFactory?: typeof createAutomaticRetry;
  host?: AgentHost;
  openkals?: openKalsApi;
  knowledge?: KnowledgeProvider;
  stationTimeoutMs?: number;
  /**
   * How long a run waiting for a provider waits before each try it makes by itself.
   * Default: 1, 5 and 15 minutes. An empty list turns self-retry off.
   */
  automaticRetryDelaysMs?: readonly number[];
  /** Waits before each try to re-attach a running Factory whose engine is gone. */
  automaticReattachDelaysMs?: readonly number[];
  /**
   * How recently a detached or waiting run must have worked to re-attach or retry by itself.
   * Older runs were left, not interrupted; they wait for Resume or Retry. Default: 24 hours.
   */
  automaticReattachRecentMs?: number;
  hostBrowserVerification?: HostBrowserVerificationService;
  stopCaptureTimeoutMs?: number;
  skipLiveModes?: boolean;
  enforceParallelLimit?: boolean;
  bindings?: HealthyBinding[];
  proveWorkingApp?: typeof proveWorkingApp;
  /** Test seam for preview startup while a runtime shutdown is in progress. */
  startPreviewApp?: typeof startPreviewApp;
  /** Test seam for the bounded owned preview process shutdown. */
  stopPreviewProcess?: typeof stopPreviewProcess;
  /** Test seam for persisted Floor state at the preview lifecycle boundary. */
  writeFloorOverlay?: typeof writeFloorOverlay;
  /** Test seam for the read-only Floor reconstruction used by presentation. */
  reconstructFloorOverlay?: typeof reconstructFloorOverlay;
  /** Test seam for rate-limited factory.bind stdout used on other-machine DMGs. */
  logBind?: (line: string) => void;
  /** Test seam for factory.diag stdout shipped in Help copy. */
  logDiag?: (line: string) => void;
}

export async function checkpointStoppedSession<T>(input: {
  capture: Promise<T>;
  dispose: () => Promise<void>;
  disposeTimeoutMs?: number;
}): Promise<T> {
  const stopped = await input.capture;
  const disposeTimeoutMs = input.disposeTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      input.dispose().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, disposeTimeoutMs));
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
  return stopped;
}

interface LivePreview {
  child: ChildProcess;
  url: string;
  cwd: string;
}

interface AcceptedDispatchInput {
  cwd: string;
  factoryId: FactoryId;
  service: FactoryService;
  priorStatus: FactorySnapshot["status"];
  refreshWaitingProviders?: boolean;
  independentReviewRetry?: IndependentReviewRetryRequest;
  beforeDispatch?: (lease: PendingDispatchLease) => Promise<void>;
}

async function listedFactoryAgentCounts(
  agentHost: AgentHost | null,
): Promise<Map<string, number> | null> {
  if (!agentHost) return null;
  try {
    return countFactoryAgents(await agentHost.list());
  } catch {
    return null;
  }
}

function genericEvidenceInspectionKey(
  ledgerRevision: number,
  report: FactorySnapshot["runReport"] | null,
): string {
  const lookRows = (report?.visual ?? [])
    .filter((item) => item.id === "look")
    .map((item) => ({ status: item.status, path: item.path ?? null }));
  return createHash("sha256").update(JSON.stringify({ ledgerRevision, lookRows })).digest("hex");
}

export function retryCatalogSupportsApprovedDispatch(input: {
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
  catalog: HostProviderCatalog;
  usage: readonly HostProviderUsage[] | null;
}): boolean {
  const catalogBindings = observedCatalogBindings(input.catalog);
  if (!catalogBindings) return false;
  const classes = {
    ...input.assembly.resolvedProviderClasses,
    ...input.catalog.bindingClasses,
  };
  const selectedPool = input.assembly.providerSelection
    ? [
        ...input.catalog.defaultBindings.filter((binding) =>
          input.assembly.providerSelection!.automaticDefaults.some(
            (approved) => bindingProvider(approved) === bindingProvider(binding),
          ),
        ),
        ...input.assembly.providerSelection.explicitBindings,
      ]
    : rebaseFactoryPoolToLive(
        input.assembly.providerPool,
        catalogBindings,
        input.catalog.providers,
      );
  const eligible = eligibleFactoryBindings({
    pool: selectedPool,
    catalogBindings,
    usage: input.usage,
  }).bindings;
  if (eligible.length === 0) return false;
  const approvedAssembly = { ...input.assembly, resolvedProviderClasses: classes };
  const rebound = rebindFactoryDispatchToLiveCatalog({
    assembly: approvedAssembly,
    plan: input.plan,
    catalogBindings: eligible,
    catalogDefaultBindings: input.catalog.defaultBindings.filter((binding) =>
      eligible.includes(binding),
    ),
  });
  if (!rebound.plan.stations.every((station) => eligible.includes(station.provider))) return false;
  if (
    approvedAssembly.governorProvider !== "auto" &&
    !eligible.includes(approvedAssembly.governorProvider)
  ) {
    return false;
  }
  return validateRuntimePlanTranslation(input.plan, rebound.plan, classes);
}

export function createFactoryRuntime(options: FactoryRuntimeOptions = {}): FactoryRuntime {
  const services = new Map<string, FactoryService>();
  const diskUsageCancels = new Map<string, AbortController>();
  const sessions = new Map<FactoryId, DispatchSession>();
  const failedPreservations = new Set<FactoryId>();
  const overlays = new Map<FactoryId, FloorOverlay>();
  const lastEvidenceEnrichment = new Map<FactoryId, number>();
  const inspectedGenericEvidence = new Map<FactoryId, string>();
  const previews = new Map<FactoryId, LivePreview>();
  const startingPreviews = new Map<FactoryId, ChildProcess>();
  const previewTransitions = new Map<FactoryId, Promise<void>>();
  const startingWorkspaces = new Set<string>();
  const commandTransactions = new Map<FactoryId, Promise<void>>();
  const resuming = new Set<FactoryId>();
  const dispatching = new Map<FactoryId, PendingDispatchAttempt>();
  const holderId = `plugin-${randomUUID()}`;
  const launchPreviewApp = options.startPreviewApp ?? startPreviewApp;
  const stopOwnedPreviewProcess = options.stopPreviewProcess ?? stopPreviewProcess;
  const persistFloorOverlay = options.writeFloorOverlay ?? writeFloorOverlay;
  const reconstructPresentationOverlay = options.reconstructFloorOverlay ?? reconstructFloorOverlay;
  const bindLog = createFactoryBindLogger({
    write: options.logBind ?? ((line) => process.stdout.write(`${line}\n`)),
  });
  const diag = createFactoryDiagLogger({
    write: options.logDiag ?? ((line) => process.stdout.write(`${line}\n`)),
  });
  let host = options.host ?? null;
  let openkals = options.openkals;
  let closed = false;
  // A run that stops to wait for a provider tries again by itself, a few times, through the
  // same recovery as Retry: it re-reads quotas and sign-ins and moves stalled stations to any
  // eligible model. The user's Retry stays available the whole time.
  const waitingFactoryCwd = new Map<FactoryId, string>();
  let self: FactoryRuntime | null = null;
  const makeAutomaticRetry = options.automaticRetryFactory ?? createAutomaticRetry;
  const automaticRetry = makeAutomaticRetry({
    delaysMs: options.automaticRetryDelaysMs ?? [60_000, 5 * 60_000, 15 * 60_000],
    repeatLastDelay: true,
    attempt: async (key, tries) => {
      const cwd = waitingFactoryCwd.get(key as FactoryId);
      return cwd ? await retryWaitingFactory(cwd, key as FactoryId, tries) : "done";
    },
  });
  function scheduleAutomaticRetry(cwd: string, factoryId: FactoryId): void {
    if (closed || isFactoryObserver()) return;
    waitingFactoryCwd.set(factoryId, cwd);
    automaticRetry.schedule(factoryId);
  }
  // A Factory's engine lives in this process. After the daemon restarts (an install, an update,
  // a crash) a run still marked running has no engine and nothing moves until someone presses
  // Resume. Finding one, the runtime presses it: the same command, with backoff, the run's own
  // checkpoint, so a station the user paused stays paused.
  const detachedFactoryCwd = new Map<FactoryId, string>();
  const automaticReattach = makeAutomaticRetry({
    delaysMs: options.automaticReattachDelaysMs ?? [2_000, 60_000, 5 * 60_000],
    repeatLastDelay: true,
    attempt: async (key, tries) => {
      const cwd = detachedFactoryCwd.get(key as FactoryId);
      return cwd ? await reattachDetachedFactory(cwd, key as FactoryId, tries) : "done";
    },
  });
  function scheduleAutomaticReattach(cwd: string, factoryId: FactoryId): void {
    if (
      isFactoryObserver() ||
      closed ||
      !host ||
      activeSession(factoryId) ||
      dispatching.has(factoryId)
    )
      return;
    detachedFactoryCwd.set(factoryId, cwd);
    automaticReattach.schedule(factoryId);
  }
  /**
   * The workspace a run is bound to, from its own ledger. A call the runtime makes for itself
   * names it, as the Floor does; a bound run refuses a call that names none.
   */
  async function boundWorkspaceId(cwd: string, factoryId: FactoryId): Promise<string | undefined> {
    const ledger = await (await serviceFor(cwd)).ledger(factoryId);
    return ledger.executionWorkspaceId ?? undefined;
  }
  /** The engine writes its checkpoint as the run moves; its age is the run's last work. */
  async function workedRecently(cwd: string, factoryId: FactoryId): Promise<boolean> {
    try {
      const root = factoryRoot(await resolveGitCommonDir(cwd), factoryId);
      const written = await stat(path.join(root, ENGINE_CHECKPOINT_FILE));
      if (options.automaticReattachRecentMs === undefined) {
        const checkpoint = await loadNativeCheckpoint(root);
        if (checkpoint && executionLimits(checkpoint.assembly).maxWallTimeMinutes === null)
          return true;
      }
      const recent = options.automaticReattachRecentMs ?? 24 * 60 * 60_000;
      return Date.now() - written.mtimeMs <= recent;
    } catch {
      return false;
    }
  }
  async function reattachDetachedFactory(
    cwd: string,
    factoryId: FactoryId,
    tries: number,
  ): Promise<"done" | "again"> {
    const runtime = self;
    if (closed || !runtime) return "done";
    // A chosen finite run retains the inactivity guard; an authorized unlimited run may
    // recover next day. The status and user-decision checks below still apply.
    if (!(await workedRecently(cwd, factoryId))) return "done";
    try {
      const workspaceId = await boundWorkspaceId(cwd, factoryId);
      const snapshot = await runtime.snapshot({ cwd, factoryId, workspaceId });
      // Only a run still detached with nothing asked of the user; anything since wins.
      if (
        snapshot.status !== "running" ||
        snapshot.engineAttached !== false ||
        snapshot.pendingDecision
      ) {
        if (snapshot.engineAttached) automaticReattach.reset(factoryId);
        return "done";
      }
      diag.record({
        event: "automatic_reattach",
        op: "command",
        cwdName: factoryCwdName(cwd),
        factoryId,
        status: snapshot.status,
        count: tries,
      });
      await runtime.command({
        cwd,
        factoryId,
        workspaceId,
        command: {
          id: `cmd_resume_auto_${String(Date.now())}`,
          expectedRevision: snapshot.revision,
          kind: "resume",
        },
      });
      const after = await runtime.snapshot({ cwd, factoryId, workspaceId });
      if (after.engineAttached) {
        automaticReattach.reset(factoryId);
        return "done";
      }
      // A run the resume moved on (waiting for a model, needs you) has its own path now.
      return after.status === "running" && !after.pendingDecision ? "again" : "done";
    } catch (error) {
      diag.record({
        event: "automatic_reattach",
        op: "command",
        cwdName: factoryCwdName(cwd),
        factoryId,
        code: error instanceof FactoryServiceError ? error.code : "unknown",
        count: tries,
      });
      return "again";
    }
  }
  async function retryWaitingFactory(
    cwd: string,
    factoryId: FactoryId,
    tries: number,
  ): Promise<"done" | "again"> {
    const runtime = self;
    if (closed || !runtime) return "done";
    // Keep the inactivity guard for finite runs. Unlimited runs may wait overnight for
    // their pinned provider; a user pause or Stop still wins below.
    if (!(await workedRecently(cwd, factoryId))) {
      diag.record({
        event: "automatic_retry",
        op: "command",
        cwdName: factoryCwdName(cwd),
        factoryId,
        reason: "left",
        count: tries,
      });
      return "done";
    }
    try {
      const workspaceId = await boundWorkspaceId(cwd, factoryId);
      const snapshot = await runtime.snapshot({ cwd, factoryId, workspaceId });
      // Only a run still waiting on this decision; anything the user did since wins.
      if (
        snapshot.status !== "waiting_for_provider" ||
        snapshot.pendingDecision?.id !== "waiting_for_provider"
      ) {
        return "done";
      }
      diag.record({
        event: "automatic_retry",
        op: "command",
        cwdName: factoryCwdName(cwd),
        factoryId,
        status: snapshot.status,
        count: tries,
      });
      const after = await runtime.command({
        cwd,
        factoryId,
        workspaceId,
        command: acceptPlanCommand(snapshot),
      });
      // A schedule requested inside this in-flight try is deduplicated. Rearm here
      // only when the returned state still authorizes this automatic retry.
      return after.status === "waiting_for_provider" &&
        after.pendingDecision?.id === "waiting_for_provider"
        ? "again"
        : "done";
    } catch (error) {
      diag.record({
        event: "automatic_retry",
        op: "command",
        cwdName: factoryCwdName(cwd),
        factoryId,
        code: error instanceof FactoryServiceError ? error.code : "unknown",
        count: tries,
      });
      return "again";
    }
  }

  const enforceParallelLimit = options.enforceParallelLimit ?? options.skipLiveModes !== true;

  async function factoryWorkerAgentStatuses(
    cwd: string,
    factoryId: FactoryId,
  ): Promise<string[] | null> {
    if (host) {
      try {
        const listed = await host.list();
        return listed
          .filter((entry) => entry.labels?.[FACTORY_LABEL_FACTORY_ID] === factoryId)
          .filter((entry) => entry.labels?.[FACTORY_LABEL_ROLE] !== "governor")
          .map((entry) => occupancyAgentStatus(entry));
      } catch {
        // Fall through to the host catalog list when observation fails.
      }
    }
    if (!openkals) {
      return null;
    }
    try {
      const listed = await openkals.agents.list({
        cwd,
        filter: { includeArchived: false },
      });
      return listed.entries
        .filter((entry) => entry.agent.labels?.[FACTORY_LABEL_FACTORY_ID] === factoryId)
        .filter((entry) => entry.agent.labels?.[FACTORY_LABEL_ROLE] !== "governor")
        .map((entry) => occupancyAgentStatus(entry.agent));
    } catch {
      return null;
    }
  }

  async function listOccupyingFactories(exceptFactoryId?: FactoryId): Promise<{
    count: number;
    makers: ProviderModelRef[];
    factories: OccupyingFactory[];
  }> {
    const occupying = new Map<string, OccupyingFactory>();
    for (const service of services.values()) {
      const preflight = await service.preflight();
      for (const id of preflight.factoryIds) {
        if (id === exceptFactoryId || occupying.has(id)) {
          continue;
        }
        try {
          const ledger = await service.ledger(id);
          const overlay = await mergedOverlay(ledger.cwd, id, sessions.get(id)?.overlay);
          const live = activeSession(id);
          const occupancy = {
            status: ledger.status,
            tasks: live
              ? nativeStationControlStates(live.engine, id).map((control) => ({
                  id: control.stationId,
                  status: control.status,
                  controlState: control.controlState,
                }))
              : (overlay.tasks ?? []),
          };
          if (!listsLiveFactory(occupancy)) {
            continue;
          }
          const agentStatuses = await factoryWorkerAgentStatuses(ledger.cwd, id);
          occupying.set(id, {
            factoryId: id,
            workspaceId: ledger.sourceWorkspaceId ?? ledger.executionWorkspaceId ?? null,
            cwd: ledger.cwd,
            status: ledger.status,
            name: occupyingFactoryLabel({ cwd: ledger.cwd, goal: ledger.goal }),
            maker: ledger.assembly.defaultMakerProvider,
            occupiesSlot: occupiesLiveWorkerSlot({
              ...occupancy,
              engineAttached: Boolean(live),
              agentStatuses,
            }),
          });
        } catch {
          continue;
        }
      }
    }
    const factories = [...occupying.values()];
    const occupyingSlots = factories.filter((factory) => factory.occupiesSlot);
    const occupyingIds = new Set(occupyingSlots.map((factory) => factory.factoryId));
    let inFlight = startingWorkspaces.size;
    for (const [id, attempt] of dispatching) {
      if (attempt.admitting && id !== exceptFactoryId && !occupyingIds.has(id)) {
        inFlight += 1;
      }
    }
    return {
      count: occupyingSlots.length + inFlight,
      makers: occupyingSlots
        .map((factory) => factory.maker)
        .filter((maker): maker is ProviderModelRef => Boolean(maker)),
      factories,
    };
  }

  async function assertParallelCapacity(
    input: {
      exceptFactoryId?: FactoryId;
      reserved?: number;
    } = {},
  ): Promise<void> {
    if (!enforceParallelLimit) {
      return;
    }
    const settings = await loadMachineSettings();
    const occupying = await listOccupyingFactories(input.exceptFactoryId);
    if (occupying.count + (input.reserved ?? 0) > settings.maxParallelInstances) {
      const occupyingSlots = occupying.factories.filter((factory) => factory.occupiesSlot);
      diag.record({
        event: "occupancy_denied",
        op: "assert_capacity",
        cwdName: "machine",
        cap: settings.maxParallelInstances,
        count: occupying.count,
        inFlight: occupying.count - occupyingSlots.length,
        occupying:
          occupyingSlots.map((factory) => `${factory.name}:${factory.status}`).join(",") || "none",
      });
      throw new FactoryServiceError(
        "parallel_instance_limit",
        parallelInstanceLimitMessage(occupyingSlots.map((factory) => factory.name)),
      );
    }
  }

  async function readParallelCapacity(): Promise<{ ok: boolean; message: string | null }> {
    if (!enforceParallelLimit) {
      return { ok: true, message: null };
    }
    const settings = await loadMachineSettings();
    const occupying = await listOccupyingFactories();
    if (occupying.count >= settings.maxParallelInstances) {
      return {
        ok: false,
        message: parallelInstanceLimitMessage(
          occupying.factories
            .filter((factory) => factory.occupiesSlot)
            .map((factory) => factory.name),
        ),
      };
    }
    return { ok: true, message: null };
  }

  function serializeCommand<T>(factoryId: FactoryId, work: () => Promise<T>): Promise<T> {
    const previous = commandTransactions.get(factoryId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    commandTransactions.set(factoryId, settled);
    void settled.then(() => {
      if (commandTransactions.get(factoryId) === settled) {
        commandTransactions.delete(factoryId);
      }
    });
    return next;
  }

  async function serviceFor(cwd: string): Promise<FactoryService> {
    try {
      await ensureFactoryGitRepository(cwd);
    } catch (error) {
      throw wrapServiceError(error);
    }
    const gitCommonDir = await resolveGitCommonDir(cwd);
    const existing = services.get(gitCommonDir);
    if (existing) {
      return existing;
    }
    const created = createFactoryService({ gitCommonDir, holderId, cwd });
    services.set(gitCommonDir, created);
    return created;
  }

  async function rememberOverlay(
    cwd: string,
    factoryId: FactoryId,
    overlay: FloorOverlay,
  ): Promise<void> {
    const session = sessions.get(factoryId);
    if (session) {
      session.overlay = overlay;
    } else {
      overlays.set(factoryId, overlay);
    }
    await persistFloorOverlay(cwd, { ...overlay, factoryId }, factoryId);
  }

  // Reproof writes one complete overlay to disk. Do not merge it with an old
  // cache: stale delivery errors would otherwise overwrite its fresh receipt.
  function adoptPersistedOverlay(factoryId: FactoryId, overlay: FloorOverlay): void {
    const session = sessions.get(factoryId);
    if (session) {
      session.overlay = overlay;
    } else {
      overlays.set(factoryId, overlay);
    }
  }

  function discardCachedOverlay(factoryId: FactoryId): void {
    const session = sessions.get(factoryId);
    if (session) {
      session.overlay = {};
    }
    overlays.delete(factoryId);
  }

  async function mergedOverlay(
    cwd: string,
    factoryId: FactoryId,
    sessionOverlay?: FloorOverlay,
  ): Promise<FloorOverlay> {
    const disk = await loadFloorOverlay(cwd, factoryId);
    const memory = sessionOverlay ?? overlays.get(factoryId);
    return mergeFloorOverlays(disk, memory);
  }

  async function keepOverlayThroughDispatch(cwd: string, factoryId: FactoryId): Promise<void> {
    const prior = await mergedOverlay(cwd, factoryId);
    await rememberOverlay(cwd, factoryId, overlayAfterAcceptPlan(prior));
  }

  async function preserveAndDisposeSession(input: {
    cwd: string;
    session: DispatchSession;
    archiveAgents: boolean;
  }): Promise<boolean> {
    const { cwd, session } = input;
    session.abandoned = true;
    // Treat an in-progress checkpoint as blocking. A reload must not unload the
    // executor while it is waiting for a writer to settle.
    session.preservationFailed = true;
    // Capture the current revision before detach cancels the live executor.
    // The presentation cache may still describe an earlier review generation.
    const stoppedSnapshot = session.handle.snapshot();
    const capture = session.bound.captureStoppedWrites(
      options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
    );
    detachNativeEngineRun(session.engine, session.factoryId);
    try {
      // Disposal is queued behind the active station. Wait for the bounded
      // writer checkpoint first so a provider that never settles cancellation
      // cannot prevent Stop from returning its retained-work recovery state.
      const stopped = await checkpointStoppedSession({
        capture,
        dispose: () => session.handle.dispose(),
        disposeTimeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
      });
      session.overlay = {
        ...stoppedOverlayFromCheckpoint(stoppedSnapshot, session.overlay),
        artifactCommit: stopped.artifactCommit ?? session.overlay.artifactCommit,
      };
      await rememberOverlay(cwd, session.factoryId, session.overlay);
      if (input.archiveAgents && host) {
        await archiveFactoryAgents({
          host,
          factoryId: session.factoryId,
          force: true,
          cancelTimeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
        });
      }
      await session.artifacts.disposeFactory(session.factoryId);
      session.preservationFailed = false;
      failedPreservations.delete(session.factoryId);
      if (sessions.get(session.factoryId) === session) {
        sessions.delete(session.factoryId);
      }
      return true;
    } catch (error) {
      session.preservationFailed = true;
      const detail =
        error instanceof Error ? error.message : "Factory could not checkpoint partial work.";
      if (input.archiveAgents && host) {
        try {
          await archiveFactoryAgents({
            host,
            factoryId: session.factoryId,
            force: true,
            cancelTimeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
          });
        } catch {
          // Floor already has the checkpoint error. Host archive is best-effort after Stop.
        }
      }
      await rememberOverlay(cwd, session.factoryId, {
        ...stoppedOverlayFromCheckpoint(stoppedSnapshot, session.overlay),
        error: detail,
        pendingDecision: archivedRestartDecision({ partialWorkRetained: true }),
        previewUrl: null,
        steerTarget: null,
        activeStationId: null,
      });
      failedPreservations.add(session.factoryId);
      if (sessions.get(session.factoryId) === session) {
        sessions.delete(session.factoryId);
      }
      return false;
    }
  }

  async function resolvedOverlay(
    cwd: string,
    factoryId: FactoryId,
    status: FactorySnapshot["status"],
  ): Promise<FloorOverlay> {
    const reconstructed = gapIfNeeded(await reconstructPresentationOverlay(cwd), status);
    const session = sessions.get(factoryId);
    let merged: FloorOverlay;
    if (session) {
      merged = overlayWithSalvagedRunnable(session.overlay, reconstructed);
    } else {
      const memory = overlays.get(factoryId);
      const disk = await loadFloorOverlay(cwd, factoryId);
      if (disk) {
        merged = mergeFloorOverlays(overlayWithSalvagedRunnable(disk, reconstructed), memory);
      } else {
        merged = mergeFloorOverlays(reconstructed, memory);
      }
    }
    return overlayDecisions(merged, status);
  }

  type RetryCheckpointInspection =
    | { kind: "absent" }
    | { kind: "valid"; checkpoint: NativeCheckpoint }
    | {
        kind: "invalid";
        code:
          | "checkpoint_unreadable"
          | "checkpoint_mismatch"
          | "checkpoint_incompatible"
          | "managed_pi_recovery_required";
        message: string;
      };

  const unreadableCheckpointMessage = UNREADABLE_CHECKPOINT_MESSAGE;
  const mismatchedCheckpointMessage = MISMATCHED_CHECKPOINT_MESSAGE;
  const incompatibleCheckpointMessage = INCOMPATIBLE_CHECKPOINT_MESSAGE;

  /**
   * A retry after the live engine has gone away must fence the checkpoint that
   * will be restored, not an old Floor overlay. The general loader remains
   * tolerant for legacy callers, but retry must fail closed on persisted bytes
   * that cannot establish this Factory and plan.
   */
  async function retryCheckpointForLedger(
    ledger: LedgerSnapshot,
  ): Promise<RetryCheckpointInspection> {
    const inspected = await inspectNativeCheckpoint(
      factoryRoot(ledger.gitCommonDir, ledger.factoryId),
    );
    if (inspected.kind === "absent") {
      return inspected;
    }
    if (inspected.kind === "invalid" || inspected.kind === "managed_checkpoint_missing") {
      return {
        kind: "invalid",
        code: "checkpoint_unreadable",
        message: unreadableCheckpointMessage,
      };
    }
    if (inspected.kind === "incompatible") {
      return {
        kind: "invalid",
        code: "checkpoint_incompatible",
        message: incompatibleCheckpointMessage,
      };
    }
    const checkpoint = inspected.checkpoint;
    if (checkpoint.managedPiAttempts?.length) {
      try {
        // Journal admission does not prove the host owner. Dispatch rechecks every
        // goal and process before any station is admitted, including paused ones.
        planManagedPiRecovery(checkpoint);
      } catch {
        return {
          kind: "invalid",
          code: "managed_pi_recovery_required",
          message:
            "A previous Pi goal process cannot be proven stopped. Manual recovery is required before retrying this Factory.",
        };
      }
    }
    if (!ledger.plan) return { kind: "absent" };
    const checkpointRoot = factoryRoot(ledger.gitCommonDir, ledger.factoryId);
    let customDependencies: Record<string, string[]> | undefined;
    const builderId = activeBuilderCommandId(ledger.commandIds);
    if (builderId) {
      const graph = await loadActiveBuilderGraph(checkpointRoot, ledger.commandIds);
      if (
        !graph ||
        graph.factoryId !== ledger.factoryId ||
        graph.planFingerprint !== planFingerprint(ledger.packDigest, ledger.plan)
      ) {
        return {
          kind: "invalid",
          code: "checkpoint_mismatch",
          message: mismatchedCheckpointMessage,
        };
      }
      const systemEdges = compileStationGraph(ledger.plan.stations).flatMap((station) =>
        station.dependsOn.map((from) => ({ from, to: station.id })),
      );
      customDependencies = customDependenciesByStation(
        withoutSystemEdges(
          normalizeCustomEdges(builderNodes(ledger.plan), graph.customEdges),
          systemEdges,
        ),
      );
    }
    if (
      checkpoint.factoryId !== ledger.factoryId ||
      checkpoint.cwd !== ledger.cwd ||
      !validateRuntimePlanTranslation(
        ledger.plan,
        checkpoint.plan,
        runProviderClasses(
          ledger.assembly.resolvedProviderClasses,
          checkpointBindings(checkpoint.tasks),
        ),
        checkpoint.tasks,
        stationsYouSwitched(checkpoint, ledger.assembly),
      ) ||
      !checkpointTasksMatchPlan(checkpoint, ledger.assembly, customDependencies)
    ) {
      return {
        kind: "invalid",
        code: "checkpoint_mismatch",
        message: mismatchedCheckpointMessage,
      };
    }
    return { kind: "valid", checkpoint };
  }

  function checkpointTasksMatchPlan(
    checkpoint: NativeCheckpoint,
    approvedAssembly: FactoryAssemblyV1,
    customDependencies?: Readonly<Record<string, readonly string[]>>,
  ): boolean {
    const compiled = compileStationGraph(checkpoint.plan.stations, {
      customDependenciesByStation: customDependencies,
    });
    if (checkpoint.tasks.length !== compiled.length) return false;
    const providerPinOverrides: string[] = [];
    for (const station of compiled) {
      const planStation = checkpoint.plan.stations.find(
        (candidate) => candidate.stationId === station.id,
      );
      const task = checkpoint.tasks.find((candidate) => candidate.id === station.id);
      if (
        !(
          planStation !== undefined &&
          task?.role === planStation.role &&
          task.sourceRole === planStation.sourceRole &&
          task.name === planStation.name &&
          task.instructions === planStation.instructions &&
          task.skillId === planStation.skillId &&
          task.authority === planStation.authority &&
          task.parallelizable === planStation.parallelizable &&
          isDeepStrictEqual(task.dependsOn, station.dependsOn)
        )
      ) {
        return false;
      }
      const taskProviderPin = task.providerPin ?? planStation.providerPin;
      if (taskProviderPin === planStation.providerPin) {
        continue;
      }
      if (planStation.providerPin !== "preferred" || taskProviderPin !== "required") {
        return false;
      }
      providerPinOverrides.push(task.id);
    }
    return providerPinOverridesHaveReceipts(checkpoint, approvedAssembly, providerPinOverrides);
  }

  function providerPinOverridesHaveReceipts(
    checkpoint: NativeCheckpoint,
    approvedAssembly: FactoryAssemblyV1,
    stationIds: readonly string[],
  ): boolean {
    if (stationIds.length === 0) return true;
    const receipts = stationSwitchReceipts(checkpoint);
    const consumedReceipts = new Set<string>();
    return [...new Set(stationIds)].every((stationId) => {
      const switchedStation = receiptSwitchedStation(checkpoint, approvedAssembly, stationId);
      if (!switchedStation) return false;
      const receipt = receipts.find(
        (candidate) => !consumedReceipts.has(candidate.commandId) && switchedStation(candidate),
      );
      if (!receipt) return false;
      consumedReceipts.add(receipt.commandId);
      return true;
    });
  }

  /**
   * Who pinned a station to its provider, or null when it is not pinned. A pin the plan carries
   * is your Settings slot. A switch pins the station: yours always, Factory Medic's only on runs
   * it switched before its switches stopped pinning; the station's latest switch receipt says
   * which.
   */
  function stationPinOwner(
    checkpoint: NativeCheckpoint,
    approvedAssembly: FactoryAssemblyV1,
    stationId: string,
  ): "you" | "medic" | null {
    const task = checkpoint.tasks.find((candidate) => candidate.id === stationId);
    const station = checkpoint.plan.stations.find((candidate) => candidate.stationId === stationId);
    if (!task || !station || (task.providerPin ?? station.providerPin) !== "required") return null;
    if (station.providerPin === "required") return "you";
    const latest = latestStationSwitch(checkpoint, approvedAssembly, stationId);
    return latest?.commandId.startsWith(MEDIC_COMMAND_PREFIX) ? "medic" : "you";
  }

  /** A pin Factory Medic left is not your choice: the station goes back to its planned pin. */
  function withMedicPinsReleased(
    checkpoint: NativeCheckpoint,
    approvedAssembly: FactoryAssemblyV1,
  ): NativeCheckpoint {
    return {
      ...checkpoint,
      tasks: checkpoint.tasks.map((task) =>
        stationPinOwner(checkpoint, approvedAssembly, task.id) === "medic"
          ? {
              ...task,
              providerPin: checkpoint.plan.stations.find((station) => station.stationId === task.id)
                ?.providerPin,
            }
          : task,
      ),
    };
  }

  function recordBind(input: {
    kind: FactoryBindKind;
    cause: FactoryBindCause;
    op: string;
    cwd: string;
    workspaceId: string;
    factoryId?: string | null;
    requireListedHost: boolean;
    listed: boolean;
  }): void {
    bindLog.record({
      kind: input.kind,
      cause: input.cause,
      op: input.op,
      workspaceId: input.workspaceId,
      factoryId: input.factoryId ?? null,
      cwdName: path.basename(input.cwd),
      requireListedHost: input.requireListedHost,
      listed: input.listed,
    });
  }

  async function validateExecutionWorkspace(
    workspaceId: string,
    cwd: string,
    options?: { requireListedHost?: boolean; op?: string; factoryId?: string | null },
  ): Promise<void> {
    const requireListedHost = options?.requireListedHost ?? true;
    const op = options?.op ?? "validate";
    const factoryId = options?.factoryId ?? null;
    if (!openkals) {
      recordBind({
        kind: "missing_host",
        cause: "missing_openkals",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: false,
      });
      throw new FactoryServiceError(
        "missing_host",
        "The openKals workspace cannot be validated in this plugin session",
      );
    }
    const workspace = openkals.workspaces.ref?.(workspaceId);
    if (!workspace) {
      recordBind({
        kind: "missing_host",
        cause: "missing_workspace_ref",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: false,
      });
      throw new FactoryServiceError(
        "missing_host",
        "This openKals host cannot validate an existing workspace",
      );
    }
    let requestedDirectory: string;
    try {
      requestedDirectory = await realpath(cwd);
    } catch {
      recordBind({
        kind: "directory_gone",
        cause: "cwd_gone",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: false,
      });
      throw new FactoryServiceError(
        "execution_workspace_missing",
        EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
      );
    }
    let listedDirectory: string | null = null;
    try {
      const snapshot = await workspace.refresh();
      listedDirectory = snapshot?.workspaceDirectory ?? null;
    } catch {
      listedDirectory = null;
    }
    if (!listedDirectory) {
      recordBind({
        kind: requireListedHost ? "lookup_failed" : "lookup_skipped",
        cause: "refresh_miss",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: false,
      });
      if (!requireListedHost) return;
      throw new FactoryServiceError(
        EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
        EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE,
      );
    }
    let selectedDirectory: string;
    try {
      selectedDirectory = await realpath(listedDirectory);
    } catch {
      // Host list still points at a disposed worktree/path, but the Factory project
      // cwd already resolved above. Do not paint this as a soft list-miss that
      // blocks start/open — allow the live project folder.
      recordBind({
        kind: "lookup_skipped",
        cause: "listed_path_gone",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: true,
      });
      return;
    }
    if (path.normalize(selectedDirectory) !== path.normalize(requestedDirectory)) {
      recordBind({
        kind: "mismatch",
        cause: "directory_mismatch",
        op,
        cwd,
        workspaceId,
        factoryId,
        requireListedHost,
        listed: true,
      });
      throw new FactoryServiceError(
        "execution_workspace_mismatch",
        "The selected openKals workspace does not own this Factory project directory",
      );
    }
  }

  async function authorizeFactoryWorkspace(
    input: {
      cwd: string;
      factoryId: FactoryId;
      workspaceId?: string;
    },
    allowUnboundAdoption = false,
    requireListedHost = true,
    op = "unknown",
  ): Promise<LedgerSnapshot> {
    if (input.workspaceId) {
      await validateExecutionWorkspace(input.workspaceId, input.cwd, {
        requireListedHost,
        op,
        factoryId: input.factoryId,
      });
    }
    const gitCommonDir = await resolveGitCommonDir(input.cwd);
    const loaded = await loadFactory(gitCommonDir, input.factoryId, {
      repairTruncatedTail: false,
    });
    if (loaded.health !== "valid" || !loaded.snapshot) {
      throw new FactoryServiceError(
        "missing_config",
        `Factory ${input.factoryId} is not available for this workspace.`,
      );
    }
    const snapshot = replayEvents(loaded.snapshot, loaded.events) ?? loaded.snapshot;
    const binding = snapshot.executionWorkspaceId;
    if (input.workspaceId && binding === input.workspaceId) {
      return snapshot;
    }
    if (input.workspaceId && binding === null && allowUnboundAdoption) {
      return snapshot;
    }
    if (input.workspaceId && binding === null) {
      throw new FactoryServiceError(
        "execution_workspace_unbound",
        "This older Factory is not attached to a workspace. Choose Continue to attach it explicitly.",
      );
    }
    if (input.workspaceId) {
      throw new FactoryServiceError(
        "execution_workspace_mismatch",
        "This Factory belongs to a different openKals workspace.",
      );
    }
    if (binding !== null) {
      throw new FactoryServiceError(
        "execution_workspace_required",
        "Open this Factory from its attached openKals workspace.",
      );
    }
    return snapshot;
  }

  function unavailableHostReproofContext(
    revision: number | null,
    reason: string,
  ): FactoryHostReproofContext {
    return {
      available: false,
      reason,
      revision,
      captureDigest: null,
      startCommand: null,
      startCommandDigest: null,
      attemptedPath: null,
    };
  }

  async function eligibleHostReproofContext(input: {
    cwd: string;
    workspaceId: string;
    factoryId: FactoryId;
  }): Promise<{
    context: FactoryHostReproofContext;
    service: FactoryService;
    ledger: LedgerSnapshot;
  }> {
    const ledger = await authorizeFactoryWorkspace(input, false, true, "host_reproof");
    const service = await serviceFor(input.cwd);
    if (ledger.status !== "needs_attention") {
      return {
        context: unavailableHostReproofContext(
          ledger.revision,
          "Host reproof is available only when delivery is waiting for runnable proof.",
        ),
        service,
        ledger,
      };
    }
    const session = sessions.get(input.factoryId);
    if (
      dispatching.has(input.factoryId) ||
      resuming.has(input.factoryId) ||
      startingWorkspaces.has(path.resolve(input.cwd)) ||
      (session && !session.abandoned && !session.settled)
    ) {
      return {
        context: unavailableHostReproofContext(
          ledger.revision,
          "Wait for the current Factory work to stop before retrying the host check.",
        ),
        service,
        ledger,
      };
    }
    if (!ledger.plan) {
      return {
        context: unavailableHostReproofContext(
          ledger.revision,
          "The sealed Factory plan is missing, so host reproof cannot run.",
        ),
        service,
        ledger,
      };
    }
    const overlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
    if (overlay.error !== "Delivery requires the runnable receipt") {
      return {
        context: unavailableHostReproofContext(
          ledger.revision,
          "This Factory is not waiting for a missing runnable receipt.",
        ),
        service,
        ledger,
      };
    }
    return {
      context: await readHostReproofContext({
        cwd: input.cwd,
        factoryId: input.factoryId,
        revision: ledger.revision,
        factoryRoot: factoryRoot(ledger.gitCommonDir, input.factoryId),
        plan: ledger.plan,
      }),
      service,
      ledger,
    };
  }

  function pendingError(): FactoryServiceError {
    return new FactoryServiceError(
      "partial_work_checkpoint_pending",
      "Factory pending provider setup has not safely stopped. Retry Stop before restarting or reloading.",
    );
  }
  function admitDispatch(factoryId: FactoryId): PendingDispatchAttempt {
    if (closed) throw new FactoryServiceError("shutdown", "Factory runtime is shutting down.");
    if (dispatching.has(factoryId)) throw pendingError();
    const attempt: PendingDispatchAttempt = new PendingDispatchAttempt(
      (): boolean => !closed && dispatching.get(factoryId) === attempt,
    );
    dispatching.set(factoryId, attempt);
    return attempt;
  }
  function releaseDispatch(factoryId: FactoryId, attempt: PendingDispatchAttempt): void {
    if (dispatching.get(factoryId) === attempt) dispatching.delete(factoryId);
  }
  async function dispatch(
    cwd: string,
    factoryId: FactoryId,
    packId: string,
    restore = false,
    independentReviewRetry?: IndependentReviewRetryRequest,
    suppliedAttempt?: PendingDispatchAttempt,
  ): Promise<void> {
    const attempt = suppliedAttempt ?? admitDispatch(factoryId);
    let attached = false,
      safe = false;
    try {
      attempt.assertActive();
      if (!host) {
        return;
      }
      const service = await serviceFor(cwd);
      attempt.assertActive();
      await assertLinkedWorkerSafety(await service.ledger(factoryId));
      attempt.assertActive();
      const pack = await loadPackFromDir(bundledPackRoot(packId));
      attempt.assertActive();
      const priorOverlay = await mergedOverlay(cwd, factoryId);
      attempt.assertActive();
      const started = await startDispatch({
        service,
        factoryId,
        cwd,
        host,
        pack,
        lease: attempt,
        lastStationProviderIssue: priorOverlay.lastStationProviderIssue,
        onWaitingForProvider: () => scheduleAutomaticRetry(cwd, factoryId),
        onStationStalled: (event) =>
          diag.record({
            event: "station_stalled",
            op: "stall_watch",
            cwdName: factoryCwdName(cwd),
            factoryId,
            stationId: event.stationId,
            provider: event.binding,
            reason: event.nudged ? "nudged" : "moved_on",
          }),
        onPendingStopped: async (session) => {
          if (dispatching.get(factoryId) === attempt)
            await rememberOverlay(cwd, factoryId, session.overlay);
        },
        openkals,
        knowledge: options.knowledge,
        stationTimeoutMs: options.stationTimeoutMs,
        ...(options.hostBrowserVerification
          ? { hostBrowserVerification: options.hostBrowserVerification }
          : {}),
        skipLiveModes: options.skipLiveModes ?? (Boolean(options.host) && !options.openkals),
        restore,
        ...(independentReviewRetry ? { independentReviewRetry } : {}),
      });
      attempt.assertActive();
      const current = await service.ledger(factoryId);
      attempt.assertActive();
      if (current.status === "archived") throw pendingError();
      if ("handle" in started) {
        failedPreservations.delete(factoryId);
        sessions.set(factoryId, started);
        overlays.delete(factoryId);
        attempt.transfer();
        attached = true;
        releaseDispatch(factoryId, attempt);
        return;
      }
      await rememberOverlay(cwd, factoryId, {
        ...started.overlay,
        lastStationProviderIssue:
          started.overlay.lastStationProviderIssue !== undefined
            ? started.overlay.lastStationProviderIssue
            : priorOverlay.lastStationProviderIssue,
      });
      attempt.assertActive();
    } finally {
      try {
        if (!attached) await attempt.cleanupResources();
        safe = true;
      } finally {
        if (!suppliedAttempt) {
          attempt.finish();
          if (safe && !attempt.signal.aborted) releaseDispatch(factoryId, attempt);
        }
      }
    }
  }

  async function dropStalledSession(
    factoryId: FactoryId,
    status: FactorySnapshot["status"],
  ): Promise<void> {
    const session = sessions.get(factoryId);
    if (!session) {
      return;
    }
    if (
      !session.settled &&
      status !== "waiting_for_provider" &&
      status !== "needs_attention" &&
      !session.preservationFailed
    ) {
      return;
    }
    await preserveAndDisposeSession({ cwd: session.cwd, session, archiveAgents: true });
  }

  /**
   * Ready models the run may use. `host` widens it to every ready model on the host, for asking
   * whether a station's own provider is ready rather than whether the Factory may pick it.
   */
  async function liveEligibleBindings(
    ledger: LedgerSnapshot,
    scope: "run" | "host" = "run",
  ): Promise<ProviderModelRef[]> {
    if (!openkals || options.skipLiveModes) {
      return [...ledger.assembly.providerPool];
    }
    try {
      const capabilities = loadProviderCapabilities();
      const catalog = await loadHostProviderCatalog(openkals, {
        cwd: ledger.cwd,
        supportedProviderIds: capabilities.map((provider) => provider.id),
      });
      const usage = await loadHostProviderUsage(openkals);
      const catalogBindings = observedCatalogBindings(catalog);
      const pool =
        scope === "host" && catalogBindings
          ? catalogBindings
          : ledger.assembly.providerSelection
            ? [
                ...catalog.defaultBindings.filter((binding) =>
                  ledger.assembly.providerSelection!.automaticDefaults.some(
                    (approved) => bindingProvider(approved) === bindingProvider(binding),
                  ),
                ),
                ...ledger.assembly.providerSelection.explicitBindings,
              ]
            : rebaseFactoryPoolToLive(
                ledger.assembly.providerPool,
                catalogBindings,
                catalog.providers,
              );
      return eligibleFactoryBindings({
        pool,
        catalogBindings,
        usage,
      }).bindings;
    } catch {
      return [...ledger.assembly.providerPool];
    }
  }

  async function applyAutomaticProviderRecovery(
    cwd: string,
    factoryId: FactoryId,
    priorStatus?: FactorySnapshot["status"] | null,
    lease?: PendingDispatchLease,
  ): Promise<boolean> {
    lease?.assertActive();
    const service = await serviceFor(cwd);
    lease?.assertActive();
    const ledger = await service.ledger(factoryId);
    lease?.assertActive();
    const approvedPlan = ledger.plan;
    if (!approvedPlan) {
      return false;
    }
    // accept_plan persists status "running" before dispatchAccepted. Recovery
    // must honor the pre-command stall status or Floor Retry never leaves the
    // exhausted sealed pool (FightAging / waiting_for_provider). A settled
    // in-memory session can also leave the ledger running while Floor already
    // shows the stall overlay.
    const overlay = await resolvedOverlay(cwd, factoryId, ledger.status);
    lease?.assertActive();
    const stallStatus =
      priorStatus === "waiting_for_provider" || priorStatus === "needs_attention"
        ? priorStatus
        : ledger.status === "waiting_for_provider" || ledger.status === "needs_attention"
          ? ledger.status
          : overlay.pendingDecision?.id === "waiting_for_provider"
            ? "waiting_for_provider"
            : null;
    if (!stallStatus) {
      return false;
    }
    const inspected = await retryCheckpointForLedger(ledger);
    lease?.assertActive();
    if (inspected.kind !== "valid") {
      return false;
    }
    const eligible = await liveEligibleBindings(ledger);
    lease?.assertActive();
    const classes = runProviderClasses(ledger.assembly.resolvedProviderClasses, [
      ...checkpointBindings(inspected.checkpoint.tasks),
      ...eligible,
    ]);
    const { switches: planned, heldForCost } = planAutomaticStationProviderRecovery({
      checkpoint: withMedicPinsReleased(inspected.checkpoint, ledger.assembly),
      eligible,
      independenceClassFor: (binding) => bindingIndependenceClass(binding, classes) ?? undefined,
      factoryStatus: stallStatus,
    });
    // Every model these stations could move to costs more. They stay on their model; Recover
    // names the cheapest pricier one so you decide whether to spend it.
    for (const held of heldForCost) {
      diag.record({
        event: "station_held_for_cost",
        op: "automatic_provider_recovery",
        cwdName: factoryCwdName(cwd),
        factoryId,
        stationId: held.stationId,
        fromProvider: held.fromProvider,
        toProvider: held.pricierProvider,
      });
    }
    const waiting = (reason: string) =>
      diag.record({
        event: "station_waiting_for_provider",
        op: "automatic_provider_recovery",
        cwdName: factoryCwdName(cwd),
        factoryId,
        status: stallStatus,
        reason,
        count: eligible.length,
      });
    if (planned.length === 0) {
      // No eligible model at all, or none this station may move to (independence, pins).
      waiting(
        eligible.length === 0
          ? "no_eligible_model"
          : heldForCost.length > 0
            ? "only_pricier_models"
            : "no_switch_candidate",
      );
      return false;
    }
    const switched = withAutomaticStationProviders(inspected.checkpoint, planned);
    if (
      !validateRuntimePlanTranslation(
        approvedPlan,
        switched.plan,
        classes,
        switched.tasks,
        stationsYouSwitched(inspected.checkpoint, ledger.assembly),
      )
    ) {
      waiting("plan_translation_rejected");
      return false;
    }
    const receipts = [...(switched.providerSwitchReceipts ?? [])];
    const commandIds = [...switched.commandIds];
    const revision = switched.revision + 1;
    for (const item of planned) {
      const commandId = automaticProviderSwitchCommandId(item);
      commandIds.push(commandId);
      receipts.push({
        commandId,
        requestDigest: createHash("sha256").update(commandId).digest("hex"),
        resultingRevision: revision,
      });
    }
    lease?.assertActive();
    persistNativeCheckpointSync(factoryRoot(ledger.gitCommonDir, factoryId), {
      ...switched,
      revision,
      commandIds,
      providerSwitchReceipts: receipts,
    });
    for (const item of planned) {
      diag.record({
        event: "station_provider_switched",
        op: "automatic_provider_recovery",
        cwdName: factoryCwdName(cwd),
        factoryId,
        stationId: item.stationId,
        fromProvider: item.fromProvider,
        toProvider: item.toProvider,
      });
    }
    return true;
  }

  /**
   * A failed station whose model is not ready, when nothing the Factory may move it to is ready
   * either: you pinned it, or every model it could move to costs more. Retrying such a run only
   * waits again; moving it, or spending more, is your call.
   */
  async function stationPinnedWithoutProvider(
    ledger: LedgerSnapshot,
    saved: NativeCheckpoint,
  ): Promise<{ label: string; provider: string; pricierProvider?: string } | null> {
    const checkpoint = withMedicPinsReleased(saved, ledger.assembly);
    const eligible = await liveEligibleBindings(ledger);
    const classes = runProviderClasses(ledger.assembly.resolvedProviderClasses, [
      ...checkpointBindings(saved.tasks),
      ...eligible,
    ]);
    const recovery = planAutomaticStationProviderRecovery({
      checkpoint,
      eligible,
      independenceClassFor: (binding) => bindingIndependenceClass(binding, classes) ?? undefined,
      factoryStatus: ledger.status,
    });
    const movable = new Set(recovery.switches.map((item) => item.stationId));
    const heldForCost = new Map(recovery.heldForCost.map((item) => [item.stationId, item]));
    const ready = await liveEligibleBindings(ledger, "host");
    const stuck = checkpoint.tasks.find(
      (task) =>
        task.status === "failed" &&
        (ledger.status === "waiting_for_provider" || stationFailedFromProvider(task)) &&
        !movable.has(task.id) &&
        !ready.includes(task.provider as ProviderModelRef) &&
        (heldForCost.has(task.id) ||
          stationPinOwner(checkpoint, ledger.assembly, task.id) === "you"),
    );
    if (!stuck) return null;
    const pricier = heldForCost.get(stuck.id)?.pricierProvider;
    return {
      label: stationLabel(checkpoint, stuck.id),
      provider: stuck.provider,
      ...(pricier ? { pricierProvider: pricier } : {}),
    };
  }

  async function dispatchAccepted(input: AcceptedDispatchInput): Promise<void> {
    if (dispatching.has(input.factoryId)) throw pendingError();
    const attempt = admitDispatch(input.factoryId);
    let handedToDispatch = false;
    try {
      attempt.assertActive();
      if (input.refreshWaitingProviders && openkals && !options.skipLiveModes) {
        try {
          const ledger = await input.service.ledger(input.factoryId);
          attempt.assertActive();
          const bindings = [
            ...ledger.assembly.providerPool,
            ledger.assembly.defaultMakerProvider,
            ledger.assembly.documentationProvider,
            ...(ledger.assembly.governorProvider === "auto"
              ? []
              : [ledger.assembly.governorProvider]),
            ...(ledger.plan?.stations.map((station) => station.provider) ?? []),
          ];
          const requiredBindings = [
            ...(ledger.plan?.stations
              .filter((station) => station.providerPin === "required")
              .map((station) => station.provider) ?? []),
            ...(ledger.assembly.governorProvider === "auto"
              ? []
              : [ledger.assembly.governorProvider]),
          ];
          await refreshWaitingProviderCatalog(openkals, {
            cwd: input.cwd,
            supportedProviderIds: loadProviderCapabilities().map((capability) => capability.id),
            approvedProviderIds: bindings.map(bindingProvider),
            requiredProviderIds: requiredBindings.map(bindingProvider),
            loadUsageForAcceptance: true,
            acceptCatalog: (catalog, usage) =>
              Boolean(
                ledger.plan &&
                retryCatalogSupportsApprovedDispatch({
                  assembly: ledger.assembly,
                  plan: ledger.plan,
                  catalog,
                  usage,
                }),
              ),
            clock: options.providerPreflightClock,
            assertActive: () => attempt.assertActive(),
          });
          attempt.assertActive();
        } catch (error) {
          attempt.assertActive();
          const issue =
            error instanceof ProviderRetryError
              ? error.issue
              : { code: "unknown" as const, phase: "catalog" as const };
          const current = await input.service.ledger(input.factoryId);
          attempt.assertActive();
          if (current.status === "archived") throw pendingError();
          await input.service.updateStatus(
            input.factoryId,
            "waiting_for_provider",
            "provider_catalog_refresh_failed",
          );
          attempt.assertActive();
          const overlay = await resolvedOverlay(input.cwd, input.factoryId, "waiting_for_provider");
          attempt.assertActive();
          const message = providerRetryMessage(issue);
          await rememberOverlay(input.cwd, input.factoryId, {
            ...overlay,
            error: message,
            providerRetryIssue: issue,
          });
          attempt.assertActive();
          throw new FactoryServiceError("provider_catalog_refresh_failed", message);
        }
      }
      attempt.assertActive();
      // Final session preservation can write its in-memory checkpoint. Finish
      // that write before recovery records replacement providers on disk.
      await dropStalledSession(input.factoryId, input.priorStatus);
      attempt.assertActive();
      if (sessions.has(input.factoryId)) {
        await input.service.updateStatus(
          input.factoryId,
          "needs_attention",
          "partial_work_checkpoint_pending",
        );
        return;
      }
      await applyAutomaticProviderRecovery(input.cwd, input.factoryId, input.priorStatus, attempt);
      attempt.assertActive();
      await input.beforeDispatch?.(attempt);
      attempt.assertActive();
      const ledger = await input.service.ledger(input.factoryId);
      attempt.assertActive();
      await keepOverlayThroughDispatch(input.cwd, input.factoryId);
      attempt.assertActive();
      const accepted = await input.service.updateStatus(
        input.factoryId,
        "running",
        "dispatch_accepted",
      );
      attempt.assertActive();
      if (accepted.status === "archived") {
        diag.record({
          event: "status_ignored",
          op: "dispatch_accepted",
          cwdName: factoryCwdName(input.cwd),
          factoryId: input.factoryId,
          status: "archived",
        });
        return;
      }
      const checkpoint = await loadNativeCheckpoint(
        factoryRoot(ledger.gitCommonDir, input.factoryId),
      );
      attempt.assertActive();
      const running = dispatch(
        input.cwd,
        input.factoryId,
        ledger.packId,
        Boolean(checkpoint),
        input.independentReviewRetry,
        attempt,
      );
      handedToDispatch = true;
      const reportFailure = async (error: unknown) => {
        if (attempt.isCancellation(error) || closed || dispatching.get(input.factoryId) !== attempt)
          return;
        const current = await input.service.ledger(input.factoryId);
        if (current.status === "archived" || attempt.signal.aborted || closed) return;
        await rememberOverlay(input.cwd, input.factoryId, {
          error: error instanceof Error ? error.message : "Factory dispatch failed",
        });
        if (attempt.signal.aborted || closed) return;
        await input.service.updateStatus(
          input.factoryId,
          "needs_attention",
          input.independentReviewRetry ? "independent_review_retry_failed" : "dispatch_failed",
        );
      };
      const tracked = running
        .catch(async (error: unknown) => {
          await reportFailure(error);
          if (input.independentReviewRetry && !attempt.isCancellation(error)) throw error;
        })
        .finally(() => {
          attempt.finish();
          if (!attempt.signal.aborted && attempt.safe) releaseDispatch(input.factoryId, attempt);
        });
      void tracked.catch(() => undefined);
      if (input.independentReviewRetry) await tracked;
    } finally {
      if (!handedToDispatch) {
        try {
          await attempt.cleanupResources();
        } finally {
          attempt.finish();
          if (!attempt.signal.aborted && attempt.safe) releaseDispatch(input.factoryId, attempt);
        }
      }
    }
  }

  async function recoverQuotaExhausted(cwd: string, factoryId: FactoryId): Promise<boolean> {
    if (!openkals) {
      return false;
    }
    try {
      const service = await serviceFor(cwd);
      const ledger = await service.ledger(factoryId);
      const capabilities = loadProviderCapabilities();
      const catalog = await loadHostProviderCatalog(openkals, {
        cwd,
        supportedProviderIds: capabilities.map((provider) => provider.id),
      });
      const usage = await loadHostProviderUsage(openkals);
      const catalogBindings = observedCatalogBindings(catalog);
      return eligibleFactoryBindings({
        pool: rebaseFactoryPoolToLive(
          ledger.assembly.providerPool,
          catalogBindings,
          catalog.providers,
        ),
        catalogBindings,
        usage,
      }).quotaExhausted;
    } catch {
      return false;
    }
  }

  async function assertLinkedWorkerSafety(
    ledger: LedgerSnapshot,
    includeCurrent = false,
  ): Promise<void> {
    // Without an execution host this runtime cannot create station agents.
    if (!host) return;
    const seen = new Set<FactoryId>();
    let current: LedgerSnapshot | null = includeCurrent ? ledger : await parentLedger(ledger);
    while (current) {
      if (seen.has(current.factoryId)) {
        throw new FactoryServiceError(
          "linked_factory_workers_unavailable",
          "The previous Factory history could not be verified. Saved progress was preserved; no replacement work started.",
        );
      }
      seen.add(current.factoryId);
      const blocked = () =>
        new FactoryServiceError(
          "linked_factory_workers_unconfirmed",
          "The previous Factory still has active or unconfirmed tool work. Stop that run and verify its tool cleanup before retrying. Your saved progress is preserved.",
        );
      if (dispatching.has(current.factoryId) || activeSession(current.factoryId)) throw blocked();
      let agents: Awaited<ReturnType<AgentHost["list"]>>;
      try {
        // Archived and closed owners can retain a durable cleanup fence. A new
        // Factory ID must not bypass it, including through another linked run.
        agents = await host.list({
          includeArchived: true,
          labels: { [FACTORY_LABEL_FACTORY_ID]: current.factoryId },
        });
      } catch {
        throw new FactoryServiceError(
          "linked_factory_workers_unavailable",
          "Factory could not check the previous run's agents. Reconnect to the host and retry. Your saved progress is preserved.",
        );
      }
      const factoryId = current.factoryId;
      if (
        agents.some(
          (agent) =>
            agent.labels[FACTORY_LABEL_FACTORY_ID] === factoryId &&
            (agent.workerCleanupUnconfirmed ||
              agent.nativeGoalUnsettled ||
              isWorkerCleanupUnconfirmed(agent.lastError ?? null) ||
              agent.status === "running" ||
              agent.status === "initializing"),
        )
      )
        throw blocked();
      current = await parentLedger(current);
    }
  }

  async function parentLedger(ledger: LedgerSnapshot): Promise<LedgerSnapshot | null> {
    if (!ledger.linkedFromFactoryId) return null;
    try {
      return await (await serviceFor(ledger.cwd)).ledger(ledger.linkedFromFactoryId);
    } catch {
      throw new FactoryServiceError(
        "linked_factory_workers_unavailable",
        "The previous Factory history could not be verified. Saved progress was preserved; no replacement work started.",
      );
    }
  }

  async function startLinkedInWorkspace(
    service: FactoryService,
    ledger: LedgerSnapshot,
    command: FactoryCommand,
    goalOverride?: string,
  ): Promise<{ snapshot: FactorySnapshot; cwd: string }> {
    await assertLinkedWorkerSafety(ledger, true);
    if (!isPullRequestPackId(ledger.packId))
      return {
        snapshot: await service.startLinked(ledger.factoryId, command, goalOverride),
        cwd: ledger.cwd,
      };
    if (
      !openkals ||
      !ledger.reviewWorkspaceOwnership ||
      !ledger.reviewPromotion ||
      !ledger.executionWorkspaceId
    )
      throw new FactoryServiceError(
        "review_continuation_unavailable",
        "A verified review branch and connected host are required to continue in a separate Factory workspace.",
      );
    const projectId = await resolveOwnedReviewWorkspaceProject({
      cwd: ledger.cwd,
      ownership: ledger.reviewWorkspaceOwnership,
      workspaceId: ledger.executionWorkspaceId,
      host: openkals,
    });
    const reservation = await service.reserveLinkedReview(
      ledger.factoryId,
      command,
      projectId,
      goalOverride,
    );
    const target = await prepareOwnedReviewWorkspaceFromPromotion({
      parentCwd: ledger.cwd,
      parentOwnership: ledger.reviewWorkspaceOwnership,
      promotion: { branch: reservation.branch, commit: reservation.commit },
      requestId: reservation.requestId,
      host: openkals,
      title: "Continue review",
      projectId,
    });
    const actualProjectId = await resolveOwnedReviewWorkspaceProject({
      cwd: target.cwd,
      ownership: target.ownership,
      workspaceId: target.workspaceId,
      host: openkals,
    });
    if (actualProjectId !== projectId)
      throw new FactoryServiceError(
        "review_continuation_unverified",
        "The child workspace no longer belongs to the reviewed project.",
      );
    const currentParentProjectId = await resolveOwnedReviewWorkspaceProject({
      cwd: ledger.cwd,
      ownership: ledger.reviewWorkspaceOwnership,
      workspaceId: ledger.executionWorkspaceId,
      host: openkals,
    });
    if (currentParentProjectId !== projectId)
      throw new FactoryServiceError(
        "review_continuation_unverified",
        "The parent workspace no longer belongs to the reviewed project.",
      );
    const snapshot = await service.startLinked(ledger.factoryId, command, goalOverride, {
      cwd: target.cwd,
      workspaceId: target.workspaceId,
      projectId,
      ownership: target.ownership,
    });
    return { snapshot, cwd: target.cwd };
  }

  async function startRecoverLinkedRun(input: {
    cwd: string;
    factoryId: FactoryId;
  }): Promise<FactorySnapshot> {
    const service = await serviceFor(input.cwd);
    const ledger = await service.ledger(input.factoryId);
    await assertParallelCapacity({ exceptFactoryId: input.factoryId, reserved: 1 });
    const parentOverlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
    const child = await startLinkedInWorkspace(
      service,
      ledger,
      replacementRunCommand({
        factoryId: input.factoryId,
        revision: ledger.revision,
      }),
      ledger.goal,
    );
    const linked = child.snapshot;
    if (linked.status === "forming" || linked.status === "waiting_for_provider") {
      await rememberOverlay(child.cwd, linked.factoryId, {
        factoryId: linked.factoryId,
        pendingDecision: continuationApprovalDecision(linked.watch.routing.decidedTeam),
        receipts: emptyReceipts(),
        runnable: child.cwd === input.cwd ? (parentOverlay.runnable ?? null) : null,
      });
    }
    return await present(child.cwd, linked);
  }

  async function present(cwd: string, snapshot: FactorySnapshot): Promise<FactorySnapshot> {
    const observing = isFactoryObserver();
    let overlay = await resolvedOverlay(cwd, snapshot.factoryId, snapshot.status);
    const healedPresentation = healFailedStationPresentation({
      overlay,
      status: snapshot.status,
    });
    if (healedPresentation.healed) {
      const liveOwner = sessions.get(snapshot.factoryId);
      const retrying =
        dispatching.has(snapshot.factoryId) ||
        Boolean(liveOwner && !liveOwner.abandoned && !liveOwner.settled);
      // Retry/Recover has already accepted a running ledger. A leftover failed
      // Checker row is not the Factory4 empty-overlay desync.
      if (!retrying) {
        overlay = healedPresentation.overlay;
        snapshot = { ...snapshot, status: healedPresentation.status };
        if (!observing) await rememberOverlay(cwd, snapshot.factoryId, overlay);
      }
    }
    if (gitErrorIsAutoFixable(overlay.error) && (await projectHasGit(cwd))) {
      overlay = {
        ...overlay,
        error: null,
        pendingDecision:
          overlay.pendingDecision?.id === "confirm_recovery" ? null : overlay.pendingDecision,
      };
      if (!observing) await rememberOverlay(cwd, snapshot.factoryId, overlay);
    }
    let retryCheckpoint: NativeCheckpoint | null = null;
    let retryCheckpointError: RetryCheckpointInspection | null = null;
    let liveSession = activeSession(snapshot.factoryId);
    if (!observing && !liveSession && snapshot.status === "verified") {
      const evidenceService = await serviceFor(cwd);
      const evidenceLedger = await evidenceService.ledger(snapshot.factoryId);
      const appProfile = evidenceLedger.packId === APP_MAKER_CHECKER_PROFILE;
      const retainedReport =
        overlay.runReport ?? (await readFactoryRunReport(cwd, snapshot.factoryId));
      const genericInspectionKey = appProfile
        ? null
        : genericEvidenceInspectionKey(evidenceLedger.revision, retainedReport);
      const needsEnrichment = appProfile
        ? Date.now() - (lastEvidenceEnrichment.get(snapshot.factoryId) ?? 0) > 30_000 &&
          (!overlay.runReport?.chains.some((chain) => chain.acceptedOutcomeIds !== undefined) ||
            !overlay.runReport.visual.some((item) => item.id.startsWith("host:")) ||
            overlay.runReport.visual.some(
              (item) => item.id.startsWith("host:") && item.status === "failed",
            ))
        : inspectedGenericEvidence.get(snapshot.factoryId) !== genericInspectionKey;
      if (needsEnrichment) {
        if (appProfile) lastEvidenceEnrichment.set(snapshot.factoryId, Date.now());
        try {
          overlay = await enrichVerifiedFactoryPresentation({
            cwd,
            factoryId: snapshot.factoryId,
            service: evidenceService,
            overlay: retainedReport ? { ...overlay, runReport: retainedReport } : overlay,
          });
          if (
            overlay.productLook === "failed" &&
            overlay.pendingDecision?.id === "station_failed"
          ) {
            if (!observing) await rememberOverlay(cwd, snapshot.factoryId, overlay);
            await evidenceService.updateStatus(
              snapshot.factoryId,
              "needs_attention",
              "host_evidence_invalid",
            );
            if (overlay.runReport) {
              await writeFactoryRunReport(cwd, overlay.runReport, snapshot.factoryId);
            }
            snapshot = await evidenceService.snapshot(snapshot.factoryId);
            inspectedGenericEvidence.delete(snapshot.factoryId);
          } else {
            adoptPersistedOverlay(snapshot.factoryId, overlay);
            if (!appProfile && genericInspectionKey) {
              if (overlay.runReport && overlay.runReport !== retainedReport) {
                await writeFactoryRunReport(cwd, overlay.runReport, snapshot.factoryId);
                inspectedGenericEvidence.delete(snapshot.factoryId);
              } else {
                // Only a legacy checkpoint with no stamped Host evidence is cached.
                // Valid evidence is revalidated on every presentation so changed
                // screenshots, receipts, or product bytes fail closed immediately.
                inspectedGenericEvidence.set(snapshot.factoryId, genericInspectionKey);
              }
            }
          }
        } catch {
          // An unavailable retained image never restarts a delivered Factory. Its
          // existing report stays readable and a later presentation retries.
        }
      }
    }
    if (
      !liveSession &&
      (snapshot.status === "needs_attention" ||
        snapshot.status === "waiting_for_provider" ||
        snapshot.status === "archived")
    ) {
      const service = await serviceFor(cwd);
      const inspected = await retryCheckpointForLedger(await service.ledger(snapshot.factoryId));
      if (inspected.kind === "valid") {
        retryCheckpoint = inspected.checkpoint;
      } else if (inspected.kind === "invalid") {
        retryCheckpointError = inspected;
      }
    }
    // Overlay and checkpoint reads can yield while dispatch installs a session. Re-read
    // the owner before projecting: its current controls are authoritative, while a disk
    // reconstruction may contribute only the runnable receipt.
    liveSession = activeSession(snapshot.factoryId);
    let next: FactorySnapshot;
    if (liveSession) {
      if (!observing)
        liveSession.overlay = overlayWithSalvagedRunnable(liveSession.overlay, overlay);
      next = snapshotWithSession(snapshot, liveSession);
    } else {
      if (retryCheckpoint) {
        // Stopped runs retain their archived overlay. Their checkpoint is read only to
        // identify an exhausted review, never to resurrect queued task labels.
        if (snapshot.status !== "archived") {
          // Repair legacy/reproof overlays that predate checkpoint progress only when no
          // live owner can provide current control state.
          overlay = overlayFromCheckpoint(retryCheckpoint, overlay);
        }
        if (
          snapshot.status === "needs_attention" &&
          overlay.pendingDecision?.id === "managed_pi_recovery_required" &&
          retryCheckpoint.managedPiAttempts?.some((attempt) => attempt.phase === "receipt_accepted")
        ) {
          const detail =
            overlay.error?.trim() &&
            overlay.error.trim() !== overlay.pendingDecision.question.trim()
              ? overlay.error
              : "The station result was saved, but its Pi completion acknowledgement is missing. Retry checks the original host goal and saved capture before continuing.";
          overlay = {
            ...overlay,
            error: detail,
            pendingDecision: managedPiCompletionDecision(detail),
          };
        }
        const exhausted = exhaustedReviewFromCheckpoint(retryCheckpoint);
        if (
          exhausted &&
          (snapshot.status === "needs_attention" || snapshot.status === "archived")
        ) {
          overlay = {
            ...overlay,
            error: exhausted.detail,
            pendingDecision: exhaustedReviewDecision(exhausted.detail),
          };
        }
      }
      if (retryCheckpointError?.kind === "invalid") {
        const managedFailureOwner = sessions.get(snapshot.factoryId);
        // A settled current owner can explain its failure without authorizing
        // retry. Disk-only or abandoned recovery cannot vouch for that detail.
        const recoveryDetail =
          retryCheckpointError.code === "managed_pi_recovery_required" &&
          snapshot.status === "needs_attention" &&
          managedFailureOwner?.settled &&
          !managedFailureOwner.abandoned &&
          managedFailureOwner.overlay.pendingDecision?.id === "managed_pi_recovery_required" &&
          managedFailureOwner.overlay.error?.trim()
            ? managedFailureOwner.overlay.error
            : retryCheckpointError.message;
        // Read-only presentation explains invalid checkpoint bytes without persisting a
        // projection or treating corruption as a fresh dispatch. Restart cannot use
        // those bytes; Floor starts a linked Factory instead.
        overlay = {
          ...overlay,
          error: recoveryDetail,
          pendingDecision:
            retryCheckpointError.code === "managed_pi_recovery_required"
              ? managedPiRecoveryDecision(recoveryDetail)
              : overlay.pendingDecision?.id === "archived_restart"
                ? null
                : overlay.pendingDecision,
        };
      }
      next = applyOverlay(snapshot, overlay);
    }
    if (!liveSession && retryCheckpoint) {
      next = { ...next, retryActivityRevision: retryCheckpoint.revision };
    }
    const withReport = await withPersistedReport(cwd, next);
    const withTier = await withRecoveryTier(cwd, withReport);
    const withKnowledge = await attachKnowledge(cwd, withTier);
    const observed = await observeWatchAgents(
      withKnowledge,
      liveSession?.overlay.recordedBindings ?? overlay.recordedBindings,
    );
    let handoffs: FactorySnapshot["watch"]["handoffs"] = [];
    let recoveryCheckpoint: NativeCheckpoint | null = null;
    try {
      const root =
        liveSession?.checkpointRoot ??
        factoryRoot(await resolveGitCommonDir(cwd), snapshot.factoryId);
      recoveryCheckpoint = await loadNativeCheckpoint(root);
      handoffs = await currentContextHandoffs({
        root,
        repoRoot: cwd,
        factoryId: snapshot.factoryId,
        checkpoint: recoveryCheckpoint,
      });
    } catch {
      // An unavailable or invalid receipt never paints an unverified handoff as complete.
    }
    const medic = await readMedicLine(cwd, observed.factoryId, {
      now: Date.now(),
      decisionPending: Boolean(observed.pendingDecision),
    });
    return {
      ...observed,
      engineAttached: Boolean(liveSession),
      ...(medic ? { medic } : {}),
      recoveryEvidence: projectFactoryRecoveryEvidence({
        factoryId: observed.factoryId,
        checkpoint: recoveryCheckpoint,
        pendingDecision: observed.pendingDecision,
        runReport: observed.runReport,
      }),
      watch: { ...observed.watch, handoffs },
    };
  }

  function activeSession(factoryId: FactoryId): DispatchSession | undefined {
    const session = sessions.get(factoryId);
    return session && !session.abandoned && !session.settled ? session : undefined;
  }

  async function observeWatchAgents(
    snapshot: FactorySnapshot,
    recordedBindings?: FloorOverlay["recordedBindings"],
  ): Promise<FactorySnapshot> {
    if (!host) {
      return withUnavailableWatchAgentActivity(snapshot);
    }
    try {
      return attachWatchAgentIds(snapshot, await host.list(), recordedBindings);
    } catch {
      return withUnavailableWatchAgentActivity(snapshot);
    }
  }

  async function withPersistedReport(
    cwd: string,
    snapshot: FactorySnapshot,
  ): Promise<FactorySnapshot> {
    let report = snapshot.runReport;
    if (!report && snapshot.linkedFromFactoryId && snapshot.status === "forming") {
      return snapshot;
    }
    if (!report) {
      const parsed = await readFactoryRunReport(cwd, snapshot.factoryId);
      if (!parsed) {
        return snapshot;
      }
      report = parsed;
    }
    return applyDeliveryReviewIntegrity({
      ...snapshot,
      runReport: withRunnableSteps(report, cwd, snapshot.runnable),
    });
  }

  async function withRecoveryTier(
    cwd: string,
    snapshot: FactorySnapshot,
  ): Promise<FactorySnapshot> {
    if (isFactoryObserver()) return snapshot;
    try {
      const service = await serviceFor(cwd);
      const ledger = await service.ledger(snapshot.factoryId);
      const recoveryTier = await refreshGitRemoteRecovery({
        cwd,
        factoryId: ledger.factoryId,
        sequence: ledger.sequence,
        snapshot: ledger,
      });
      return { ...snapshot, recoveryTier };
    } catch {
      return snapshot;
    }
  }

  async function attachKnowledge(cwd: string, snapshot: FactorySnapshot): Promise<FactorySnapshot> {
    try {
      return { ...snapshot, knowledge: await loadFactoryKnowledge(cwd, snapshot) };
    } catch {
      return snapshot;
    }
  }

  async function providerOverrideFor(
    cwd: string,
    plan: NonNullable<LedgerSnapshot["plan"]>,
    tasks: Array<{
      id: string;
      provider?: string;
      independenceClass?: string;
      resolvedBinding?: { independenceClass: string };
    }>,
    command: Extract<FactoryStationControlCommand, { kind: "switch_provider" }>,
  ): Promise<{ provider: ProviderModelRef; independenceClass: string }> {
    if (!openkals) {
      throw new FactoryServiceError(
        "missing_host",
        "Changing a station provider needs the selected host connection.",
      );
    }
    const capabilities = loadProviderCapabilities();
    const catalog = await loadInteractiveHostProviderCatalog(openkals, {
      cwd,
      supportedProviderIds: capabilities.map((provider) => provider.id),
      clock: options.providerPreflightClock,
    });
    if (catalog.bindings.length === 0) {
      throw new FactoryServiceError(
        "provider_catalog_unavailable",
        catalog.message ?? "Provider discovery is not ready.",
      );
    }
    if (!catalog.bindings.includes(command.provider)) {
      throw new FactoryServiceError(
        "provider_unavailable",
        `${command.provider} is not available on the selected host.`,
      );
    }
    const independenceClass = bindingIndependenceClass(command.provider, {
      ...resolveProviderClasses(capabilities),
      ...catalog.bindingClasses,
    });
    if (!independenceClass) {
      throw new FactoryServiceError(
        "provider_unsupported",
        `${command.provider} is not supported by this Factory runtime.`,
      );
    }
    const station = plan.stations.find((candidate) => candidate.stationId === command.stationId);
    if (!station) {
      throw new FactoryServiceError("unknown_station", `Unknown station ${command.stationId}.`);
    }
    const current = tasks.find((candidate) => candidate.id === command.stationId);
    const counterparts = station.reviewsOutput
      ? plan.stations.filter((candidate) => candidate.role === station.reviewsOutput)
      : plan.stations.filter((candidate) => candidate.reviewsOutput === station.role);
    const independence = providerSwitchCollapsesIndependentReview({
      resolvedAssurance: plan.resolvedAssurance,
      currentProvider: current?.provider ?? station.provider,
      nextProvider: command.provider,
      nextIndependenceClass: independenceClass,
      counterpartClasses: counterparts.map((counterpart) => {
        const task = tasks.find((candidate) => candidate.id === counterpart.stationId);
        return (
          task?.resolvedBinding?.independenceClass ??
          task?.independenceClass ??
          counterpart.independenceClass
        );
      }),
    });
    if (independence === "unknown_counterpart") {
      throw new FactoryServiceError(
        "review_independence_unknown",
        "The paired Maker or Checker provider class is unknown, so this switch cannot preserve independent review.",
      );
    }
    if (independence === "conflict") {
      throw new FactoryServiceError(
        "review_independence_conflict",
        "That provider would make the Maker and Checker use the same provider class.",
      );
    }
    return { provider: command.provider, independenceClass };
  }

  /** A station you pinned is yours to move: Factory Medic never answers a decision that is yours. */
  function assertMedicMayMoveStation(
    checkpoint: NativeCheckpoint,
    approvedAssembly: FactoryAssemblyV1,
    command: Extract<FactoryStationControlCommand, { kind: "switch_provider" }>,
  ): void {
    if (!command.id.startsWith(MEDIC_COMMAND_PREFIX)) return;
    if (stationPinOwner(checkpoint, approvedAssembly, command.stationId) !== "you") return;
    const task = checkpoint.tasks.find((candidate) => candidate.id === command.stationId);
    throw new FactoryServiceError(
      "station_pinned_by_you",
      `You pinned ${stationLabel(checkpoint, command.stationId)} to ${task?.provider ?? "its provider"}. Only you can switch it.`,
    );
  }

  function stationLabel(checkpoint: NativeCheckpoint, stationId: string): string {
    const station = checkpoint.plan.stations.find((candidate) => candidate.stationId === stationId);
    if (!station) return stationId;
    return (
      station.identity?.name ??
      station.name ??
      displayNameForStation(stationSourceRole(station), station.stationId)
    );
  }

  async function stationProviderOptions(cwd: string): Promise<ProviderModelRef[]> {
    if (!openkals) return [];
    const capabilities = loadProviderCapabilities();
    const catalog = await loadInteractiveHostProviderCatalog(openkals, {
      cwd,
      supportedProviderIds: capabilities.map((provider) => provider.id),
      clock: options.providerPreflightClock,
    });
    return [...(observedCatalogBindings(catalog) ?? [])];
  }

  function providerSwitchReplay(
    checkpoint: NativeCheckpoint,
    command: Extract<FactoryStationControlCommand, { kind: "switch_provider" }>,
    requestDigest: string,
  ): boolean {
    const receipt = checkpoint.providerSwitchReceipts?.find(
      (candidate) => candidate.commandId === command.id,
    );
    if (receipt) {
      if (receipt.requestDigest !== requestDigest) {
        throw new FactoryServiceError(
          "station_command_conflict",
          "That station command id is already attached to different inputs.",
        );
      }
      return true;
    }
    if (checkpoint.commandIds.includes(command.id)) {
      throw new FactoryServiceError(
        "station_command_conflict",
        "That station command id has no verifiable provider-switch receipt.",
      );
    }
    return false;
  }

  function checkpointStationControls(checkpoint: NativeCheckpoint): NativeStationControlState[] {
    return checkpoint.tasks.map((task) => ({
      stationId: task.id,
      generation: task.generation,
      status: task.status,
      controlState: task.controlState ?? null,
      pauseError: task.pauseError ?? null,
      pausedBy: stationPausedBy(task),
      provider: task.provider,
      ...stationHistoryControl(checkpoint.stationHistory, task.id),
    }));
  }

  function enqueuePreviewTransition(
    factoryId: FactoryId,
    transition: () => Promise<void>,
  ): Promise<void> {
    const previous = previewTransitions.get(factoryId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(transition);
    previewTransitions.set(factoryId, next);
    void next.then(
      () => {
        if (previewTransitions.get(factoryId) === next) {
          previewTransitions.delete(factoryId);
        }
      },
      () => {
        if (previewTransitions.get(factoryId) === next) {
          previewTransitions.delete(factoryId);
        }
      },
    );
    return next;
  }

  async function clearPreview(factoryId: FactoryId, preview: LivePreview): Promise<void> {
    const current = previews.get(factoryId);
    if (!current || current.child !== preview.child) {
      return;
    }
    const overlay = await mergedOverlay(preview.cwd, factoryId);
    // A replacement may have started while the old process was stopping. Do
    // not let the old process's exit clear the replacement URL on disk.
    if (previews.get(factoryId)?.child !== preview.child) {
      return;
    }
    const clearedOverlay = { ...overlay, previewUrl: null };
    // Do not update the memory overlay until the durable URL clear succeeds.
    // Otherwise a failed write would hide a still-retryable owned preview.
    await persistFloorOverlay(preview.cwd, { ...clearedOverlay, factoryId }, factoryId);
    if (previews.get(factoryId)?.child === preview.child) {
      const session = sessions.get(factoryId);
      if (session) {
        session.overlay = clearedOverlay;
      } else {
        overlays.set(factoryId, clearedOverlay);
      }
      previews.delete(factoryId);
    }
  }

  function watchPreview(factoryId: FactoryId, preview: LivePreview): void {
    const onExit = () => {
      void enqueuePreviewTransition(factoryId, () => clearPreview(factoryId, preview)).catch(
        () => undefined,
      );
    };
    if (preview.child.exitCode !== null || preview.child.signalCode !== null) {
      onExit();
      return;
    }
    preview.child.once("exit", onExit);
  }

  async function stopPreview(factoryId: FactoryId): Promise<void> {
    await enqueuePreviewTransition(factoryId, async () => {
      const preview = previews.get(factoryId);
      if (preview) {
        // A failed bounded stop must leave the owned handle and URL intact so the
        // user can retry rather than being shown a falsely stopped preview.
        await stopOwnedPreviewProcess(preview.child);
        await clearPreview(factoryId, preview);
        return;
      }
      const starting = startingPreviews.get(factoryId);
      if (starting) {
        await stopStartingPreview(factoryId, starting);
      }
    });
  }

  async function stopStartingPreview(factoryId: FactoryId, child: ChildProcess): Promise<void> {
    if (startingPreviews.get(factoryId) !== child) {
      return;
    }
    await stopOwnedPreviewProcess(child);
    if (startingPreviews.get(factoryId) === child) {
      startingPreviews.delete(factoryId);
    }
  }

  function requireOwnedPreviewOrNone(factoryId: FactoryId, overlay: FloorOverlay): void {
    if (overlay.previewUrl != null && !previews.has(factoryId)) {
      throw new FactoryServiceError(
        "preview_ownership_unavailable",
        "This app was started by a previous host session. Stop it there before starting another preview.",
      );
    }
  }

  async function requireAvailablePreviewPort(port: number): Promise<void> {
    try {
      await checkLoopbackPort(port);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        throw new FactoryServiceError(
          "preview_port_conflict",
          `Port ${port} for this Factory is in use. Stop the other local app and retry; Factory did not stop it or choose a different origin.`,
        );
      }
      throw error;
    }
  }

  const runtime: FactoryRuntime = {
    withHost(api) {
      openkals = api;
      host = createOpenKalsAgentHost(api);
      return this;
    },
    async sidebarLiveState(factoryId, cwd, status) {
      const session = activeSession(factoryId);
      if (!session || path.resolve(session.cwd) !== path.resolve(cwd)) {
        // The sidebar lists runs as soon as the app opens: a detached one starts healing here,
        // before anyone opens its Floor. The try re-reads the run and checks for decisions.
        if (!session && status === "running") scheduleAutomaticReattach(cwd, factoryId);
        return { engineAttached: false, occupiesSlot: false };
      }
      const agentStatuses = openkals ? await sidebarWorkerAgentStatuses(openkals, factoryId) : null;
      if (agentStatuses === null) {
        return { engineAttached: true, occupiesSlot: null };
      }
      const tasks = nativeStationControlStates(session.engine, factoryId).map((control) => ({
        id: control.stationId,
        status: control.status,
        controlState: control.controlState,
      }));
      return {
        engineAttached: true,
        occupiesSlot: occupiesLiveWorkerSlot({
          status,
          tasks,
          engineAttached: true,
          agentStatuses,
        }),
      };
    },
    async start(input) {
      const workspaceKey = path.resolve(input.cwd);
      if (startingWorkspaces.has(workspaceKey)) {
        throw new FactoryServiceError(
          "start_in_progress",
          "This project is already starting a Factory. Wait for it to finish before starting another.",
        );
      }
      startingWorkspaces.add(workspaceKey);
      try {
        await assertParallelCapacity();
        if (input.workspaceId) {
          await validateExecutionWorkspace(input.workspaceId, input.cwd, { op: "start" });
        }
        let evidence = await inspectProject(input.cwd, {
          inspectSharedFactoryHistory: !input.workspaceId,
        });
        if (!evidence.git) {
          await ensureFactoryGitRepository(input.cwd);
          evidence = await inspectProject(input.cwd, {
            inspectSharedFactoryHistory: !input.workspaceId,
          });
        }
        const service = await serviceFor(input.cwd);
        const pendingTemplate = await claimPendingFactoryTemplate(input.cwd);
        const pinnedTemplate = pendingTemplate?.pinned ?? null;
        // COMPAT(role-prompts): added in v1.2.74; remove after 2027-04-11 once legacy reviews are migrated.
        // An older pending/reviewed template is already authorized;
        // do not inject current settings after its review. Only fresh direct starts capture.
        const rolePromptSnapshot = pinnedTemplate
          ? pinnedTemplate.template.rolePromptSnapshot
          : await captureRolePromptSnapshot();
        let snapshot: FactorySnapshot;
        try {
          const templatePackId = pinnedTemplate
            ? resolvedPackIdForTemplate(pinnedTemplate.template)
            : null;
          if (pinnedTemplate && !templatePackId) {
            throw new FactoryServiceError(
              "template_not_runnable",
              `${pinnedTemplate.template.name} is a preview and cannot start a Factory yet.`,
            );
          }
          const packId = templatePackId ?? input.packId;
          const pack = await loadPackFromDir(bundledPackRoot(packId));
          const capabilities = loadProviderCapabilities();
          const classes = resolveProviderClasses(capabilities);
          const preflight = openkals
            ? await loadInteractiveHostProviderPreflight(openkals, {
                cwd: input.cwd,
                supportedProviderIds: capabilities.map((provider) => provider.id),
                clock: options.providerPreflightClock,
              })
            : null;
          const hostCatalog = preflight?.catalog ?? null;
          const signedOut = hostCatalog ? signedOutProviders(hostCatalog) : [];
          if (signedOut.length) {
            throw new FactoryServiceError(
              "waiting_for_provider",
              `${signedOut.join(", ")} ${signedOut.length === 1 ? "is" : "are"} not signed in. Sign in before starting this Factory.`,
            );
          }
          Object.assign(classes, hostCatalog?.bindingClasses);
          const liveProviders = hostCatalog?.providers ?? [];
          const usage = preflight?.usage ?? null;
          const catalogBindings = observedCatalogBindings(hostCatalog);
          const fullEligible =
            hostCatalog && openkals
              ? eligibleFactoryBindings({
                  pool: catalogBindings ?? [],
                  catalogBindings,
                  usage,
                }).bindings
              : undefined;
          const automaticEligible =
            hostCatalog && openkals
              ? eligibleFactoryBindings({
                  pool: hostCatalog.defaultBindings,
                  catalogBindings,
                  usage,
                }).bindings
              : undefined;
          const automaticWithClass: LiveFactoryBinding[] = (automaticEligible ?? []).map(
            (provider) => ({
              provider,
              independenceClass: bindingIndependenceClass(provider, classes) ?? "unknown",
            }),
          );
          const eligibleWithClass: LiveFactoryBinding[] = (fullEligible ?? []).map((provider) => ({
            provider,
            independenceClass: bindingIndependenceClass(provider, classes) ?? "unknown",
          }));
          const occupyingMakers = enforceParallelLimit
            ? (await listOccupyingFactories()).makers
            : [];
          const settings = await loadMachineSettings();
          const requestedTemplateBindings = pinnedTemplate
            ? templateBindings(pinnedTemplate.template)
            : [];
          const explicitBindings = uniqueBindings([
            ...(input.providerPool ?? []),
            ...(input.defaultMakerProvider ? [input.defaultMakerProvider] : []),
            ...(input.defaultCheckerProvider ? [input.defaultCheckerProvider] : []),
            ...settings.slots.flatMap((slot) =>
              [slot.makerProvider, slot.checkerProvider].filter(
                (binding): binding is ProviderModelRef => binding !== null,
              ),
            ),
            ...requestedTemplateBindings,
          ]);
          const currentProviderSelection = hostCatalog
            ? factoryProviderSelectionSnapshot({
                automaticDefaults: hostCatalog.defaultBindings,
                explicitBindings,
                resolvedProviderClasses: classes,
              })
            : null;
          if (
            input.expectedProviderSelection &&
            currentProviderSelection?.digest !== input.expectedProviderSelection.digest
          ) {
            throw new FactoryServiceError(
              "intake_provider_defaults_changed",
              "The available provider defaults or configured model choices changed after review. Review the Factory brief again before starting.",
            );
          }
          const reviewedPolicy = input.expectedProviderSelection ?? currentProviderSelection;
          const slotPinned = settings.slots.some((slot) => Boolean(slot.makerProvider));
          // A workflow's own default model outranks the host's preferred provider:
          // the Governor and Documentation follow the run's maker default, and a
          // workflow pinned to a cheap model must not spend another one on them.
          const templateDefault = pinnedTemplate?.template.defaultModelChoice;
          const templateDefaultMaker =
            templateDefault &&
            templateDefault.mode !== "auto" &&
            (fullEligible ?? []).includes(templateDefault.binding)
              ? templateDefault.binding
              : undefined;
          // It outranks a Settings → Factory slot pin too: a requested maker already
          // wins over the slot's, and the workflow is the more specific choice.
          const hostDefaultMaker = input.defaultMakerProvider
            ? undefined
            : (templateDefaultMaker ??
              (slotPinned
                ? undefined
                : bindingForProvider(input.preferredMakerProviderId, automaticEligible ?? [])));
          // A pinned Checker still in the host catalog stays eligible when a usage read
          // dropped it: usage preflight must not move the Checker onto the Maker's host.
          const makerPins = new Set(
            [
              input.defaultMakerProvider,
              ...settings.slots.map((slot) => slot.makerProvider),
            ].filter(Boolean),
          );
          const catalogCheckerPins: LiveFactoryBinding[] = uniqueBindings(
            [
              input.defaultCheckerProvider,
              ...settings.slots.map((slot) => slot.checkerProvider),
            ].filter(
              (binding): binding is ProviderModelRef =>
                binding != null &&
                !makerPins.has(binding) &&
                (catalogBindings ?? []).includes(binding) &&
                !eligibleWithClass.some((row) => row.provider === binding),
            ),
          ).map((provider) => ({
            provider,
            independenceClass: bindingIndependenceClass(provider, classes) ?? "unknown",
          }));
          const assigned = assignInstanceBindings({
            settings,
            automatic: automaticWithClass,
            eligible: [...eligibleWithClass, ...catalogCheckerPins],
            occupyingMakers,
            requestedMaker: input.defaultMakerProvider ?? hostDefaultMaker,
            requestedChecker: input.defaultCheckerProvider,
          });
          // Settings → Factory pins are strong preferences, not gates: when a pinned
          // model cannot take the work, the run starts on a model that can and says so.
          if (openkals && slotPinned && !assigned.maker) {
            diag.record({
              event: "station_provider_switched",
              op: "start_pinned_fallback",
              cwdName: factoryCwdName(input.cwd),
              reason: "pinned_maker_unavailable",
            });
          }
          if (
            openkals &&
            independentPinnedCheckerMissing({
              settings,
              assignedChecker: assigned.checker,
            })
          ) {
            // A pinned Checker of the Maker's own family cannot check independently.
            // Team forming picks an independent Checker when one is signed in, and
            // runs single-path otherwise; the plan records which.
            diag.record({
              event: "station_provider_switched",
              op: "start_pinned_fallback",
              cwdName: factoryCwdName(input.cwd),
              reason: "pinned_checker_not_independent",
            });
          }
          const maker =
            assigned.maker ??
            input.defaultMakerProvider ??
            (openkals ? selectLiveMaker(automaticEligible ?? []) : undefined) ??
            (openkals ? undefined : "codex/gpt-5.4");
          const assemblyMaker = maker ?? "claude/opus";
          const preferredChecker = assigned.checker;
          const basePool =
            input.providerPool ?? factoryProviderPool(liveProviders, automaticEligible);
          const providerPool = maker
            ? uniqueBindings(
                automaticEligible !== undefined
                  ? [
                      ...basePool,
                      ...automaticEligible,
                      ...explicitBindings,
                      maker,
                      ...(preferredChecker ? [preferredChecker] : []),
                    ]
                  : [
                      ...basePool,
                      ...requestedTemplateBindings.filter((binding) =>
                        bindingAvailable(binding, basePool, liveProviders),
                      ),
                      maker,
                      ...(preferredChecker ? [preferredChecker] : []),
                    ],
              )
            : [];
          if (openkals && providerPool.length === 0) {
            throw new FactoryServiceError(
              "waiting_for_provider",
              hostCatalog?.message ?? "No available provider can start this Factory.",
            );
          }
          const presetInput = {
            packDigest: pack.digest,
            defaultMakerProvider: assemblyMaker,
            documentationProvider: assemblyMaker,
            providerPool,
            providerSelection: reviewedPolicy
              ? {
                  schemaVersion: 1 as const,
                  automaticDefaults: reviewedPolicy.automaticDefaults,
                  explicitBindings: reviewedPolicy.explicitBindings,
                }
              : undefined,
            resolvedProviderClasses: classes,
            governorModeId: "read",
            makerModeId: "write",
            checkerModeId: "verify",
          };
          const baseAssembly =
            packId === "pull-request.v1"
              ? softwarePrPreset(presetInput)
              : packId === "pull-request-shaped.v1"
                ? softwarePrShapedPreset(presetInput)
                : packId === "app-maker-checker.v1"
                  ? appMakerCheckerPreset(presetInput)
                  : softwareApplicationPreset(presetInput);
          const effortAssembly = {
            ...baseAssembly,
            modelEffort: input.modelEffort ?? "default",
          };
          const assembly = pinnedTemplate
            ? {
                ...effortAssembly,
                limits: {
                  ...effortAssembly.limits,
                  maxConcurrentStations: Math.min(
                    effortAssembly.limits.maxConcurrentStations,
                    input.executionStrategy?.kind === "parallel_modules"
                      ? Math.max(
                          pinnedTemplate.template.limits.maxConcurrentStations,
                          input.executionStrategy.requestedWriterConcurrency,
                        )
                      : pinnedTemplate.template.limits.maxConcurrentStations,
                  ),
                  stationTimeoutMinutes:
                    pinnedTemplate.template.executionPolicyVersion === 1
                      ? pinnedTemplate.template.limits.stationTimeoutMinutes
                      : null,
                },
              }
            : effortAssembly;
          const bindings: HealthyBinding[] =
            options.bindings ??
            assembly.providerPool.map((provider) => ({
              provider,
              independenceClass: bindingIndependenceClass(provider, classes) ?? "unknown",
              healthy: openkals
                ? (fullEligible?.includes(provider) ?? false) ||
                  (provider === preferredChecker &&
                    catalogCheckerPins.some((row) => row.provider === provider))
                : !pinnedTemplate ||
                  !hostCatalog ||
                  Boolean(observedCatalogBindings(hostCatalog)?.includes(provider)),
            }));
          const placed = await materializeStartAttachments(input.cwd, input.attachments ?? []);
          const requestedGoal = await goalWithLocalPrSize({
            packId,
            goal: goalWithAttachedSpecs(input.goal, placed),
            cwd: input.cwd,
          });
          const compiledTemplate =
            pinnedTemplate && slotPinned && maker
              ? withRequiredSlotBindings(pinnedTemplate.template, maker, preferredChecker)
              : pinnedTemplate?.template;
          const compiled = compiledTemplate
            ? compileFactoryTemplate({
                template: compiledTemplate,
                pack: pack.pack,
                assembly,
                bindings,
                executionStrategy: input.executionStrategy,
                ...(preferredChecker ? { preferredCheckerProvider: preferredChecker } : {}),
              })
            : null;
          if (input.hostBrowserEvidence === "required" && !compiled) {
            throw new FactoryServiceError(
              "template_not_runnable",
              "Required Host browser evidence must be sealed through a reviewed Factory template.",
            );
          }
          const planOverride = compiled?.plan
            ? {
                ...compiled.plan,
                ...(input.hostBrowserEvidence === "required"
                  ? { hostBrowserEvidence: "required" as const }
                  : {}),
              }
            : undefined;
          snapshot = await service.start({
            ...(input.gamePlanSource ? { gamePlanSource: input.gamePlanSource } : {}),
            goal: requestedGoal,
            ...(input.reviewSource ? { reviewSource: input.reviewSource } : {}),
            ...(input.reviewWorkspaceOwnership
              ? { reviewWorkspaceOwnership: input.reviewWorkspaceOwnership }
              : {}),
            launchFingerprint: input.launchFingerprint,
            cwd: input.cwd,
            workspaceId: input.workspaceId,
            packId,
            assembly,
            bindings,
            planOverride,
            template: pinnedTemplate?.template,
            rolePromptSnapshot,
            mayFormWithoutProvider: Boolean(openkals),
            ...(preferredChecker ? { preferredCheckerProvider: preferredChecker } : {}),
          });
        } catch (error) {
          await pendingTemplate?.rollback();
          throw error;
        }
        await pendingTemplate?.commit();
        if (evidence.blockWrites) {
          await service.updateStatus(
            snapshot.factoryId,
            "needs_attention",
            "awaiting_recovery_confirm",
          );
          await rememberOverlay(input.cwd, snapshot.factoryId, {
            pendingDecision: recoveryDecision(evidence.proposedGoal ?? input.goal),
            error: evidence.proposedGoal,
          });
          return await present(input.cwd, await service.snapshot(snapshot.factoryId));
        }
        // The approval stays available when a host is attached: a provider
        // that is not ready yet may still arrive. Without a host the user has
        // to connect one, and the login decision is the only useful one.
        await rememberOverlay(
          input.cwd,
          snapshot.factoryId,
          snapshot.status === "waiting_for_provider" && !openkals
            ? {
                pendingDecision: waitingForProviderDecision(),
                error: waitingForProviderDecision().question,
              }
            : {
                pendingDecision: startApprovalDecision(snapshot.watch.routing.decidedTeam),
              },
        );
        return await present(input.cwd, await service.snapshot(snapshot.factoryId));
      } finally {
        startingWorkspaces.delete(workspaceKey);
      }
    },
    async snapshot(input) {
      return serializeCommand(input.factoryId, async () => {
        await authorizeFactoryWorkspace(input, false, false, "snapshot");
        const service = await serviceFor(input.cwd);
        const presented = await present(input.cwd, await service.snapshot(input.factoryId));
        // A run found waiting (after a restart, or a Retry the host refused) retries by itself.
        if (
          presented.status === "waiting_for_provider" &&
          presented.pendingDecision?.id === "waiting_for_provider"
        ) {
          scheduleAutomaticRetry(input.cwd, input.factoryId);
        }
        // A run found running without its engine (the daemon restarted) re-attaches by itself.
        if (
          presented.status === "running" &&
          presented.engineAttached === false &&
          !presented.pendingDecision
        ) {
          scheduleAutomaticReattach(input.cwd, input.factoryId);
        }
        return presented;
      });
    },
    async adoptWorkspace(input) {
      return serializeCommand(input.factoryId, async () => {
        const inspected = await authorizeFactoryWorkspace(input, true, true, "adopt");
        const service = await serviceFor(input.cwd);
        if (inspected.executionWorkspaceId === null) {
          await service.bindExecutionWorkspace(
            input.factoryId,
            input.workspaceId,
            input.expectedRevision,
          );
        }
        return await present(input.cwd, await service.snapshot(input.factoryId));
      });
    },
    async hostReproofContext(input) {
      return serializeCommand(input.factoryId, async () => {
        return (await eligibleHostReproofContext(input)).context;
      });
    },
    async hostReproof(input) {
      return serializeCommand(input.factoryId, async () => {
        const eligible = await eligibleHostReproofContext(input);
        if (!eligible.context.available || !eligible.ledger.plan) {
          throw new FactoryServiceError(
            "host_reproof_unavailable",
            eligible.context.reason ?? "Host reproof is not available for this Factory.",
          );
        }
        const prepared = await prepareHostReproof({
          request: input,
          revision: eligible.ledger.revision,
          factoryRoot: factoryRoot(eligible.ledger.gitCommonDir, input.factoryId),
          plan: eligible.ledger.plan,
        });
        const pack = await loadPackFromDir(bundledPackRoot(eligible.ledger.packId));
        await stopPreview(input.factoryId);
        discardCachedOverlay(input.factoryId);
        const reproofOverlay = await reproveSealedFactory({
          cwd: input.cwd,
          factoryId: input.factoryId,
          service: eligible.service,
          pack,
          plan: eligible.ledger.plan,
          hostReproof: prepared.decision,
          ports: options.proveWorkingApp ? { proveWorkingApp: options.proveWorkingApp } : undefined,
        });
        adoptPersistedOverlay(input.factoryId, reproofOverlay);
        const snapshot = await present(input.cwd, await eligible.service.snapshot(input.factoryId));
        const ledger = await eligible.service.ledger(input.factoryId);
        const context = await readHostReproofContext({
          cwd: input.cwd,
          factoryId: input.factoryId,
          revision: ledger.revision,
          factoryRoot: factoryRoot(ledger.gitCommonDir, input.factoryId),
          plan: ledger.plan,
        });
        return { snapshot, context };
      });
    },
    async stationControl(input) {
      return serializeCommand(input.factoryId, async () => {
        // Live Floor controls must work when the host workspace list misses.
        await authorizeFactoryWorkspace(input, false, false, "stationControl");
        const service = await serviceFor(input.cwd);
        const snapshot = await present(input.cwd, await service.snapshot(input.factoryId));
        const session = sessions.get(input.factoryId);
        if (!session || session.abandoned || session.settled) {
          if (
            input.command.kind !== "switch_provider" ||
            !overlayAllowsFailedProviderSwitch(snapshot.status)
          ) {
            throw new FactoryServiceError(
              "factory_not_running",
              "Station controls need a running Factory session.",
            );
          }
          const ledger = await service.ledger(input.factoryId);
          const inspected = await retryCheckpointForLedger(ledger);
          if (inspected.kind !== "valid") {
            throw new FactoryServiceError(
              inspected.kind === "invalid" ? inspected.code : "checkpoint_unavailable",
              inspected.kind === "invalid"
                ? inspected.message
                : "Saved Factory progress is unavailable for provider recovery.",
            );
          }
          const requestDigest = providerSwitchDigest(input.command);
          if (!providerSwitchReplay(inspected.checkpoint, input.command, requestDigest)) {
            if (inspected.checkpoint.revision !== input.command.expectedActivityRevision) {
              throw new FactoryServiceError(
                "stale_revision",
                `Station command expected revision ${input.command.expectedActivityRevision}, checkpoint is ${inspected.checkpoint.revision}.`,
              );
            }
            const task = inspected.checkpoint.tasks.find(
              (candidate) => candidate.id === input.command.stationId,
            );
            if (!task) {
              throw new FactoryServiceError(
                "unknown_station",
                `Unknown station ${input.command.stationId}.`,
              );
            }
            if (task.generation !== input.command.expectedGeneration || task.status !== "failed") {
              throw new FactoryServiceError(
                "station_not_failed",
                "Only the exact failed station generation can change provider after recovery.",
              );
            }
            assertMedicMayMoveStation(inspected.checkpoint, ledger.assembly, input.command);
            const override = await providerOverrideFor(
              input.cwd,
              inspected.checkpoint.plan,
              inspected.checkpoint.tasks,
              input.command,
            );
            task.provider = override.provider;
            task.independenceClass = override.independenceClass;
            // Your switch pins the station to the provider you chose. Medic's switch is a heal,
            // not your choice: the station keeps its planned pin, so the Factory can move it on.
            task.providerPin = input.command.id.startsWith(MEDIC_COMMAND_PREFIX)
              ? inspected.checkpoint.plan.stations.find((station) => station.stationId === task.id)
                  ?.providerPin
              : "required";
            task.resolvedBinding = undefined;
            task.freshSession = true;
            inspected.checkpoint.revision += 1;
            inspected.checkpoint.commandIds.push(input.command.id);
            inspected.checkpoint.providerSwitchReceipts ??= [];
            inspected.checkpoint.providerSwitchReceipts.push({
              commandId: input.command.id,
              requestDigest,
              resultingRevision: inspected.checkpoint.revision,
            });
            const checkpointRoot = factoryRoot(ledger.gitCommonDir, input.factoryId);
            await assertWriter(checkpointRoot, holderId, ledger.epoch);
            persistNativeCheckpointSync(checkpointRoot, inspected.checkpoint);
          }
          return {
            snapshot: await present(input.cwd, await service.snapshot(input.factoryId)),
            controls: checkpointStationControls(inspected.checkpoint),
            providerOptions: await stationProviderOptions(input.cwd),
          };
        }
        const base = {
          id: input.command.id,
          stationId: input.command.stationId,
          expectedGeneration: input.command.expectedGeneration,
          expectedRevision: input.command.expectedActivityRevision,
        };
        if (input.command.kind === "switch_provider") {
          const requestDigest = providerSwitchDigest(input.command);
          const ledger = await service.ledger(input.factoryId);
          const inspected = await retryCheckpointForLedger(ledger);
          if (inspected.kind !== "valid") {
            throw new FactoryServiceError(
              inspected.kind === "invalid" ? inspected.code : "checkpoint_unavailable",
              inspected.kind === "invalid"
                ? inspected.message
                : "Saved Factory progress is unavailable for provider recovery.",
            );
          }
          if (providerSwitchReplay(inspected.checkpoint, input.command, requestDigest)) {
            return {
              snapshot: await present(input.cwd, await service.snapshot(input.factoryId)),
              controls: nativeStationControlStates(session.engine, input.factoryId),
              providerOptions: await stationProviderOptions(input.cwd),
            };
          }
          assertMedicMayMoveStation(inspected.checkpoint, ledger.assembly, input.command);
          const override = await providerOverrideFor(
            session.cwd,
            session.plan,
            inspected.checkpoint.tasks,
            input.command,
          );
          await session.handle.command({
            ...base,
            kind: "switch_station_provider",
            ...override,
            requestDigest,
          });
        } else if (input.command.kind === "pause") {
          await session.handle.command({
            ...base,
            kind: "pause_station",
            timeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
          });
        } else if (input.command.kind === "resume") {
          await session.handle.command({ ...base, kind: "resume_station" });
        } else {
          await session.handle.command({
            ...base,
            kind: "steer_station",
            text: input.command.text,
          });
        }
        return {
          snapshot: await present(input.cwd, await service.snapshot(input.factoryId)),
          controls: nativeStationControlStates(session.engine, input.factoryId),
          providerOptions: await stationProviderOptions(input.cwd),
        };
      });
    },
    async executionWorkspaceId(input) {
      return boundWorkspaceId(input.cwd, input.factoryId);
    },
    async stationControls(input) {
      return serializeCommand(input.factoryId, async () => {
        await authorizeFactoryWorkspace(input, false, false, "stationControls");
        const service = await serviceFor(input.cwd);
        const snapshot = await present(input.cwd, await service.snapshot(input.factoryId));
        const session = sessions.get(input.factoryId);
        const liveSession = session && !session.abandoned && !session.settled ? session : null;
        let controls = liveSession
          ? nativeStationControlStates(liveSession.engine, input.factoryId)
          : [];
        if (!liveSession && overlayAllowsFailedProviderSwitch(snapshot.status)) {
          const inspected = await retryCheckpointForLedger(await service.ledger(input.factoryId));
          if (inspected.kind === "valid") {
            controls = checkpointStationControls(inspected.checkpoint).filter(
              (control) => control.status === "failed",
            );
          }
        }
        return {
          snapshot,
          controls,
          providerOptions: await stationProviderOptions(input.cwd),
        };
      });
    },
    async builder(input) {
      return serializeCommand(input.factoryId, async () => {
        await authorizeFactoryWorkspace(input, false, false, "builder");
        const service = await serviceFor(input.cwd);
        const result = await service.builder({ factoryId: input.factoryId });
        return { ...result, snapshot: await present(input.cwd, result.snapshot) };
      });
    },
    async saveBuilder(input) {
      return serializeCommand(input.factoryId, async () => {
        await authorizeFactoryWorkspace(input, false, true, "saveBuilder");
        const service = await serviceFor(input.cwd);
        const result = await service.saveBuilder({
          factoryId: input.factoryId,
          commandId: input.commandId,
          expectedRevision: input.expectedRevision,
          planFingerprint: input.planFingerprint,
          customEdges: input.customEdges,
        });
        return { ...result, snapshot: await present(input.cwd, result.snapshot) };
      });
    },
    async command(input) {
      return serializeCommand(input.factoryId, async () => {
        if (input.command.kind === "start_new_run") {
          await authorizeFactoryWorkspace(input, false, false, "start_new_run");
          const service = await serviceFor(input.cwd);
          const ledger = await service.ledger(input.factoryId);
          const prior = await mergedOverlay(input.cwd, input.factoryId);
          await rememberOverlay(input.cwd, input.factoryId, {
            ...prior,
            startThread: "fresh",
          });
          const written = await service.command(input.factoryId, input.command);
          diag.record({
            event: "start_new_run",
            op: "start_new_run",
            cwdName: factoryCwdName(input.cwd),
            factoryId: input.factoryId,
            status: ledger.status,
          });
          return await present(input.cwd, written);
        }
        // Retry and other Floor commands must work when the host workspace list misses.
        await authorizeFactoryWorkspace(input, false, false, "command");
        const service = await serviceFor(input.cwd);
        if (input.command.kind === "accept_gap") {
          const ledger = await service.ledger(input.factoryId);
          const overlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
          const decisionId = overlay.pendingDecision?.id;
          if (decisionId !== "accept_gap" && decisionId !== "paid_dependency") {
            if (ledger.commandIds.includes(input.command.id) && isDeliveredStatus(ledger.status)) {
              return await present(input.cwd, await service.snapshot(input.factoryId));
            }
            throw new FactoryServiceError(
              "gap_not_offered",
              "This Factory has no user-reviewable gap to accept",
            );
          }
        }
        if (input.command.kind === "continue_improving") {
          const ledger = await service.ledger(input.factoryId);
          if (!isDeliveredStatus(ledger.status)) {
            const inspected = await retryCheckpointForLedger(ledger);
            if (inspected.kind !== "invalid") {
              throw new FactoryServiceError(
                "not_delivered",
                "Continue improving starts after a delivered Factory",
              );
            }
          }
          await assertParallelCapacity({ exceptFactoryId: input.factoryId, reserved: 1 });
          await stopPreview(input.factoryId);
          const parentOverlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
          // Do not consume the parent's command/revision until linked creation succeeds.
          const child = await startLinkedInWorkspace(service, ledger, input.command);
          const linked = child.snapshot;
          if (linked.status === "forming" || linked.status === "waiting_for_provider") {
            await rememberOverlay(child.cwd, linked.factoryId, {
              factoryId: linked.factoryId,
              pendingDecision: continuationApprovalDecision(linked.watch.routing.decidedTeam),
              receipts: emptyReceipts(),
              runnable: child.cwd === input.cwd ? (parentOverlay.runnable ?? null) : null,
            });
          }
          return await present(child.cwd, linked);
        }
        if (input.command.kind === "start_repair") {
          const ledger = await service.ledger(input.factoryId);
          if (ledger.status !== "needs_attention" && ledger.status !== "archived") {
            throw new FactoryServiceError(
              "review_exhausted_not_available",
              "Start a repair run is available after an exhausted Checker review.",
            );
          }
          const inspected = await retryCheckpointForLedger(ledger);
          if (inspected.kind === "invalid") {
            throw new FactoryServiceError(inspected.code, inspected.message);
          }
          const exhausted =
            inspected.kind === "valid" ? exhaustedReviewFromCheckpoint(inspected.checkpoint) : null;
          if (!exhausted) {
            throw new FactoryServiceError(
              "review_exhausted_not_available",
              "Start a repair run is available after an exhausted Checker review.",
            );
          }
          if (input.command.expectedActivityRevision === undefined) {
            throw new FactoryServiceError(
              "activity_revision_required",
              "Refresh Factory progress before opening a repair run. No repair run was created.",
            );
          }
          if (
            inspected.kind !== "valid" ||
            input.command.expectedActivityRevision !== inspected.checkpoint.revision
          ) {
            throw new FactoryServiceError(
              "stale_activity",
              "Factory progress changed before the repair request. Refresh Agent Squad and retry.",
            );
          }
          await stopPreview(input.factoryId);
          // The finding is proved from the current checkpoint, not a mutable Floor overlay
          // or client command. startLinked keeps the idempotent child identity stable.
          const child = await startLinkedInWorkspace(
            service,
            ledger,
            input.command,
            `${ledger.goal}\n\nRepair finding:\n${exhausted.detail}`,
          );
          const linked = child.snapshot;
          if (linked.status === "forming" || linked.status === "waiting_for_provider") {
            await rememberOverlay(child.cwd, linked.factoryId, {
              factoryId: linked.factoryId,
              pendingDecision: repairApprovalDecision(linked.watch.routing.decidedTeam),
              receipts: emptyReceipts(),
              runnable: null,
            });
          }
          return await present(child.cwd, linked);
        }
        if (input.command.kind === "review_legacy_intent") {
          const ledger = await service.ledger(input.factoryId);
          if (ledger.packId !== "app-maker-checker.v1") {
            throw new FactoryServiceError(
              "legacy_intent_not_available",
              "Review and continue is available for Simple app Factories that predate reviewed intent.",
            );
          }
          const inspected = await inspectApprovedIntent({
            cwd: input.cwd,
            factoryId: input.factoryId,
          });
          if (inspected.kind !== "missing") {
            throw new FactoryServiceError(
              inspected.kind === "ok"
                ? "approved_intent_present"
                : inspected.kind === "damaged"
                  ? "approved_intent_damaged"
                  : "approved_intent_mismatched",
              inspected.kind === "ok"
                ? "This Factory already has a reviewed intent."
                : inspected.message,
            );
          }
          await assertLinkedWorkerSafety(ledger, true);
          const linked = await service.startLinked(input.factoryId, input.command);
          if (linked.status === "forming" || linked.status === "waiting_for_provider") {
            await rememberOverlay(input.cwd, linked.factoryId, {
              factoryId: linked.factoryId,
              pendingDecision: continuationApprovalDecision(linked.watch.routing.decidedTeam),
              receipts: emptyReceipts(),
              runnable: null,
            });
          }
          return await present(input.cwd, linked);
        }
        if (input.command.kind === "recover") {
          await ensureFactoryGitRepository(input.cwd);
          const ledger = await service.ledger(input.factoryId);
          const overlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
          const gitPresent = await projectHasGit(input.cwd);
          const retryInspected = await retryCheckpointForLedger(ledger);
          const pinnedStation =
            retryInspected.kind === "valid" &&
            (ledger.status === "waiting_for_provider" || ledger.status === "needs_attention")
              ? await stationPinnedWithoutProvider(ledger, retryInspected.checkpoint)
              : null;
          const plan = diagnoseFloorRecover({
            status: ledger.status,
            engineAttached: Boolean(activeSession(input.factoryId)),
            pendingDecisionId: overlay.pendingDecision?.id,
            error: overlay.error,
            gitPresent,
            checkpointRequiresNewFactory:
              retryInspected.kind === "invalid" &&
              checkpointProgressRequiresNewFactory({
                code: retryInspected.code,
                message: retryInspected.message,
              }),
            quotaExhausted: await recoverQuotaExhausted(input.cwd, input.factoryId),
            pinnedStation,
          });
          if (gitPresent && gitErrorIsAutoFixable(overlay.error)) {
            await rememberOverlay(input.cwd, input.factoryId, {
              ...overlay,
              error: null,
              pendingDecision:
                overlay.pendingDecision?.id === "confirm_recovery" ? null : overlay.pendingDecision,
            });
          }
          if (pinnedStation && plan.action === "none") {
            await rememberOverlay(input.cwd, input.factoryId, {
              ...(await resolvedOverlay(input.cwd, input.factoryId, ledger.status)),
              error: plan.lead,
            });
            return await present(input.cwd, await service.snapshot(input.factoryId));
          }
          if (plan.action === "new_run") {
            return await startRecoverLinkedRun({
              cwd: input.cwd,
              factoryId: input.factoryId,
            });
          }
          if (plan.action === "resume") {
            const live = activeSession(input.factoryId);
            if (live) {
              for (const control of nativeStationControlStates(live.engine, input.factoryId)) {
                if (control.controlState !== "paused") {
                  continue;
                }
                await live.handle.command({
                  id: `${input.command.id}_${control.stationId}`,
                  stationId: control.stationId,
                  expectedGeneration: control.generation,
                  expectedRevision: live.handle.snapshot().revision,
                  kind: "resume_station",
                });
              }
            } else if (ledger.status === "running") {
              await dispatch(input.cwd, input.factoryId, ledger.packId, true);
            }
          }
          if (plan.action === "retry") {
            await dispatchAccepted({
              cwd: input.cwd,
              factoryId: input.factoryId,
              service,
              priorStatus: ledger.status,
              refreshWaitingProviders: ledger.status === "waiting_for_provider",
            });
          }
          return await present(input.cwd, await service.snapshot(input.factoryId));
        }
        const priorDispatchLedger =
          input.command.kind === "accept_plan" || input.command.kind === "confirm_recovery"
            ? await service.ledger(input.factoryId)
            : null;
        const priorDispatchStatus = priorDispatchLedger?.status ?? null;
        if (["accept_plan", "confirm_recovery", "resume"].includes(input.command.kind)) {
          await assertLinkedWorkerSafety(
            priorDispatchLedger ?? (await service.ledger(input.factoryId)),
          );
        }
        const retryCheckpointInspection =
          input.command.kind === "accept_plan" &&
          (priorDispatchLedger?.status === "needs_attention" ||
            priorDispatchLedger?.status === "archived") &&
          !priorDispatchLedger.commandIds.includes(input.command.id)
            ? await retryCheckpointForLedger(priorDispatchLedger)
            : { kind: "absent" as const };
        if (retryCheckpointInspection.kind === "invalid") {
          throw new FactoryServiceError(
            retryCheckpointInspection.code,
            retryCheckpointInspection.message,
          );
        }
        const retryCheckpoint =
          retryCheckpointInspection.kind === "valid" ? retryCheckpointInspection.checkpoint : null;
        const exhaustedReview = retryCheckpoint
          ? exhaustedReviewFromCheckpoint(retryCheckpoint)
          : null;
        if (exhaustedReview) {
          throw new FactoryServiceError(
            "review_exhausted_new_run_required",
            "The Checker exhausted this run's repair budget. Start a repair run instead.",
          );
        }
        if (retryCheckpoint && priorDispatchLedger?.status === "needs_attention") {
          if (input.command.expectedActivityRevision === undefined) {
            throw new FactoryServiceError(
              "activity_revision_required",
              "Factory progress must be refreshed before Retry. No Factory command was sent.",
            );
          }
          if (input.command.expectedActivityRevision !== retryCheckpoint.revision) {
            throw new FactoryServiceError(
              "stale_activity",
              "Factory activity changed before Retry. Refresh Agent Squad and retry.",
            );
          }
        }
        if (
          ["accept_plan", "confirm_recovery", "resume"].includes(input.command.kind) &&
          dispatching.has(input.factoryId) &&
          !priorDispatchLedger?.commandIds.includes(input.command.id)
        ) {
          // A command that is already stale is stale, not pending. Two accepts
          // with one revision race here: the first one dispatches, and the
          // second one must be told to refresh rather than shown a recovery
          // wall. The service still rejects it with stale_revision.
          const live = await service.ledger(input.factoryId);
          const expected = input.command.expectedRevision;
          if (expected === undefined || live.revision === expected) throw pendingError();
        }
        const written = await service.command(input.factoryId, input.command);
        const pendingStopDeadline =
          Date.now() + (options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS);
        if (input.command.kind === "archive")
          dispatching.get(input.factoryId)?.cancel("archive", pendingStopDeadline);
        if (
          priorDispatchLedger?.commandIds.includes(input.command.id) &&
          (input.command.kind === "accept_plan" || input.command.kind === "confirm_recovery")
        ) {
          return await present(input.cwd, written);
        }
        const session = sessions.get(input.factoryId);
        if (input.command.kind === "steer" && session && input.command.text) {
          // A new agent may have opened since the last Floor read. Resolve the
          // live owner now; a completed agent is never a steering fallback.
          session.overlay = overlayFrom(session.handle, session.bound, session.overlay);
          const target = session.overlay.steerTarget;
          if (!target) {
            await rememberOverlay(input.cwd, input.factoryId, {
              ...session.overlay,
              error: "No running station to steer",
            });
            return await present(input.cwd, written);
          }
          await session.bound.steer({
            stationId: target.stationId,
            agentId: target.agentId,
            text: input.command.text,
            commandId: input.command.id,
          });
        }
        if (input.command.kind === "accept_plan") {
          await dispatchAccepted({
            cwd: input.cwd,
            factoryId: input.factoryId,
            service,
            priorStatus: priorDispatchStatus ?? written.status,
            refreshWaitingProviders: priorDispatchStatus === "waiting_for_provider",
            beforeDispatch: async (lease) => {
              await pinContinuationIntentIfNeeded({
                cwd: input.cwd,
                factoryId: input.factoryId,
                service,
                lease,
              });
            },
            ...(priorDispatchStatus === "needs_attention" && retryCheckpoint
              ? {
                  independentReviewRetry: {
                    commandId: input.command.id,
                    expectedActivityRevision: retryCheckpoint.revision,
                  },
                }
              : {}),
          });
        }
        if (input.command.kind === "confirm_recovery") {
          await dispatchAccepted({
            cwd: input.cwd,
            factoryId: input.factoryId,
            service,
            priorStatus: priorDispatchStatus ?? written.status,
          });
        }
        if (input.command.kind === "upgrade_verification") {
          const ledger = await service.ledger(input.factoryId);
          if (ledger.status === "needs_attention" && ledger.plan) {
            const overlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
            if (
              overlay.productLook === "failed" ||
              overlay.productLook === "verified" ||
              overlay.runnable?.crashed === true ||
              overlay.error?.includes("knowledge receipt") === true ||
              overlay.error?.includes("runnable receipt") === true ||
              overlay.error?.includes("Engine completion") === true
            ) {
              const pack = await loadPackFromDir(bundledPackRoot(ledger.packId));
              await stopPreview(input.factoryId);
              discardCachedOverlay(input.factoryId);
              const reproofOverlay = await reproveSealedFactory({
                cwd: input.cwd,
                factoryId: input.factoryId,
                service,
                pack,
                plan: ledger.plan,
                ports: options.proveWorkingApp
                  ? { proveWorkingApp: options.proveWorkingApp }
                  : undefined,
              });
              adoptPersistedOverlay(input.factoryId, reproofOverlay);
              return await present(input.cwd, await service.snapshot(input.factoryId));
            }
          }
          if (!host) {
            throw new FactoryServiceError(
              "missing_host",
              "Upgrade verification needs a signed-in host",
            );
          }
          const overlay = await resolvedOverlay(input.cwd, input.factoryId, ledger.status);
          const pack = await loadPackFromDir(bundledPackRoot(ledger.packId));
          const ownedStore = !session;
          const artifacts =
            session?.artifacts ?? (await createGitArtifactStore({ repoRoot: input.cwd }));
          try {
            let pool = ledger.assembly.providerPool;
            if (openkals) {
              try {
                const capabilities = loadProviderCapabilities();
                const catalog = await loadHostProviderCatalog(openkals, {
                  cwd: input.cwd,
                  supportedProviderIds: capabilities.map((provider) => provider.id),
                });
                pool = rebaseFactoryPoolToLive(
                  pool,
                  observedCatalogBindings(catalog),
                  catalog.providers,
                );
              } catch {
                // Keep the assembly pool when live provider snapshot fails.
              }
            }
            const inner = createOpenKalsStationExecutor({
              ...(ledger.plan?.gamePlanSource
                ? { gamePlanSource: ledger.plan.gamePlanSource }
                : {}),
              host,
              capabilities: withBindingCapabilities(
                loadProviderCapabilities(),
                ledger.assembly.resolvedProviderClasses,
              ),
              health: createProviderHealthTracker({
                cooldownMs: ledger.assembly.failover.providerCooldownSeconds * 1000,
              }),
              pool,
              recoveryBindings: (cwd) => loadRecoveryBindings(openkals, cwd),
              factoryId: input.factoryId,
              cwd: input.cwd,
              workspaceId: ledger.executionWorkspaceId ?? undefined,
              maxProviderAttempts: ledger.assembly.failover.maxProviderAttemptsPerStation,
            });
            const upgraded = await runUpgradeVerification({
              cwd: input.cwd,
              factoryId: input.factoryId,
              status: ledger.status,
              artifactCommit: overlay.artifactCommit,
              receipts: overlay.receipts,
              plan: ledger.plan,
              pack,
              inner,
              artifacts,
              goal: ledger.goal,
            });
            await rememberOverlay(input.cwd, input.factoryId, {
              ...overlay,
              error: upgraded.secondPass
                ? "Upgrade verification still has only one independence class"
                : null,
            });
            if (upgraded.status !== ledger.status) {
              await service.updateStatus(
                input.factoryId,
                upgraded.status,
                upgraded.status === "verified_with_gaps"
                  ? "upgrade_verified_with_gaps"
                  : "upgrade_verified",
              );
            }
          } finally {
            if (ownedStore) {
              await artifacts.disposeFactory(input.factoryId);
            }
          }
          return await present(input.cwd, await service.snapshot(input.factoryId));
        }
        if (input.command.kind === "accept_gap") {
          const current = await resolvedOverlay(input.cwd, input.factoryId, written.status);
          const proven =
            Boolean(current.runnable) &&
            !current.runnable?.crashed &&
            Boolean(current.runnable?.ready);
          const receipts = mergeReceipts(current.receipts, {
            knowledge: true,
            runnable: proven,
          });
          const ledger = await service.ledger(input.factoryId);
          const pack = await loadPackFromDir(bundledPackRoot(ledger.packId));
          const proposedLabel =
            ledger.plan?.resolvedAssurance === "single_path"
              ? "delivered_single_path"
              : "verified_with_gaps";
          const authorized = authorizeDelivery({
            pack: pack.pack,
            receipts,
            runnable: current.runnable ?? null,
            proposedLabel,
            productLook: current.productLook ?? reviewProductLook(current.pageProof).status,
          });
          const next: FloorOverlay = {
            ...current,
            receipts,
            pendingDecision: null,
            error: authorized.ok ? null : namedDeliveryError(authorized, ledger.plan, input.cwd),
          };
          await rememberOverlay(input.cwd, input.factoryId, next);
          if (authorized.ok) {
            await service.updateStatus(
              input.factoryId,
              proposedLabel,
              proposedLabel === "delivered_single_path"
                ? "accepted_knowledge_gap_single_path"
                : "accepted_knowledge_gap",
            );
          }
        }
        if (input.command.kind === "interrupt") {
          if (host) {
            await interruptFactoryConversations({ host, factoryId: input.factoryId });
          }
        }
        if (input.command.kind === "pause") {
          const live = sessions.get(input.factoryId);
          if (!live || live.abandoned || live.settled) {
            throw new FactoryServiceError(
              "factory_not_running",
              "Pause needs a running Factory session.",
            );
          }
          for (const control of nativeStationControlStates(live.engine, input.factoryId)) {
            if (control.controlState === "paused" || control.controlState === "pausing") {
              continue;
            }
            if (control.status !== "started" && control.status !== "queued") {
              continue;
            }
            await live.handle.command({
              id: `${input.command.id}_${control.stationId}`,
              stationId: control.stationId,
              expectedGeneration: control.generation,
              expectedRevision: live.handle.snapshot().revision,
              kind: "pause_station",
              timeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
            });
          }
          live.overlay = overlayFrom(live.handle, live.bound, live.overlay);
          await rememberOverlay(input.cwd, input.factoryId, live.overlay);
        }
        if (input.command.kind === "resume") {
          const live = activeSession(input.factoryId);
          if (live) {
            for (const control of nativeStationControlStates(live.engine, input.factoryId)) {
              if (control.controlState !== "paused") {
                continue;
              }
              await live.handle.command({
                id: `${input.command.id}_${control.stationId}`,
                stationId: control.stationId,
                expectedGeneration: control.generation,
                expectedRevision: live.handle.snapshot().revision,
                kind: "resume_station",
              });
            }
            live.overlay = overlayFrom(live.handle, live.bound, live.overlay);
            await rememberOverlay(input.cwd, input.factoryId, live.overlay);
          } else if (written.status === "running") {
            const ledger = await service.ledger(input.factoryId);
            await dispatch(input.cwd, input.factoryId, ledger.packId, true);
          }
        }
        if (input.command.kind === "archive") {
          const pending = dispatching.get(input.factoryId);
          if (pending) {
            if (!(await pending.drain(pendingStopDeadline))) throw pendingError();
            releaseDispatch(input.factoryId, pending);
          }
          const stoppedSession = sessions.get(input.factoryId);
          // Stop Factory is also an explicit choice not to restart its local
          // preview. Record that intent before a checkpoint failure can return
          // the archived recovery surface.
          diag.record({
            event: "archive",
            op: "start",
            cwdName: factoryCwdName(input.cwd),
            factoryId: input.factoryId,
            status: written.status,
            engineAttached: Boolean(stoppedSession),
          });
          try {
            const previewPrior = await mergedOverlay(input.cwd, input.factoryId);
            await stopPreview(input.factoryId);
            await rememberOverlay(input.cwd, input.factoryId, {
              ...previewPrior,
              previewUrl: null,
              previewAutoStartSuppressed: true,
            });
            if (stoppedSession) {
              const preserved = await preserveAndDisposeSession({
                cwd: input.cwd,
                session: stoppedSession,
                archiveAgents: true,
              });
              if (!preserved) {
                diag.record({
                  event: "archive",
                  op: "end",
                  cwdName: factoryCwdName(input.cwd),
                  factoryId: input.factoryId,
                  status: (await service.snapshot(input.factoryId)).status,
                  preserved: false,
                  engineAttached: false,
                });
                return await present(input.cwd, await service.snapshot(input.factoryId));
              }
            } else if (host) {
              await archiveFactoryAgents({
                host,
                factoryId: input.factoryId,
                force: true,
                cancelTimeoutMs: options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS,
              });
            }
            const prior = await mergedOverlay(input.cwd, input.factoryId);
            overlays.delete(input.factoryId);
            await rememberOverlay(input.cwd, input.factoryId, {
              ...prior,
              pendingDecision: archivedRestartDecision(),
              previewUrl: null,
              previewAutoStartSuppressed: true,
              steerTarget: null,
              activeStationId: null,
            });
            const archived = await service.snapshot(input.factoryId);
            diag.record({
              event: "archive",
              op: "end",
              cwdName: factoryCwdName(input.cwd),
              factoryId: input.factoryId,
              status: archived.status,
              preserved: true,
              engineAttached: false,
            });
          } catch (error) {
            const wrapped = wrapServiceError(error);
            diag.record({
              event: "archive_failed",
              op: "archive",
              cwdName: factoryCwdName(input.cwd),
              factoryId: input.factoryId,
              code: wrapped.code,
            });
            throw error;
          }
        }
        return await present(input.cwd, await service.snapshot(input.factoryId));
      });
    },
    async seats(input) {
      await authorizeFactoryWorkspace(input, false, false, "seats");
      const service = await serviceFor(input.cwd);
      const snapshot = await service.snapshot(input.factoryId);
      const overlay = await resolvedOverlay(input.cwd, input.factoryId, snapshot.status);
      return seatsFromSnapshot(
        await observeWatchAgents(applyOverlay(snapshot, overlay), overlay.recordedBindings),
      );
    },
    async stationPlans(input) {
      await authorizeFactoryWorkspace(input, false, false, "stationPlans");
      const service = await serviceFor(input.cwd);
      const snapshot = await service.snapshot(input.factoryId);
      const overlay = await resolvedOverlay(input.cwd, input.factoryId, snapshot.status);
      const observed = await observeWatchAgents(
        applyOverlay(snapshot, overlay),
        overlay.recordedBindings,
      );
      const ledger = await service.ledger(input.factoryId);
      return await readStationPlans({
        host: openkals,
        cwd: input.cwd,
        tasks: observed.watch.tasks,
        packId: ledger.packId,
        outcomes: await readIntentOutcomes(input.cwd),
      });
    },
    async run(input) {
      return serializeCommand(input.factoryId, async () => {
        if (closed) {
          throw new FactoryServiceError("shutdown", "Factory runtime is shutting down.");
        }
        // Preview Run must work when the host workspace list misses.
        await authorizeFactoryWorkspace(input, false, false, "run");
        const service = await serviceFor(input.cwd);
        const snapshot = await present(input.cwd, await service.snapshot(input.factoryId));
        const overlay = await resolvedOverlay(input.cwd, input.factoryId, snapshot.status);
        requireOwnedPreviewOrNone(input.factoryId, overlay);
        const runnable = overlay.runnable ?? snapshot.runnable ?? null;
        if (!runnable || runnable.startCommand.length === 0) {
          throw new FactoryServiceError("missing_runnable_proof", "Run needs a start command");
        }
        const cwd = await existingDir(runnable.cwd, input.cwd);
        await stopPreview(input.factoryId);
        await runLaunchPrep(
          cwd,
          runnable.startCommand,
          overlay.runReport?.runSteps ?? snapshot.runReport?.runSteps ?? [],
        );
        // The origin is a Factory-local browser storage boundary. Allocate it once,
        // persist it before spawn, then require future runs to retain that origin.
        const currentOverlay = await mergedOverlay(input.cwd, input.factoryId);
        const port = currentOverlay.previewPort ?? (await freePort());
        const launchOverlay: FloorOverlay = {
          ...currentOverlay,
          previewPort: port,
          previewUrl: null,
        };
        await rememberOverlay(input.cwd, input.factoryId, launchOverlay);
        const [command, ...args] = runnable.startCommand;
        if (!command) {
          throw new FactoryServiceError("missing_runnable_proof", "Run needs a start command");
        }
        // Shutdown may have finished while launch preparation was awaited.
        // The helper spawns synchronously, so fence it before creating a child.
        if (closed) {
          throw new FactoryServiceError("shutdown", "Factory runtime is shutting down.");
        }
        await requireAvailablePreviewPort(port);
        let startingPreview: ChildProcess | null = null;
        let startingPreviewCleanupConfirmed = false;
        let previewAdopted = false;
        try {
          const started = await launchPreviewApp({
            cwd,
            command,
            args,
            env: { PORT: String(port) },
            readyUrl: `http://127.0.0.1:${port}${runnable.primaryPath}`,
            onSpawn: (child) => {
              startingPreview = child;
              startingPreviews.set(input.factoryId, child);
            },
            timeoutMs: 8_000,
          });
          if (closed) {
            await stopOwnedPreviewProcess(started.child);
            startingPreviewCleanupConfirmed = true;
            throw new FactoryServiceError("shutdown", "Factory runtime is shutting down.");
          }
          const previewUrl = `http://127.0.0.1:${port}/`;
          const preview = { child: started.child, url: previewUrl, cwd: input.cwd };
          previews.set(input.factoryId, preview);
          previewAdopted = true;
          watchPreview(input.factoryId, preview);
          await rememberOverlay(input.cwd, input.factoryId, {
            ...launchOverlay,
            previewUrl,
            previewAutoStartSuppressed: false,
          });
        } catch (error) {
          if (error instanceof PreviewError && error.code !== "preview_stop_failed") {
            startingPreviewCleanupConfirmed = true;
          }
          if (error instanceof PreviewError) {
            throw new FactoryServiceError(error.code, error.message);
          }
          throw error;
        } finally {
          if (
            startingPreview &&
            (previewAdopted || startingPreviewCleanupConfirmed) &&
            startingPreviews.get(input.factoryId) === startingPreview
          ) {
            startingPreviews.delete(input.factoryId);
          }
        }
        return await present(input.cwd, await service.snapshot(input.factoryId));
      });
    },
    async previewStop(input) {
      return serializeCommand(input.factoryId, async () => {
        await authorizeFactoryWorkspace(input, false, true, "previewStop");
        const service = await serviceFor(input.cwd);
        // Verify the scoped Factory exists without presenting, restoring, or
        // dispatching it. Preview control owns only the runtime process.
        await service.snapshot(input.factoryId);
        const overlay = await mergedOverlay(input.cwd, input.factoryId);
        requireOwnedPreviewOrNone(input.factoryId, overlay);
        await stopPreview(input.factoryId);
        const patch: FactoryPreviewPatch = {
          factoryId: input.factoryId,
          previewUrl: null,
          previewAutoStartSuppressed: true,
        };
        await rememberOverlay(input.cwd, input.factoryId, { ...overlay, ...patch });
        return patch;
      });
    },
    async preflight(input) {
      if (input.workspaceId) {
        await validateExecutionWorkspace(input.workspaceId, input.cwd, {
          requireListedHost: false,
          op: "preflight",
        });
      }
      const service = await serviceFor(input.cwd);
      const [preflight, pendingTemplate] = await Promise.all([
        service.preflight(input.workspaceId, input.cwd),
        loadPendingFactoryTemplate(input.cwd),
      ]);
      const attachedFactoryId = preflight.factoryIds.find((id) => Boolean(activeSession(id)));
      return {
        ...preflight,
        primaryFactoryId: attachedFactoryId ?? preflight.primaryFactoryId,
        pendingPackId: pendingTemplate ? resolvedPackIdForTemplate(pendingTemplate.template) : null,
      };
    },
    async cleanupSavedRuns(input) {
      for (const { factoryId } of input.runs) {
        if (
          activeSession(factoryId) ||
          dispatching.has(factoryId) ||
          resuming.has(factoryId) ||
          previews.has(factoryId) ||
          startingPreviews.has(factoryId) ||
          failedPreservations.has(factoryId)
        ) {
          throw new FactoryServiceError(
            "saved_run_active",
            "Stop this Factory and its generated app before cleaning up its saved run.",
          );
        }
      }
      await validateExecutionWorkspace(input.workspaceId, input.cwd, {
        op: "history_cleanup",
      });
      const service = await serviceFor(input.cwd);
      const receipts = await service.cleanupSavedRuns(input);
      return receipts.map((receipt) => ({
        ...receipt,
        reason: "saved_run_cleanup" as const,
      }));
    },
    async restoreSavedRun(input) {
      await validateExecutionWorkspace(input.workspaceId, input.cwd, {
        op: "history_restore",
      });
      const service = await serviceFor(input.cwd);
      return service.restoreSavedRun(input);
    },
    async occupyingState() {
      return listOccupyingFactories();
    },
    async parallelCapacity() {
      return readParallelCapacity();
    },
    async reloadGuard() {
      const blockedReload = async (message: string): Promise<FactoryReloadGuardResult> => {
        const occupying = await listOccupyingFactories();
        return {
          ok: false,
          message,
          blockers: factoryReloadBlockers(occupying.factories),
        };
      };
      const liveCounts = () => ({
        startingCount: startingWorkspaces.size,
        liveSessionCount:
          [...sessions.values()].filter(
            (session) => session.preservationFailed || (!session.abandoned && !session.settled),
          ).length + failedPreservations.size,
        dispatchingCount: dispatching.size,
      });
      const activeMessage = factoryReloadBlockedReason({ ...liveCounts(), runningLedgerCount: 0 });
      if (activeMessage) return blockedReload(activeMessage);
      let runningLedgerCount = 0;
      for (const service of services.values()) {
        const preflight = await service.preflight();
        for (const id of preflight.factoryIds) {
          try {
            const ledger = await service.ledger(id);
            if (ledger.status === "running") runningLedgerCount += 1;
          } catch (error) {
            // These histories cannot dispatch. Keep their recovery gate and bytes;
            // an unrelated inactive damaged run must not prevent a plugin update.
            if (
              error instanceof FactoryServiceError &&
              ["corrupt", "incomplete_assembly", "unsupported_pack"].includes(error.code)
            )
              continue;
            throw error;
          }
        }
      }
      const message = factoryReloadBlockedReason({
        ...liveCounts(),
        runningLedgerCount,
      });
      if (message) return blockedReload(message);
      return { ok: true, message: null };
    },
    async storageScan(nowMs: number) {
      const agentCounts = await listedFactoryAgentCounts(host);
      const records = [];
      for (const service of services.values()) {
        const preflight = await service.preflight();
        const createdAt = new Map(
          (preflight.savedRuns ?? []).map((run) => [run.factoryId, run.createdAt] as const),
        );
        for (const id of preflight.factoryIds) {
          try {
            const ledger = await service.ledger(id);
            records.push({
              factoryId: id,
              name: occupyingFactoryLabel({ cwd: ledger.cwd, goal: ledger.goal }),
              lifecycle: ledger.status,
              ownership: "known" as const,
              cwd: ledger.cwd,
              updatedAt: createdAt.get(id) ?? null,
              agentCount: agentCounts ? (agentCounts.get(id) ?? 0) : null,
              workspaceCount: ledgerWorkspaceCount(ledger),
              estimatedBytes: null,
            });
          } catch (error) {
            if (
              error instanceof FactoryServiceError &&
              ["corrupt", "incomplete_assembly", "unsupported_pack"].includes(error.code)
            ) {
              records.push({
                factoryId: id,
                name: id,
                lifecycle: "damaged",
                ownership: "unknown" as const,
                cwd: null,
                updatedAt: null,
                agentCount: null,
                workspaceCount: null,
                estimatedBytes: null,
              });
              continue;
            }
            throw error;
          }
        }
      }
      return classifyFactoryStorage({ nowMs, thresholdDays: 30, records });
    },
    async archiveStorage(factoryIds: readonly string[]) {
      const scan = await this.storageScan(Date.now());
      return applyFactoryArchive({
        factoryIds,
        records: [...scan.suggested, ...scan.keep],
        archiveOne: async (factoryId) => {
          if (host) {
            await archiveFactoryAgents({ host, factoryId, force: false });
          }
          for (const service of services.values()) {
            const preflight = await service.preflight();
            const knownId = preflight.factoryIds.find((id) => id === factoryId);
            if (!knownId) continue;
            const ledger = await service.ledger(knownId);
            if (ledger.status !== "archived") {
              await service.updateStatus(knownId, "archived", "storage_archive");
            }
            return;
          }
          throw new Error("Factory record was not found.");
        },
      });
    },
    async deleteStorage(factoryIds: readonly string[]) {
      const scan = await this.storageScan(Date.now());
      const records = [...scan.suggested, ...scan.keep];
      const targets = [];
      const untouched: Array<{
        factoryId: string;
        reason: "not_archived" | "outside_root" | "active_reference" | "missing_path" | "failed";
      }> = [];
      const seen = new Set<string>();
      for (const factoryId of factoryIds) {
        if (seen.has(factoryId)) continue;
        seen.add(factoryId);
        let located: { status: string; cwd: string | null } | null = null;
        for (const service of services.values()) {
          const preflight = await service.preflight();
          const knownId = preflight.factoryIds.find((id) => id === factoryId);
          if (!knownId) continue;
          const ledger = await service.ledger(knownId);
          located = { status: ledger.status, cwd: ledger.cwd };
          break;
        }
        if (!located) {
          untouched.push({ factoryId, reason: "missing_path" });
          continue;
        }
        const sessionOpen = [...sessions.entries()].some(
          ([id, session]) => id === factoryId && !session.abandoned,
        );
        const sharedDirectory = records.some((other) => {
          if (other.factoryId === factoryId || !other.cwd || !located?.cwd) return false;
          return path.resolve(other.cwd) === path.resolve(located.cwd);
        });
        targets.push({
          factoryId,
          archived: located.status === "archived",
          cwd: located.cwd,
          activeReference: sessionOpen || sharedDirectory,
        });
      }
      const plan = planFactoryFileDeletion({ targets });
      untouched.push(...plan.untouched);
      const completed: string[] = [];
      for (const item of plan.remove) {
        try {
          await removeFactoryDirectory(item.cwd);
          completed.push(item.factoryId);
        } catch {
          untouched.push({ factoryId: item.factoryId, reason: "failed" });
        }
      }
      return { completed, untouched };
    },
    async storageUsage(factoryId: string) {
      diskUsageCancels.get(factoryId)?.abort();
      const controller = new AbortController();
      diskUsageCancels.set(factoryId, controller);
      const unavailable = {
        factoryId,
        state: "unavailable" as const,
        estimate: false,
        productBytes: null,
        worktreeBytes: null,
        evidenceBytes: null,
        otherBytes: null,
        totalBytes: null,
      };
      try {
        let cwd: string | null = null;
        for (const service of services.values()) {
          const preflight = await service.preflight();
          if (!preflight.factoryIds.includes(factoryId)) continue;
          try {
            cwd = (await service.ledger(factoryId)).cwd;
          } catch {
            cwd = null;
          }
          break;
        }
        if (!cwd) return unavailable;
        const usage = await measureFactoryDisk(cwd, controller.signal);
        return { factoryId, ...usage };
      } finally {
        if (diskUsageCancels.get(factoryId) === controller) diskUsageCancels.delete(factoryId);
      }
    },
    cancelStorageUsage(factoryId: string) {
      diskUsageCancels.get(factoryId)?.abort();
    },
    async shutdown() {
      closed = true;
      automaticRetry.cancelAll();
      automaticReattach.cancelAll();
      const pendingDeadline =
        Date.now() + (options.stopCaptureTimeoutMs ?? STOP_CAPTURE_TIMEOUT_MS);
      const pending = [...dispatching.entries()];
      for (const [, attempt] of pending) attempt.cancel("shutdown", pendingDeadline);
      const drained = await Promise.all(
        pending.map(async ([id, attempt]) => {
          const safe = await attempt.drain(pendingDeadline);
          if (safe) releaseDispatch(id, attempt);
          return safe;
        }),
      );
      if (!drained.every(Boolean)) throw pendingError();
      await Promise.all([
        ...[...previews.keys()].map((factoryId) => stopPreview(factoryId)),
        ...[...startingPreviews.entries()].map(([factoryId, child]) =>
          stopStartingPreview(factoryId, child),
        ),
      ]);
      const preserved = await Promise.all(
        [...sessions.values()].map(async (session) => {
          return preserveAndDisposeSession({ cwd: session.cwd, session, archiveAgents: false });
        }),
      );
      if (preserved.every(Boolean)) {
        sessions.clear();
        overlays.clear();
        lastEvidenceEnrichment.clear();
        inspectedGenericEvidence.clear();
      }
      await Promise.all([...services.values()].map((service) => service.shutdown()));
      services.clear();
      if (!preserved.every(Boolean)) {
        throw new FactoryServiceError(
          "partial_work_checkpoint_pending",
          "Factory shutdown kept partial work. Retry its checkpoint before reloading.",
        );
      }
    },
  };
  self = runtime;
  return runtime;
}

async function checkLoopbackPort(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const reservation = createServer();
    reservation.once("error", reject);
    reservation.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      reservation.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  });
}

export function rpcResultFromSnapshot(snapshot: FactorySnapshot) {
  return {
    ok: true,
    code: null,
    message: null,
    snapshot,
    health: "valid" as const,
    factoryIds: [snapshot.factoryId],
    resume: "exact" as const,
  };
}

export function rpcResultFromError(error: unknown) {
  const wrapped = wrapServiceError(error);
  return {
    ok: false,
    code: wrapped.code,
    message: wrapped.message,
    snapshot: null,
    health: null,
    factoryIds: [] as FactoryId[],
    resume: "none" as const,
  };
}

export function overlayDecisions(
  overlay: FloorOverlay,
  status: FactorySnapshot["status"],
): FloorOverlay {
  const withGap = overlayForLiveRun(gapIfNeeded(overlay, status), status);
  if (status === "waiting_for_provider") {
    const decision = withGap.pendingDecision ?? waitingForProviderDecision();
    return {
      ...withGap,
      pendingDecision: decision,
      error: withGap.error ?? decision.question,
    };
  }
  if (checkpointProgressRequiresNewFactory({ message: withGap.error })) {
    if (withGap.pendingDecision?.id === "archived_restart") {
      return { ...withGap, pendingDecision: null };
    }
    return withGap;
  }
  if (status === "archived" && !withGap.pendingDecision) {
    return { ...withGap, pendingDecision: archivedRestartDecision() };
  }
  return healFailedStationPresentation({ overlay: withGap, status }).overlay;
}

function gapIfNeeded(overlay: FloorOverlay, status: FactorySnapshot["status"]): FloorOverlay {
  if (status !== "needs_attention") {
    return overlay;
  }
  const knowledgeGap =
    overlay.runnable?.ready === true &&
    overlay.runnable.crashed !== true &&
    overlay.receipts?.knowledge === false &&
    (!overlay.error ||
      overlay.error === "Delivery requires the knowledge receipt" ||
      overlay.error === "Documentation station did not write openwiki/" ||
      overlay.error.startsWith("OpenWiki"));
  if (overlay.pendingDecision) {
    if (overlay.pendingDecision.id === "accept_gap" && !knowledgeGap) {
      const withoutStaleGap = { ...overlay, pendingDecision: null };
      return retryableCompletedReviewError(overlay.error)
        ? {
            ...withoutStaleGap,
            pendingDecision: stationFailedDecision(overlay.error!),
          }
        : withoutStaleGap;
    }
    return overlay;
  }
  if (retryableCompletedReviewError(overlay.error)) {
    return { ...overlay, pendingDecision: stationFailedDecision(overlay.error!) };
  }
  if (!knowledgeGap) return overlay;
  return { ...overlay, pendingDecision: knowledgeGapDecision() };
}

function retryableCompletedReviewError(error: string | null | undefined): error is string {
  return (
    error === "Delivery requires every independent review gate to accept the final Maker output" ||
    error === "This Factory requires independently resolved Maker and Checker providers" ||
    error?.includes("Engine completion") === true
  );
}

async function existingDir(preferred: string, fallback: string): Promise<string> {
  try {
    await access(preferred);
    return preferred;
  } catch {
    return fallback;
  }
}

function templateBindings(template: FactoryTemplateV1): ProviderModelRef[] {
  const choices = [
    template.defaultModelChoice,
    ...template.stations.flatMap((station) => (station.modelChoice ? [station.modelChoice] : [])),
  ];
  return uniqueBindings(
    choices.flatMap((choice) => (choice.mode === "auto" ? [] : [choice.binding])),
  );
}

function bindingAvailable(
  binding: ProviderModelRef,
  basePool: readonly ProviderModelRef[],
  liveProviders: ReadonlyArray<{ id: string; ready?: boolean; enabled?: boolean }>,
): boolean {
  if (basePool.includes(binding)) {
    return true;
  }
  const vendor = binding.slice(0, binding.indexOf("/"));
  return liveProviders.some(
    (provider) => provider.id === vendor && provider.ready !== false && provider.enabled !== false,
  );
}
