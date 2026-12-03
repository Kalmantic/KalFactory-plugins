import { providerRetryMessage, type ProviderRetryIssue } from "./provider-retry.shared";
import { HealIcon } from "./medic/heal-icon.client";
import { useMedicHeal } from "./medic/heal-action.client";
import { type PluginHost, type PluginTheme } from "@openkals/plugin";
import React, { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View, Linking } from "react-native";
import type { DecisionRequestV1, FactoryConfigurationHealth } from "./contracts.shared";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_STATION_ID,
  FACTORY_LABEL_GENERATION,
} from "./recovery/ledger-state.shared";
import type { FactoryRunControls } from "./factory-lifecycle.shared";
import { factoryStuckCause } from "./projections/factory-stuck-cause.shared";
import { factoryStatusTone } from "./factory-visual-signals.shared";
import { decisionBody } from "./governor/decisions.shared";
import type {
  StartFollowUp,
  StartPath,
  StartRecoverItem,
  StartWorkflow,
} from "./factory-start.shared";
import {
  Body,
  Field,
  FloorActionButton,
  GhostButton,
  Muted,
  PrimaryButton,
  QuietLinkButton,
  SecondaryButton,
  SendBackButton,
  floorRail,
  type FloorStyles,
} from "./factory-floor-kit.client";
import { factoryTypography } from "./factory-typography.client";
import { useFactoryDiagnosticsExport } from "./factory-diagnostics-action.client";
import {
  floorActionStripActions,
  floorActionStripPresentation,
  floorStoppedStripOwnsDiagnostics,
} from "./factory-stopped-strip.shared";
import type { FactoryStationControlState } from "./factory-station-control.shared";
import type { FactoryQuarantineReceipt } from "./recovery/ledger-state.shared";
import {
  alternativeStationProviders,
  stationControlPresentation,
} from "./factory-station-controls-view.shared";
import { ProviderMark } from "./factory-provider-mark.client";
import { estimateAge, projectFloorModel } from "./projections/floor-model.shared";
import {
  projectStationProgress,
  stationProgressLine,
  type StationPlan,
  type StationProgress,
} from "./projections/station-plan.shared";
import { StationGoalPlan } from "./factory-station-progress.client";
import {
  FactoryFloor,
  FloorMiniMap,
  minutesWord,
  floorPalette,
  type FloorPalette,
} from "./factory-floor.client";
import {
  storyFromHandoffs,
  useCoordinatorMessages,
  type FloorMessage,
} from "./factory-floor-conversation.client";
import {
  FLOOR_STAGES,
  labelForFloorStage,
  productIsStartable,
  stageIsReached,
  type FloorStage,
} from "./factory-stages.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { goalFromThread } from "./factory-thread.shared";
import {
  displayNameForTask,
  handoffForTask,
  jobForRole,
  labelForFact,
  roleLineForTask,
  taskNeedsPermission,
  watchLead,
  watchTaskProviderLabel,
  watchTaskPresentation,
  workerStationTasks,
  type WatchTask,
} from "./projections/watch-squads.shared";
import {
  parsePrRef,
  recoverCanOpenPrior,
  recoverLead,
  recoverPrimaryLabel,
  shouldAskRecover,
  startFollowUps,
  startLead,
  startWorkItemActionLabel,
} from "./factory-start.shared";
import { canStartApp, runAppAction } from "./factory-run-ui.shared";
import { factoryReviewActions } from "./factory-review-actions.shared";
import { outputActionsFor, outputLead } from "./factory-output-actions.shared";
import {
  ReadingMark,
  ReadingSectionHeading,
  readingStateColor,
  type ReadingMarkState,
} from "./factory-verification-reading.client";
import { outputReading, type OutputFiles } from "./projections/factory-verification-reading.shared";
import { watchFindingLine } from "./projections/verification-board.shared";

export interface ThreadMessage {
  id: string;
  who: "you" | "thread";
  text: string;
}

export interface FloorPaneProps {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  snapshot: FactorySnapshot | null;
  busy: boolean;
}

export type StationControlIntent =
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "steer"; text: string }
  | { kind: "switch_provider"; provider: string };

export function FloorTabs({
  styles,
  derived,
  stage,
  snapshot,
  onStage,
  aidaSelected = false,
  aidaAnalyzing = false,
  onAida,
}: {
  styles: FloorStyles;
  derived: FloorStage;
  stage: FloorStage;
  snapshot: FactorySnapshot | null;
  onStage: (stage: FloorStage) => void;
  aidaSelected?: boolean;
  aidaAnalyzing?: boolean;
  onAida?: () => void;
}) {
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {FLOOR_STAGES.map((id) => {
        const on = !aidaSelected && id === stage;
        const reached = stageIsReached(derived, id, snapshot);
        return (
          <React.Fragment key={id}>
            <Pressable
              testID={`factory-stage-${id}`}
              accessibilityRole="tab"
              accessibilityLabel={labelForFloorStage(id)}
              accessibilityState={{ selected: on, disabled: !reached }}
              disabled={!reached}
              onPress={() => onStage(id)}
              style={[
                styles.tab,
                on ? styles.tabActive : null,
                reached ? null : styles.tabDisabled,
              ]}
            >
              <Text style={on ? styles.tabLabelActive : styles.tabLabel}>
                {labelForFloorStage(id)}
              </Text>
            </Pressable>
            {id === "floor" && onAida ? (
              <Pressable
                testID="factory-tab-aida"
                accessibilityRole="tab"
                accessibilityLabel="Bottleneck Inspector"
                accessibilityState={{ selected: aidaSelected }}
                onPress={onAida}
                style={[styles.tab, aidaSelected ? styles.tabActive : null]}
              >
                <Text style={aidaSelected ? styles.tabLabelActive : styles.tabLabel}>
                  {aidaAnalyzing ? "Bottleneck Inspector · analyzing" : "Bottleneck Inspector"}
                </Text>
              </Pressable>
            ) : null}
          </React.Fragment>
        );
      })}
    </View>
  );
}

/**
 * The Floor's header: the goal, and the run's quiet actions beside it. In a narrow pane the
 * actions move below the goal instead of squeezing it to a column of single letters.
 */
export function FloorWatchHeader({
  compact,
  intro,
  actions,
}: {
  compact: boolean;
  intro: React.ReactNode;
  actions: React.ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        flexWrap: compact ? "nowrap" : "wrap",
        alignItems: compact ? "stretch" : "flex-end",
        columnGap: 16,
        rowGap: 8,
        paddingHorizontal: 10,
        paddingTop: compact ? 12 : 14,
        paddingBottom: 6,
      }}
      testID="factory-watch-header"
    >
      <View
        style={
          compact ? { minWidth: 0 } : { flexGrow: 1, flexShrink: 1, flexBasis: 320, minWidth: 0 }
        }
      >
        {intro}
      </View>
      {actions}
    </View>
  );
}

export function NextRunBar({
  styles,
  busy,
  continueImproving,
  title,
  body,
  onStartNewRun,
  onContinueImproving,
}: {
  styles: FloorStyles;
  busy: boolean;
  continueImproving: boolean;
  title: string;
  body: string;
  onStartNewRun: () => void;
  onContinueImproving: () => void;
}) {
  return (
    <View style={{ gap: 8 }} testID="factory-next-run">
      <Text style={styles.title}>{title}</Text>
      <Muted styles={styles}>{body}</Muted>
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        <PrimaryButton
          styles={styles}
          label="Start a new run"
          disabled={busy}
          onPress={onStartNewRun}
        />
        {continueImproving ? (
          <SecondaryButton
            styles={styles}
            label={busy ? "Starting…" : "Continue improving"}
            disabled={busy}
            onPress={onContinueImproving}
          />
        ) : null}
      </View>
    </View>
  );
}

