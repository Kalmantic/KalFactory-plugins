import {
  useAgent,
  useRpc,
  useWorkspace,
  type PluginAgentConversationBeforeSubmitInput,
  type PluginAgentConversationProps,
  type PluginTheme,
  type PluginWorkspacePanelProps,
} from "@openkals/plugin";
import { useFactoryDiagnosticsExport } from "../factory-diagnostics-action.client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  FACTORY_PR_WORKSPACE_PANEL_ID,
  FACTORY_WORKSPACE_PANEL_ID,
  factoryTemplateListRpc,
} from "../factory-rpc.shared";
import {
  factoryPanelPrimaryActionTone,
  factorySendBackColor,
  factorySendBackFill,
  factorySendBackLabel,
} from "../factory-visual-signals.shared";
import type { FactoryTemplateCatalogEntry, FactoryTemplateV1 } from "../templates/template.shared";
import {
  factoryIntakeApproveRpc,
  factoryIntakeBuildNowRpc,
  factoryIntakeCaptureRpc,
  factoryIntakeExecutionStrategySelectRpc,
  factoryIntakeGetRpc,
  factoryIntakeProviderPoolRpc,
  factoryIntakeReviewRpc,
  factoryIntakeStationEditRpc,
  factoryIntakeTeamSaveRpc,
  factoryIntakeStandardsRpc,
  factoryIntakeTemplateSelectRpc,
  type FactoryIntakeReadiness,
  type FactoryIntakeExecutionStrategyCapability,
  type FactoryIntakeState,
  type FactoryIntakeStateV2,
} from "./contracts.shared";
import {
  FactoryProposalOverlay,
  type ProposalPoolEntry,
  type ProposalStandardsLink,
  type ProposalStationDraft,
} from "./proposal.client";
import { proposalView } from "./proposal-view.shared";
import { MarkdownText } from "../markdown-text.client";
import {
  executionStrategyChoices,
  executionStrategyForRecommendation,
  executionStrategyLabel,
  type FactoryExecutionStrategyV1,
} from "./team-recommendation.shared";
import { decideCostlyAction, type CostlyConfirmation } from "../costly-action.shared";
import {
  factoryStartFailureCopy,
  type FactoryStartFailureCopy,
} from "../factory-start-failure.shared";
import {
  PROVIDER_CHECKING_BLOCKER,
  ReviewProviderLines,
  type ProviderStartBlocker,
} from "./review-provider-lines.client";
import { briefAssumptionsExcerpt, briefOutcome } from "./brief-review.shared";
import { factoryIntakeReviewDraftSession, isCurrentIntakeReview } from "./review-draft.shared";
import { planningPresentation, planningSteps, isPlanningReviewRace } from "./planning-view.shared";
import {
  buildNowLiveActivity,
  buildNowPresentation,
  canSkipPlanning,
} from "./build-now-view.shared";
import { FactoryPreparingProgress, usePrepareElapsed } from "./preparing-progress.client";
import { factoryNewDraftSession } from "../factory-new-draft.shared";
import { factoryTypography } from "../factory-typography.client";
import type { FactoryModelEffort } from "../contracts.shared";
import { MODEL_EFFORT_CHOICES, MODEL_EFFORT_DESCRIPTION } from "../model-effort.shared";
import {
  compatibleIntakeTemplates,
  templateExecutionSummary,
  templateSelectionRequestKey,
  templateWorkerSummary,
  unavailableIntakeTemplates,
  type IntakeTemplateChoice,
} from "./template-choice.shared";

function factoryPanelForIntake(intake: Pick<FactoryIntakeState, "project">): string {
  return intake.project.kind === "pull_request"
    ? FACTORY_PR_WORKSPACE_PANEL_ID
    : FACTORY_WORKSPACE_PANEL_ID;
}

function createStyles(theme: PluginTheme, compact: boolean) {
  const typography = factoryTypography(theme);
  return {
    screen: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
    header: {
      padding: compact ? 16 : 20,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      gap: 8,
    },
    row: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      flexWrap: "wrap" as const,
      gap: 12,
    },
    title: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(20),
      fontWeight: "600" as const,
    },
    body: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      lineHeight: typography.size(21),
    },
    muted: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(13),
      lineHeight: typography.size(19),
    },
    steps: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      flexWrap: "wrap" as const,
    },
    step: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
    },
    currentStep: { color: theme.colors.foreground, fontWeight: "600" as const },
    planningPrompt: { gap: 4, minHeight: 42 },
    error: {
      ...typography.ui,
      color: factorySendBackColor(theme),
      fontSize: typography.size(14),
      lineHeight: typography.size(21),
    },
    content: { flex: 1, minHeight: 0 },
    providerRow: {
      paddingHorizontal: compact ? 16 : 24,
      paddingVertical: 8,
      gap: 4,
      backgroundColor: theme.colors.surface0,
    },
    providerPrimaryRow: { backgroundColor: factorySendBackFill(theme) },
    providerPrimaryText: { ...typography.ui, color: factorySendBackLabel(theme) },
    providerAttentionText: { ...typography.ui, color: factorySendBackColor(theme) },
    column: {
      padding: compact ? 16 : 24,
      width: "100%" as const,
      maxWidth: 800,
      alignSelf: "center" as const,
      gap: 16,
    },
    input: {
      ...typography.ui,
      minHeight: compact ? 280 : 360,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 0,
      padding: 14,
      textAlignVertical: "top" as const,
      color: theme.colors.foreground,
      backgroundColor: theme.colors.surface1,
      fontSize: typography.size(14),
      lineHeight: typography.size(22),
    },
    button: {
      minHeight: 44,
      paddingHorizontal: 16,
      justifyContent: "center" as const,
      alignItems: "center" as const,
      borderWidth: 0,
      borderRadius: 0,
      backgroundColor: theme.colors.surface1,
    },
    buttonFocused: {
      outlineWidth: 2,
      outlineStyle: "solid" as const,
      outlineColor: theme.colors.foreground,
      outlineOffset: 2,
    },
    primary: { backgroundColor: theme.colors.accent },
    buttonText: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      fontWeight: "500" as const,
    },
    primaryText: { color: theme.colors.accentForeground },
    documents: { padding: 12, borderRadius: 0, backgroundColor: theme.colors.surface1, gap: 4 },
    recommendation: {
      padding: 12,
      borderRadius: 0,
      backgroundColor: theme.colors.surface1,
      gap: 10,
    },
    choice: {
      padding: 12,
      borderWidth: 0,
      borderRadius: 0,
      gap: 4,
      backgroundColor: theme.colors.surface1,
    },
    choiceSelected: {
      borderLeftWidth: 2,
      borderLeftColor: theme.colors.foreground,
    },
    effortRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    station: { gap: 3, paddingTop: 2 },
    handoff: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
      paddingLeft: 2,
    },
    footer: {
      padding: compact ? 16 : 20,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
      gap: 12,
    },
  };
}

type IntakeStyles = ReturnType<typeof createStyles>;

function PlanningProgress({
  styles,
  status,
  reviewOpen = false,
}: {
  styles: IntakeStyles;
  status: FactoryIntakeState["status"];
  reviewOpen?: boolean;
}) {
  return (
    <View
      style={styles.steps}
      accessibilityLabel="Factory planning steps"
      testID="factory-planning-steps"
    >
      {planningSteps(status, reviewOpen).map((step, index) => (
        <Text
          key={step.label}
          accessibilityLabel={`${step.label}: ${step.state}`}
          style={[styles.step, step.state === "current" && styles.currentStep]}
        >
          {index > 0 ? "→  " : ""}
          {step.state === "complete" ? "✓" : index + 1} {step.label}
        </Text>
      ))}
    </View>
  );
}

function Action({
  styles,
  label,
  onPress,
  primary = false,
  disabled = false,
  testID,
  accessibilityLabel,
}: {
  styles: IntakeStyles;
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const emphasized = primary && !disabled;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.button,
        emphasized && styles.primary,
        disabled && { opacity: 0.5 },
        !disabled && "focused" in state && state.focused === true && styles.buttonFocused,
      ]}
    >
      <Text style={[styles.buttonText, emphasized && styles.primaryText]}>{label}</Text>
    </Pressable>
  );
}

function readyReview(
  intake: FactoryIntakeState,
): intake is FactoryIntakeStateV2 & { review: NonNullable<FactoryIntakeStateV2["review"]> } {
  return intake.schemaVersion === 2 && intake.review !== null;
}

