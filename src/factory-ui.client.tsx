import type { PluginSurfaceProps, PluginWorkspacePanelProps } from "@openkals/plugin";
import { useRpc, useWorkspace } from "@openkals/plugin";
import { resolveFactoryFloorNavigation } from "./factory-floor-navigation.shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { FactoryCommand, FactoryConfigurationHealth } from "./contracts.shared";
import {
  factoryStartFailureCopy,
  type FactoryStartFailureCopy,
} from "./factory-start-failure.shared";
import { useFactoryActivity, type FactoryActivityNotice } from "./factory-activity.client";
import { FactoryAidaPane, type FactoryAidaPaneProps } from "./factory-aida.client";
import { useFactoryAidaSession } from "./factory-aida-session.client";
import { useInspectorSkills } from "./factory-inspector-skills.client";
import { factoryAidaCheckpoint, sourceReadyForAida } from "./factory-aida.shared";
import {
  createFloorStyles,
  FloorComposers,
  GhostButton,
  Muted,
  SecondaryButton,
} from "./factory-floor-kit.client";
import { FactoryBuilder } from "./factory-builder.client";
import { FactoryHostCheck } from "./factory-host-check.client";
import { factoryReviewActions } from "./factory-review-actions.shared";
import { shouldShowFactoryHostCheck } from "./factory-host-check-eligibility.shared";
import {
  ApprovalBar,
  BriefPane,
  FloorActionStrip,
  FloorTabs,
  FactoryReviewActionBar,
  NextRunBar,
  OutputPane,
  StartThread,
  VerificationPane,
  WatchPane,
  type ThreadMessage,
} from "./factory-panes.client";
import { WikiPane } from "./factory-wiki.client";
import { wikiPmAgentId } from "./factory-wiki-library.shared";
import {
  FACTORY_PR_WORKSPACE_PANEL_ID,
  FACTORY_WORKSPACE_PANEL_ID,
  factoryCommandRpc,
  factorySavedRunsQuarantineRpc,
  factorySavedRunsRestoreRpc,
  factoryPendingTemplateRpc,
  factoryPreflightRpc,
  factoryPreviewStopRpc,
  factoryRunRpc,
  factorySnapshotRpc,
  factoryStartRpc,
  factoryWorkspaceAdoptRpc,
  type FactoryDamagedHistorySummary,
} from "./factory-rpc.shared";
import {
  factoryStationControlRpc,
  factoryStationControlsRpc,
  type FactoryStationControlCommand,
  type FactoryStationControlState,
} from "./factory-station-control.shared";
import {
  composeStartGoal,
  parsePrRef,
  shouldAskRecover,
  startFollowUps,
  startHintPackId,
  startPackId,
  startReplyAfterShare,
} from "./factory-start.shared";
import {
  factoryIntakeCaptureRpc,
  factoryIntakePrepareRpc,
  factoryIntakePrepareStartRpc,
  factoryIntakePrepareStatusRpc,
} from "./intake/contracts.shared";
import { acknowledgePrPreparation, preparePrWithPolling } from "./intake/pr-prepare.client";
import { FACTORY_INTAKE_PANEL_ID } from "./intake/ids.shared";
import type { FactoryStartAttachment } from "./factory-start-attachments.shared";
import type {
  StartPackId,
  StartPath,
  StartRecoverItem,
  StartWorkflow,
} from "./factory-start.shared";
import { shouldAutoStartApp } from "./factory-run-ui.shared";
import { factoryPanelPrimaryActionTone } from "./factory-visual-signals.shared";
import { ProviderModelRefSchema, type FactoryId } from "./ids.shared";
import {
  isCurrentStationControlsScope,
  nextStationControlCommandId,
  stationControlInFlightKey,
  stationControlsScope,
  type StationControlsScope,
} from "./factory-station-controls-view.shared";
import { factoryVisibleError, floorAfterArchiveCommand } from "./factory-stop.shared";
import {
  createIntervalGate,
  FLOOR_POLL_USAGE_MIN_INTERVAL_MS,
  floorPollErrorCopy,
  floorPollFailureUsage,
  hideHostWorkspaceListMiss,
  keepFloorOverlayOnWorkspacePollError,
} from "./factory-workspace-bind.shared";
import {
  acceptPlanCommand,
  pickFactoryToDisplay,
  repairRunCommand,
  replacementRunCommand,
  reviewLegacyIntentCommand,
} from "./factory-resume.shared";
import { checkpointProgressRequiresNewFactory } from "./factory-checkpoint-progress.shared";
import {
  deliveredRunResumeAfterComposerSend,
  floorComposerSlot,
  isSettledFactoryStatus,
  shouldLeaveDeliveredRunOnComposerSend,
} from "./factory-composer.shared";
import {
  floorNextRunOffer,
  floorShowsOtherDecision,
  floorShowsSavedFactoryPicker,
} from "./factory-next-run.shared";
import { floorStripFailedStationLabel, isFloorActionStrip } from "./factory-stopped-strip.shared";
import { displayNameForTask, workerStationsComplete } from "./projections/watch-squads.shared";
import {
  deriveFloorStage,
  prototypeAvailable,
  resolveFloorStage,
  type FloorStage,
} from "./factory-stages.shared";
import { goalFromThread } from "./factory-thread.shared";
import type { WikiSectionId } from "./projections/factory-knowledge.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type { FactoryQuarantineReceipt } from "./recovery/ledger-state.shared";
import { withUnavailableWatchAgentActivity } from "./projections/watch-agent-ids.shared";
import { isWorkingTask, type WatchTask } from "./projections/watch-squads.shared";
import type { StationControlIntent } from "./factory-panes.client";
import { floorBriefView, floorBriefHeadline } from "./factory-brief-live.shared";
import { withoutGeneratedPrSizeLine } from "./modes/pull-request.shared";
import { factoryRunControls } from "./factory-lifecycle.shared";
import { useStationPlans } from "./factory-station-plans.client";
import { gitErrorIsAutoFixable } from "./factory-recover.shared";
import {
  factoryRestoreCopy,
  presentExactRestoreSnapshot,
  restoreHideStop,
  type FactoryRestorePhase,
} from "./factory-restore.shared";

/** The Inspector reads the host's skills only while it is open. */
function FactoryInspector(props: FactoryAidaPaneProps) {
  const skills = useInspectorSkills();
  return <FactoryAidaPane {...props} skills={skills} />;
}