export function ApprovalBar({
  styles,
  decision,
  busy,
  disabledOptionIds = [],
  unavailableMessage,
  onDecision,
  compactPlan = false,
  additionalAction,
}: {
  styles: FloorStyles;
  decision: DecisionRequestV1;
  busy: boolean;
  disabledOptionIds?: readonly string[];
  unavailableMessage?: string | null;
  onDecision: (optionId: string) => void;
  compactPlan?: boolean;
  additionalAction?: React.ReactNode;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const compactReview = decision.id === "review_exhausted";
  if (compactPlan && decision.id === "accept_plan") {
    return (
      <View style={{ gap: 8 }} testID="factory-plan-approval-compact">
        <View
          style={[
            styles.row,
            { flexWrap: "wrap", justifyContent: "flex-start", alignItems: "center", gap: 8 },
          ]}
        >
          <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
            <Text style={styles.term}>{decision.question}</Text>
            <Muted styles={styles}>No station starts until you approve.</Muted>
          </View>
          {decision.options.map((option) => {
            const Button = option.id === decision.recommendation ? PrimaryButton : SecondaryButton;
            return (
              <Button
                key={option.id}
                styles={styles}
                label={option.label}
                disabled={busy || disabledOptionIds.includes(option.id)}
                onPress={() => onDecision(option.id)}
              />
            );
          })}
          {additionalAction}
          <GhostButton
            styles={styles}
            label={detailsOpen ? "Hide plan details" : "Plan details"}
            expanded={detailsOpen}
            testID="factory-plan-details-toggle"
            onPress={() => setDetailsOpen((open) => !open)}
          />
        </View>
        {unavailableMessage ? <Muted styles={styles}>{unavailableMessage}</Muted> : null}
        {detailsOpen ? (
          <View testID="factory-plan-full-details">
            <Muted styles={styles}>{decisionBody(decision)}</Muted>
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.title}>
        {compactReview ? "Review found unresolved issues" : decision.question}
      </Text>
      {compactReview ? (
        <>
          <Muted styles={styles}>
            The original brief and Checker finding carry into a repair run.
          </Muted>
          <GhostButton
            styles={styles}
            label={detailsOpen ? "Hide review finding" : "Show review finding"}
            onPress={() => setDetailsOpen((open) => !open)}
          />
          {detailsOpen ? (
            <View testID="factory-review-finding-details">
              <Body styles={styles}>{decision.question}</Body>
              <Muted styles={styles}>{decisionBody(decision)}</Muted>
            </View>
          ) : null}
        </>
      ) : (
        <Muted styles={styles}>{decisionBody(decision)}</Muted>
      )}
      {unavailableMessage ? <Muted styles={styles}>{unavailableMessage}</Muted> : null}
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        {decision.options.map((option) => {
          const recommended = option.id === decision.recommendation;
          const Button = recommended ? PrimaryButton : SecondaryButton;
          return (
            <Button
              key={option.id}
              styles={styles}
              label={option.label}
              disabled={busy || disabledOptionIds.includes(option.id)}
              onPress={() => onDecision(option.id)}
            />
          );
        })}
      </View>
    </View>
  );
}

/** Light-tint icon strip under Floor tabs (Stopped A / Provider-stall B). */
export function FloorActionStrip({
  theme,
  styles,
  compact,
  decision,
  busy,
  disabledOptionIds = [],
  unavailableMessage,
  cwd,
  factoryId,
  failedStationLabel = null,
  providerRetryIssue,
  lastStationProviderIssue,
  openProviderSetup,
  onDecision,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  decision: DecisionRequestV1;
  busy: boolean;
  disabledOptionIds?: readonly string[];
  unavailableMessage?: string | null;
  cwd: string;
  factoryId: string | null;
  failedStationLabel?: string | null;
  providerRetryIssue?: ProviderRetryIssue | null;
  lastStationProviderIssue?: ProviderRetryIssue | null;
  openProviderSetup?: (providerId: string | null) => void;
  onDecision: (optionId: string) => void;
}) {
  const diagnostics = useFactoryDiagnosticsExport(cwd);
  const diagnosticsBusy = diagnostics.busy;
  const diagnosticsNote = diagnostics.note;
  const actions = floorActionStripActions(decision);
  const lastAuth =
    lastStationProviderIssue?.code === "authentication" ? lastStationProviderIssue : null;
  const setupProvider =
    providerRetryIssue?.code === "authentication"
      ? providerRetryIssue.providerId
      : lastAuth?.providerId;
  const basePresentation = floorActionStripPresentation(decision, { failedStationLabel });
  const presentation =
    decision.id === "waiting_for_provider" && providerRetryIssue
      ? { ...basePresentation, detail: providerRetryMessage(providerRetryIssue) }
      : basePresentation;

  const onDiagnostics = async () => {
    if (!factoryId) return;
    await diagnostics.run(factoryId);
  };

  return (
    <View
      style={{
        // A soft card in the dock, never an alarm band: the run waits for you.
        backgroundColor: floorPalette(theme).amberSoft,
        borderRadius: 14,
        gap: 10,
        padding: 12,
      }}
      testID="factory-action-strip"
    >
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          flexWrap: compact ? "nowrap" : "wrap",
          alignItems: compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View style={{ flex: 1, minWidth: compact ? 0 : 220, gap: 4 }}>
          <Text style={styles.termName}>{presentation.title}</Text>
          <Text style={styles.termPurpose}>{presentation.detail}</Text>
          {decision.id === "waiting_for_provider" &&
          lastAuth &&
          providerRetryIssue?.code !== "authentication" ? (
            <Text style={styles.termPurpose}>
              The last station reported that {lastAuth.providerId ?? "the selected provider"} needed
              authentication. Check its sign-in, then Retry.
            </Text>
          ) : null}
        </View>
        <View
          style={[
            styles.chipRow,
            compact
              ? { width: "100%", minWidth: 0, flexGrow: 0, justifyContent: "flex-start" }
              : { flexGrow: 1, justifyContent: "flex-end" },
          ]}
        >
          {decision.id === "waiting_for_provider" && setupProvider && openProviderSetup ? (
            <FloorActionButton
              theme={theme}
              tone="recover"
              label="Set up provider"
              disabled={busy}
              testID="factory-provider-setup"
              onPress={() => openProviderSetup(setupProvider)}
            />
          ) : null}
          {actions.map((action) => {
            if (action.kind === "diagnostics") {
              return (
                <FloorActionButton
                  key="diagnostics"
                  theme={theme}
                  tone="diagnostics"
                  label={diagnosticsBusy ? "Packaging…" : action.label}
                  disabled={busy || diagnosticsBusy || !factoryId}
                  testID="factory-action-diagnostics"
                  onPress={() => void onDiagnostics()}
                />
              );
            }
            return (
              <FloorActionButton
                key={action.optionId}
                theme={theme}
                tone={action.tone}
                label={action.label}
                disabled={busy || disabledOptionIds.includes(action.optionId)}
                testID={`factory-action-strip-${action.optionId}`}
                onPress={() => onDecision(action.optionId)}
              />
            );
          })}
        </View>
      </View>
      {unavailableMessage ? <Muted styles={styles}>{unavailableMessage}</Muted> : null}
      {diagnosticsNote ? <Muted styles={styles}>{diagnosticsNote}</Muted> : null}
    </View>
  );
}

export function StartThread({
  styles,
  cwd,
  packId,
  health,
  recoverItems,
  cleanupCandidates,
  cleanupBusy,
  cleanupError,
  quarantinedRuns,
  restoreSavedRunBusy,
  busy,
  messages,
  draft,
  audience,
  recover,
  workflow,
  onAudience,
  onPath,
  onRecover,
  onContinue,
  onCleanup,
  onRestoreSavedRun,
}: {
  styles: FloorStyles;
  cwd: string;
  packId: string;
  health: FactoryConfigurationHealth | null;
  recoverItems: readonly StartRecoverItem[];
  cleanupCandidates: ReadonlyArray<{ factoryId: string; expectedRevision: number }>;
  cleanupBusy: boolean;
  cleanupError: string | null;
  quarantinedRuns: readonly FactoryQuarantineReceipt[];
  restoreSavedRunBusy: string | null;
  busy: boolean;
  messages: readonly ThreadMessage[];
  draft: string;
  audience: string | null;
  recover: "continue" | "fresh" | null;
  workflow: StartWorkflow;
  onAudience: (id: string) => void;
  onPath: (path: StartPath) => void;
  onRecover: (choice: "continue" | "fresh") => void;
  onContinue: (factoryId: string) => void;
  onCleanup: (runs: Array<{ factoryId: string; expectedRevision: number }>) => void;
  onRestoreSavedRun: (receipt: FactoryQuarantineReceipt) => void;
}) {
  const threadGoal = goalFromThread(messages, draft);
  const sentGoal = goalFromThread(messages, "");
  const followUps = startFollowUps(sentGoal, workflow);
  const openFollowUp = followUps.find((item) => item.id === "audience" && !audience) ?? null;
  const askedRecover = shouldAskRecover({ health, items: recoverItems });
  const needsRecoverPick = askedRecover && recover === null;
  const canPickPath = Boolean(sentGoal) && !openFollowUp && !needsRecoverPick && workflow !== "pr";
  const workItem = parsePrRef(sentGoal);
  const live = recoverItems.find((item) => item.status !== "archived") ?? recoverItems[0] ?? null;
  const canOpenPrior = recoverCanOpenPrior(health);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const cleanupCount = cleanupCandidates.length;
  useEffect(() => {
    if (cleanupCount === 0) {
      setConfirmCleanup(false);
    }
  }, [cleanupCount]);
  return (
    <View style={styles.stage}>
      <ScrollView style={styles.thread} contentContainerStyle={styles.pad}>
        <Text style={styles.threadLead}>{startLead(threadGoal, workflow)}</Text>
        {askedRecover && recover !== "fresh" ? (
          <View style={styles.card}>
            <Text style={styles.body}>{recoverLead(health, live?.status)}</Text>
            <Muted styles={styles}>{workspaceHint(cwd, packId, health)}</Muted>
            {needsRecoverPick ? (
              <Muted styles={styles}>
                Choose Continue or Start a new run before Prototype or Build, then change.
              </Muted>
            ) : null}
            <View style={styles.convert}>
              {live && canOpenPrior ? (
                <PrimaryButton
                  styles={styles}
                  label={busy ? "Opening…" : recoverPrimaryLabel(live.status)}
                  disabled={busy}
                  onPress={() => {
                    onRecover("continue");
                    onContinue(live.factoryId);
                  }}
                />
              ) : null}
              {canOpenPrior ? (
                <SecondaryButton
                  styles={styles}
                  label="Start a new run"
                  disabled={busy}
                  onPress={() => onRecover("fresh")}
                />
              ) : (
                <PrimaryButton
                  styles={styles}
                  label="Start a new run"
                  disabled={busy}
                  onPress={() => onRecover("fresh")}
                />
              )}
            </View>
            {canOpenPrior && recoverItems.length > 1
              ? recoverItems
                  .filter((item) => item.factoryId !== live?.factoryId)
                  .map((item) => (
                    <Pressable
                      key={item.factoryId}
                      accessibilityRole="button"
                      accessibilityLabel={`${recoverPrimaryLabel(item.status)} ${item.goal}`}
                      onPress={() => {
                        onRecover("continue");
                        onContinue(item.factoryId);
                      }}
                      style={styles.card}
                    >
                      <Text style={styles.body}>{item.goal}</Text>
                      <Text style={styles.muted}>{item.status}</Text>
                    </Pressable>
                  ))
              : null}
            {cleanupCount > 0 ? (
              <View style={styles.convertStack}>
                <Muted styles={styles}>
                  {`${String(cleanupCount)} older stopped ${
                    cleanupCount === 1 ? "run is" : "runs are"
                  } eligible for cleanup. Cleanup moves complete ledgers to recovery storage; it does not delete their bytes.`}
                </Muted>
                {cleanupError ? <Text style={styles.danger}>{cleanupError}</Text> : null}
                {confirmCleanup ? (
                  <View style={styles.convert}>
                    <SendBackButton
                      styles={styles}
                      label={
                        cleanupBusy
                          ? "Moving saved runs…"
                          : `Move ${String(cleanupCount)} ${
                              cleanupCount === 1 ? "run" : "runs"
                            } to recovery storage`
                      }
                      disabled={busy || cleanupBusy}
                      onPress={() => onCleanup([...cleanupCandidates])}
                    />
                    <SecondaryButton
                      styles={styles}
                      label="Keep saved runs"
                      disabled={cleanupBusy}
                      onPress={() => setConfirmCleanup(false)}
                    />
                  </View>
                ) : (
                  <SecondaryButton
                    styles={styles}
                    label={`Clean up ${String(cleanupCount)} older saved ${
                      cleanupCount === 1 ? "run" : "runs"
                    }`}
                    disabled={busy}
                    onPress={() => setConfirmCleanup(true)}
                  />
                )}
              </View>
            ) : null}
          </View>
        ) : (
          <Muted styles={styles}>{workspaceHint(cwd, packId, health)}</Muted>
        )}
        {quarantinedRuns.length > 0 ? (
          <View style={styles.card}>
            <Muted styles={styles}>
              Preserved runs stay in recovery storage until you restore them.
            </Muted>
            {quarantinedRuns.map((receipt) => (
              <View key={receipt.quarantineId} style={styles.convert}>
                <Text style={styles.body}>{receipt.goal ?? receipt.factoryId}</Text>
                <SecondaryButton
                  styles={styles}
                  label={
                    restoreSavedRunBusy === receipt.quarantineId
                      ? "Restoring…"
                      : "Restore saved run"
                  }
                  disabled={busy || restoreSavedRunBusy !== null || receipt.revision === null}
                  onPress={() => onRestoreSavedRun(receipt)}
                />
              </View>
            ))}
          </View>
        ) : null}
        {messages.map((message) => (
          <ThreadLine key={message.id} styles={styles} message={message} />
        ))}
        {openFollowUp && !needsRecoverPick ? (
          <FollowUpCard styles={styles} followUp={openFollowUp} busy={busy} onPick={onAudience} />
        ) : null}
        {canPickPath ? (
          <StartPathCards styles={styles} workItem={workItem} busy={busy} onPath={onPath} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function StartPathCards({
  styles,
  workItem,
  busy,
  onPath,
}: {
  styles: FloorStyles;
  workItem: ReturnType<typeof parsePrRef>;
  busy: boolean;
  onPath: (path: StartPath) => void;
}) {
  if (workItem) {
    return (
      <View style={styles.convertStack}>
        <View style={styles.card}>
          <Muted styles={styles}>
            Factory sizes the local change, then maker-checker on approach and the change.
          </Muted>
          <PrimaryButton
            styles={styles}
            label={busy ? "Starting…" : startWorkItemActionLabel(workItem)}
            disabled={busy}
            onPress={() => onPath("pr")}
          />
        </View>
      </View>
    );
  }
  return (
    <View style={styles.convertStack}>
      <View style={styles.card}>
        <Muted styles={styles}>See a clickable version first. Build the rest after.</Muted>
        <PrimaryButton
          styles={styles}
          label={busy ? "Starting…" : "Prototype first"}
          disabled={busy}
          onPress={() => onPath("prototype")}
        />
      </View>
      <View style={styles.card}>
        <Muted styles={styles}>Run the full Factory, then change it from Agent Squad.</Muted>
        <SecondaryButton
          styles={styles}
          label={busy ? "Starting…" : "Build, then change"}
          disabled={busy}
          onPress={() => onPath("build")}
        />
      </View>
    </View>
  );
}

function FollowUpCard({
  styles,
  followUp,
  busy,
  onPick,
}: {
  styles: FloorStyles;
  followUp: StartFollowUp;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{followUp.question}</Text>
      <Muted styles={styles}>{followUp.whyNow}</Muted>
      <View style={styles.convert}>
        {followUp.options.map((option) => {
          const recommended = option.id === followUp.recommendation;
          const Button = recommended ? PrimaryButton : SecondaryButton;
          return (
            <Button
              key={option.id}
              styles={styles}
              label={option.label}
              disabled={busy}
              onPress={() => onPick(option.id)}
            />
          );
        })}
      </View>
    </View>
  );
}

function StationControls({
  styles,
  task,
  control,
  activityRevision,
  providerOptions,
  pending,
  error,
  onControl,
}: {
  styles: FloorStyles;
  task: WatchTask;
  control: FactoryStationControlState | undefined;
  activityRevision: number | undefined;
  providerOptions: readonly string[];
  pending: boolean;
  error: string | undefined;
  onControl: (intent: StationControlIntent) => Promise<boolean>;
}) {
  const presentation = stationControlPresentation(control, activityRevision);
  const [steerText, setSteerText] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [task.id]);
  const providerChoices = alternativeStationProviders(providerOptions, control?.provider);

  if (!presentation.available && !error) {
    return null;
  }

  async function submitSteer() {
    const text = steerText.trim();
    if (!text) {
      return;
    }
    if (await onControl({ kind: "steer", text })) {
      setSteerText("");
    }
  }

  return (
    <View style={styles.steer}>
      {presentation.statusMessage ? (
        <Muted styles={styles}>{presentation.statusMessage}</Muted>
      ) : null}
      {control?.pauseError ? <Text style={styles.danger}>{control.pauseError}</Text> : null}
      {error ? <Text style={styles.danger}>{error}</Text> : null}
      <SecondaryButton
        styles={styles}
        label={expanded ? "Hide station controls" : "Station controls"}
        disabled={pending}
        testID={`factory-station-${task.id}-controls`}
        onPress={() => setExpanded((current) => !current)}
      />
      {expanded ? (
        <>
          {presentation.canPause ? (
            <SecondaryButton
              styles={styles}
              label="Pause station"
              disabled={pending}
              testID={`factory-station-${task.id}-pause`}
              onPress={() => void onControl({ kind: "pause" })}
            />
          ) : null}
          {presentation.canSteer ? (
            <>
              <Field
                styles={styles}
                value={steerText}
                onChangeText={setSteerText}
                placeholder="Steer this station"
                editable={!pending}
                multiline
                accessibilityLabel="Steer this station"
                testID={`factory-station-${task.id}-steer`}
              />
              <SecondaryButton
                styles={styles}
                label="Send steer"
                disabled={pending || !steerText.trim()}
                testID={`factory-station-${task.id}-send-steer`}
                onPress={() => void submitSteer()}
              />
            </>
          ) : null}
          {presentation.canResume ? (
            <SecondaryButton
              styles={styles}
              label="Resume station"
              disabled={pending}
              testID={`factory-station-${task.id}-resume`}
              onPress={() => void onControl({ kind: "resume" })}
            />
          ) : null}
          {presentation.canSwitchProvider ? (
            <>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ProviderMark provider={control?.provider} color={styles.muted.color!} />
                <Muted
                  styles={styles}
                >{`Current provider: ${control?.provider ?? "Unavailable"}`}</Muted>
              </View>
              {providerChoices.length === 0 ? (
                <Muted styles={styles}>
                  No alternative provider or model is currently available.
                </Muted>
              ) : (
                providerChoices.map((option) => (
                  <ProviderChoiceButton
                    key={option}
                    styles={styles}
                    provider={option}
                    disabled={pending}
                    testID={`factory-station-${task.id}-provider-${option}`}
                    onPress={() => void onControl({ kind: "switch_provider", provider: option })}
                  />
                ))
              )}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ProviderChoiceButton({
  styles,
  provider,
  disabled,
  testID,
  onPress,
}: {
  styles: FloorStyles;
  provider: string;
  disabled: boolean;
  testID: string;
  onPress: () => void;
}) {
  const label = `Use ${provider}`;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.secondary,
        { flexDirection: "row", alignItems: "center", gap: 8 },
        disabled ? styles.disabled : null,
      ]}
    >
      <ProviderMark provider={provider} color={styles.secondaryLabel.color!} />
      <Text style={styles.secondaryLabel}>{label}</Text>
    </Pressable>
  );
}

const NO_STATION_PLANS: ReadonlyMap<string, StationPlan> = new Map();

export function WatchPane({
  theme,
  styles,
  compact,
  snapshot,
  cwd,
  sheetTask: selectedSheetTask,
  AgentPermissions,
  stationPlans = NO_STATION_PLANS,
  busy,
  stopping,
  pausing,
  resuming,
  recovering,
  runControls,
  activityRevision,
  stationControls,
  stationProviderOptions,
  stationControlPending,
  stationControlErrors,
  stationControlsReadError,
  onInspect,
  onOpen,
  onStationControl,
  onHideSheet,
  onStop,
  onPause,
  onResume,
  onRecover,
  onEstimateBuildWork,
  hideStop = false,
  preview = false,
  intro,
  events = [],
  onOpenInspector,
  onOpenStage,
  decisionPrelude,
}: FloorPaneProps & {
  cwd: string;
  sheetTask: WatchTask | null;
  AgentPermissions?: PluginHost["AgentPermissions"];
  /** Each station's recorded plan by station id; a station without one is absent. */
  stationPlans?: ReadonlyMap<string, StationPlan>;
  stopping: boolean;
  pausing: boolean;
  resuming: boolean;
  recovering: boolean;
  runControls: FactoryRunControls;
  activityRevision: number | undefined;
  stationControls: ReadonlyMap<string, FactoryStationControlState>;
  stationProviderOptions: readonly string[];
  stationControlPending: Readonly<Record<string, boolean>>;
  stationControlErrors: Readonly<Record<string, string>>;
  stationControlsReadError: string | null;
  preview?: boolean;
  intro?: React.ReactNode;
  /** What the run did, newest last; the dock shows the latest. */
  events?: readonly { id: string; title: string; detail: string; expiresAt?: number }[];
  /** Opens the Bottleneck Inspector ("What's slow?"). */
  onOpenInspector?: () => void;
  /** Opens a Factory stage, e.g. Output ("What changed?"). */
  onOpenStage?: (stage: "output" | "verification") => void;
  decisionPrelude?: React.ReactNode;
  onInspect: (task: WatchTask) => void;
  onOpen: (task: WatchTask) => void;
  onStationControl: (task: WatchTask, intent: StationControlIntent) => Promise<boolean>;
  onHideSheet: () => void;
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
  onRecover: () => void;
  onEstimateBuildWork?: () => Promise<{
    minutes: number | null;
    basis: "heuristic" | "observed";
    calculatedAt: string;
  }>;
  hideStop?: boolean;
}) {
  const diagnostics = useFactoryDiagnosticsExport(cwd);
  const diagnosticsBusy = diagnostics.busy;
  const diagnosticsNote = diagnostics.note;
  const tasks = snapshot?.watch.tasks ?? [];
  // Selection follows the station id; its agent may be replaced while details are open.
  const sheetTask = selectedSheetTask
    ? (tasks.find((task) => task.id === selectedSheetTask.id) ?? null)
    : null;
  const restartCheckpoint = snapshot?.pendingDecision?.id === "archived_restart";
  const providerStalled = snapshot?.status === "waiting_for_provider";
  const stuckCause = snapshot ? factoryStuckCause(snapshot) : null;
  const engineAttached = snapshot?.engineAttached !== false;
  const estimateBlocker = providerStalled
    ? "Waiting for provider"
    : tasks.some(taskNeedsPermission)
      ? "Waiting for permission"
      : [...stationControls.values()].some((control) => control.controlState === "paused")
        ? "Factory paused"
        : snapshot?.pendingDecision && snapshot.pendingDecision.id !== "accept_plan"
          ? "Waiting for your decision"
          : snapshot?.status === "archived" || (snapshot?.status === "running" && !engineAttached)
            ? "Factory stopped"
            : null;
  const workerTasks = workerStationTasks(tasks);
  const completedWorkers = workerTasks.filter((task) => task.status === "completed").length;
  // Each station's Goal, Plan and Progress, from its task, its spans and its recorded plan.
  const now = Date.now();
  const progressFor = (task: WatchTask): StationProgress =>
    projectStationProgress({
      task,
      spans: snapshot?.watch.spans ?? [],
      plan: stationPlans.get(task.id),
      now,
    });
  const stationProgress = new Map(tasks.map((task) => [task.id, progressFor(task)]));
  // The Floor reads the same status words the rest of the screen uses.
  const presentations = new Map(
    tasks.map((task) => {
      const status = watchTaskPresentation(
        task,
        preview,
        restartCheckpoint,
        engineAttached,
        stationControls.get(task.id)?.controlState,
        { providerStalled },
      ).statusLabel;
      // The station the run is stalled on waits for a model; it has not failed the work.
      const stalled =
        providerStalled &&
        snapshot?.activeStationId === task.id &&
        (task.status === "started" || task.status === "waiting" || task.status === "failed") &&
        !taskNeedsPermission(task);
      const tone = stalled
        ? ("warning" as const)
        : status === "queued" || status === "up next" || status === "planned"
          ? ("neutral" as const)
          : factoryStatusTone(status);
      // Paused is the user's choice: held and calm, not waiting on anyone.
      const control = stationControls.get(task.id)?.controlState;
      const held =
        task.status !== "completed" &&
        (control === "paused" || control === "pausing" || estimateBlocker === "Factory paused");
      const label = held ? "Paused" : stalled ? "Waiting for a model" : status;
      return [
        task.id,
        {
          stateLabel: label.charAt(0).toUpperCase() + label.slice(1),
          tone: held ? ("neutral" as const) : tone,
          ...(held ? { state: "pending" as const } : {}),
          progress: stationProgress.get(task.id)?.progress ?? null,
        },
      ] as const;
    }),
  );
  const floorModel = projectFloorModel(snapshot, presentations);
  const estimateAgeLabel = estimateAge(floorModel.estimatedAt);

  const onDiagnostics = async () => {
    if (!snapshot?.factoryId) return;
    await diagnostics.run(snapshot?.factoryId);
  };
  const medic = useMedicHeal(cwd, snapshot?.executionWorkspaceId);
  // Heal is offered while the run can still be helped: working, waiting on you or a provider.
  const canHeal =
    !preview &&
    Boolean(snapshot?.factoryId) &&
    (snapshot?.status === "running" ||
      snapshot?.status === "needs_attention" ||
      snapshot?.status === "waiting_for_provider");

  const stripOwnsActions = floorStoppedStripOwnsDiagnostics(snapshot?.pendingDecision?.id);
  const palette = floorPalette(theme);
  const forming = snapshot?.status === "forming";
  const proposal = snapshot?.pendingDecision?.id === "accept_plan";
  const live = !preview && !forming && !proposal;
  const finished = floorModel.total > 0 && floorModel.done === floorModel.total;
  // Counted from the Floor's own states, so a paused or stopped station is never "needs you".
  const needsYou = floorModel.steps
    .flatMap((step) => step.stations)
    .filter((station) => station.state === "waiting" || station.state === "failed").length;
  const [estimating, setEstimating] = useState(false);
  // Re-estimating is a fresh read, so it is offered wherever work is left: running, paused,
  // stopped, or a plan waiting for approval.
  const canEstimate = Boolean(
    !preview && onEstimateBuildWork && snapshot?.workEstimate && !finished && !forming,
  );
  const [estimateNote, setEstimateNote] = useState<string | null>(null);
  const onEstimate = async () => {
    if (!onEstimateBuildWork) return;
    setEstimating(true);
    setEstimateNote(null);
    try {
      await onEstimateBuildWork();
    } catch (error) {
      setEstimateNote(error instanceof Error ? error.message : "Could not estimate. Try again.");
    } finally {
      setEstimating(false);
    }
  };

  // The prototype's header: the goal on the left, a few quiet actions on the right.
  const headerActions = preview ? null : (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: compact ? "flex-start" : "flex-end",
        gap: 2,
        flexShrink: 1,
        maxWidth: "100%",
      }}
      testID="factory-watch-actions"
    >
      {canHeal && snapshot?.factoryId ? (
        <QuietButton
          palette={palette}
          icon="heal"
          label={medic.busy ? "Asking Medic…" : "Heal"}
          accessibilityLabel="Ask Factory Medic to heal this run"
          disabled={busy || medic.busy}
          testID="factory-action-heal"
          onPress={() => void medic.heal(snapshot.factoryId)}
        />
      ) : null}
      {snapshot?.factoryId && !stripOwnsActions ? (
        <QuietButton
          palette={palette}
          icon="pulse"
          label={diagnosticsBusy ? "Packaging…" : "Run diagnostics"}
          disabled={busy || diagnosticsBusy}
          testID="factory-action-diagnostics"
          onPress={() => void onDiagnostics()}
        />
      ) : null}
      {canEstimate ? (
        <QuietButton
          palette={palette}
          label={estimating ? "Estimating…" : "Estimate remaining build work"}
          disabled={busy || estimating}
          testID="factory-overall-estimate"
          onPress={() => void onEstimate()}
        />
      ) : null}
      {runControls.canResume ? (
        <QuietButton
          palette={palette}
          icon="play"
          label={resuming ? "Resuming…" : runControls.resumeLabel}
          disabled={busy}
          testID="factory-action-resume"
          onPress={onResume}
        />
      ) : null}
      {runControls.canPause ? (
        <QuietButton
          palette={palette}
          label={pausing ? "Pausing…" : runControls.pauseLabel}
          disabled={busy}
          testID="factory-action-pause"
          onPress={onPause}
        />
      ) : null}
      {runControls.canRecover ? (
        <QuietButton
          palette={palette}
          label={recovering ? "Recovering…" : runControls.recoverLabel}
          disabled={busy}
          testID="factory-action-recover"
          onPress={onRecover}
        />
      ) : null}
      {runControls.canStop && !hideStop ? (
        <QuietButton
          palette={palette}
          tone="danger"
          label={stopping ? "Stopping…" : runControls.stopLabel}
          disabled={busy}
          testID="factory-action-stop"
          onPress={onStop}
        />
      ) : null}
    </View>
  );
  const watchHeader = <FloorWatchHeader compact={compact} intro={intro} actions={headerActions} />;

  // The dock: time left and progress on top, then whatever needs you, as soft cards.
  // Stopped, paused or detached: the run is not moving, so its time waits on a resume.
  const held =
    snapshot?.status === "archived" ||
    estimateBlocker === "Factory paused" ||
    estimateBlocker === "Factory stopped";
  const etaValue = finished
    ? "Delivered"
    : snapshot?.status === "archived"
      ? "Stopped"
      : forming
        ? "Shaping"
        : proposal
          ? floorModel.minutesLeft === null
            ? "Ready"
            : `≈${String(Math.max(1, Math.round(floorModel.minutesLeft)))} min`
          : estimateBlocker === "Factory paused"
            ? "Paused"
            : estimateBlocker === "Factory stopped"
              ? // Running on disk with no engine: the daemon restarted under it.
                snapshot?.status === "running"
                ? "Not attached"
                : "Stopped"
              : floorModel.minutesLeft === null
                ? // No estimate: say what the run is doing; the count follows beside it.
                  providerStalled
                  ? "Waiting for a model"
                  : needsYou
                    ? "Needs you"
                    : "Working"
                : `${String(Math.max(1, Math.round(floorModel.minutesLeft)))} min left`;
  const etaDetail = forming
    ? `${String(floorModel.total)} stations so far`
    : proposal
      ? `${String(floorModel.total)} stations · ${String(floorModel.steps.length)} steps`
      : finished
        ? [
            `${String(floorModel.total)} of ${String(floorModel.total)}`,
            floorModel.minutesSpent === null
              ? null
              : `took ${minutesWord(floorModel.minutesSpent)}`,
          ]
            .filter(Boolean)
            .join(" · ")
        : [
            `${String(floorModel.done)} of ${String(floorModel.total)} done`,
            needsYou ? `${String(needsYou)} needs you` : null,
            // Not moving: the time is what is left once it resumes.
            held && floorModel.minutesLeft !== null
              ? `${String(Math.max(1, Math.round(floorModel.minutesLeft)))} min left if resumed`
              : null,
            estimateAgeLabel,
          ]
            .filter(Boolean)
            .join(" · ");
  const lead =
    (preview && !snapshot?.pendingDecision
      ? watchLead(preview, snapshot?.pendingDecision)
      : null) ??
    (runControls.detachedLead && !snapshot?.pendingDecision ? runControls.detachedLead : null) ??
    runControls.recoverLead ??
    null;
  // The conversation: what the coordinator said and what you told it, with the run's events.
  const governorAgentId =
    tasks.find((task) => task.role === "governor" && task.agentId)?.agentId ?? null;
  const said = useCoordinatorMessages(governorAgentId);
  const stationNames = new Map(
    floorModel.steps.flatMap((step) => step.stations).map((station) => [station.id, station.name]),
  );
  const story = storyFromHandoffs(
    (snapshot?.watch as { handoffs?: readonly Record<string, unknown>[] } | undefined)?.handoffs,
    (id) => stationNames.get(id) ?? null,
  );
  const thread: FloorMessage[] = [
    ...story,
    ...events.map((event) => ({
      id: event.id,
      who: "event" as const,
      text: event.detail ? `${event.title} · ${event.detail}` : event.title,
      at: event.expiresAt ? event.expiresAt - 5_200 : 0,
    })),
    ...said,
  ].sort((a, b) => a.at - b.at);
  const latest =
    [...thread].reverse().find((message) => message.who === "factory") ?? thread.at(-1);
  const [focus, setFocus] = useState(false);
  const working = floorModel.steps
    .flatMap((step) => step.stations)
    .filter((station) => station.state === "working" || station.state === "waiting");
  // What the dock offers next to the composer: only actions that exist here and now.
  const chips: Array<{ label: string; onPress: () => void; testID?: string }> = [];
  if (!preview && runControls.canPause) chips.push({ label: "Pause", onPress: onPause });
  if (!preview && runControls.canResume) chips.push({ label: "Continue", onPress: onResume });
  // Focus mode hides the header, so the estimate comes with the chips there.
  if (canEstimate && focus)
    chips.push({
      label: estimating ? "Estimating…" : "Estimate remaining build work",
      onPress: () => {
        if (!estimating) void onEstimate();
      },
      testID: "factory-overall-estimate",
    });
  if (onOpenInspector && live && !finished)
    chips.push({ label: "What's slow?", onPress: onOpenInspector });
  if (onOpenStage && finished)
    chips.push({ label: "What changed?", onPress: () => onOpenStage("output") });
  if (onOpenStage && finished)
    chips.push({ label: "How was it checked?", onPress: () => onOpenStage("verification") });
  const dock = (
    <View
      style={{
        backgroundColor: palette.panel,
        borderRadius: 22,
        // In focus the dock stands alone, outside the Floor's scroll, so it takes the rail itself.
        marginHorizontal: (compact ? 0 : 10) + (focus ? floorRail(compact) : 0),
        marginBottom: compact ? 0 : 10,
        ...(focus ? { flex: 1, minHeight: 0, marginTop: 10 } : {}),
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 12,
        gap: 10,
      }}
      testID="factory-floor-dock"
    >
      <View
        style={{
          flexDirection: focus && !compact ? "row" : "column-reverse",
          alignItems: focus && !compact ? "flex-start" : "stretch",
          gap: focus ? 14 : 0,
        }}
      >
        <View style={{ flex: focus && !compact ? 1 : undefined, minWidth: 0, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <Text
              style={{ color: palette.fg, fontSize: 22, fontWeight: "600", letterSpacing: -0.4 }}
              testID="factory-floor-eta"
            >
              {etaValue}
            </Text>
            <Text style={{ color: palette.caption, fontSize: 12, flexShrink: 1 }}>{etaDetail}</Text>
            <View style={{ flex: 1 }} />
            {focus ? null : (
              <QuietButton
                palette={palette}
                label="↗"
                accessibilityLabel="Open the conversation"
                testID="factory-floor-expand"
                onPress={() => setFocus(true)}
              />
            )}
          </View>
          {live && workerTasks.length > 0 ? (
            <View
              style={{ flexDirection: "row", gap: 2, height: 6 }}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Worker stations completed"
              accessibilityValue={{ min: 0, max: workerTasks.length, now: completedWorkers }}
              testID="factory-watch-progress"
            >
              {floorModel.steps.flatMap((step) =>
                step.stations.map((station) => (
                  <View
                    key={station.id}
                    style={{
                      flex: 1,
                      borderRadius: 3,
                      backgroundColor:
                        station.state === "done"
                          ? palette.done
                          : station.state === "working"
                            ? palette.working
                            : station.state === "pending"
                              ? palette.hairline
                              : palette.amber,
                    }}
                  />
                )),
              )}
            </View>
          ) : null}
        </View>
        {focus ? (
          <FloorMiniMap
            theme={theme}
            model={floorModel}
            live={live}
            compact={compact}
            onPress={() => setFocus(false)}
          />
        ) : null}
      </View>
      {focus && working.length > 0 ? (
        <View style={{ gap: 2 }} testID="factory-floor-working">
          {working.slice(0, compact ? 2 : 4).map((station) => (
            <Pressable
              key={station.id}
              accessibilityRole="button"
              onPress={() => onInspect(station.source as WatchTask)}
              style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 }}
            >
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  backgroundColor: station.state === "working" ? palette.working : palette.amber,
                }}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: palette.fg, fontSize: 13 }} numberOfLines={1}>
                  {station.label && station.label !== station.name
                    ? `${station.name} · ${station.label}`
                    : station.name}
                </Text>
                <Text style={{ color: palette.caption, fontSize: 12 }} numberOfLines={1}>
                  {(station.state === "working" ? stationProgressLine(station.progress) : null) ??
                    station.stateLabel}
                </Text>
              </View>
              {station.state === "working" && station.minutesLeft !== null ? (
                <Text style={{ color: palette.caption, fontSize: 12 }}>
                  {`${String(Math.max(1, Math.round(station.minutesLeft)))} min`}
                </Text>
              ) : null}
            </Pressable>
          ))}
          {working.length > (compact ? 2 : 4) ? (
            <Text style={{ color: palette.caption, fontSize: 12 }}>
              {`and ${String(working.length - (compact ? 2 : 4))} more working`}
            </Text>
          ) : null}
        </View>
      ) : null}
      {focus ? (
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{
            gap: 9,
            paddingVertical: 4,
            maxWidth: 760,
            width: "100%",
            alignSelf: "center",
          }}
          testID="factory-floor-thread"
        >
          {thread.length === 0 ? (
            <Text style={{ color: palette.caption, fontSize: 13 }}>
              Nothing said yet. Steer the Floor from the composer below.
            </Text>
          ) : (
            thread.map((message) => (
              <ThreadMessageView key={message.id} palette={palette} message={message} />
            ))
          )}
        </ScrollView>
      ) : latest ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the conversation"
          onPress={() => setFocus(true)}
          testID="factory-floor-latest-event"
        >
          <Text style={{ color: palette.body, fontSize: 13, lineHeight: 19 }} numberOfLines={2}>
            {latest.text}
          </Text>
        </Pressable>
      ) : null}
      {decisionPrelude}
      {stuckCause && stuckCause.source !== "decision" ? (
        <DockNotice
          palette={palette}
          title={stuckCause.title}
          body={stuckCause.detail}
          testID="factory-stuck-cause"
        />
      ) : null}
      {stationControlsReadError ? (
        <DockNotice palette={palette} body={stationControlsReadError} />
      ) : null}
      {floorModel.rework && live && !finished ? (
        <DockNotice
          palette={palette}
          quiet
          body={`${floorModel.rework.label} is on round ${String(floorModel.rework.rounds)}: its work was sent back for another pass.`}
          testID="factory-floor-rework"
        />
      ) : null}
      {lead ? <DockNotice palette={palette} quiet body={lead} /> : null}
      {snapshot?.medic ? (
        // Factory Medic's latest line: what it is healing, what it healed, or what it needs.
        <DockNotice
          palette={palette}
          quiet
          body={snapshot.medic.line}
          testID="factory-floor-medic"
        />
      ) : null}
      {diagnosticsNote || estimateNote || medic.note ? (
        <Text style={{ color: palette.caption, fontSize: 12 }}>
          {diagnosticsNote ?? estimateNote ?? medic.note}
        </Text>
      ) : null}
      {chips.length > 0 ? (
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}
          testID="factory-floor-chips"
        >
          {chips.map((chip) => (
            <Pressable
              key={chip.testID ?? chip.label}
              accessibilityRole="button"
              disabled={busy}
              onPress={chip.onPress}
              testID={chip.testID}
              style={(state) => ({
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                backgroundColor: palette.ground,
                opacity: busy ? 0.5 : 1,
                transform: [{ translateY: state.pressed ? 1 : 0 }],
              })}
            >
              <Text style={{ color: palette.body, fontSize: 12 }}>{chip.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
  const watchCards = (
    <FactoryFloor
      theme={theme}
      compact={compact}
      model={floorModel}
      factoryId={snapshot?.factoryId ?? null}
      forming={forming}
      live={live}
      onInspect={(source: unknown) => onInspect(source as WatchTask)}
      // Permission waits open station details; other agents open their conversation.
      onOpen={(source: unknown) => {
        const task = source as WatchTask;
        if (taskNeedsPermission(task) || !task.agentId) onInspect(task);
        else onOpen(task);
      }}
    />
  );

  return (
    <View style={styles.stage}>
      {focus ? (
        // The conversation has the screen; the Floor waits small in the dock's corner.
        dock
      ) : (
        // One scroll for the Floor and its dock: the dock sits under the Floor and never
        // squeezes it, as in the prototype.
        <ScrollView
          testID={compact ? "factory-watch-scroll" : "factory-watch-cards-scroll"}
          style={styles.main}
          // The Floor sits on the stage tabs' rail: cards line up with the tab pills, text with
          // the tab labels.
          contentContainerStyle={{ paddingHorizontal: floorRail(compact), paddingBottom: 12 }}
          nestedScrollEnabled
        >
          {watchHeader}
          {watchCards}
          {dock}
        </ScrollView>
      )}
      <AgentSheet
        key={sheetTask?.id ?? "closed"}
        styles={styles}
        task={sheetTask}
        theme={theme}
        palette={palette}
        progress={
          sheetTask ? (stationProgress.get(sheetTask.id) ?? progressFor(sheetTask)) : undefined
        }
        snapshot={snapshot}
        activityRevision={activityRevision}
        stationControl={sheetTask ? stationControls.get(sheetTask.id) : undefined}
        stationProviderOptions={stationProviderOptions}
        stationControlPending={sheetTask ? (stationControlPending[sheetTask.id] ?? false) : false}
        stationControlError={sheetTask ? stationControlErrors[sheetTask.id] : undefined}
        onStationControl={sheetTask ? (intent) => onStationControl(sheetTask, intent) : undefined}
        AgentPermissions={AgentPermissions}
        onOpenAgent={sheetTask?.agentId ? () => onOpen(sheetTask) : undefined}
        onClose={onHideSheet}
      />
    </View>
  );
}

export { BriefReadingPane as BriefPane } from "./factory-brief-reading.client";
export { VerificationReadingPane as VerificationPane } from "./factory-verification-reading.client";

export function OutputPane({
  theme,
  styles,
  compact,
  snapshot,
  cwd,
  busy,
  runPending,
  runError,
  onRun,
  onStopPreview,
  onContinueImproving,
  onContinueFactory,
  onStartNewRun,
  onUpgradeVerification,
  onOpenVerification,
  factoryName,
  actions: topActions,
}: FloorPaneProps & {
  cwd: string;
  /** The run's name, so Output is titled the same as the Brief. */
  factoryName?: string | null;
  runPending: boolean;
  runError: string | null;
  onRun: () => void;
  onStopPreview: () => void;
  onContinueImproving: () => void;
  onContinueFactory: () => void;
  onStartNewRun: () => void;
  onUpgradeVerification: () => void;
  /** Opens Verification from the list of what is left. */
  onOpenVerification?: () => void;
  actions?: React.ReactNode;
}) {
  const report = snapshot?.runReport;
  const runSteps = report?.runSteps ?? [];
  const deploySteps = report?.deploySteps ?? [];
  const output = outputReading(snapshot, cwd, undefined, factoryName);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const startable = productIsStartable(snapshot);
  const status = snapshot?.status ?? "";
  const pullRequest = snapshot?.mode === "pull_request";
  const context = { theme, styles, compact };
  const typography = factoryTypography(theme);
  const line = typography.size(20);
  const actions =
    snapshot?.pendingDecision?.id === "managed_pi_recovery_required"
      ? []
      : outputActionsFor(status, startable, snapshot?.legacyUpgradeVerificationAvailable === true);
  const toneMark: ReadingMarkState =
    output.tone === "verified"
      ? "verified"
      : output.tone === "failed"
        ? "failed"
        : output.tone === "waiting"
          ? "waiting"
          : "open";
  return (
    <ScrollView testID="factory-output-reading" style={styles.main}>
      <View
        style={[
          styles.pad,
          {
            width: "100%",
            maxWidth: 920,
            alignSelf: "center",
            gap: compact ? 28 : 36,
            paddingBottom: 48,
          },
        ]}
      >
        {topActions ?? (
          <FactoryReviewActionBar
            styles={styles}
            snapshot={snapshot}
            busy={busy}
            runPending={runPending}
            runError={runError}
            onRun={onRun}
            onStopPreview={onStopPreview}
            onFixIssues={() => {
              const fix = factoryReviewActions(snapshot, { busy, runPending }).fix;
              if (fix.disabled) return;
              if (fix.action === "continue_improving") onContinueImproving();
              else onContinueFactory();
            }}
          />
        )}
        <View style={{ gap: 10 }} testID="factory-output-summary">
          <ReadingSectionHeading
            {...context}
            icon="built"
            title={pullRequest ? "What changes" : "What you got"}
          />
          <Text
            accessibilityRole="header"
            style={[
              styles.headline,
              {
                fontSize: typography.size(compact ? 24 : 28),
                lineHeight: typography.size(compact ? 32 : 36),
                marginBottom: 0,
              },
            ]}
          >
            {output.title}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
            <View style={{ marginTop: (line - 18) / 2 }}>
              <ReadingMark theme={theme} state={toneMark} />
            </View>
            <Text
              testID="factory-output-state"
              style={[styles.body, { flex: 1, lineHeight: line }]}
            >
              {output.state}
            </Text>
          </View>
        </View>
        {status === "archived" &&
        snapshot?.pendingDecision?.id !== "managed_pi_recovery_required" ? (
          <View style={styles.panel}>
            <Text style={styles.body}>Factory stopped</Text>
            <Muted styles={styles}>
              {snapshot?.pendingDecision?.id === "review_exhausted"
                ? "The Checker exhausted this run's repair budget. Start a repair run with its finding."
                : "Resume agents from the saved checkpoint. This does not start the app preview."}
            </Muted>
            <SecondaryButton
              styles={styles}
              label={
                snapshot?.pendingDecision?.id === "review_exhausted"
                  ? "Start a repair run"
                  : busy
                    ? "Restarting…"
                    : snapshot?.pendingDecision?.options.find((option) => option.id === "retry")
                          ?.label === "Retry checkpoint"
                      ? "Retry checkpoint"
                      : "Restart Factory"
              }
              disabled={busy}
              onPress={onContinueFactory}
            />
          </View>
        ) : null}

        <View style={{ gap: 8 }} testID="factory-output-open">
          <ReadingSectionHeading {...context} icon="plan" title="How to open it" />
          <Text style={[styles.muted, { maxWidth: 680 }]}>
            {outputLead(status, snapshot?.previewUrl ?? null, startable)}
          </Text>
          <View style={{ alignSelf: "flex-start" }}>
            <QuietLinkButton
              styles={styles}
              label={
                instructionsOpen
                  ? "Hide run and deploy instructions"
                  : "Run and deploy instructions"
              }
              glyph={instructionsOpen ? "−" : "+"}
              expanded={instructionsOpen}
              onPress={() => setInstructionsOpen(!instructionsOpen)}
            />
          </View>
          {instructionsOpen ? (
            <View style={{ gap: 20, paddingTop: 4 }}>
              <StepSection
                styles={styles}
                title="Run"
                steps={runSteps}
                empty="Waiting for a crash-free prove."
              />
              <StepSection
                styles={styles}
                title="Deploy"
                steps={deploySteps}
                empty="Waiting for a crash-free prove. Factory does not publish."
              />
              <Muted styles={styles}>
                The preview runs this Factory's captured app. Other repositories are not started
                automatically.
              </Muted>
            </View>
          ) : null}
        </View>

        {output.changes.length > 0 || output.files ? (
          <View style={{ gap: 8 }} testID="factory-output-changes">
            <ReadingSectionHeading {...context} icon="links" title="What changed" />
            <View style={{ gap: 8 }}>
              {output.changes.map((change) =>
                change.url ? (
                  <View key={change.id} style={{ alignSelf: "flex-start" }}>
                    <QuietLinkButton
                      styles={styles}
                      label={change.label}
                      detail={change.value}
                      stacked={compact}
                      glyph="↗"
                      accessibilityRole="link"
                      onPress={() => {
                        void Linking.openURL(change.url!);
                      }}
                    />
                  </View>
                ) : (
                  <View
                    key={change.id}
                    style={{
                      flexDirection: compact ? "column" : "row",
                      gap: compact ? 2 : 16,
                    }}
                  >
                    <Text style={[styles.muted, compact ? null : { width: 132 }]}>
                      {change.label}
                    </Text>
                    <Text selectable style={[styles.body, { flex: compact ? undefined : 1 }]}>
                      {change.value}
                    </Text>
                  </View>
                ),
              )}
            </View>
            {output.files ? (
              <OutputChangedFiles {...context} files={output.files} />
            ) : (
              <Muted styles={styles}>This report does not record which files changed.</Muted>
            )}
          </View>
        ) : null}

        <View style={{ gap: 8 }} testID="factory-output-left">
          <ReadingSectionHeading {...context} icon="done" title="What's left" />
          {output.left.length === 0 ? (
            <Text style={styles.muted}>
              {output.nothingLeft
                ? "Nothing. Every requirement is verified."
                : "Nothing is recorded as left yet."}
            </Text>
          ) : (
            <View style={{ gap: 8 }}>
              {output.left.map((item) => (
                <View
                  key={item.id}
                  testID={`factory-output-left-${item.id}`}
                  style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
                >
                  <View style={{ marginTop: (line - 18) / 2 }}>
                    <ReadingMark
                      theme={theme}
                      state={
                        item.tone === "failed"
                          ? "failed"
                          : item.tone === "waiting"
                            ? "waiting"
                            : "open"
                      }
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={[styles.body, { lineHeight: line }]}>{item.label}</Text>
                    <Text style={styles.muted} numberOfLines={2}>
                      <Text
                        style={{
                          color: readingStateColor(
                            theme,
                            item.tone === "failed"
                              ? "failed"
                              : item.tone === "waiting"
                                ? "waiting"
                                : "open",
                          ),
                        }}
                      >
                        {item.stateLabel}
                      </Text>
                      {item.reason ? ` · ${item.reason}` : ""}
                    </Text>
                  </View>
                </View>
              ))}
              {output.leftMore > 0 ? (
                <Text style={styles.muted}>{`and ${String(output.leftMore)} more`}</Text>
              ) : null}
            </View>
          )}
          {onOpenVerification && output.left.length > 0 ? (
            <View style={{ alignSelf: "flex-start" }}>
              <QuietLinkButton
                styles={styles}
                label="Open Verification"
                glyph="→"
                testID="factory-output-open-verification"
                onPress={onOpenVerification}
              />
            </View>
          ) : null}
        </View>

        {actions.length > 0 ? (
          <View style={{ gap: 12 }} testID="factory-output-next">
            <ReadingSectionHeading {...context} icon="people" title="What happens next" />
            {status === "delivered_single_path" &&
            snapshot?.legacyUpgradeVerificationAvailable === false ? (
              <Muted styles={styles}>
                Simple apps use the reviewed brief and trusted host verification. Start a new
                reviewed run to refresh verification; your files stay unchanged.
              </Muted>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {actions.includes("continue_factory") && status !== "archived" ? (
                <SecondaryButton
                  styles={styles}
                  label="Continue this Factory"
                  disabled={busy}
                  onPress={onContinueFactory}
                />
              ) : null}
              {actions.includes("upgrade_verification") ? (
                <SecondaryButton
                  styles={styles}
                  label={busy ? "Upgrading…" : "Upgrade verification"}
                  disabled={busy}
                  onPress={onUpgradeVerification}
                />
              ) : null}
              {actions.includes("start_new_run") ? (
                <SecondaryButton
                  styles={styles}
                  label="Start a new run"
                  disabled={busy}
                  onPress={onStartNewRun}
                />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

export function FactoryReviewActionBar({
  styles,
  snapshot,
  busy,
  runPending,
  runError,
  runErrorOperation,
  onRun,
  onStopPreview,
  onFixIssues,
  onOpenFactory,
  hostCheck,
  operationError,
}: {
  styles: FloorStyles;
  snapshot: FactorySnapshot | null;
  busy: boolean;
  runPending: boolean;
  runError: string | null;
  runErrorOperation?: "start" | "stop" | null;
  onRun: () => void;
  onStopPreview: () => void;
  onFixIssues: () => void;
  onOpenFactory?: () => void;
  hostCheck?: React.ReactNode;
  operationError?: string | null;
}) {
  const policy = factoryReviewActions(snapshot, { busy, runPending });
  const canOpenFactory = Boolean(snapshot && onOpenFactory);
  const startupFailed = Boolean(
    runError &&
    runErrorOperation === "start" &&
    !snapshot?.previewUrl &&
    snapshot?.runnable?.startCommand.length,
  );
  return (
    <View testID="factory-review-actions" style={{ gap: 8 }}>
      <Text style={styles.kicker}>NEXT ACTION</Text>
      <RunAppControl
        styles={styles}
        snapshot={snapshot}
        busy={busy}
        runPending={runPending}
        runError={runError}
        onRun={onRun}
        onStopPreview={onStopPreview}
        primaryLabel={startupFailed ? "Retry app startup" : undefined}
        unavailableReason={policy.run.reason ?? undefined}
        showHint={false}
        additionalAction={
          policy.fix.action === null && canOpenFactory ? (
            <SecondaryButton
              styles={styles}
              label="Open Agent Squad"
              disabled={busy || runPending}
              onPress={() => {
                if (!busy && !runPending) onOpenFactory?.();
              }}
            />
          ) : (
            <SecondaryButton
              styles={styles}
              label={policy.fix.label}
              disabled={policy.fix.disabled}
              onPress={() => {
                if (!policy.fix.disabled) onFixIssues();
              }}
            />
          )
        }
      />
      <Muted styles={styles}>Starting the app does not rerun tests or independent review.</Muted>
      {policy.run.disabled && policy.run.reason ? (
        <Muted styles={styles}>{policy.run.reason}</Muted>
      ) : null}
      <Muted styles={styles}>{policy.fix.reason ?? policy.fix.detail}</Muted>
      {hostCheck}
      {operationError ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {operationError}
        </Text>
      ) : null}
    </View>
  );
}

function RunAppControl({
  styles,
  snapshot,
  busy,
  runPending,
  runError,
  onRun,
  onStopPreview,
  additionalAction,
  primaryLabel,
  unavailableReason,
  showHint = true,
}: {
  styles: FloorStyles;
  snapshot: FactorySnapshot | null;
  busy: boolean;
  runPending: boolean;
  runError: string | null;
  onRun: () => void;
  onStopPreview: () => void;
  additionalAction?: React.ReactNode;
  primaryLabel?: string;
  unavailableReason?: string;
  showHint?: boolean;
}) {
  const runnable = snapshot?.runnable;
  const ready = Boolean(runnable?.ready && !runnable?.crashed);
  const previewUrl = snapshot?.previewUrl ?? null;
  const startCommand = runnable?.startCommand ?? [];
  const actionInput = { ready, previewUrl, startCommand };
  const action = runAppAction(actionInput);
  const canStart = canStartApp(actionInput);
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.chipRow}>
        <PrimaryButton
          styles={styles}
          label={runPending ? "Starting…" : (primaryLabel ?? action.label)}
          accessibilityLabel={
            !canStart && !busy && !runPending
              ? `${primaryLabel ?? action.label} — ${unavailableReason ?? action.hint}`
              : undefined
          }
          disabled={busy || runPending || !canStart}
          onPress={() => {
            if (previewUrl) {
              void Linking.openURL(previewUrl);
              return;
            }
            onRun();
          }}
        />
        {previewUrl ? (
          <>
            <SecondaryButton
              styles={styles}
              label={runPending ? "Restarting…" : "Restart app"}
              disabled={busy || runPending}
              onPress={onRun}
            />
            <SecondaryButton
              styles={styles}
              label={runPending ? "Stopping…" : "Stop app"}
              disabled={busy || runPending}
              onPress={onStopPreview}
            />
          </>
        ) : null}
        {additionalAction}
      </View>
      {showHint ? <Muted styles={styles}>{action.hint}</Muted> : null}
      {runError ? (
        <Text accessibilityRole="alert" testID="factory-review-app-error" style={styles.danger}>
          {runError}
        </Text>
      ) : null}
    </View>
  );
}

/** The files the run changed, on the same label rail as the rows above it. */
function OutputChangedFiles({
  styles,
  compact,
  files,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  files: OutputFiles;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [contractOpen, setContractOpen] = useState(false);
  const listed = moreOpen ? [...files.shown, ...files.hidden] : files.shown;
  const more = files.hidden.length + files.unlisted;
  const count =
    files.count > 0
      ? `${String(files.count)} changed`
      : files.contract.length > 0
        ? "Only Factory contract files changed."
        : "No files changed.";
  return (
    <View
      testID="factory-output-files"
      style={{ flexDirection: compact ? "column" : "row", gap: compact ? 2 : 16 }}
    >
      <Text style={[styles.muted, compact ? null : { width: 132 }]}>Files</Text>
      <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 4 }}>
        <Text testID="factory-output-files-count" style={styles.muted}>
          {count}
        </Text>
        {listed.map((file) => (
          <View
            key={file.path}
            testID="factory-output-file"
            style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 8 }}
          >
            <Text selectable style={[styles.body, { flexShrink: 1 }]}>
              {file.path}
            </Text>
            {file.mark ? <Text style={styles.muted}>{file.mark}</Text> : null}
          </View>
        ))}
        {moreOpen && files.unlisted > 0 ? (
          <Muted styles={styles}>
            {`${String(files.unlisted)} more are not listed here. git diff --name-status ${files.range} lists them all.`}
          </Muted>
        ) : null}
        {more > 0 ? (
          <View style={{ alignSelf: "flex-start" }}>
            <QuietLinkButton
              styles={styles}
              testID="factory-output-files-more"
              label={moreOpen ? "Show fewer" : `+${String(more)} more`}
              glyph={moreOpen ? "−" : "+"}
              expanded={moreOpen}
              onPress={() => setMoreOpen(!moreOpen)}
            />
          </View>
        ) : null}
        {files.contract.length > 0 ? (
          <View style={{ alignSelf: "flex-start" }}>
            <QuietLinkButton
              styles={styles}
              testID="factory-output-files-contract"
              label="Factory contract files"
              detail={String(files.contract.length)}
              glyph={contractOpen ? "−" : "+"}
              expanded={contractOpen}
              onPress={() => setContractOpen(!contractOpen)}
            />
          </View>
        ) : null}
        {contractOpen
          ? files.contract.map((relative) => (
              <Text key={relative} selectable style={styles.muted}>
                {relative}
              </Text>
            ))
          : null}
      </View>
    </View>
  );
}

function StepSection({
  styles,
  title,
  steps,
  empty,
}: {
  styles: FloorStyles;
  title: string;
  steps: readonly string[];
  empty: string;
}) {
  const waiting = steps.length === 1 && steps[0]?.startsWith("Waiting for a crash-free prove");
  const sectionTestId = `factory-output-${title.toLowerCase()}`;
  const heading = <Text style={[styles.body, { fontWeight: "500" }]}>{title}</Text>;
  if (steps.length === 0 || waiting) {
    return (
      <View style={{ gap: 6 }} testID={sectionTestId}>
        {heading}
        <Muted styles={styles}>{empty}</Muted>
      </View>
    );
  }
  return (
    <View style={{ gap: 6 }} testID={sectionTestId}>
      {heading}
      {steps.map((step, index) => (
        <Text key={`${title}-${String(index)}`} selectable style={styles.muted}>
          {`${String(index + 1)}. ${step}`}
        </Text>
      ))}
    </View>
  );
}

/** The prototype's quiet header action: text, an optional glyph, a soft fill on hover. */
function QuietButton({
  palette,
  label,
  accessibilityLabel,
  icon,
  tone,
  disabled = false,
  testID,
  onPress,
}: {
  palette: FloorPalette;
  label: string;
  accessibilityLabel?: string;
  icon?: "pulse" | "play" | "heal";
  tone?: "danger";
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const color = tone === "danger" ? (palette.dark ? "#F08A7C" : "#B5473A") : palette.fg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        opacity: disabled ? 0.5 : 1,
        backgroundColor:
          state.pressed || (state as { hovered?: boolean }).hovered ? palette.panel : "transparent",
      })}
      testID={testID}
    >
      {icon === "heal" ? <HealIcon color={color} /> : null}
      {icon === "pulse" || icon === "play" ? (
        <Text style={{ color, fontSize: 12 }}>{icon === "pulse" ? "⌁" : "▶"}</Text>
      ) : null}
      <Text style={{ color, fontSize: 13 }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** One line of the conversation: the Factory speaks plainly, you in a bubble, events small. */
function ThreadMessageView({ palette, message }: { palette: FloorPalette; message: FloorMessage }) {
  if (message.who === "you") {
    return (
      <View
        style={{
          alignSelf: "flex-end",
          maxWidth: "88%",
          backgroundColor: palette.ground,
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: 14,
          borderBottomRightRadius: 4,
        }}
      >
        <Text style={{ color: palette.fg, fontSize: 13.5, lineHeight: 20 }}>{message.text}</Text>
      </View>
    );
  }
  if (message.who === "event") {
    return <Text style={{ color: palette.caption, fontSize: 12 }}>{message.text}</Text>;
  }
  return (
    <Text
      style={{ color: palette.body, fontSize: 13.5, lineHeight: 20, maxWidth: "92%" }}
      numberOfLines={12}
    >
      {message.text}
    </Text>
  );
}

/** A card in the dock: amber when it needs you, the ground color when it only tells you. */
function DockNotice({
  palette,
  title,
  body,
  quiet = false,
  testID,
  children,
}: {
  palette: FloorPalette;
  title?: string;
  body?: string;
  quiet?: boolean;
  testID?: string;
  children?: React.ReactNode;
}) {
  return (
    <View
      accessibilityRole={quiet ? undefined : "alert"}
      style={{
        borderRadius: 14,
        padding: 12,
        gap: 8,
        backgroundColor: quiet ? palette.ground : palette.amberSoft,
      }}
      testID={testID}
    >
      {title ? (
        <Text style={{ color: palette.fg, fontSize: 14, fontWeight: "600" }}>{title}</Text>
      ) : null}
      {body ? (
        <Text style={{ color: palette.body, fontSize: 13, lineHeight: 19 }} numberOfLines={4}>
          {body}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

function AgentSheet({
  styles,
  task,
  snapshot,
  activityRevision,
  stationControl,
  stationProviderOptions,
  stationControlPending,
  stationControlError,
  onStationControl,
  onOpenAgent,
  AgentPermissions,
  onClose,
  theme,
  palette,
  progress,
}: {
  styles: FloorStyles;
  theme: PluginTheme;
  palette: FloorPalette;
  /** The station's Goal, Plan and Progress; read live, so it moves while the sheet is open. */
  progress: StationProgress | undefined;
  task: WatchTask | null;
  snapshot: FactorySnapshot | null;
  activityRevision: number | undefined;
  stationControl: FactoryStationControlState | undefined;
  stationProviderOptions: readonly string[];
  stationControlPending: boolean;
  stationControlError: string | undefined;
  onStationControl: ((intent: StationControlIntent) => Promise<boolean>) | undefined;
  /** Opens the station's own conversation; absent before the station has an agent. */
  onOpenAgent?: () => void;
  AgentPermissions?: PluginHost["AgentPermissions"];
  onClose: () => void;
}) {
  const title = task ? displayNameForTask(task) : "";
  const status = task
    ? taskNeedsPermission(task)
      ? "Needs your permission"
      : labelForFact(task.status)
    : "";
  const host = task ? watchTaskProviderLabel(task) : "";
  const role = task ? roleLineForTask(task) : "";
  const job = task ? jobForRole(task) : "";
  const finding = task ? watchFindingLine(task, snapshot?.runReport) : null;
  return (
    <Modal visible={Boolean(task)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.dim} onPress={onClose} accessibilityLabel="Back (Escape)" />
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {task && !(task.role === "governor" && !task.agentId) ? (
                  <ProviderMark provider={task.provider} color={styles.muted.color!} />
                ) : null}
                <Text style={styles.title}>{title}</Text>
              </View>
              <Text style={styles.muted}>
                {title} · {role} · {host} · {status}
              </Text>
            </View>
            {onOpenAgent ? (
              <GhostButton
                styles={styles}
                label="Open conversation"
                testID="factory-agent-sheet-open"
                onPress={() => {
                  onClose();
                  onOpenAgent();
                }}
              />
            ) : null}
            <GhostButton styles={styles} label="Esc" onPress={onClose} />
          </View>
          <ScrollView style={styles.sheetBody} contentContainerStyle={{ gap: 20 }}>
            {task?.agentId && taskNeedsPermission(task) ? (
              <View testID="factory-station-permissions" style={{ gap: 8 }}>
                <Text style={styles.body}>Needs your permission</Text>
                {!AgentPermissions ? (
                  <Muted styles={styles}>
                    Update this app to review permissions here. Open conversation to respond.
                  </Muted>
                ) : !snapshot?.executionWorkspaceId ||
                  !stationControl ||
                  stationControl.stationId !== task.id ? (
                  <Muted styles={styles}>
                    Waiting to verify this station’s current attempt. Refresh the Factory if this
                    persists.
                  </Muted>
                ) : (
                  <AgentPermissions
                    key={`${task.agentId}:${stationControl.generation}`}
                    agentId={task.agentId}
                    workspaceId={snapshot.executionWorkspaceId}
                    expectedLabels={{
                      [FACTORY_LABEL_FACTORY_ID]: snapshot.factoryId,
                      [FACTORY_LABEL_STATION_ID]: task.id,
                      [FACTORY_LABEL_GENERATION]: String(stationControl.generation),
                    }}
                  />
                )}
              </View>
            ) : null}
            {job && progress ? (
              <StationGoalPlan
                theme={theme}
                styles={styles}
                palette={palette}
                progress={progress}
                roleLabel={role}
                job={job}
              />
            ) : null}
            {finding ? <Muted styles={styles}>{finding}</Muted> : null}
            <Body styles={styles}>{snapshot?.watch.routing.why ?? ""}</Body>
            {task ? (
              <Muted styles={styles}>{handoffForTask(task, snapshot?.watch.tasks ?? [])}</Muted>
            ) : null}
            <Muted styles={styles}>
              Open conversation shows everything this station said and did. Esc goes back to the
              Floor. Use the composer to steer a running station.
            </Muted>
            {task && onStationControl ? (
              <StationControls
                styles={styles}
                task={task}
                control={stationControl}
                activityRevision={activityRevision}
                providerOptions={stationProviderOptions}
                pending={stationControlPending}
                error={stationControlError}
                onControl={onStationControl}
              />
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function ThreadLine({ styles, message }: { styles: FloorStyles; message: ThreadMessage }) {
  if (message.who === "you") {
    return (
      <View style={[styles.msg, styles.youRow]}>
        <Text style={styles.msgWho}>You</Text>
        <View style={styles.bubble}>
          <Text style={styles.bubbleText}>{message.text}</Text>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.msg}>
      <Text style={styles.msgWho}>This thread</Text>
      <Text style={styles.body}>{message.text}</Text>
    </View>
  );
}

function workspaceHint(
  cwd: string,
  packId: string,
  health: FactoryConfigurationHealth | null,
): string {
  const healthBit = health ? ` · ${health}` : "";
  return `${cwd} · ${packId} · type a goal and Send to start — nothing runs until you approve${healthBit}`;
}