function recommendedWorkers(review: NonNullable<FactoryIntakeStateV2["review"]>) {
  return [...review.recommendation.makers, ...review.recommendation.checkers];
}

function ReviewedExecutionStrategy({
  review,
  capability,
  selecting,
  onChoose,
  styles,
}: {
  review: NonNullable<FactoryIntakeStateV2["review"]>;
  capability?: FactoryIntakeExecutionStrategyCapability;
  selecting: boolean;
  onChoose: (strategy: FactoryExecutionStrategyV1) => void;
  styles: IntakeStyles;
}) {
  const selected = executionStrategyForRecommendation(review.recommendation);
  const choices = executionStrategyChoices();
  return (
    <View style={styles.recommendation} accessibilityLabel="Reviewed execution strategy">
      <Text style={styles.body}>Build strategy</Text>
      <Text style={styles.muted}>
        Choose the reviewed run order. Parallel builds require independently scoped Makers and start
        only when this Factory runtime supports them.
      </Text>
      {choices.map((strategy) => {
        const active =
          selected.kind === strategy.kind &&
          selected.requestedWriterConcurrency === strategy.requestedWriterConcurrency;
        return (
          <Pressable
            key={`${strategy.kind}:${strategy.requestedWriterConcurrency}`}
            testID={`factory-execution-strategy-${strategy.requestedWriterConcurrency}`}
            accessibilityRole="radio"
            accessibilityLabel={`Use ${executionStrategyLabel(strategy)}`}
            accessibilityState={{ checked: active, disabled: selecting }}
            disabled={selecting}
            onPress={() => onChoose(strategy)}
            style={[styles.choice, active && styles.choiceSelected, selecting && { opacity: 0.5 }]}
          >
            <Text style={styles.body}>{executionStrategyLabel(strategy)}</Text>
            {strategy.kind === "parallel_modules" ? (
              <Text style={styles.muted}>
                Architecture must prove isolated modules before builders start.
              </Text>
            ) : (
              <Text style={styles.muted}>Maker handoffs stay sequential before checking.</Text>
            )}
          </Pressable>
        );
      })}
      {!capability?.supported && selected.kind === "parallel_modules" ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {capability?.message ??
            "Parallel module builds are not available on this Factory runtime. Use the standard team to start now."}
        </Text>
      ) : null}
    </View>
  );
}