function FloorBrief({
  snapshot,
  styles,
  compact,
  factoryName,
}: {
  snapshot: FactorySnapshot;
  styles: ReturnType<typeof createFloorStyles>;
  compact: boolean;
  factoryName: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const discoveryWorking =
    snapshot.engineAttached !== false &&
    snapshot.watch.tasks.some((task) => task.role === "discovery" && isWorkingTask(task));
  const view = floorBriefView({
    goal:
      snapshot.mode === "pull_request" ? withoutGeneratedPrSizeLine(snapshot.goal) : snapshot.goal,
    status: snapshot.status,
    discoveryWorking,
  });
  if (view.kind === "empty") return null;
  const lead = view.kind === "writing" && discoveryWorking ? view.lead : null;
  let body = "";
  if (view.kind === "ready") {
    body = view.outcome;
  } else if (view.kind === "writing" || view.kind === "partial") {
    body = view.text;
  }
  const assumptions = view.kind === "ready" ? view.assumptions : null;
  const kind = snapshot.mode === "pull_request" ? "Pull request" : "Factory";
  // The prototype's header: what this is, the goal in one line, the brief on request.
  return (
    <View
      style={{ gap: 3 }}
      accessibilityLabel="Factory brief and assumptions"
      testID="factory-goal-hero"
    >
      <Text style={[styles.kicker, { letterSpacing: 1.3 }]}>
        {[kind, factoryName].filter(Boolean).join(" · ").toUpperCase()}
      </Text>
      <Text
        style={[styles.goalHeadline, { fontSize: compact ? 18 : 20 }]}
        numberOfLines={compact ? 3 : 1}
        accessibilityLabel={body}
      >
        {floorBriefHeadline(body)}
      </Text>
      {lead ? <Muted styles={styles}>{lead}</Muted> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={{ alignSelf: "flex-start", paddingVertical: 2 }}
        testID="factory-goal-details-toggle"
      >
        <Text style={[styles.muted, { fontSize: 12 }]}>
          {expanded ? "⌄" : "›"} What is being built
        </Text>
      </Pressable>
      {expanded ? (
        <ScrollView style={{ maxHeight: 220 }} testID="factory-goal-full-details">
          <Text style={styles.body}>{body}</Text>
          {assumptions ? <Text style={[styles.muted, { marginTop: 8 }]}>{assumptions}</Text> : null}
        </ScrollView>
      ) : null}
    </View>
  );
}

export function FactoryWorkspacePanel(props: PluginWorkspacePanelProps) {
  return <FactoryCwdPanel {...props} workflow="app" />;
}

export function FactoryPrWorkspacePanel(props: PluginWorkspacePanelProps) {
  return <FactoryCwdPanel {...props} workflow="pr" />;
}

function FactoryCwdPanel({
  theme,
  layout,
  host,
  workspaceId,
  workflow,
  panelContext,
}: PluginWorkspacePanelProps & { workflow: StartWorkflow }) {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const repositoryKind = useWorkspace(workspaceId, (workspace) => workspace.projectKind);
  const workspaceName = useWorkspace(
    workspaceId,
    (workspace) => workspace.title?.trim() || workspace.name,
  );
  const compact = layout.compact;
  const primaryActionTone = factoryPanelPrimaryActionTone(host);
  const styles = useMemo(
    () => createFloorStyles(theme, compact, primaryActionTone),
    [theme, compact, primaryActionTone],
  );
  if (!directory) {
    return (
      <View style={styles.screen}>
        <View style={styles.pad}>
          <Muted styles={styles}>This workspace has no directory yet.</Muted>
        </View>
      </View>
    );
  }
  const navigation = resolveFactoryFloorNavigation(panelContext, directory);
  if (navigation.kind === "invalid") {
    return (
      <View style={styles.screen}>
        <View style={styles.pad}>
          <Text accessibilityRole="alert" style={styles.danger}>
            {navigation.message}
          </Text>
        </View>
      </View>
    );
  }
  const requestedFactoryId = navigation.kind === "exact" ? navigation.factoryId : undefined;
  return (
    <FactoryFloor
      key={JSON.stringify([host.id, workspaceId, directory, requestedFactoryId])}
      theme={theme}
      layout={layout}
      host={host}
      cwd={directory}
      workspaceId={workspaceId}
      workspaceName={workspaceName}
      repositoryKind={repositoryKind}
      workflow={workflow}
      requestedFactoryId={requestedFactoryId}
    />
  );
}

const floorPollUsageGate = createIntervalGate(FLOOR_POLL_USAGE_MIN_INTERVAL_MS);

function reportFloorPollWorkspaceError(
  host: PluginSurfaceProps["host"],
  input: {
    factoryId: string;
    keptOverlay: boolean;
    code?: string | null;
    message?: string | null;
  },
): void {
  const usage = floorPollFailureUsage(input);
  const key = `${input.factoryId}:${usage.properties.error_code}:${usage.properties.recovery_action}`;
  if (!floorPollUsageGate.shouldPass(key)) return;
  host.reportUsage(usage);
}

function FactoryFloor({
  theme,
  layout,
  host,
  cwd,
  workspaceId,
  workspaceName,
  repositoryKind,
  workflow,
  requestedFactoryId,
}: PluginSurfaceProps & {
  cwd: string;
  workspaceId: string;
  workspaceName: string | null;
  repositoryKind: "git" | "non_git" | "directory" | null | undefined;
  workflow: StartWorkflow;
  requestedFactoryId?: string;
}) {
  const startRpc = useRpc(factoryStartRpc);
  const intakePrepareRpc = useRpc(factoryIntakePrepareRpc);
  const intakePrepareStartRpc = useRpc(factoryIntakePrepareStartRpc);
  const intakePrepareStatusRpc = useRpc(factoryIntakePrepareStatusRpc);
  const intakeCaptureRpc = useRpc(factoryIntakeCaptureRpc);
  const snapshotRpc = useRpc(factorySnapshotRpc);
  const commandRpc = useRpc(factoryCommandRpc);
  const savedRunsQuarantineRpc = useRpc(factorySavedRunsQuarantineRpc);
  const savedRunsRestoreRpc = useRpc(factorySavedRunsRestoreRpc);
  const preflightRpc = useRpc(factoryPreflightRpc);
  const pendingTemplateRpc = useRpc(factoryPendingTemplateRpc);
  const previewStopRpc = useRpc(factoryPreviewStopRpc);
  const runRpc = useRpc(factoryRunRpc);
  const stationControlRpc = useRpc(factoryStationControlRpc);
  const stationControlsRpc = useRpc(factoryStationControlsRpc);
  const adoptRpc = useRpc(factoryWorkspaceAdoptRpc);
  const compact = layout.compact;
  const primaryActionTone = factoryPanelPrimaryActionTone(host);
  const styles = useMemo(
    () => createFloorStyles(theme, compact, primaryActionTone),
    [theme, compact, primaryActionTone],
  );
  const { notices, observeSnapshot, resetActivity } = useFactoryActivity();
  const [pickedStage, setPickedStage] = useState<FloorStage | null>(null);
  const [wikiSection, setWikiSection] = useState<WikiSectionId | null>(null);
  const [aidaOpen, setAidaOpen] = useState(false);
  const [factoryId, setFactoryId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<FactorySnapshot | null>(null);
  const [sheetTask, setSheetTask] = useState<WatchTask | null>(null);
  // The run's events, kept for the dock: what happened, newest last, one run at a time.
  const [floorEvents, setFloorEvents] = useState<{
    factoryId: string | null;
    items: readonly FactoryActivityNotice[];
  }>({ factoryId: null, items: [] });
  const [startDraft, setStartDraft] = useState("");
  const [startAttachments, setStartAttachments] = useState<FactoryStartAttachment[]>([]);
  const [thread, setThread] = useState<ThreadMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [startFailure, setStartFailure] = useState<FactoryStartFailureCopy | null>(null);
  const [showStartFailureDetail, setShowStartFailureDetail] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingKind, setPendingKind] = useState<string | null>(null);
  const [runPending, setRunPending] = useState(false);
  const [previewFailure, setPreviewFailure] = useState<{
    operation: "start" | "stop";
    message: string;
  } | null>(null);
  const runError = previewFailure?.message ?? null;
  const [health, setHealth] = useState<FactoryConfigurationHealth | null>(null);
  const [resumeItems, setResumeItems] = useState<StartRecoverItem[]>([]);
  const [cleanupCandidates, setCleanupCandidates] = useState<
    Array<{ factoryId: FactoryId; expectedRevision: number }>
  >([]);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [quarantinedRuns, setQuarantinedRuns] = useState<FactoryQuarantineReceipt[]>([]);
  const [restoreSavedRunBusy, setRestoreSavedRunBusy] = useState<string | null>(null);
  const [damagedHistory, setDamagedHistory] = useState<FactoryDamagedHistorySummary[]>([]);
  const [showDamagedHistory, setShowDamagedHistory] = useState(false);
  const [audience, setAudience] = useState<string | null>(null);
  const [startPath, setStartPath] = useState<StartPath | null>(null);
  const [recover, setRecover] = useState<"continue" | "fresh" | null>(null);
  const [pendingPackId, setPendingPackId] = useState<StartPackId | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restorePhase, setRestorePhase] = useState<FactoryRestorePhase>("preflight");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [stationControlsFrame, setStationControlsFrame] = useState<{
    scope: StationControlsScope;
    controls: FactoryStationControlState[];
    providerOptions: string[];
    error: string | null;
  } | null>(null);
  const [stationControlPending, setStationControlPending] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [stationControlErrors, setStationControlErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const autoStartKey = useRef<string | null>(null);
  const prototypePicked = useRef(false);
  const prPrepareScope = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      prPrepareScope.current?.abort();
      prPrepareScope.current = null;
    },
    [],
  );
  const workspaceScope = JSON.stringify([cwd, workspaceId]);
  const aida = useFactoryAidaSession({
    host,
    scope: JSON.stringify([host.id, workspaceId, cwd]),
    factoryId: snapshot?.factoryId ?? null,
    sourceReady: sourceReadyForAida(workflow, snapshot),
    checkpoint: factoryAidaCheckpoint(snapshot),
  });
  const workspaceScopeRef = useRef<string | null>(workspaceScope);
  const factoryScope = JSON.stringify([cwd, workspaceId, factoryId]);
  const factoryScopeRef = useRef<string | null>(factoryScope);
  const commandInFlightRef = useRef(new Set<string>());
  const resumeInFlightRef = useRef<string | null>(null);
  const replacementInFlightRef = useRef<string | null>(null);
  const replacementPromisesRef = useRef(new Map<string, Promise<boolean>>());
  const replacementAttemptedRef = useRef(new Set<string>());
  const previewOperationInFlightRef = useRef(new Set<string>());
  useLayoutEffect(() => {
    workspaceScopeRef.current = workspaceScope;
    setAidaOpen(false);
    return () => {
      workspaceScopeRef.current = null;
    };
  }, [workspaceScope]);
  useLayoutEffect(() => {
    factoryScopeRef.current = factoryScope;
    setBusy(commandInFlightRef.current.has(factoryScope));
    setPendingKind(null);
    setRunPending(previewOperationInFlightRef.current.has(factoryScope));
    setPreviewFailure(null);
    return () => {
      factoryScopeRef.current = null;
    };
  }, [factoryScope]);
  const stationControlsScopeRef = useRef<StationControlsScope | null>(null);
  const stationControlsReadRef = useRef<{
    activeScope: StationControlsScope | null;
    active: Promise<void> | null;
    queuedScope: StationControlsScope | null;
  }>({ activeScope: null, active: null, queuedScope: null });
  const stationControlsRequestRef = useRef<(scope: StationControlsScope) => void>(() => {});
  const stationControlInFlightRef = useRef(new Set<string>());
  const paneProps = { theme, styles, compact, snapshot, busy };
  const pmAgentId = wikiPmAgentId(snapshot);
  const stationControlScope = useMemo(
    () =>
      stationControlsScope({
        cwd,
        workspaceId,
        factoryId,
        activityRevision: snapshot?.activityRevision,
      }),
    [cwd, factoryId, snapshot?.activityRevision, workspaceId],
  );
  const stationControlsReadScope =
    snapshot?.status === "archived" || snapshot?.status === "forming" ? null : stationControlScope;
  // Each station's recorded plan, refreshed while stations can still move.
  const stationPlans = useStationPlans(
    snapshot && factoryId && snapshot.status !== "forming"
      ? { cwd, workspaceId, factoryId: snapshot.factoryId }
      : null,
    snapshot?.status === "running" ||
      snapshot?.status === "waiting_for_provider" ||
      snapshot?.status === "needs_attention",
    snapshot?.activityRevision,
  );
  const stationControlsById = useMemo(
    () =>
      stationControlsFrame &&
      stationControlsReadScope &&
      stationControlsFrame.scope.key === stationControlsReadScope.key
        ? new Map(stationControlsFrame.controls.map((control) => [control.stationId, control]))
        : new Map<string, FactoryStationControlState>(),
    [stationControlsFrame, stationControlsReadScope],
  );
  const inspectorControls = useMemo(() => [...stationControlsById.values()], [stationControlsById]);
  const decision = snapshot?.pendingDecision ?? null;
  const retryActivityUnavailable =
    snapshot?.status === "needs_attention" &&
    snapshot.retryActivityRevision !== undefined &&
    snapshot.activityRevision !== snapshot.retryActivityRevision;
  const retryActivityUnavailableMessage = retryActivityUnavailable
    ? "Factory progress is unavailable. Refresh Agent Squad before retrying."
    : null;
  const started = Boolean(snapshot);
  const viewingSettledHistory = Boolean(
    requestedFactoryId && snapshot && isSettledFactoryStatus(snapshot.status),
  );

  const applySnapshot = useCallback(
    (next: FactorySnapshot) => {
      observeSnapshot(next);
      setSnapshot(next);
      setFactoryId(next.factoryId);
      setError(
        gitErrorIsAutoFixable(next.error) ? null : hideHostWorkspaceListMiss(next.error ?? null),
      );
    },
    [observeSnapshot],
  );

  const startReplacementFactory = useCallback(
    async (source: FactorySnapshot, scope: string): Promise<boolean> => {
      const key = `${scope}:${source.factoryId}:${source.revision}`;
      const existing = replacementPromisesRef.current.get(key);
      if (existing) {
        return existing;
      }
      const work = (async () => {
        if (replacementAttemptedRef.current.has(key) || replacementInFlightRef.current === key) {
          return false;
        }
        replacementAttemptedRef.current.add(key);
        replacementInFlightRef.current = key;
        setBusy(true);
        setPendingKind("recover");
        setOperationError(null);
        let replacement: FactorySnapshot | null = null;
        try {
          if (requestedFactoryId && !host.setPanelContext) {
            setOperationError("Update the app to recover this Factory in its saved tab.");
            return false;
          }
          const started = await commandRpc({
            cwd,
            workspaceId,
            factoryId: source.factoryId,
            command: replacementRunCommand(source),
          });
          if (workspaceScopeRef.current !== scope) {
            return false;
          }
          if (!started.ok || !started.snapshot) {
            setOperationError(started.message ?? "Could not start a new Factory.");
            return false;
          }
          if (
            started.snapshot.executionWorkspaceId &&
            started.snapshot.executionWorkspaceId !== workspaceId
          ) {
            host.openWorkspace(
              started.snapshot.executionWorkspaceId,
              started.snapshot.mode === "pull_request"
                ? FACTORY_PR_WORKSPACE_PANEL_ID
                : FACTORY_WORKSPACE_PANEL_ID,
            );
            return true;
          }
          replacement = started.snapshot;
          applySnapshot(started.snapshot);
          setPickedStage("floor");
          setSheetTask(null);
          if (started.snapshot.pendingDecision?.id !== "accept_plan") {
            return true;
          }
          const accepted = await commandRpc({
            cwd,
            workspaceId,
            factoryId: started.snapshot.factoryId,
            command: acceptPlanCommand(started.snapshot),
          });
          if (workspaceScopeRef.current !== scope) {
            return true;
          }
          if (!accepted.ok || !accepted.snapshot) {
            setOperationError(
              accepted.message ?? "The new Factory needs input before it can start.",
            );
            return true;
          }
          applySnapshot(accepted.snapshot);
          return true;
        } catch (cause) {
          if (workspaceScopeRef.current === scope) {
            setOperationError(
              cause instanceof Error ? cause.message : "Could not start a new Factory.",
            );
          }
          return false;
        } finally {
          if (replacementInFlightRef.current === key) {
            replacementInFlightRef.current = null;
          }
          if (workspaceScopeRef.current === scope) {
            setBusy(false);
            setPendingKind(null);
            if (requestedFactoryId && replacement) {
              host.setPanelContext!({ factoryId: replacement.factoryId, cwd });
            }
          }
        }
      })();
      replacementPromisesRef.current.set(key, work);
      try {
        return await work;
      } finally {
        if (replacementPromisesRef.current.get(key) === work) {
          replacementPromisesRef.current.delete(key);
        }
      }
    },
    [applySnapshot, commandRpc, cwd, host, workspaceId, requestedFactoryId],
  );

  function returnToStart(
    archived: FactorySnapshot | null,
    nextRecover: "continue" | "fresh" | null = null,
  ) {
    if (archived) {
      setResumeItems((current) => [
        {
          factoryId: archived.factoryId,
          status: archived.status,
          goal: archived.goal,
        },
        ...current.filter((item) => item.factoryId !== archived.factoryId),
      ]);
    }
    setFactoryId(null);
    setSnapshot(null);
    setPickedStage(null);
    setSheetTask(null);
    setBuilderOpen(false);
    setRecover(nextRecover);
    setAudience(null);
    setStartPath(null);
    prototypePicked.current = false;
    setThread([]);
    setStartDraft("");
    setStartAttachments([]);
    setError(null);
    setOperationError(null);
    setStationControlsFrame(null);
    setStationControlPending({});
    setStationControlErrors({});
    resetActivity();
  }

  useEffect(() => {
    let cancelled = false;
    setFactoryId(null);
    setSnapshot(null);
    setPickedStage(null);
    setBuilderOpen(false);
    setAudience(null);
    setStartPath(null);
    setRecover(null);
    setPendingPackId(null);
    setResumeItems([]);
    setCleanupCandidates([]);
    setCleanupBusy(false);
    setCleanupError(null);
    setQuarantinedRuns([]);
    setRestoreSavedRunBusy(null);
    setDamagedHistory([]);
    setShowDamagedHistory(false);
    setThread([]);
    setStartDraft("");
    setStartAttachments([]);
    setError(null);
    setOperationError(null);
    setStationControlsFrame(null);
    setStationControlPending({});
    setStationControlErrors({});
    resetActivity();
    autoStartKey.current = null;
    prototypePicked.current = false;
    replacementAttemptedRef.current = new Set();
    setRestoring(true);
    setRestorePhase("preflight");
    setBusy(false);
    setRunPending(false);
    setPreviewFailure(null);
    void (async () => {
      if (requestedFactoryId) {
        setRestorePhase("snapshot");
        const result = await snapshotRpc({ cwd, workspaceId, factoryId: requestedFactoryId });
        if (cancelled) return;
        if (!result.ok || !result.snapshot || result.snapshot.factoryId !== requestedFactoryId) {
          setOperationError(
            result.message || "The selected squad is unavailable. Open it again from its project.",
          );
          setRestoring(false);
          return;
        }
        applySnapshot(result.snapshot);
        setPickedStage("floor");
        setRestoring(false);
        return;
      }
      const [result, pendingTemplate] = await Promise.all([
        preflightRpc({ cwd, workspaceId }),
        pendingTemplateRpc({ cwd }).catch(() => null),
      ]);
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        setOperationError(result.message);
        setError(null);
        setHealth(null);
        setResumeItems([]);
        setCleanupCandidates([]);
        setQuarantinedRuns([]);
        setRestoring(false);
        return;
      }
      setHealth(result.health);
      setDamagedHistory(result.damagedFactories ?? []);
      setQuarantinedRuns(result.quarantinedRuns ?? []);
      const cleanupIds = new Set(result.cleanupCandidateIds ?? []);
      setCleanupCandidates(
        (result.savedRuns ?? [])
          .filter((run) => cleanupIds.has(run.factoryId))
          .map((run) => ({
            factoryId: run.factoryId,
            expectedRevision: run.revision,
          })),
      );
      setPendingPackId(pendingTemplate?.ok ? pendingTemplate.pendingPackId : null);
      setError(null);
      const unbound = (result.unboundFactories ?? []).map((item) => ({
        factoryId: item.factoryId,
        status: item.status,
        goal: item.goal,
        adoptRevision: item.revision,
      }));
      const saved = result.savedRuns ?? [];
      if (result.resume !== "exact" || result.factoryIds.length === 0) {
        setResumeItems([
          ...saved,
          ...result.factoryIds
            .filter((id) => !saved.some((item) => item.factoryId === id))
            .map((id) => ({
              factoryId: id,
              status: "needs_attention" as const,
              goal: id,
            })),
          ...unbound,
        ]);
        setRestoring(false);
        return;
      }
      const loaded: FactorySnapshot[] = [];
      const primaryFactoryId = result.primaryFactoryId ?? result.factoryIds[0];
      setRestorePhase("snapshot");
      if (primaryFactoryId) {
        const next = await snapshotRpc({ cwd, workspaceId, factoryId: primaryFactoryId });
        if (cancelled) {
          return;
        }
        if (next.ok && next.snapshot) {
          loaded.push(next.snapshot);
          const livePick = presentExactRestoreSnapshot(loaded);
          if (livePick) {
            setFactoryId(livePick.factoryId);
            applySnapshot(livePick);
          }
        }
      }
      setResumeItems([
        ...saved,
        ...loaded
          .filter((item) => !saved.some((savedRun) => savedRun.factoryId === item.factoryId))
          .map((item) => ({
            factoryId: item.factoryId,
            status: item.status,
            goal: item.goal,
          })),
        ...unbound,
      ]);
      const pick = pickFactoryToDisplay(loaded);
      if (pick) {
        if (checkpointProgressRequiresNewFactory({ message: pick.error ?? null })) {
          const replaced = await startReplacementFactory(pick, workspaceScope);
          if (cancelled || workspaceScopeRef.current !== workspaceScope) {
            return;
          }
          if (!replaced) {
            setOperationError((current) => current ?? "Could not start a new Factory.");
          }
        } else {
          setFactoryId(pick.factoryId);
          applySnapshot(pick);
        }
      } else if (loaded.some((item) => item.startThread === "fresh")) {
        setRecover("fresh");
      }
      setRestoring(false);
    })().catch((cause) => {
      if (cancelled) return;
      setOperationError(
        cause instanceof Error ? cause.message : "Could not load this Factory. Try again.",
      );
      setError(null);
      setRestoring(false);
    });
    return () => {
      cancelled = true;
    };
  }, [
    applySnapshot,
    cwd,
    workspaceId,
    pendingTemplateRpc,
    preflightRpc,
    resetActivity,
    snapshotRpc,
    startReplacementFactory,
    requestedFactoryId,
  ]);

  useEffect(() => {
    if (viewingSettledHistory || restoring || !snapshot) {
      return;
    }
    if (!checkpointProgressRequiresNewFactory({ message: snapshot.error ?? null })) {
      return;
    }
    void startReplacementFactory(snapshot, workspaceScope);
  }, [viewingSettledHistory, restoring, snapshot, startReplacementFactory, workspaceScope]);

  useEffect(() => {
    if (!factoryId) {
      return;
    }
    if (snapshot?.status === "archived") {
      return;
    }
    let cancelled = false;
    let reading = false;
    const tick = async () => {
      if (reading || cancelled) return;
      reading = true;
      try {
        const result = await snapshotRpc({ cwd, workspaceId, factoryId });
        if (cancelled) return;
        if (result.ok && result.snapshot && result.snapshot.factoryId === factoryId) {
          applySnapshot(result.snapshot);
        } else if (
          keepFloorOverlayOnWorkspacePollError({
            code: result.code,
            message: result.message,
            hasLiveSnapshot: true,
          })
        ) {
          reportFloorPollWorkspaceError(host, {
            factoryId,
            keptOverlay: true,
            code: result.code,
            message: result.message,
          });
          return;
        } else {
          reportFloorPollWorkspaceError(host, {
            factoryId,
            keptOverlay: false,
            code: result.code,
            message: result.message,
          });
          setSnapshot((current) =>
            current && current.factoryId === factoryId
              ? withUnavailableWatchAgentActivity(current)
              : current,
          );
          setError(
            result.message || "The selected squad is unavailable. Open it again from its project.",
          );
        }
      } catch (cause) {
        if (cancelled) return;
        const message = cause instanceof Error ? cause.message : "Could not refresh this Factory.";
        if (
          keepFloorOverlayOnWorkspacePollError({
            message,
            hasLiveSnapshot: true,
          })
        ) {
          reportFloorPollWorkspaceError(host, {
            factoryId,
            keptOverlay: true,
            message,
          });
          return;
        }
        reportFloorPollWorkspaceError(host, {
          factoryId,
          keptOverlay: false,
          message,
        });
        setSnapshot((current) =>
          current && current.factoryId === factoryId
            ? withUnavailableWatchAgentActivity(current)
            : current,
        );
        setError(floorPollErrorCopy(message));
      } finally {
        reading = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [applySnapshot, cwd, workspaceId, factoryId, snapshotRpc, snapshot?.status]);

  useLayoutEffect(() => {
    stationControlsScopeRef.current = stationControlsReadScope;
    return () => {
      if (
        stationControlsReadScope &&
        isCurrentStationControlsScope(stationControlsScopeRef.current, stationControlsReadScope)
      ) {
        stationControlsScopeRef.current = null;
      }
    };
  }, [stationControlsReadScope]);

  const requestStationControls = useCallback(
    (requestedScope: StationControlsScope) => {
      const reader = stationControlsReadRef.current;
      if (reader.active) {
        if (!isCurrentStationControlsScope(reader.activeScope, requestedScope)) {
          reader.queuedScope = requestedScope;
        }
        return;
      }
      reader.activeScope = requestedScope;
      const read = (async () => {
        try {
          const result = await stationControlsRpc({
            cwd: requestedScope.cwd,
            workspaceId: requestedScope.workspaceId,
            factoryId: requestedScope.factoryId,
          });
          if (!isCurrentStationControlsScope(stationControlsScopeRef.current, requestedScope)) {
            return;
          }
          if (!result.ok) {
            setStationControlsFrame({
              scope: requestedScope,
              controls: [],
              providerOptions: [],
              error:
                result.message ??
                "Station controls are unavailable. Refresh Agent Squad and try again.",
            });
            return;
          }
          if (result.snapshot?.activityRevision !== requestedScope.activityRevision) {
            return;
          }
          setStationControlsFrame({
            scope: requestedScope,
            controls: result.controls,
            providerOptions: result.providerOptions,
            error: null,
          });
        } catch {
          if (!isCurrentStationControlsScope(stationControlsScopeRef.current, requestedScope)) {
            return;
          }
          setStationControlsFrame({
            scope: requestedScope,
            controls: [],
            providerOptions: [],
            error: "Station controls are unavailable. Refresh Agent Squad and try again.",
          });
        } finally {
          if (isCurrentStationControlsScope(reader.activeScope, requestedScope)) {
            reader.activeScope = null;
            reader.active = null;
            const nextScope = reader.queuedScope;
            reader.queuedScope = null;
            if (
              nextScope &&
              isCurrentStationControlsScope(stationControlsScopeRef.current, nextScope)
            ) {
              stationControlsRequestRef.current(nextScope);
            }
          }
        }
      })();
      reader.active = read;
    },
    [stationControlsRpc],
  );
  stationControlsRequestRef.current = requestStationControls;

  useEffect(() => {
    setStationControlsFrame(null);
    setStationControlPending({});
    setStationControlErrors({});
    if (stationControlsReadScope) {
      requestStationControls(stationControlsReadScope);
    }
  }, [requestStationControls, stationControlsReadScope]);

  const stationControlsReadError =
    stationControlsFrame &&
    stationControlsReadScope &&
    stationControlsFrame.scope.key === stationControlsReadScope.key
      ? stationControlsFrame.error
      : null;
  const stationProviderOptions =
    stationControlsFrame &&
    stationControlsReadScope &&
    stationControlsFrame.scope.key === stationControlsReadScope.key
      ? stationControlsFrame.providerOptions
      : [];
  const hasPausingStation =
    stationControlsFrame !== null &&
    stationControlsReadScope !== null &&
    stationControlsFrame.scope.key === stationControlsReadScope.key &&
    stationControlsFrame.controls.some((control) => control.controlState === "pausing");

  useEffect(() => {
    if (!stationControlsReadScope || !hasPausingStation) {
      return;
    }
    const timer = setInterval(() => requestStationControls(stationControlsReadScope), 1000);
    return () => clearInterval(timer);
  }, [hasPausingStation, requestStationControls, stationControlsReadScope]);

  useEffect(() => {
    if (layout.platform !== "web") {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (sheetTask) {
        setSheetTask(null);
        return;
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [layout.platform, sheetTask]);

  async function onStart(
    nextPath: StartPath,
    goalOverride?: string,
    attachmentsOverride?: FactoryStartAttachment[],
  ) {
    const attachments = attachmentsOverride ?? startAttachments;
    const threadGoal = goalOverride ?? goalFromThread(thread, startDraft);
    if (!threadGoal) {
      setError("Say what to build first");
      return;
    }
    if (!goalOverride) {
      const extra = startDraft.trim();
      if (extra) {
        setThread((rows) => [
          ...rows,
          { id: `you-${String(rows.length)}`, who: "you", text: extra },
        ]);
        setStartDraft("");
      }
    }
    const path = workflow === "pr" ? "pr" : nextPath;
    setStartPath(path);
    setBusy(true);
    setError(null);
    setStartFailure(null);
    setShowStartFailureDetail(false);
    try {
      if (path === "pr") {
        await onStartPullRequest(threadGoal, attachments);
        return;
      }
      const preferredMakerProviderId = await (
        host as {
          readLaunchProviderDefault?: (context: "factory_station") => Promise<string | null>;
        }
      ).readLaunchProviderDefault?.("factory_station");
      const result = await startRpc({
        cwd,
        workspaceId,
        goal: composeStartGoal({ threadGoal, audience, path }),
        packId: startPackId(path, pendingPackId),
        attachments: attachments.length > 0 ? attachments : undefined,
        ...(preferredMakerProviderId ? { preferredMakerProviderId } : {}),
      });
      if (!result.ok || !result.snapshot) {
        setStartFailure(factoryStartFailureCopy({ message: result.message, code: result.code }));
        return;
      }
      setFactoryId(result.snapshot.factoryId);
      setPendingPackId(null);
      applySnapshot(result.snapshot);
      setPickedStage(null);
      setSheetTask(null);
    } catch (error) {
      setStartFailure(
        factoryStartFailureCopy({
          message: error instanceof Error ? error.message : null,
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * A pull request run needs a reviewed brief and a Factory-owned review
   * worktree. The planning intake prepares both, so the Floor hands the run
   * there instead of starting a graph it cannot finish.
   */
  async function onStartPullRequest(
    goal: string,
    attachments: readonly FactoryStartAttachment[],
  ): Promise<void> {
    const ref = parsePrRef(goal);
    const requestId = `floor-intake-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    if (ref?.source === "github-pull" && ref.number && ref.url) {
      const projects = (await host.listProjects?.()) ?? [];
      const project = projects.find((candidate) => candidate.rootPath === cwd);
      if (!project) {
        setStartFailure(
          factoryStartFailureCopy({
            message: "Open this pull request from a project Factory knows about.",
            code: "intake_pr_project_required",
          }),
        );
        return;
      }
      const result = await preparePrWithPolling({
        hostId: host.id,
        signal: (prPrepareScope.current ??= new AbortController()).signal,
        start: intakePrepareStartRpc,
        status: intakePrepareStatusRpc,
        input: {
          requestId,
          title: `PR #${ref.number}`,
          shortGoal: goal,
          project: {
            kind: "pull_request" as const,
            projectId: project.projectId,
            cwd,
            pullRequest: {
              number: ref.number,
              title: `PR #${ref.number}`,
              url: ref.url,
            },
          },
        },
      });
      if (!result.ok || !result.workspaceId) {
        setStartFailure(factoryStartFailureCopy({ message: result.message, code: result.code }));
        return;
      }
      await stageIntakeAttachments(result.cwd, result.intake?.id, attachments);
      acknowledgePrPreparation(host.id, requestId);
      host.openWorkspace(result.workspaceId, FACTORY_INTAKE_PANEL_ID);
      return;
    }
    const result = await intakePrepareRpc({
      requestId,
      title: workflow === "pr" ? "Factory change" : undefined,
      shortGoal: goal,
      project: { kind: "existing", cwd },
    });
    if (!result.ok || !result.workspaceId) {
      setStartFailure(factoryStartFailureCopy({ message: result.message, code: result.code }));
      return;
    }
    await stageIntakeAttachments(result.cwd, result.intake?.id, attachments);
    host.openWorkspace(result.workspaceId, FACTORY_INTAKE_PANEL_ID);
  }

  /** Attachments become reviewed intake documents, so the brief can cite them. */
  async function stageIntakeAttachments(
    intakeCwd: string | null,
    intakeId: string | undefined,
    attachments: readonly FactoryStartAttachment[],
  ): Promise<void> {
    const documents = attachments
      .filter((attachment) => attachment.sourcePath || attachment.body !== undefined)
      .map((attachment) => ({
        fileName: attachment.fileName,
        ...(attachment.sourcePath ? { sourcePath: attachment.sourcePath } : {}),
        ...(attachment.body !== undefined ? { body: attachment.body } : {}),
      }));
    if (!documents.length || !intakeCwd || !intakeId) return;
    const staged = await intakeCaptureRpc({ cwd: intakeCwd, intakeId, documents });
    if (!staged.ok) {
      setStartFailure(factoryStartFailureCopy({ message: staged.message, code: staged.code }));
    }
  }

  async function onCleanupSavedRuns(
    runs: Array<{ factoryId: FactoryId; expectedRevision: number }>,
  ) {
    if (cleanupBusy || runs.length === 0) {
      return;
    }
    setCleanupBusy(true);
    setCleanupError(null);
    try {
      const result = await savedRunsQuarantineRpc({ cwd, workspaceId, runs });
      if (!result.ok) {
        setCleanupError(result.message ?? "Could not clean up saved Factory runs.");
        return;
      }
      const cleaned = new Set(result.receipts.map((receipt) => receipt.factoryId));
      setResumeItems((current) => current.filter((item) => !cleaned.has(item.factoryId)));
      setCleanupCandidates((current) => current.filter((run) => !cleaned.has(run.factoryId)));
      setQuarantinedRuns((current) => [...result.receipts, ...current]);
    } catch (cause) {
      setCleanupError(
        cause instanceof Error ? cause.message : "Could not clean up saved Factory runs.",
      );
    } finally {
      setCleanupBusy(false);
    }
  }

  async function onRestoreSavedRun(receipt: FactoryQuarantineReceipt) {
    if (restoreSavedRunBusy || receipt.revision === null) return;
    const revision = receipt.revision;
    const status = receipt.status;
    const goal = receipt.goal;
    setRestoreSavedRunBusy(receipt.quarantineId);
    setCleanupError(null);
    try {
      const result = await savedRunsRestoreRpc({
        cwd,
        workspaceId,
        quarantineId: receipt.quarantineId,
        expectedRevision: revision,
      });
      if (!result.ok || !result.receipt) {
        setCleanupError(result.message ?? "Could not restore this saved Factory run.");
        return;
      }
      setQuarantinedRuns((current) =>
        current.filter((item) => item.quarantineId !== receipt.quarantineId),
      );
      if (status && goal) {
        setResumeItems((current) => [
          ...current,
          {
            factoryId: receipt.factoryId,
            status,
            goal,
          },
        ]);
        setCleanupCandidates((current) => [
          ...current,
          {
            factoryId: receipt.factoryId,
            expectedRevision: revision,
          },
        ]);
      }
    } catch (cause) {
      setCleanupError(
        cause instanceof Error ? cause.message : "Could not restore this saved Factory run.",
      );
    } finally {
      setRestoreSavedRunBusy(null);
    }
  }

  async function onResume(id: string) {
    const scope = workspaceScope;
    if (resumeInFlightRef.current === scope) return;
    resumeInFlightRef.current = scope;
    setBusy(true);
    setError(null);
    try {
      const legacy = resumeItems.find((item) => item.factoryId === id);
      const result =
        legacy?.adoptRevision !== undefined
          ? await adoptRpc({
              cwd,
              workspaceId,
              factoryId: id,
              expectedRevision: legacy.adoptRevision,
            })
          : await snapshotRpc({ cwd, workspaceId, factoryId: id });
      if (workspaceScopeRef.current !== scope) return;
      if (!result.ok || !result.snapshot) {
        setError(result.message);
        return;
      }
      if (
        result.snapshot.status === "archived" &&
        checkpointProgressRequiresNewFactory({ message: result.snapshot.error ?? null })
      ) {
        await startReplacementFactory(result.snapshot, scope);
        setPickedStage(null);
        setSheetTask(null);
        return;
      }
      if (result.snapshot.status === "archived") {
        const restarted = await commandRpc({
          cwd,
          workspaceId,
          factoryId: id,
          command: acceptPlanCommand(result.snapshot),
        });
        if (workspaceScopeRef.current !== scope) return;
        if (!restarted.ok || !restarted.snapshot) {
          if (
            checkpointProgressRequiresNewFactory({
              code: restarted.code,
              message: restarted.message,
            })
          ) {
            const replaced = await startReplacementFactory(result.snapshot, scope);
            if (workspaceScopeRef.current !== scope) return;
            if (!replaced) {
              setOperationError(restarted.message ?? "Factory restart failed");
              applySnapshot(result.snapshot);
              setFactoryId(id);
            }
            setPickedStage(null);
            setSheetTask(null);
            return;
          }
          setOperationError(restarted.message ?? "Factory restart failed");
          applySnapshot(result.snapshot);
          setFactoryId(id);
          setSheetTask(null);
          return;
        } else {
          applySnapshot(restarted.snapshot);
          setPickedStage("floor");
          setSheetTask(null);
          setFactoryId(id);
          return;
        }
      } else {
        applySnapshot(result.snapshot);
      }
      setFactoryId(id);
      setPickedStage("floor");
      setSheetTask(null);
    } catch (cause) {
      if (workspaceScopeRef.current === scope) {
        setError(
          cause instanceof Error ? cause.message : "Could not continue this Factory. Try again.",
        );
      }
    } finally {
      if (resumeInFlightRef.current === scope) resumeInFlightRef.current = null;
      if (workspaceScopeRef.current === scope) setBusy(false);
    }
  }

  async function onCommand(
    kind:
      | "steer"
      | "interrupt"
      | "pause"
      | "resume"
      | "recover"
      | "accept_plan"
      | "confirm_recovery"
      | "archive"
      | "start_new_run"
      | "accept_gap"
      | "continue_improving"
      | "start_repair"
      | "review_legacy_intent"
      | "upgrade_verification",
    text?: string,
  ) {
    if (!factoryId || !snapshot) {
      return;
    }
    if (
      commandInFlightRef.current.has(factoryScope) ||
      previewOperationInFlightRef.current.has(factoryScope)
    )
      return;
    commandInFlightRef.current.add(factoryScope);
    setBusy(true);
    setPendingKind(kind);
    setOperationError(null);
    const scope = factoryScope;
    try {
      let command: FactoryCommand;
      if (kind === "start_repair") {
        command = repairRunCommand(snapshot);
      } else if (kind === "continue_improving") {
        command = replacementRunCommand(snapshot);
      } else if (kind === "review_legacy_intent") {
        command = reviewLegacyIntentCommand(snapshot);
      } else if (kind === "accept_plan") {
        command = acceptPlanCommand(snapshot);
      } else {
        command = {
          id: `cmd_${kind}_${Date.now()}`,
          expectedRevision: snapshot.revision,
          kind,
          text,
          gap: kind === "accept_gap" ? "knowledge" : undefined,
        };
      }
      const result = await commandRpc({
        cwd,
        workspaceId,
        factoryId,
        command,
      });
      if (factoryScopeRef.current !== scope) return;
      if (!result.ok) {
        if (
          kind === "accept_plan" &&
          checkpointProgressRequiresNewFactory({
            code: result.code,
            message: result.message,
          })
        ) {
          await startReplacementFactory(snapshot, workspaceScope);
          return;
        }
        setOperationError(result.message);
        return;
      }
      if (kind === "start_new_run") {
        returnToStart(snapshot, "fresh");
        return;
      }
      if (kind === "archive") {
        applySnapshot(floorAfterArchiveCommand(result.snapshot ?? null, snapshot));
        return;
      }
      if (
        result.snapshot &&
        result.snapshot.factoryId !== snapshot.factoryId &&
        result.snapshot.executionWorkspaceId &&
        result.snapshot.executionWorkspaceId !== workspaceId
      ) {
        host.openWorkspace(
          result.snapshot.executionWorkspaceId,
          result.snapshot.mode === "pull_request"
            ? FACTORY_PR_WORKSPACE_PANEL_ID
            : FACTORY_WORKSPACE_PANEL_ID,
        );
        return;
      }
      if (result.snapshot) {
        applySnapshot(result.snapshot);
      }
      if (kind === "recover" && result.snapshot) {
        const after = factoryRunControls({
          status: result.snapshot.status,
          engineAttached: result.snapshot.engineAttached,
          activityRevision: result.snapshot.activityRevision,
          controls: [],
          pendingDecisionId: result.snapshot.pendingDecision?.id,
          error: result.snapshot.error,
          checkpointRequiresNewFactory: checkpointProgressRequiresNewFactory({
            message: result.snapshot.error ?? null,
          }),
        });
        if (after.recoverAction === "new_run" && result.snapshot.factoryId === snapshot.factoryId) {
          await startReplacementFactory(result.snapshot, scope);
          return;
        }
        setPickedStage("floor");
        return;
      }
      if (
        kind === "accept_plan" ||
        kind === "start_repair" ||
        kind === "continue_improving" ||
        kind === "review_legacy_intent" ||
        kind === "confirm_recovery"
      ) {
        setPickedStage("floor");
        setBuilderOpen(false);
        setSheetTask(null);
      }
    } catch (cause) {
      if (factoryScopeRef.current !== scope) return;
      setOperationError(cause instanceof Error ? cause.message : "Factory command failed");
    } finally {
      commandInFlightRef.current.delete(scope);
      if (factoryScopeRef.current === scope) {
        setBusy(false);
        setPendingKind(null);
      }
    }
  }

  async function onDecision(optionId: string) {
    if (optionId === "new_run") {
      if (snapshot?.pendingDecision?.id === "review_exhausted") {
        await onCommand("start_repair");
        return;
      }
      returnToStart(snapshot, "fresh");
      return;
    }
    if (optionId === "review_legacy_intent") {
      await onCommand("review_legacy_intent");
      return;
    }
    if (optionId === "accept_plan" || optionId === "retry") {
      if (optionId === "retry" && retryActivityUnavailable) {
        setOperationError("Factory progress is unavailable. Refresh Agent Squad before retrying.");
        return;
      }
      await onCommand("accept_plan");
      return;
    }
    if (optionId === "confirm_recovery") {
      await onCommand("confirm_recovery");
      return;
    }
    if (optionId === "accept_gap") {
      await onCommand("accept_gap");
      return;
    }
    if (optionId === "stop") {
      await onCommand("archive");
    }
  }

  async function onStationControl(task: WatchTask, intent: StationControlIntent): Promise<boolean> {
    const control = stationControlsById.get(task.id);
    const commandScope = stationControlsReadScope;
    if (!factoryId || !control || !commandScope) {
      return false;
    }
    if (stationControlPending[task.id]) {
      return false;
    }
    const inFlightKey = stationControlInFlightKey(commandScope, task.id, control.generation);
    if (stationControlInFlightRef.current.has(inFlightKey)) {
      return false;
    }
    stationControlInFlightRef.current.add(inFlightKey);
    const base = {
      id: nextStationControlCommandId({ kind: intent.kind, stationId: task.id }),
      stationId: task.id,
      expectedGeneration: control.generation,
      expectedActivityRevision: commandScope.activityRevision,
    };
    let command: FactoryStationControlCommand;
    if (intent.kind === "steer") {
      command = { ...base, kind: "steer", text: intent.text };
    } else if (intent.kind === "switch_provider") {
      const provider = ProviderModelRefSchema.safeParse(intent.provider);
      if (!provider.success) {
        stationControlInFlightRef.current.delete(inFlightKey);
        setStationControlErrors((current) => ({
          ...current,
          [task.id]: "Choose one of the available provider and model options.",
        }));
        return false;
      }
      command = { ...base, kind: "switch_provider", provider: provider.data };
    } else if (intent.kind === "pause") {
      command = { ...base, kind: "pause" };
    } else {
      command = { ...base, kind: "resume" };
    }
    setStationControlPending((current) => ({ ...current, [task.id]: true }));
    setStationControlErrors((current) => {
      const { [task.id]: _cleared, ...rest } = current;
      return rest;
    });
    try {
      const result = await stationControlRpc({ cwd, workspaceId, factoryId, command });
      if (!isCurrentStationControlsScope(stationControlsScopeRef.current, commandScope)) {
        return false;
      }
      if (!result.ok) {
        setStationControlErrors((current) => ({
          ...current,
          [task.id]: result.message ?? "Station control failed. Refresh and try again.",
        }));
        return false;
      }
      if (result.snapshot) {
        const nextScope = stationControlsScope({
          cwd,
          workspaceId,
          factoryId,
          activityRevision: result.snapshot.activityRevision,
        });
        if (nextScope) {
          setStationControlsFrame({
            scope: nextScope,
            controls: result.controls,
            providerOptions: result.providerOptions,
            error: null,
          });
        }
        applySnapshot(result.snapshot);
      }
      return true;
    } catch {
      if (!isCurrentStationControlsScope(stationControlsScopeRef.current, commandScope)) {
        return false;
      }
      setStationControlErrors((current) => ({
        ...current,
        [task.id]: "Station control failed. Refresh Agent Squad and try again.",
      }));
      return false;
    } finally {
      stationControlInFlightRef.current.delete(inFlightKey);
      if (isCurrentStationControlsScope(stationControlsScopeRef.current, commandScope)) {
        setStationControlPending((current) => ({ ...current, [task.id]: false }));
      }
    }
  }

  async function onRun() {
    if (
      !factoryId ||
      previewOperationInFlightRef.current.has(factoryScope) ||
      commandInFlightRef.current.has(factoryScope)
    ) {
      return;
    }
    previewOperationInFlightRef.current.add(factoryScope);
    setRunPending(true);
    setPreviewFailure(null);
    try {
      const result = await runRpc({ cwd, workspaceId, factoryId });
      if (factoryScopeRef.current !== factoryScope) return;
      if (!result.ok) {
        setPreviewFailure({
          operation: "start",
          message: result.message ?? "Could not start the app. Try again.",
        });
        return;
      }
      if (result.snapshot) applySnapshot(result.snapshot);
    } catch {
      if (factoryScopeRef.current === factoryScope) {
        setPreviewFailure({
          operation: "start",
          message: "Could not start the app. Check the host connection and try again.",
        });
      }
    } finally {
      previewOperationInFlightRef.current.delete(factoryScope);
      if (factoryScopeRef.current === factoryScope) setRunPending(false);
    }
  }

  async function onStopPreview() {
    if (
      !factoryId ||
      previewOperationInFlightRef.current.has(factoryScope) ||
      commandInFlightRef.current.has(factoryScope)
    ) {
      return;
    }
    previewOperationInFlightRef.current.add(factoryScope);
    setRunPending(true);
    setPreviewFailure(null);
    try {
      const result = await previewStopRpc({ cwd, workspaceId, factoryId });
      if (factoryScopeRef.current !== factoryScope) return;
      const patch = result.patch;
      if (!result.ok || !patch) {
        setPreviewFailure({
          operation: "stop",
          message: result.message ?? "Could not stop the app. Try again.",
        });
        return;
      }
      setSnapshot((current) => {
        if (
          factoryScopeRef.current !== factoryScope ||
          !current ||
          current.factoryId !== patch.factoryId
        ) {
          return current;
        }
        return {
          ...current,
          previewUrl: patch.previewUrl,
          previewAutoStartSuppressed: patch.previewAutoStartSuppressed,
        };
      });
      setPreviewFailure(null);
    } catch {
      if (factoryScopeRef.current === factoryScope) {
        setPreviewFailure({
          operation: "stop",
          message: "Could not stop the app. Check the host connection and try again.",
        });
      }
    } finally {
      previewOperationInFlightRef.current.delete(factoryScope);
      if (factoryScopeRef.current === factoryScope) setRunPending(false);
    }
  }

  // A station opens its sheet: controls (model, effort), plan, and the way into its agent.
  function onInspect(task: WatchTask) {
    setSheetTask(task);
  }

  function onOpen(task: WatchTask) {
    if (task.agentId) {
      host.openAgent(task.agentId, { pin: true });
      return;
    }
    setSheetTask(task);
  }

  function onSend(
    priorThread: ThreadMessage[] = thread,
    text = startDraft.trim(),
    attachmentsOverride?: FactoryStartAttachment[],
  ) {
    if (!text) {
      return;
    }
    const you: ThreadMessage = { id: `you-${String(priorThread.length)}`, who: "you", text };
    const nextThread = [...priorThread, you];
    const sentGoal = goalFromThread(nextThread, "");
    const followUps = startFollowUps(sentGoal, workflow);
    const waitingAudience = followUps.some((item) => item.id === "audience") && !audience;
    setThread([
      ...nextThread,
      {
        id: `thread-${String(priorThread.length)}`,
        who: "thread",
        text: startReplyAfterShare({ hasFollowUp: waitingAudience, goal: sentGoal, workflow }),
      },
    ]);
    setStartDraft("");
    setPickedStage(null);
    const needsRecoverPick = shouldAskRecover({ health, items: resumeItems }) && recover === null;
    if (workflow === "pr" && !waitingAudience && !needsRecoverPick) {
      void onStart("pr", sentGoal, attachmentsOverride);
    }
  }

  const derivedStage = deriveFloorStage(snapshot);
  const stage = resolveFloorStage(derivedStage, pickedStage, snapshot);
  useEffect(() => {
    host.reportUsage({ name: "screen.viewed", properties: { screen: stage } });
  }, [host, stage]);
  // A Brief link names a Wiki section once; any other way into Wiki opens the library.
  useEffect(() => {
    if (stage !== "wiki") setWikiSection(null);
  }, [stage]);
  const replacingCheckpoint = checkpointProgressRequiresNewFactory({
    message: snapshot?.error ?? error,
  });
  const showPlanApproval = Boolean(decision && decision.id === "accept_plan");
  const nextRunOffer = snapshot
    ? floorNextRunOffer({
        status: snapshot.status,
        deliveryLabel: snapshot.deliveryLabel,
        tasks: snapshot.watch.tasks,
        pendingDecisionId: snapshot.pendingDecision?.id,
        error: snapshot.error,
      })
    : { show: false, continueImproving: false, title: "", body: "" };
  const hideStop = restoreHideStop({
    restoring,
    nextRunOfferShow: nextRunOffer.show,
  });
  const runControls = factoryRunControls({
    status: snapshot?.status,
    hideStop,
    engineAttached: snapshot?.engineAttached,
    activityRevision: snapshot?.activityRevision,
    controls: [...stationControlsById.values()],
    pendingDecisionId: snapshot?.pendingDecision?.id,
    error: snapshot?.error,
    checkpointRequiresNewFactory: checkpointProgressRequiresNewFactory({
      message: snapshot?.error ?? null,
    }),
  });
  const showOtherDecision =
    floorShowsOtherDecision({
      decisionId: decision?.id,
      stage,
      replacingCheckpoint,
      nextRunOfferShow: nextRunOffer.show,
    }) && !(decision?.id === "confirm_recovery" && gitErrorIsAutoFixable(snapshot?.error));
  const showActionStrip = Boolean(showOtherDecision && decision && isFloorActionStrip(decision.id));
  const showClassicDecision = Boolean(
    showOtherDecision && decision && !isFloorActionStrip(decision.id),
  );
  const activeAttentionTask = snapshot?.watch.tasks.find(
    (task) =>
      task.id === snapshot.activeStationId &&
      task.role !== "governor" &&
      (task.status === "failed" || task.status === "waiting"),
  );
  const stripFailedStationLabel = activeAttentionTask
    ? displayNameForTask(activeAttentionTask)
    : floorStripFailedStationLabel({
        overlayTasks: null,
        watchTasks: snapshot?.watch.tasks ?? null,
      });
  const floorPreview = snapshot?.status === "forming" || decision?.id === "accept_plan";
  const stationsComplete = workerStationsComplete(snapshot?.watch.tasks ?? []);
  const composerSlot = floorComposerSlot(snapshot?.status ?? null, {
    workerStationsComplete: stationsComplete,
  });
  const hasSteerAgent = (snapshot?.watch.tasks ?? []).some(
    (task) =>
      Boolean(task.agentId) && task.agentActivity !== "closed" && task.agentActivity !== "missing",
  );
  const visibleError = factoryVisibleError({
    factoryId,
    operationError,
    snapshotError: error,
  });
  // Verification and Output show a failed action's error under the action bar; the Floor
  // banner would repeat it a screen above.
  const operationErrorBesideActions =
    Boolean(operationError) &&
    visibleError === operationError &&
    !aidaOpen &&
    !restoring &&
    (stage === "verification" || stage === "output");
  const hideReplacementPrompt =
    !viewingSettledHistory &&
    checkpointProgressRequiresNewFactory({
      message: visibleError,
    });

  function onStartSubmit(input?: { attachments?: FactoryStartAttachment[] }) {
    const text = startDraft.trim();
    if (!text) {
      return;
    }
    const attachments = input?.attachments ?? [];
    setStartAttachments(attachments);
    if (shouldLeaveDeliveredRunOnComposerSend(composerSlot) && snapshot) {
      const handoff = deliveredRunResumeAfterComposerSend(snapshot);
      setResumeItems(handoff.resumeItems);
      setRecover(handoff.recover);
      setFactoryId(null);
      setSnapshot(null);
      setPickedStage(null);
      setSheetTask(null);
      setAudience(null);
      setStartPath(null);
      prototypePicked.current = false;
      setError(null);
      setOperationError(null);
    }
    onSend(thread, text, attachments);
  }

  useEffect(() => {
    if (startPath !== "prototype" || prototypePicked.current || !snapshot) {
      return;
    }
    if (snapshot.pendingDecision?.id === "accept_plan") {
      return;
    }
    if (!prototypeAvailable(snapshot)) {
      return;
    }
    prototypePicked.current = true;
    setPickedStage("output");
  }, [startPath, snapshot]);

  useEffect(() => {
    if (stage !== "output" || !factoryId || !snapshot?.runnable || runPending) {
      return;
    }
    const runnable = snapshot.runnable;
    if (
      !shouldAutoStartApp({
        ready: Boolean(runnable.ready && !runnable.crashed),
        previewUrl: snapshot.previewUrl ?? null,
        previewAutoStartSuppressed: snapshot.previewAutoStartSuppressed,
        startCommand: runnable.startCommand,
      })
    ) {
      return;
    }
    const key = `${factoryId}:${runnable.startCommand.join(" ")}`;
    if (autoStartKey.current === key) {
      return;
    }
    autoStartKey.current = key;
    void onRun();
  }, [stage, factoryId, snapshot, runPending]);

  if (builderOpen && snapshot && factoryId) {
    return (
      <FactoryBuilder
        theme={theme}
        compact={compact}
        cwd={cwd}
        workspaceId={workspaceId}
        factoryId={factoryId}
        revision={snapshot.revision}
        primaryActionTone={primaryActionTone}
        onClose={() => setBuilderOpen(false)}
        onSnapshot={applySnapshot}
      />
    );
  }

  const reviewActions = (
    <FactoryReviewActionBar
      styles={styles}
      snapshot={snapshot}
      busy={busy}
      runPending={runPending}
      runError={runError}
      runErrorOperation={previewFailure?.operation ?? null}
      operationError={operationError}
      onRun={() => void onRun()}
      onStopPreview={() => void onStopPreview()}
      onOpenFactory={() => setPickedStage("floor")}
      onFixIssues={() => {
        const fix = factoryReviewActions(snapshot, { busy, runPending }).fix;
        if (!fix.disabled && fix.action) void onCommand(fix.action);
      }}
      hostCheck={
        factoryId && shouldShowFactoryHostCheck(snapshot, factoryId) ? (
          <FactoryHostCheck
            key={factoryScope}
            cwd={cwd}
            workspaceId={workspaceId}
            factoryId={factoryId}
            styles={styles}
            onSnapshot={applySnapshot}
          />
        ) : null
      }
    />
  );
  const eventsFactoryId = snapshot?.factoryId ?? null;
  useEffect(() => {
    setFloorEvents((prev) => {
      const base = prev.factoryId === eventsFactoryId ? prev.items : [];
      const known = new Set(base.map((event) => event.id));
      const fresh = notices.filter((notice) => !known.has(notice.id));
      if (fresh.length === 0 && prev.factoryId === eventsFactoryId) return prev;
      return { factoryId: eventsFactoryId, items: [...base, ...fresh].slice(-50) };
    });
  }, [notices, eventsFactoryId]);
  const floorIntro = snapshot ? (
    <FloorBrief
      key={snapshot.factoryId}
      snapshot={snapshot}
      styles={styles}
      compact={compact}
      factoryName={workspaceName ?? null}
    />
  ) : null;
  const planApproval =
    showPlanApproval && decision ? (
      <ApprovalBar
        styles={styles}
        decision={decision}
        busy={busy}
        compactPlan
        additionalAction={
          <SecondaryButton
            styles={styles}
            label="Adjust run order"
            disabled={busy}
            onPress={() => setBuilderOpen(true)}
          />
        }
        disabledOptionIds={retryActivityUnavailable ? ["retry"] : []}
        unavailableMessage={retryActivityUnavailableMessage}
        onDecision={(id) => void onDecision(id)}
      />
    ) : null;
  const nextRunBar = nextRunOffer.show ? (
    <NextRunBar
      styles={styles}
      busy={busy}
      continueImproving={nextRunOffer.continueImproving}
      title={nextRunOffer.title}
      body={nextRunOffer.body}
      onStartNewRun={() => void onCommand("start_new_run")}
      onContinueImproving={() => void onCommand("continue_improving")}
    />
  ) : null;
  const classicDecisionBar =
    showClassicDecision && decision ? (
      <ApprovalBar
        styles={styles}
        decision={decision}
        busy={busy}
        disabledOptionIds={retryActivityUnavailable ? ["retry"] : []}
        unavailableMessage={retryActivityUnavailableMessage}
        onDecision={(id) => void onDecision(id)}
      />
    ) : null;
  const floorOwnsDecisions = !aidaOpen && started && (stage === "floor" || restoring);
  const actionStrip =
    showActionStrip && decision ? (
      <FloorActionStrip
        theme={theme}
        styles={styles}
        compact={compact}
        decision={decision}
        busy={busy}
        disabledOptionIds={retryActivityUnavailable ? ["retry"] : []}
        unavailableMessage={retryActivityUnavailableMessage}
        cwd={cwd}
        factoryId={snapshot?.factoryId ?? factoryId}
        failedStationLabel={stripFailedStationLabel}
        providerRetryIssue={snapshot?.providerRetryIssue}
        lastStationProviderIssue={snapshot?.lastStationProviderIssue}
        openProviderSetup={
          (host as { openProviderSetup?: (providerId: string | null) => void }).openProviderSetup
        }
        onDecision={(id) => void onDecision(id)}
      />
    ) : null;

  return (
    <View style={styles.screen}>
      <FloorTabs
        styles={styles}
        derived={derivedStage}
        stage={stage}
        snapshot={snapshot}
        onStage={(next) => {
          setAidaOpen(false);
          setPickedStage(next);
          setSheetTask(null);
        }}
        aidaSelected={aidaOpen}
        aidaAnalyzing={aida.state.kind === "analyzing"}
        onAida={() => {
          setAidaOpen(true);
          setSheetTask(null);
        }}
      />
      {floorShowsSavedFactoryPicker({
        started,
        status: snapshot?.status,
        hasAdoptRevision: resumeItems.some((item) => item.adoptRevision !== undefined),
        hasOtherSavedRuns: resumeItems.some((item) => item.factoryId !== factoryId),
      }) ? (
        <View
          style={{ paddingHorizontal: compact ? 16 : 24, paddingTop: 4, alignItems: "flex-end" }}
        >
          <GhostButton
            styles={styles}
            label="Choose a saved Factory"
            disabled={busy}
            onPress={() => returnToStart(null, "continue")}
          />
        </View>
      ) : null}
      {startFailure ? (
        <View style={styles.pad} accessibilityRole="alert" testID="factory-start-failure">
          <Text style={styles.danger}>{startFailure.title}</Text>
          <Text style={styles.muted}>{startFailure.reason}</Text>
          <Text style={styles.muted}>{startFailure.preserved}</Text>
          <SecondaryButton
            styles={styles}
            label={busy ? "Retrying..." : startFailure.action}
            disabled={busy}
            testID="factory-start-failure-retry"
            onPress={() => void onStart(startPath ?? "build")}
          />
          {startFailure.detail ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Details"
              onPress={() => setShowStartFailureDetail((open) => !open)}
            >
              <Text style={styles.muted}>Details</Text>
            </Pressable>
          ) : null}
          {showStartFailureDetail && startFailure.detail ? (
            <Text style={styles.muted}>{startFailure.detail}</Text>
          ) : null}
        </View>
      ) : null}
      {!restoring &&
      visibleError &&
      !hideReplacementPrompt &&
      !operationErrorBesideActions &&
      (operationError || !showOtherDecision) ? (
        <View style={styles.pad}>
          <Text accessibilityRole="alert" style={styles.danger}>
            {visibleError}
          </Text>
        </View>
      ) : null}
      {!restoring && damagedHistory.length > 0 ? (
        <View style={styles.pad}>
          <SecondaryButton
            styles={styles}
            label={
              showDamagedHistory ? "Hide saved-history details" : "Saved history needs attention"
            }
            onPress={() => setShowDamagedHistory((shown) => !shown)}
          />
          {showDamagedHistory ? (
            <>
              <Text style={styles.body}>
                Some saved Factory history could not be read. We cannot confirm which workspace it
                belongs to, so it has not been opened or changed.
              </Text>
              {damagedHistory.map((item) => (
                <Text key={item.factoryId} style={styles.muted}>
                  {`${item.factoryId} · ${item.health}`}
                </Text>
              ))}
            </>
          ) : null}
        </View>
      ) : null}
      {floorOwnsDecisions ? null : actionStrip}
      {floorOwnsDecisions ? null : classicDecisionBar}
      <View style={styles.pane}>
        {aidaOpen ? (
          <FactoryInspector
            theme={theme}
            compact={compact}
            repository={workspaceName?.trim() || cwd}
            repositoryKind={repositoryKind}
            state={aida.state}
            refreshing={aida.refreshing}
            onRefresh={aida.refresh}
            scanReason={aida.scanReason}
            snapshot={snapshot}
            controls={inspectorControls}
            stationPlans={stationPlans}
          />
        ) : null}
        {!aidaOpen && restoring ? (
          <View style={styles.pad}>
            <Muted styles={styles}>{factoryRestoreCopy(restorePhase)}</Muted>
          </View>
        ) : null}
        {!aidaOpen && stage === "floor" && !started && !restoring && !requestedFactoryId ? (
          <StartThread
            styles={styles}
            cwd={cwd}
            packId={startHintPackId(goalFromThread(thread, startDraft), workflow, pendingPackId)}
            health={health}
            recoverItems={resumeItems}
            cleanupCandidates={cleanupCandidates}
            cleanupBusy={cleanupBusy}
            cleanupError={cleanupError}
            quarantinedRuns={quarantinedRuns}
            restoreSavedRunBusy={restoreSavedRunBusy}
            busy={busy}
            messages={thread}
            draft={startDraft}
            audience={audience}
            recover={recover}
            workflow={workflow}
            onAudience={setAudience}
            onPath={(next) => void onStart(next)}
            onRecover={setRecover}
            onContinue={(id) => void onResume(id)}
            onCleanup={(runs) => void onCleanupSavedRuns(runs)}
            onRestoreSavedRun={(receipt) => void onRestoreSavedRun(receipt)}
          />
        ) : null}
        {!aidaOpen && !restoring && stage === "brief" ? (
          <BriefPane
            {...paneProps}
            platform={layout.platform}
            factoryName={workspaceName}
            onContinue={(target, section) => {
              setWikiSection(target === "wiki" ? (section ?? null) : null);
              setPickedStage(target === "prototype" ? "output" : target);
            }}
          />
        ) : null}
        {!aidaOpen && !restoring && stage === "wiki" ? (
          <WikiPane
            {...paneProps}
            cwd={cwd}
            platform={layout.platform}
            workspaceName={workspaceName}
            initialSectionId={wikiSection}
            onDiscussContext={pmAgentId ? () => host.openAgent(pmAgentId) : undefined}
          />
        ) : null}
        {!aidaOpen && (stage === "floor" || restoring) && started ? (
          <View style={{ flex: 1, minHeight: 0 }}>
            <WatchPane
              {...paneProps}
              intro={floorIntro}
              events={floorEvents.items}
              onOpenInspector={() => setAidaOpen(true)}
              onOpenStage={(target) => setPickedStage(target)}
              decisionPrelude={
                <>
                  {actionStrip}
                  {classicDecisionBar}
                  {planApproval}
                  {nextRunBar}
                </>
              }
              cwd={cwd}
              preview={floorPreview}
              sheetTask={sheetTask}
              AgentPermissions={host.AgentPermissions}
              stopping={busy && pendingKind === "archive"}
              pausing={busy && pendingKind === "pause"}
              resuming={busy && pendingKind === "resume"}
              recovering={busy && pendingKind === "recover"}
              runControls={runControls}
              activityRevision={snapshot?.activityRevision}
              stationControls={stationControlsById}
              stationPlans={stationPlans}
              stationProviderOptions={stationProviderOptions}
              stationControlPending={stationControlPending}
              stationControlErrors={stationControlErrors}
              stationControlsReadError={stationControlsReadError}
              onInspect={onInspect}
              onOpen={onOpen}
              onStationControl={(task, intent) => onStationControl(task, intent)}
              onHideSheet={() => setSheetTask(null)}
              onStop={() => void onCommand("archive")}
              onPause={() => void onCommand("pause")}
              onResume={() =>
                void onCommand(snapshot?.status === "archived" ? "accept_plan" : "resume")
              }
              onRecover={() => {
                void onCommand("recover");
              }}
              onEstimateBuildWork={async () => {
                const targetId = snapshot?.factoryId ?? factoryId;
                if (!targetId) throw new Error("No Factory run is selected.");
                const targetScope = JSON.stringify([cwd, workspaceId, targetId]);
                const result = await snapshotRpc({ cwd, workspaceId, factoryId: targetId });
                if (factoryScopeRef.current !== targetScope) {
                  throw new Error("The selected Factory changed. Estimate its current run again.");
                }
                if (!result.ok || !result.snapshot) {
                  throw new Error(result.message ?? "Could not read this Factory. Try again.");
                }
                applySnapshot(result.snapshot);
                const estimate = result.snapshot.workEstimate;
                if (!estimate) throw new Error("A station plan is not available yet.");
                return {
                  minutes:
                    estimate.remainingIfResumedMinutes === undefined
                      ? estimate.overallMinutes
                      : estimate.remainingIfResumedMinutes,
                  basis: estimate.basis,
                  calculatedAt: estimate.calculatedAt,
                };
              }}
              hideStop={hideStop}
            />
          </View>
        ) : null}
        {!aidaOpen && !restoring && stage === "verification" ? (
          <VerificationPane
            key={factoryScope}
            {...paneProps}
            cwd={cwd}
            actions={reviewActions}
            onOpenWiki={() => setPickedStage("wiki")}
          />
        ) : null}
        {!aidaOpen && !restoring && stage === "output" ? (
          <View style={{ flex: 1, minHeight: 0 }}>
            <OutputPane
              {...paneProps}
              actions={reviewActions}
              cwd={cwd}
              factoryName={workspaceName}
              runPending={runPending}
              runError={runError}
              onRun={() => void onRun()}
              onStopPreview={() => void onStopPreview()}
              onContinueImproving={() => void onCommand("continue_improving")}
              onContinueFactory={() => {
                if (snapshot?.pendingDecision?.id === "review_exhausted") {
                  void onCommand("start_repair");
                } else if (snapshot?.status === "archived") {
                  void onResume(snapshot.factoryId);
                } else {
                  setPickedStage("floor");
                }
              }}
              onStartNewRun={() =>
                snapshot?.pendingDecision?.id === "review_exhausted"
                  ? void onCommand("start_repair")
                  : void onCommand("start_new_run")
              }
              onUpgradeVerification={() => void onCommand("upgrade_verification")}
              onOpenVerification={() => setPickedStage("verification")}
            />
          </View>
        ) : null}
      </View>
      {!aidaOpen && !restoring && (!requestedFactoryId || started) ? (
        <FloorComposers
          slot={composerSlot}
          startDraft={startDraft}
          disabled={busy}
          hasSteerAgent={hasSteerAgent}
          requiresManualRecovery={decision?.id === "managed_pi_recovery_required"}
          onStartDraft={setStartDraft}
          onStartSubmit={onStartSubmit}
        />
      ) : null}
    </View>
  );
}