function RecommendedTeam({
  intake,
  styles,
}: {
  intake: FactoryIntakeStateV2 & { review: NonNullable<FactoryIntakeStateV2["review"]> };
  styles: IntakeStyles;
}) {
  const { recommendation } = intake.review;
  const workers = recommendedWorkers(intake.review);
  const executionStrategy = executionStrategyForRecommendation(recommendation);
  const parallel = executionStrategy.kind === "parallel_modules";
  const executionSummary = parallel
    ? [
        "Architecture",
        "Architecture check",
        `${executionStrategy.requestedWriterConcurrency} module Makers`,
        "Integration",
        `${recommendation.checkers.length} reviewed Checker${recommendation.checkers.length === 1 ? "" : "s"}`,
      ].join(" → ")
    : templateExecutionSummary(intake.review.template);
  const [showRationale, setShowRationale] = useState(false);
  const [expandedStations, setExpandedStations] = useState<ReadonlySet<string>>(() => new Set());
  const toggleStation = useCallback((stationId: string) => {
    setExpandedStations((current) => {
      const next = new Set(current);
      if (next.has(stationId)) next.delete(stationId);
      else next.add(stationId);
      return next;
    });
  }, []);

  function Station({
    id,
    title,
    handoff,
    responsibility,
    layers,
  }: {
    id: string;
    title: string;
    handoff: string | null;
    responsibility: string;
    layers?: readonly { origin: string; text: string }[];
  }) {
    const expanded = expandedStations.has(id);
    return (
      <View style={styles.station}>
        {handoff ? <Text style={styles.handoff}>{handoff}</Text> : null}
        <Text style={styles.body}>{title}</Text>
        <Text numberOfLines={expanded ? undefined : 2} style={styles.muted}>
          {responsibility}
        </Text>
        {expanded && layers?.length ? (
          <View style={{ gap: 4 }} testID={`factory-station-layers-${id}`}>
            {layers.map((layer) => (
              <Text key={`${layer.origin}:${layer.text}`} style={styles.muted}>
                {layer.origin} · {layer.text}
              </Text>
            ))}
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "Hide" : "Show"} details for ${title}`}
          accessibilityState={{ expanded }}
          onPress={() => toggleStation(id)}
        >
          <Text style={styles.handoff}>{expanded ? "Hide details" : "Details"}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.recommendation} accessibilityLabel="Recommended Factory team">
      <Text style={styles.body}>
        {parallel
          ? `${executionStrategy.requestedWriterConcurrency} builders in parallel recommended`
          : `${workers.length} sequential worker${workers.length === 1 ? "" : "s"} recommended`}
      </Text>
      <Text style={styles.handoff}>
        {intake.review.template.name} · {executionSummary}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={showRationale ? "Hide why this team" : "Show why this team"}
        accessibilityState={{ expanded: showRationale }}
        onPress={() => setShowRationale((open) => !open)}
      >
        <Text style={styles.handoff}>{showRationale ? "Hide why this team" : "Why this team"}</Text>
      </Pressable>
      {showRationale ? <Text style={styles.muted}>{recommendation.rationale}</Text> : null}
      {recommendation.makers.map((member, index) => (
        <Station
          key={member.id}
          id={member.id}
          title={parallel ? `Maker · ${member.name}` : `Maker ${index + 1} · ${member.name}`}
          handoff={parallel ? null : index > 0 ? "Accepted handoff from the previous Maker" : null}
          responsibility={member.responsibility}
          layers={
            intake.review.template.stations.find((station) => station.name === member.name)
              ?.identity?.charge.layers
          }
        />
      ))}
      {recommendation.checkers.map((member, index) => (
        <Station
          key={member.id}
          id={member.id}
          title={parallel ? `Checker · ${member.name}` : `Checker ${index + 1} · ${member.name}`}
          handoff={
            parallel
              ? null
              : index === 0
                ? "After the Makers complete"
                : "After the previous Checker accepts its handoff"
          }
          responsibility={member.responsibility}
          layers={
            intake.review.template.stations.find((station) => station.name === member.name)
              ?.identity?.charge.layers
          }
        />
      ))}
    </View>
  );
}

function ModelEffortChoice({
  value,
  disabled,
  onChange,
  styles,
}: {
  value: FactoryModelEffort;
  disabled: boolean;
  onChange: (value: FactoryModelEffort) => void;
  styles: IntakeStyles;
}) {
  return (
    <View style={styles.recommendation} accessibilityLabel="Model effort">
      <Text style={styles.body}>Model effort</Text>
      <Text style={styles.muted}>{MODEL_EFFORT_DESCRIPTION}</Text>
      <View style={styles.effortRow}>
        {MODEL_EFFORT_CHOICES.map((choice) => {
          const selected = value === choice.value;
          return (
            <Pressable
              key={choice.value}
              testID={`factory-model-effort-${choice.value}`}
              accessibilityRole="radio"
              accessibilityLabel={choice.label}
              accessibilityState={{ checked: selected, disabled }}
              disabled={disabled}
              onPress={() => onChange(choice.value)}
              style={[
                styles.choice,
                selected && styles.choiceSelected,
                disabled && { opacity: 0.5 },
              ]}
            >
              <Text style={styles.body}>{choice.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function SelectedWorkflow({
  template,
  styles,
}: {
  template: FactoryTemplateV1;
  styles: IntakeStyles;
}) {
  return (
    <View
      testID="factory-selected-template"
      style={styles.recommendation}
      accessibilityLabel="Selected Factory workflow"
    >
      <Text style={styles.body}>Using your selected template</Text>
      <Text style={styles.body}>{template.name}</Text>
      <Text style={styles.handoff}>Chosen by you</Text>
      {template.description ? <Text style={styles.muted}>{template.description}</Text> : null}
      <Text style={styles.muted}>{templateWorkerSummary(template)}</Text>
      <Text style={styles.handoff}>{templateExecutionSummary(template)}</Text>
    </View>
  );
}

function TemplateChoiceCatalog({
  styles,
  entries,
  intake,
  loading,
  selecting,
  onChoose,
}: {
  styles: IntakeStyles;
  entries: readonly FactoryTemplateCatalogEntry[];
  intake: FactoryIntakeStateV2 & { review: NonNullable<FactoryIntakeStateV2["review"]> };
  loading: boolean;
  selecting: boolean;
  onChoose: (choice: IntakeTemplateChoice) => void;
}) {
  const compatible = compatibleIntakeTemplates(entries, intake.project);
  const unavailable = unavailableIntakeTemplates(entries, intake.project);
  const catalogSource =
    intake.review.templateSource?.kind === "catalog" ? intake.review.templateSource : null;
  const usingCatalog = catalogSource !== null;
  return (
    <View
      testID="factory-template-chooser"
      style={styles.recommendation}
      accessibilityLabel="Factory template choices"
    >
      <Text style={styles.body}>Choose a template</Text>
      <Text style={styles.muted}>
        Your brief and saved documents stay with this planning conversation.
      </Text>
      {intake.project.kind !== "pull_request" ? (
        <Pressable
          testID="factory-template-recommended"
          accessibilityRole="radio"
          accessibilityLabel="Use recommended team"
          accessibilityState={{ checked: !usingCatalog, disabled: selecting }}
          disabled={selecting}
          onPress={() => onChoose({ kind: "recommended" })}
          style={[
            styles.choice,
            !usingCatalog && styles.choiceSelected,
            selecting && { opacity: 0.5 },
          ]}
        >
          <Text style={styles.body}>Use recommended team</Text>
          <Text style={styles.muted}>Requirement-driven stations from this brief</Text>
        </Pressable>
      ) : null}
      {loading ? <Text style={styles.muted}>Loading templates…</Text> : null}
      {compatible.map((entry) => {
        const selected =
          usingCatalog &&
          catalogSource.templateId === entry.template.id &&
          catalogSource.revision === entry.template.revision;
        return (
          <Pressable
            testID={`factory-template-${entry.template.id}`}
            key={`${entry.template.id}:${entry.template.revision}`}
            accessibilityRole="radio"
            accessibilityLabel={`Use template ${entry.template.name}`}
            accessibilityState={{ checked: selected, disabled: selecting }}
            disabled={selecting}
            onPress={() => onChoose({ kind: "catalog", template: entry.template })}
            style={[
              styles.choice,
              selected && styles.choiceSelected,
              selecting && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.body}>{entry.template.name}</Text>
            {entry.template.description ? (
              <Text style={styles.muted}>{entry.template.description}</Text>
            ) : null}
            <Text style={styles.muted}>{templateWorkerSummary(entry.template)}</Text>
            <Text style={styles.handoff}>{templateExecutionSummary(entry.template)}</Text>
          </Pressable>
        );
      })}
      {!loading && compatible.length === 0 ? (
        <Text style={styles.muted}>No runnable saved workflows fit this project.</Text>
      ) : null}
      {unavailable.map((entry) => (
        <View
          key={`${entry.template.id}:${entry.template.revision}`}
          testID={`factory-template-unavailable-${entry.template.id}`}
          style={styles.choice}
        >
          <Text style={styles.muted}>{entry.template.name}</Text>
          <Text style={styles.muted}>{entry.previewReason ?? "This workflow is unavailable."}</Text>
        </View>
      ))}
    </View>
  );
}

export function FactoryIntakePanel(props: PluginWorkspacePanelProps) {
  const cwd = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
  const styles = useMemo(
    () => createStyles(props.theme, props.layout.compact),
    [props.theme, props.layout.compact],
  );
  if (!cwd)
    return (
      <View style={styles.header}>
        <Text style={styles.muted}>Loading your project…</Text>
      </View>
    );
  if (!props.host.AgentConversation)
    return (
      <View style={styles.header}>
        <Text style={styles.body}>
          Update KalFactory to open this planning conversation. Your saved brief is unchanged.
        </Text>
      </View>
    );
  return <IntakeSession key={`${props.host.id}:${cwd}`} {...props} cwd={cwd} styles={styles} />;
}

function IntakeSession({
  host,
  workspaceId,
  cwd,
  styles,
  theme,
  layout,
}: PluginWorkspacePanelProps & { cwd: string; styles: IntakeStyles }) {
  const getRpc = useRpc(factoryIntakeGetRpc);
  const captureRpc = useRpc(factoryIntakeCaptureRpc);
  const executionStrategySelectRpc = useRpc(factoryIntakeExecutionStrategySelectRpc);
  const reviewRpc = useRpc(factoryIntakeReviewRpc);
  const templateListRpc = useRpc(factoryTemplateListRpc);
  const templateSelectRpc = useRpc(factoryIntakeTemplateSelectRpc);
  const approveRpc = useRpc(factoryIntakeApproveRpc);
  const buildNowRpc = useRpc(factoryIntakeBuildNowRpc);
  const stationEditRpc = useRpc(factoryIntakeStationEditRpc);
  const providerPoolRpc = useRpc(factoryIntakeProviderPoolRpc);
  const teamSaveRpc = useRpc(factoryIntakeTeamSaveRpc);
  const standardsRpc = useRpc(factoryIntakeStandardsRpc);
  const [buildNowActive, setBuildNowActive] = useState<boolean>();
  const [resumePlanning, setResumePlanning] = useState(false);
  const [intake, setIntake] = useState<FactoryIntakeState | null>(null);
  const [readiness, setReadiness] = useState<FactoryIntakeReadiness>();
  const [executionStrategyCapability, setExecutionStrategyCapability] = useState<
    FactoryIntakeExecutionStrategyCapability | undefined
  >();
  const [submissionPending, setSubmissionPending] = useState(false);
  const [submissionFailed, setSubmissionFailed] = useState(false);
  const [queuedMessageCount, setQueuedMessageCount] = useState(0);
  const [isSending, setIsSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [startFailure, setStartFailure] = useState<FactoryStartFailureCopy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingStart, setPendingStart] = useState<CostlyConfirmation | null>(null);
  const [busy, setBusy] = useState<"review" | "template" | "strategy" | "start" | "build" | null>(
    null,
  );
  const [templateChooserOpen, setTemplateChooserOpen] = useState(false);
  const [proposalPool, setProposalPool] = useState<ProposalPoolEntry[]>([]);
  const [providerReadiness, setProviderReadiness] = useState<{
    key: string;
    blocker: ProviderStartBlocker | null;
  } | null>(null);
  const [proposalSignedOut, setProposalSignedOut] = useState<string[]>([]);
  const [proposalDismissedKey, setProposalDismissedKey] = useState<string | null>(null);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [savedTeamName, setSavedTeamName] = useState<string | null>(null);
  const [proposalStandards, setProposalStandards] = useState<ProposalStandardsLink[]>([]);
  const [templateCatalog, setTemplateCatalog] = useState<FactoryTemplateCatalogEntry[]>([]);
  const [templateCatalogLoading, setTemplateCatalogLoading] = useState(false);
  const [initialDraft] = useState(() => factoryIntakeReviewDraftSession.read(host.id, cwd));
  const [review, setReview] = useState<FactoryIntakeState | null>(initialDraft.review);
  const [reviewOpen, setReviewOpen] = useState(initialDraft.reviewOpen);
  const [approvedGoal, setApprovedGoal] = useState(initialDraft.approvedGoal);
  const [modelEffort, setModelEffort] = useState<FactoryModelEffort>(initialDraft.modelEffort);
  const operation = useRef(0);
  const templateSelectionRequest = useRef<{ key: string; id: string } | null>(null);
  const executionStrategySelectionRequest = useRef<{ key: string; id: string } | null>(null);
  const mutating = useRef(false);
  const mounted = useRef(true);
  const buildRequest = useRef<{ id: string; revision: number } | null>(null);
  const autoOpenedReview = useRef<string | null>(null);
  const openedFactory = useRef<string | null>(null);

  useEffect(() => {
    if (intake?.schemaVersion !== 2 || !intake.buildNow || intake.status !== "started") return;
    if (openedFactory.current === intake.id) return;
    openedFactory.current = intake.id;
    factoryNewDraftSession.completeRequest(host.id, intake.requestId);
    host.openWorkspace(intake.workspaceId, factoryPanelForIntake(intake));
  }, [host, intake]);

  useEffect(() => {
    factoryIntakeReviewDraftSession.write(host.id, cwd, {
      review,
      reviewOpen,
      approvedGoal,
      modelEffort,
    });
  }, [host.id, cwd, review, reviewOpen, approvedGoal, modelEffort]);

  useEffect(() => {
    if (intake?.schemaVersion === 2 && intake.approval?.modelEffort) {
      setModelEffort(intake.approval.modelEffort);
    }
  }, [intake]);

  const reviewStale = Boolean(
    reviewOpen && review && intake && !isCurrentIntakeReview(review, intake),
  );

  // The proposal appears once planning has finished and the brief review is
  // open. It is a decision surface, not another step in the conversation.
  const proposalReview = reviewOpen && review && readyReview(review) ? review : null;
  const proposalKey = proposalReview
    ? `${proposalReview.id}:${proposalReview.review.templateDigest}`
    : null;
  const proposalVisible = Boolean(proposalKey && proposalKey !== proposalDismissedKey);
  const proposal =
    proposalReview && proposalReview.review.recommendation.status === "ready"
      ? proposalView({
          goal: proposalReview.shortGoal ?? proposalReview.title,
          template: proposalReview.review.template,
          recommendation: proposalReview.review.recommendation,
        })
      : null;

  const onProviderReadiness = useCallback((key: string, blocker: ProviderStartBlocker | null) => {
    setProviderReadiness({ key, blocker });
  }, []);
  const readinessKey = intake
    ? `${intake.id}:${intake.revision}:${proposalReview?.review.templateDigest ?? "legacy"}`
    : "";
  const proposalBlocker =
    providerReadiness?.key === readinessKey ? providerReadiness.blocker : PROVIDER_CHECKING_BLOCKER;
  const proposalParallelBlocked = Boolean(
    proposalReview &&
    proposalReview.review.templateSource?.kind !== "catalog" &&
    executionStrategyForRecommendation(proposalReview.review.recommendation).kind ===
      "parallel_modules" &&
    executionStrategyCapability?.supported !== true,
  );
  const proposalStartBlocker = proposalParallelBlocked
    ? (executionStrategyCapability?.message ??
      "Parallel module builds are not available on this Factory runtime.")
    : (proposalBlocker?.reason ?? null);

  useEffect(() => {
    if (!proposalVisible || !proposalReview) return;
    let cancelled = false;
    void (async () => {
      try {
        const pool = await providerPoolRpc({
          cwd: proposalReview.cwd,
          intakeId: proposalReview.id,
        });
        if (cancelled || !mounted.current) return;
        setProposalPool(pool.bindings);
        setProposalSignedOut(pool.signedOutProviders);
      } catch {
        if (!cancelled && mounted.current) setProposalPool([]);
      }
      try {
        const standards = await standardsRpc({
          cwd: proposalReview.cwd,
          intakeId: proposalReview.id,
        });
        if (cancelled || !mounted.current) return;
        setProposalStandards(standards.links);
      } catch {
        if (!cancelled && mounted.current) setProposalStandards([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [proposalKey, proposalReview, proposalVisible, providerPoolRpc, standardsRpc]);

  useEffect(() => {
    if (!intake || !review || review.id === intake.id) return;
    setReview(null);
    setReviewOpen(false);
    setTemplateChooserOpen(false);
    setApprovedGoal("");
    setPendingStart(null);
  }, [intake, review]);

  useEffect(() => {
    if (reviewStale) setPendingStart(null);
  }, [reviewStale]);

  const refresh = useCallback(async () => {
    if (mutating.current) return;
    const ticket = ++operation.current;
    try {
      const result = await getRpc({ cwd });
      if (!mounted.current || ticket !== operation.current) return;
      if (!result.ok) throw new Error(result.message ?? "Could not load this planning session.");
      setIntake(result.intake);
      setBuildNowActive(result.buildNowActive);
      setReadiness(result.readiness);
      setExecutionStrategyCapability(result.executionStrategyCapability);
      setLoadError(null);
    } catch (caught) {
      if (mounted.current && ticket === operation.current) {
        setBuildNowActive(undefined);
        setLoadError(
          caught instanceof Error ? caught.message : "Could not load this planning session.",
        );
      }
    } finally {
      if (mounted.current && ticket === operation.current) setLoading(false);
    }
  }, [cwd, getRpc]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => {
      mounted.current = false;
      ++operation.current;
      clearInterval(timer);
    };
  }, [refresh]);

  const beforeSubmit = useCallback(
    async ({ documents }: PluginAgentConversationBeforeSubmitInput) => {
      if (!intake) throw new Error("The planning session is still loading.");
      if (mutating.current)
        throw new Error("Wait for the current action to finish before sending.");
      if (intake.schemaVersion === 2 && intake.buildNow && intake.buildNow.phase !== "failed")
        throw new Error(
          "Your Factory is being prepared. Continue in Agent Squad to steer it after starting.",
        );
      mutating.current = true;
      ++operation.current;
      setSubmissionPending(true);
      setSubmissionFailed(false);
      setReadiness(undefined);
      setError(null);
      try {
        const result = await captureRpc({ cwd, intakeId: intake.id, documents: [...documents] });
        if (!result.ok || !result.intake)
          throw new Error(
            result.message ?? "Could not save your documents. Your message has not been sent.",
          );
        if (mounted.current) {
          setIntake(result.intake);
          buildRequest.current = null;
          setExecutionStrategyCapability(result.executionStrategyCapability);
          setReview(null);
          setReviewOpen(false);
          setTemplateChooserOpen(false);
          setError(null);
        }
      } finally {
        mutating.current = false;
      }
    },
    [captureRpc, cwd, intake],
  );

  async function skipAndBuild() {
    if (!intake || intake.schemaVersion !== 2 || mutating.current || submissionPending) return;
    if (isSending || queuedMessageCount > 0) {
      host.reportUsage({
        name: "operation.failed",
        properties: {
          surface: "intake",
          component: "factory.intake.retry",
          error_code: "planner_busy",
          recovery_action: "wait",
        },
      });
      setError("Wait for the planning agent to finish before Retry.");
      return;
    }
    mutating.current = true;
    ++operation.current;
    setBusy("build");
    setError(null);
    const receipt = intake.buildNow;
    buildRequest.current ??= {
      id: `build-${intake.id}-${intake.revision}`,
      revision: intake.revision,
    };
    try {
      const result = await buildNowRpc({
        requestId: receipt?.requestId ?? buildRequest.current.id,
        cwd,
        intakeId: intake.id,
        expectedRevision: receipt?.sourceRevision ?? buildRequest.current.revision,
      });
      if (!mounted.current) return;
      if (result.intake) setIntake(result.intake);
      setBuildNowActive(result.buildNowActive);
      if (!result.ok)
        throw new Error(
          result.message ?? "The Factory could not start. Retry here; your answers are saved.",
        );
      setResumePlanning(false);
      setReviewOpen(false);
      setTemplateChooserOpen(false);
    } catch (caught) {
      if (mounted.current)
        setError(
          caught instanceof Error ? caught.message : "The Factory could not start. Retry here.",
        );
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const onInputStateChange = useCallback<
    NonNullable<PluginAgentConversationProps["onInputStateChange"]>
  >(({ queuedMessageCount: count, isSending: sending }) => {
    if (!mounted.current) return;
    ++operation.current;
    setQueuedMessageCount(count);
    setIsSending(sending);
    setReadiness(undefined);
  }, []);

  const onSubmitResult = useCallback<NonNullable<PluginAgentConversationProps["onSubmitResult"]>>(
    (result) => {
      if (!mounted.current) return;
      // A capture may finish before the host sends. Discard any pre-acknowledgment
      // poll; only a fresh status read can make that submitted brief reviewable.
      ++operation.current;
      setReadiness(undefined);
      setSubmissionPending(result === "failed");
      setSubmissionFailed(result === "failed");
    },
    [],
  );

  async function openReview() {
    if (!intake || mutating.current || submissionPending || isSending || queuedMessageCount > 0)
      return;
    mutating.current = true;
    ++operation.current;
    setBusy("review");
    setError(null);
    try {
      const result = await reviewRpc({ cwd, intakeId: intake.id });
      if (!mounted.current) return;
      setReadiness(result.readiness);
      setExecutionStrategyCapability(result.executionStrategyCapability);
      if (!result.ok && isPlanningReviewRace(result.code)) {
        if (result.intake) setIntake(result.intake);
        setReviewOpen(false);
        setError(null);
        return;
      }
      const next = result.intake;
      const ready =
        next &&
        (next.schemaVersion === 2 ? next.review : Boolean(next.briefText && next.briefDigest));
      if (!result.ok || !next || !ready)
        throw new Error(
          result.message ?? "Ask the planner to finish the brief, then review it here.",
        );
      if (!mounted.current) return;
      setIntake(next);
      setExecutionStrategyCapability(result.executionStrategyCapability);
      if (
        next.schemaVersion === 1 &&
        review?.schemaVersion === 1 &&
        review.briefDigest !== next.briefDigest
      )
        setApprovedGoal(next.briefText ?? "");
      if (next.schemaVersion === 1 && review?.schemaVersion !== 1)
        setApprovedGoal(next.briefText ?? "");
      setReview(next);
      setProposalDismissedKey(null);
      setReviewOpen(true);
      setTemplateChooserOpen(false);
    } catch (caught) {
      if (mounted.current)
        setError(caught instanceof Error ? caught.message : "Could not review the brief.");
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  // The brief is ready, so the proposal opens on its own. The user asked for
  // the team to be shaped for them; making them hunt for a review first was
  // the old behaviour.
  useEffect(() => {
    if (!intake || reviewOpen || readiness?.phase !== "ready_for_review") return;
    if (autoOpenedReview.current === intake.id) return;
    autoOpenedReview.current = intake.id;
    void openReview();
  }, [intake, readiness?.phase, reviewOpen]);

  async function openTemplateChooser() {
    if (!review || review.schemaVersion !== 2 || !review.review || mutating.current) return;
    setTemplateChooserOpen(true);
    setTemplateCatalogLoading(true);
    setError(null);
    try {
      const result = await templateListRpc({});
      if (!result.ok) throw new Error(result.message ?? "Could not load saved workflows.");
      if (mounted.current) setTemplateCatalog(result.templates);
    } catch (caught) {
      if (mounted.current)
        setError(caught instanceof Error ? caught.message : "Could not load saved workflows.");
    } finally {
      if (mounted.current) setTemplateCatalogLoading(false);
    }
  }

  async function chooseTemplate(choice: IntakeTemplateChoice) {
    if (!review || review.schemaVersion !== 2 || !review.review || mutating.current) return;
    const key = templateSelectionRequestKey(
      { kind: review.project.kind, intakeId: review.id, revision: review.revision },
      choice,
    );
    if (!templateSelectionRequest.current || templateSelectionRequest.current.key !== key) {
      templateSelectionRequest.current = { key, id: `template_${Date.now().toString(36)}` };
    }
    mutating.current = true;
    ++operation.current;
    setBusy("template");
    setError(null);
    try {
      const result = await templateSelectRpc({
        requestId: templateSelectionRequest.current.id,
        cwd,
        intakeId: review.id,
        expectedRevision: review.revision,
        selection: choice,
      });
      const next = result.intake;
      if (!result.ok || !next || next.schemaVersion !== 2 || !next.review)
        throw new Error(result.message ?? "Could not change the execution workflow.");
      if (!mounted.current) return;
      setIntake(next);
      setExecutionStrategyCapability(result.executionStrategyCapability);
      setReview(next);
      setReviewOpen(true);
      setTemplateChooserOpen(false);
      templateSelectionRequest.current = null;
    } catch (caught) {
      if (mounted.current)
        setError(
          caught instanceof Error ? caught.message : "Could not change the execution workflow.",
        );
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function chooseExecutionStrategy(strategy: FactoryExecutionStrategyV1) {
    if (!review || review.schemaVersion !== 2 || !review.review || mutating.current) return;
    const key = JSON.stringify([review.id, review.revision, strategy]);
    if (
      !executionStrategySelectionRequest.current ||
      executionStrategySelectionRequest.current.key !== key
    ) {
      executionStrategySelectionRequest.current = {
        key,
        id: `strategy_${Date.now().toString(36)}`,
      };
    }
    mutating.current = true;
    ++operation.current;
    setBusy("strategy");
    setError(null);
    try {
      const result = await executionStrategySelectRpc({
        requestId: executionStrategySelectionRequest.current.id,
        cwd,
        intakeId: review.id,
        expectedRevision: review.revision,
        strategy,
      });
      const next = result.intake;
      if (!result.ok || !next || next.schemaVersion !== 2 || !next.review) {
        throw new Error(result.message ?? "Could not change the build strategy.");
      }
      if (!mounted.current) return;
      setIntake(next);
      setExecutionStrategyCapability(result.executionStrategyCapability);
      setReview(next);
      setReviewOpen(true);
      executionStrategySelectionRequest.current = null;
    } catch (caught) {
      if (mounted.current)
        setError(caught instanceof Error ? caught.message : "Could not change the build strategy.");
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  function dismissStartConfirmation() {
    setPendingStart(null);
  }

  function confirmPendingStart() {
    void start(true);
  }

  function recordStartFailure(message: string | null, code: string | null) {
    if (!mounted.current) return;
    setStartFailure(factoryStartFailureCopy({ message, code }));
  }

  async function editStation(stationId: string, draft: ProposalStationDraft) {
    if (!proposalReview || mutating.current) return;
    mutating.current = true;
    setProposalError(null);
    try {
      const result = await stationEditRpc({
        cwd: proposalReview.cwd,
        intakeId: proposalReview.id,
        expectedRevision: proposalReview.revision,
        edit: {
          stationId,
          name: draft.name.trim() || undefined,
          charge: draft.charge.trim() || undefined,
          authority: draft.authority,
          // A model picked in the proposal is the user's decision for this run.
          modelChoice: draft.binding
            ? { mode: "require", binding: draft.binding }
            : { mode: "auto" },
        },
      });
      if (!result.ok || !result.intake) {
        setProposalError(result.message ?? "Could not save that station edit.");
        return;
      }
      if (!mounted.current) return;
      setIntake(result.intake);
      setReview(result.intake);
      setReviewOpen(true);
    } catch (caught) {
      if (mounted.current)
        setProposalError(
          caught instanceof Error ? caught.message : "Could not save that station edit.",
        );
    } finally {
      mutating.current = false;
    }
  }

  async function saveTeam() {
    if (!proposalReview || mutating.current) return;
    setProposalError(null);
    try {
      const result = await teamSaveRpc({
        cwd: proposalReview.cwd,
        intakeId: proposalReview.id,
        expectedRevision: proposalReview.revision,
      });
      if (!result.ok || !result.template) {
        setProposalError(result.message ?? "Could not save this team as a template.");
        return;
      }
      if (mounted.current) setSavedTeamName(result.template.name);
    } catch (caught) {
      if (mounted.current)
        setProposalError(
          caught instanceof Error ? caught.message : "Could not save this team as a template.",
        );
    }
  }

  function backToPlanning() {
    if (mutating.current) return;
    // Background readiness polling must not immediately reopen the proposal.
    autoOpenedReview.current = intake?.id ?? null;
    setTemplateChooserOpen(false);
    setReviewOpen(false);
    dismissStartConfirmation();
  }

  function skipProposal() {
    if (proposalKey) setProposalDismissedKey(proposalKey);
    void start(false);
  }

  async function start(confirmed = false) {
    if (
      reviewOpen &&
      review &&
      intake &&
      intake.status !== "starting" &&
      !isCurrentIntakeReview(review, intake)
    ) {
      setPendingStart(null);
      return;
    }
    const source = intake?.status === "starting" ? intake : review;
    if (!source || mutating.current) return;
    const exactReview = source.schemaVersion === 2 ? source.review : null;
    if (
      exactReview &&
      exactReview.templateSource?.kind !== "catalog" &&
      executionStrategyForRecommendation(exactReview.recommendation).kind === "parallel_modules" &&
      executionStrategyCapability?.supported !== true
    ) {
      setError(
        executionStrategyCapability?.message ??
          "Parallel module builds are not available on this Factory runtime. Use the standard team to start now.",
      );
      return;
    }
    if (!confirmed) {
      const recommendation = exactReview?.recommendation;
      const stationCount =
        recommendation && "makers" in recommendation && "checkers" in recommendation
          ? recommendation.makers.length + recommendation.checkers.length
          : null;
      const decision = decideCostlyAction({
        kind: "start_factory",
        hostName: cwd || "This host",
        stationCount,
        costWarning: false,
        externalEffect: null,
        interruptsRunningWork: false,
        alreadyApproved: false,
      });
      if (decision.required) {
        setPendingStart(decision);
        return;
      }
    }
    setPendingStart(null);
    mutating.current = true;
    ++operation.current;
    setBusy("start");
    setError(null);
    setStartFailure(null);
    try {
      if (source.schemaVersion === 2) {
        const exact = source.review;
        const approval = source.approval;
        if (!exact && !approval)
          throw new Error("Review the current brief before starting the Factory.");
        const result = await approveRpc({
          schemaVersion: 2,
          cwd,
          intakeId: source.id,
          expectedRevision: approval?.sourceRevision ?? exact!.sourceRevision,
          briefDigest: approval?.briefDigest ?? exact!.briefDigest,
          recommendationDigest: approval?.recommendationDigest ?? exact!.recommendationDigest,
          templateDigest: approval?.templateDigest ?? exact!.templateDigest,
          modelEffort: approval?.modelEffort ?? modelEffort,
        });
        if (!result.ok || !result.workspaceId) {
          recordStartFailure(result.message, result.code);
          return;
        }
        host.openWorkspace(result.workspaceId, factoryPanelForIntake(source));
      } else {
        const approval = source.approval;
        const briefDigest = approval?.briefDigest ?? source.briefDigest;
        const goal = approval?.approvedGoal ?? approvedGoal.trim();
        if (!briefDigest || !goal)
          throw new Error("Review the current brief before starting the Factory.");
        const result = await approveRpc({
          cwd,
          intakeId: source.id,
          expectedRevision: approval?.sourceRevision ?? source.revision,
          briefDigest,
          approvedGoal: goal,
        });
        if (!result.ok || !result.workspaceId) {
          recordStartFailure(result.message, result.code);
          return;
        }
        host.openWorkspace(result.workspaceId, factoryPanelForIntake(source));
      }
    } catch (caught) {
      recordStartFailure(caught instanceof Error ? caught.message : null, null);
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const preparingNow =
    busy === "build" ||
    (intake?.schemaVersion === 2 &&
      intake.buildNow != null &&
      intake.buildNow.phase !== "failed" &&
      intake.buildNow.phase !== "started");
  const prepareElapsed = usePrepareElapsed(preparingNow);

  if (busy === "build" && !(intake?.schemaVersion === 2 && intake.buildNow)) {
    const progress = buildNowPresentation({ phase: "finalizing", active: true });
    return (
      <View style={styles.screen} testID="factory-build-now-progress">
        <View style={styles.header}>
          <FactoryPreparingProgress
            theme={theme}
            title={progress.title}
            message={progress.message}
            activity={buildNowLiveActivity({
              phase: "finalizing",
              active: true,
              elapsedSeconds: prepareElapsed,
            })}
            elapsedSeconds={prepareElapsed}
            working={progress.working}
            stages={progress.stages}
            testID="factory-just-build-progress"
          />
        </View>
      </View>
    );
  }

  if (
    intake?.schemaVersion === 2 &&
    intake.buildNow &&
    !(
      resumePlanning &&
      intake.buildNow.phase === "failed" &&
      intake.status !== "starting" &&
      intake.plannerAgentId
    )
  )
    return (
      <BuildNowStatus
        theme={theme}
        styles={styles}
        intake={intake}
        active={buildNowActive}
        elapsedSeconds={prepareElapsed}
        error={error || loadError}
        disconnected={Boolean(loadError)}
        busy={Boolean(busy)}
        onRefresh={() => void refresh()}
        onRetry={() => void skipAndBuild()}
        onOpen={() => host.openWorkspace(workspaceId, factoryPanelForIntake(intake))}
        onPlan={() => setResumePlanning(true)}
      />
    );
  if (!intake?.plannerAgentId)
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <Text style={styles.title}>Plan your Factory</Text>
          <Text style={loadError ? styles.error : styles.body}>
            {loadError ??
              (loading
                ? "Opening your planning conversation…"
                : "No planning session is saved for this project. Start from New Factory to choose a project.")}
          </Text>
          {!loading && <Action styles={styles} label="Retry" onPress={() => void refresh()} />}
        </View>
      </View>
    );
  if (intake.status === "started" || intake.status === "starting")
    return (
      <StartStatus
        styles={styles}
        intake={intake}
        startFailure={startFailure}
        error={error || loadError}
        busy={busy}
        onOpen={() => host.openWorkspace(workspaceId, factoryPanelForIntake(intake))}
        onRetry={() => void start()}
      />
    );
  return (
    <>
      <PlanningView
        theme={theme}
        host={host}
        styles={styles}
        intake={intake}
        reviewedIntake={review}
        reviewOpen={reviewOpen}
        reviewStale={reviewStale}
        busy={busy}
        error={error || loadError}
        readiness={readiness}
        inputBusy={submissionPending || isSending || queuedMessageCount > 0}
        submissionFailed={submissionFailed}
        onInputStateChange={onInputStateChange}
        onSubmitResult={onSubmitResult}
        approvedGoal={approvedGoal}
        onGoal={setApprovedGoal}
        beforeSubmit={beforeSubmit}
        onReview={() => void openReview()}
        onBuildNow={() => void skipAndBuild()}
        onBack={backToPlanning}
        onStart={() => void start()}
        startFailure={startFailure}
        pendingStart={pendingStart}
        onDismissStart={dismissStartConfirmation}
        onConfirmStart={confirmPendingStart}
        executionStrategyCapability={executionStrategyCapability}
        onChooseExecutionStrategy={(strategy) => void chooseExecutionStrategy(strategy)}
        templateChooserOpen={templateChooserOpen}
        templateCatalog={templateCatalog}
        templateCatalogLoading={templateCatalogLoading}
        onChangeTemplate={() => void openTemplateChooser()}
        onCloseTemplateChooser={() => setTemplateChooserOpen(false)}
        onChooseTemplate={(choice) => void chooseTemplate(choice)}
        modelEffort={modelEffort}
        onModelEffort={setModelEffort}
        readinessKey={readinessKey}
        providerReadiness={providerReadiness}
        onProviderReadiness={onProviderReadiness}
        proposalVisible={proposalVisible}
      />
      {proposal && proposalVisible ? (
        <FactoryProposalOverlay
          visible
          theme={theme}
          compact={layout.compact}
          view={proposal}
          pool={proposalPool}
          signedOutProviders={proposalSignedOut}
          standards={proposalStandards}
          busy={busy === "start"}
          blocked={proposalStartBlocker}
          error={proposalError}
          onStart={() => void start()}
          onSkip={() => void skipProposal()}
          onBack={backToPlanning}
          onEditDraft={(stationId, draft) => void editStation(stationId, draft)}
          onSaveTeam={() => void saveTeam()}
          savedTeamName={savedTeamName}
          pendingStart={pendingStart}
          onConfirmStart={confirmPendingStart}
          onDismissStart={dismissStartConfirmation}
        />
      ) : null}
    </>
  );
}

function BuildNowStatus({
  theme,
  styles,
  intake,
  active,
  elapsedSeconds,
  error,
  disconnected,
  busy,
  onRefresh,
  onRetry,
  onOpen,
  onPlan,
}: {
  theme: PluginTheme;
  styles: IntakeStyles;
  intake: FactoryIntakeStateV2;
  active?: boolean;
  elapsedSeconds: number;
  error: string | null;
  disconnected: boolean;
  busy: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  onOpen: () => void;
  onPlan: () => void;
}) {
  const plannerStatus = useAgent(intake.plannerAgentId ?? "", (agent) => agent.status);
  const progress = buildNowPresentation({
    phase: intake.buildNow!.phase,
    active,
    message: intake.buildNow!.message,
  });
  const activity = buildNowLiveActivity({
    phase: intake.buildNow!.phase,
    active,
    message: intake.buildNow!.message,
    plannerStatus,
    elapsedSeconds,
    hasReview: Boolean(intake.review),
  });
  return (
    <View style={styles.screen} testID="factory-build-now-progress">
      <View style={styles.header} accessibilityLiveRegion="polite">
        <FactoryPreparingProgress
          theme={theme}
          title={progress.title}
          message={progress.message}
          activity={activity}
          elapsedSeconds={elapsedSeconds}
          working={progress.working}
          stages={progress.stages}
          testID="factory-prepare-status"
        >
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          {disconnected ? (
            <Action styles={styles} label="Check connection" disabled={busy} onPress={onRefresh} />
          ) : null}
          {progress.canRetry ? (
            <Action
              styles={styles}
              label={busy ? "Retrying…" : "Retry Factory start"}
              disabled={busy}
              primary
              onPress={onRetry}
            />
          ) : null}
          {intake.buildNow?.phase === "failed" &&
          intake.status !== "starting" &&
          intake.plannerAgentId ? (
            <Action styles={styles} label="Back to planning" disabled={busy} onPress={onPlan} />
          ) : null}
          {intake.status === "started" ? (
            <Action styles={styles} label="Open Agent Squad" onPress={onOpen} />
          ) : null}
        </FactoryPreparingProgress>
      </View>
      <ScrollView style={styles.content} contentContainerStyle={styles.column}>
        {/* The goal once; the folder is in the workspace header and the name repeats the goal. */}
        <Text style={styles.body}>
          {intake.review?.recommendation.intent?.originalGoal ??
            intake.shortGoal ??
            "Using your current planning conversation"}
        </Text>
        {intake.stagedDocuments.length > 0 ? (
          <Text style={styles.muted}>
            {intake.stagedDocuments.length === 1
              ? "1 document included."
              : `${intake.stagedDocuments.length} documents included.`}
          </Text>
        ) : null}
        {intake.review ? (
          <MarkdownText
            theme={theme}
            source={briefAssumptionsExcerpt(intake.review.briefText) ?? ""}
            textStyle={styles.muted}
            density="compact"
          />
        ) : null}
        <Text style={styles.muted}>Nothing is purchased, deployed or published.</Text>
      </ScrollView>
    </View>
  );
}

function StartStatus({
  styles,
  intake,
  startFailure,
  error,
  busy,
  onOpen,
  onRetry,
}: {
  startFailure: FactoryStartFailureCopy | null;
  styles: IntakeStyles;
  intake: FactoryIntakeState;
  error: string | null;
  busy: "review" | "template" | "strategy" | "start" | "build" | null;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const started = intake.status === "started";
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <PlanningProgress styles={styles} status={intake.status} />
        <Text style={styles.title}>
          {started ? "Your Factory is ready" : "Finish starting your Factory"}
        </Text>
        <Text style={styles.body}>
          {started
            ? "Continue in Agent Squad to monitor your run."
            : (startFailure?.reason ??
              "Your approval is saved. Retry to start with the same review.")}
        </Text>
        {started ? (
          <Action styles={styles} label="Open Factory" primary onPress={onOpen} />
        ) : (
          <Action
            styles={styles}
            label={busy ? "Starting Factory…" : "Retry start"}
            disabled={Boolean(busy)}
            primary
            onPress={onRetry}
          />
        )}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function PlanningView({
  theme,
  host,
  styles,
  intake,
  reviewedIntake,
  reviewOpen,
  reviewStale,
  busy,
  error,
  readiness,
  inputBusy,
  submissionFailed,
  onInputStateChange,
  onSubmitResult,
  approvedGoal,
  onGoal,
  beforeSubmit,
  onReview,
  onBuildNow,
  onBack,
  onStart,
  startFailure,
  pendingStart,
  onDismissStart,
  onConfirmStart,
  executionStrategyCapability,
  onChooseExecutionStrategy,
  templateChooserOpen,
  templateCatalog,
  templateCatalogLoading,
  onChangeTemplate,
  onCloseTemplateChooser,
  onChooseTemplate,
  modelEffort,
  onModelEffort,
  readinessKey,
  providerReadiness,
  onProviderReadiness,
  proposalVisible,
}: {
  theme: PluginTheme;
  host: PluginWorkspacePanelProps["host"];
  styles: IntakeStyles;
  intake: FactoryIntakeState;
  reviewedIntake: FactoryIntakeState | null;
  reviewOpen: boolean;
  reviewStale: boolean;
  busy: "review" | "template" | "strategy" | "start" | "build" | null;
  error: string | null;
  readiness?: FactoryIntakeReadiness;
  inputBusy: boolean;
  submissionFailed: boolean;
  onInputStateChange: NonNullable<PluginAgentConversationProps["onInputStateChange"]>;
  onSubmitResult: NonNullable<PluginAgentConversationProps["onSubmitResult"]>;
  approvedGoal: string;
  onGoal: (value: string) => void;
  beforeSubmit: (input: PluginAgentConversationBeforeSubmitInput) => Promise<void>;
  onReview: () => void;
  onBuildNow: () => void;
  onBack: () => void;
  onStart: () => void;
  startFailure: FactoryStartFailureCopy | null;
  pendingStart: CostlyConfirmation | null;
  onDismissStart: () => void;
  onConfirmStart: () => void;
  executionStrategyCapability?: FactoryIntakeExecutionStrategyCapability;
  onChooseExecutionStrategy: (strategy: FactoryExecutionStrategyV1) => void;
  templateChooserOpen: boolean;
  templateCatalog: readonly FactoryTemplateCatalogEntry[];
  templateCatalogLoading: boolean;
  onChangeTemplate: () => void;
  onCloseTemplateChooser: () => void;
  onChooseTemplate: (choice: IntakeTemplateChoice) => void;
  modelEffort: FactoryModelEffort;
  onModelEffort: (value: FactoryModelEffort) => void;
  readinessKey: string;
  providerReadiness: { key: string; blocker: ProviderStartBlocker | null } | null;
  onProviderReadiness: (key: string, blocker: ProviderStartBlocker | null) => void;
  proposalVisible: boolean;
}) {
  const diagnostics = useFactoryDiagnosticsExport(intake.cwd);
  const status = useAgent(intake.plannerAgentId!, (agent) => agent.status);
  const AgentConversation = host.AgentConversation!;
  const pluginOwnsPrimaryAction = factoryPanelPrimaryActionTone(host) === "accent";
  const openProviderSetup = (host as { openProviderSetup?: (providerId: string | null) => void })
    .openProviderSetup;
  const idle = status === "idle";
  const presentation = planningPresentation({
    readiness,
    agentStatus: status,
    inputBusy,
    submissionFailed,
    canBuildNow: intake.schemaVersion === 2,
  });
  const [showFullBrief, setShowFullBrief] = useState(false);
  const [showAssumptions, setShowAssumptions] = useState(false);
  const shown = reviewStale && reviewedIntake ? reviewedIntake : intake;
  const v2Review = reviewOpen && readyReview(shown) ? shown : null;
  const v1Review = reviewOpen && shown.schemaVersion === 1;
  const providerBlocker =
    providerReadiness?.key === readinessKey ? providerReadiness.blocker : PROVIDER_CHECKING_BLOCKER;
  const assumptions = v2Review ? briefAssumptionsExcerpt(v2Review.review.briefText) : null;
  const parallelStartBlocked =
    v2Review !== null &&
    v2Review.review.templateSource?.kind !== "catalog" &&
    executionStrategyForRecommendation(v2Review.review.recommendation).kind ===
      "parallel_modules" &&
    executionStrategyCapability?.supported !== true;
  return (
    <View style={styles.screen} testID="factory-planning">
      <View style={styles.header}>
        <View style={styles.row}>
          <Text style={styles.title}>
            {reviewOpen
              ? "Review your brief"
              : intake.project.kind === "pull_request"
                ? "Review this PR with PM"
                : "Plan your Factory"}
          </Text>
          {!reviewOpen && (
            <Action
              styles={styles}
              label={busy === "review" ? "Opening brief…" : "Review brief"}
              primary={pluginOwnsPrimaryAction}
              disabled={Boolean(busy) || !presentation.canReview}
              onPress={onReview}
            />
          )}
        </View>
        <PlanningProgress styles={styles} status={intake.status} reviewOpen={reviewOpen} />
        {reviewOpen ? (
          <Text style={styles.muted}>
            {v2Review
              ? "The brief and execution workflow are fixed for this review. Return to chat to change the brief."
              : "Legacy brief: edit it here before starting."}
          </Text>
        ) : null}
        {!reviewOpen && (
          <View
            style={styles.planningPrompt}
            accessibilityLiveRegion="polite"
            testID={`factory-planning-phase-${presentation.phase}`}
          >
            {presentation.question ? (
              // One line: the conversation below carries the full question.
              <Text
                accessibilityLabel="Current planning question"
                style={styles.body}
                numberOfLines={1}
              >
                {presentation.question}
              </Text>
            ) : null}
            <Text style={presentation.phase === "unavailable" ? styles.error : styles.muted}>
              {presentation.message}
            </Text>
            {presentation.phase === "unavailable" ? (
              // Planning failed before any Factory exists: this is the only place to report it.
              <View style={styles.row}>
                <Action
                  styles={styles}
                  label={diagnostics.busy ? "Packaging…" : "Run diagnostics"}
                  disabled={diagnostics.busy}
                  testID="factory-planning-diagnostics"
                  onPress={() => void diagnostics.run(null)}
                />
                {diagnostics.note ? <Text style={styles.muted}>{diagnostics.note}</Text> : null}
              </View>
            ) : null}
          </View>
        )}
        {!reviewOpen && intake.schemaVersion === 2 && intake.project.kind !== "pull_request" ? (
          <View style={styles.row}>
            <Text style={styles.muted}>
              Keep the answers and files already shared. Assume the rest; build locally.
            </Text>
            <Action
              styles={styles}
              label={
                busy === "build" ? "Creating your Factory…" : "Skip remaining questions and build"
              }
              disabled={
                !canSkipPlanning({
                  agentStatus: status,
                  inputBusy,
                  submissionFailed,
                  busy: Boolean(busy),
                })
              }
              testID="factory-skip-and-build"
              onPress={onBuildNow}
            />
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </View>
      {reviewOpen ? (
        <>
          <ScrollView
            style={styles.content}
            contentContainerStyle={styles.column}
            keyboardShouldPersistTaps="handled"
          >
            <Text accessibilityLabel="Approved Factory title" style={styles.body}>
              {shown.name}
            </Text>
            {v2Review ? (
              <View style={styles.recommendation}>
                <View accessibilityLabel="Approved Factory outcome">
                  <MarkdownText
                    theme={theme}
                    source={briefOutcome(v2Review.review.briefText) ?? "Outcome unavailable"}
                    textStyle={styles.body}
                    density="compact"
                  />
                </View>
                <Text style={styles.muted}>
                  Start uses the full approved brief. Return to conversation to change it.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showFullBrief ? "Hide full brief" : "Show full brief"}
                  onPress={() => setShowFullBrief((open) => !open)}
                >
                  <Text style={styles.body}>
                    {showFullBrief ? "Hide full brief" : "Full brief"}
                  </Text>
                </Pressable>
                {showFullBrief ? (
                  <View accessibilityLabel="Approved Factory brief">
                    <MarkdownText
                      theme={theme}
                      source={v2Review.review.briefText}
                      textStyle={styles.muted}
                      density="compact"
                    />
                  </View>
                ) : null}
              </View>
            ) : (
              <TextInput
                accessibilityLabel="Approved Factory brief"
                multiline
                value={approvedGoal}
                onChangeText={onGoal}
                editable={!busy}
                style={styles.input}
              />
            )}
            {assumptions ? (
              <View style={styles.recommendation} accessibilityLabel="Assumptions and delivery">
                <Text style={styles.body}>Assumptions & delivery</Text>
                {showAssumptions ? (
                  <MarkdownText
                    theme={theme}
                    source={assumptions}
                    textStyle={styles.muted}
                    density="compact"
                  />
                ) : (
                  <MarkdownText
                    theme={theme}
                    source={assumptions}
                    textStyle={styles.muted}
                    density="compact"
                    maxBlocks={2}
                  />
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showAssumptions
                      ? "Hide assumptions and delivery"
                      : "Show assumptions and delivery"
                  }
                  accessibilityState={{ expanded: showAssumptions }}
                  onPress={() => setShowAssumptions((open) => !open)}
                >
                  <Text style={styles.handoff}>{showAssumptions ? "Hide details" : "Details"}</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={styles.documents}>
              <Text style={styles.body}>
                {shown.stagedDocuments.length
                  ? `${shown.stagedDocuments.length} saved document${shown.stagedDocuments.length === 1 ? "" : "s"} included`
                  : "No documents attached"}
              </Text>
              {shown.stagedDocuments.map((document) => (
                <Text key={document.id} style={styles.muted}>
                  {document.fileName}
                </Text>
              ))}
              <Text style={styles.muted}>
                Documents carry into the build. Conversation context should be captured in this
                brief.
              </Text>
            </View>
            {v2Review ? (
              <View style={styles.row}>
                <View>
                  <Text style={styles.body}>Factory template</Text>
                  <Text style={styles.muted}>
                    Keep the recommendation or choose another workflow. Your brief and files stay.
                  </Text>
                </View>
                <Action
                  styles={styles}
                  label="Choose a different template"
                  disabled={Boolean(busy) || inputBusy || templateChooserOpen}
                  onPress={onChangeTemplate}
                  testID="factory-template-change"
                />
              </View>
            ) : null}
            {v2Review && v2Review.review.templateSource?.kind !== "catalog" ? (
              <ReviewedExecutionStrategy
                review={v2Review.review}
                capability={executionStrategyCapability}
                selecting={busy === "strategy"}
                onChoose={onChooseExecutionStrategy}
                styles={styles}
              />
            ) : null}
            {v2Review && templateChooserOpen ? (
              <>
                <TemplateChoiceCatalog
                  styles={styles}
                  entries={templateCatalog}
                  intake={v2Review}
                  loading={templateCatalogLoading}
                  selecting={busy === "template"}
                  onChoose={onChooseTemplate}
                />
                <Action
                  styles={styles}
                  label="Keep current workflow"
                  disabled={busy === "template"}
                  onPress={onCloseTemplateChooser}
                />
              </>
            ) : v2Review?.review.templateSource?.kind === "catalog" ? (
              <SelectedWorkflow template={v2Review.review.template} styles={styles} />
            ) : v2Review ? (
              <RecommendedTeam intake={v2Review} styles={styles} />
            ) : null}
            {v2Review ? (
              <ModelEffortChoice
                value={modelEffort}
                disabled={Boolean(busy) || inputBusy}
                onChange={onModelEffort}
                styles={styles}
              />
            ) : null}
          </ScrollView>
          <ReviewProviderLines
            cwd={intake.cwd}
            intakeId={intake.id}
            readinessKey={readinessKey}
            host={host}
            styles={styles}
            onBlocked={onProviderReadiness}
          />
          <View style={[styles.footer, styles.row]}>
            <Action
              styles={styles}
              label="Back to conversation"
              disabled={Boolean(busy)}
              onPress={onBack}
            />
            {pendingStart && !proposalVisible ? (
              <View style={styles.content}>
                <Text style={styles.body}>{pendingStart.title}</Text>
                <Text style={styles.muted}>Host: {pendingStart.hostName}</Text>
                <Text style={styles.muted}>{pendingStart.estimate}</Text>
                <Text style={styles.muted}>{pendingStart.cancelBehavior}</Text>
                <Action styles={styles} label="Cancel" onPress={onDismissStart} />
                <Action
                  styles={styles}
                  label={pendingStart.confirmLabel ?? "Start Factory"}
                  primary
                  onPress={onConfirmStart}
                />
              </View>
            ) : null}
            {startFailure ? (
              <View accessibilityRole="alert" testID="factory-review-start-failure">
                <Text style={styles.error}>{startFailure.title}</Text>
                <Text style={styles.muted}>{startFailure.reason}</Text>
                <Text style={styles.muted}>{startFailure.preserved}</Text>
              </View>
            ) : null}
            {reviewStale ? (
              <View accessibilityLiveRegion="polite">
                <Text accessibilityRole="alert" style={styles.muted}>
                  Review the latest brief before starting
                </Text>
                <Action
                  styles={styles}
                  label="Review brief"
                  disabled={Boolean(busy) || inputBusy}
                  onPress={onReview}
                />
              </View>
            ) : null}
            {providerBlocker && !reviewStale && !busy && !pendingStart ? (
              <View style={{ gap: 8, width: "100%" }} testID="factory-start-provider-blocker">
                <Text style={styles.muted}>{providerBlocker.reason}</Text>
                {providerBlocker.actionLabel && typeof openProviderSetup === "function" ? (
                  <Action
                    styles={styles}
                    label={providerBlocker.actionLabel}
                    testID="factory-start-choose-provider"
                    onPress={() => openProviderSetup(providerBlocker.providerId)}
                  />
                ) : providerBlocker.actionLabel ? (
                  <Text style={styles.muted}>Open Settings → Providers on this host.</Text>
                ) : null}
              </View>
            ) : null}
            <Action
              styles={styles}
              label={busy === "start" ? "Starting Factory…" : "Start Factory"}
              accessibilityLabel={
                reviewStale
                  ? "Start Factory. Review the latest brief before starting"
                  : providerBlocker
                    ? `Start Factory. ${providerBlocker.reason}`
                    : undefined
              }
              primary={!proposalVisible}
              disabled={
                Boolean(busy) ||
                Boolean(pendingStart) ||
                inputBusy ||
                templateChooserOpen ||
                !idle ||
                reviewStale ||
                (v1Review && !approvedGoal.trim()) ||
                (shown.schemaVersion === 2 && !v2Review) ||
                parallelStartBlocked ||
                Boolean(providerBlocker)
              }
              onPress={onStart}
            />
          </View>
        </>
      ) : null}
      <View style={[styles.content, reviewOpen && { display: "none" }]}>
        <AgentConversation
          agentId={intake.plannerAgentId!}
          beforeSubmit={beforeSubmit}
          onInputStateChange={onInputStateChange}
          onSubmitResult={onSubmitResult}
        />
      </View>
    </View>
  );
}
