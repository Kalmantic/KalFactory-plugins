import type { PluginTheme } from "@openkals/plugin";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  aidaCoverageCaveat,
  aidaCoverageLabel,
  type FactoryAidaState,
} from "./factory-aida.shared";
import {
  bottleneckInspector,
  type InspectorAidaCheck,
  type InspectorControl,
  type InspectorRow,
  type InspectorSection,
  type InspectorSkill,
  type InspectorTab,
  type InspectorTabId,
  type InspectorTone,
} from "./projections/bottleneck-inspector.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type { StationPlan } from "./projections/station-plan.shared";
import { factoryTypography } from "./factory-typography.client";
import { factoryStatusColor } from "./factory-visual-signals.shared";

const sourceLabels = { claude: "Claude Code", codex: "Codex", cursor: "Cursor" };

const TONE_MARK: Record<InspectorTone, string> = {
  good: "✓",
  attention: "•",
  problem: "!",
  neutral: "·",
};

function elapsedEstimate(milliseconds: number): string {
  if (milliseconds < 60_000) return `${String(Math.round(milliseconds / 1000))} sec`;
  if (milliseconds < 3_600_000) return `${String(Math.round(milliseconds / 60_000))} min`;
  return `${String(Math.round((milliseconds / 3_600_000) * 10) / 10)} hr`;
}

const hidden = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

/** Tab marks drawn from plain Views: plugin client modules cannot import an icon set. */
function InspectorTabIcon({ id, color }: { id: InspectorTabId; color: string }) {
  const line = { position: "absolute", backgroundColor: color } as const;
  const outline = { position: "absolute", borderWidth: 1.5, borderColor: color } as const;
  return (
    <View {...hidden} style={{ width: 16, height: 16 }}>
      {id === "repo" ? (
        // A folder: the body and its tab.
        <>
          <View style={[outline, { left: 1, top: 4, width: 14, height: 10, borderRadius: 2 }]} />
          <View style={[line, { left: 1, top: 2, width: 6, height: 3, borderRadius: 1 }]} />
        </>
      ) : null}
      {id === "held" ? (
        // A no-entry mark: a ring with a bar.
        <>
          <View style={[outline, { left: 1, top: 1, width: 14, height: 14, borderRadius: 7 }]} />
          <View style={[line, { left: 4, top: 7, width: 8, height: 2, borderRadius: 1 }]} />
        </>
      ) : null}
      {id === "evals" ? (
        // A target: two rings and a centre.
        <>
          <View style={[outline, { left: 1, top: 1, width: 14, height: 14, borderRadius: 7 }]} />
          <View
            style={[outline, { left: 4.5, top: 4.5, width: 7, height: 7, borderRadius: 3.5 }]}
          />
          <View style={[line, { left: 7, top: 7, width: 2, height: 2, borderRadius: 1 }]} />
        </>
      ) : null}
      {id === "models" ? (
        // A chip: a core with pins on two sides.
        <>
          <View style={[outline, { left: 3, top: 3, width: 10, height: 10, borderRadius: 2 }]} />
          {[5, 9].map((top) => (
            <View key={`l${String(top)}`} style={[line, { left: 0, top, width: 3, height: 1.5 }]} />
          ))}
          {[5, 9].map((top) => (
            <View
              key={`r${String(top)}`}
              style={[line, { left: 13, top, width: 3, height: 1.5 }]}
            />
          ))}
        </>
      ) : null}
    </View>
  );
}

function InspectorDisclosure({
  theme,
  compact,
  expanded,
  label,
  title,
  testID,
  onPress,
}: {
  theme: PluginTheme;
  compact: boolean;
  expanded: boolean;
  label: string;
  title: string;
  testID: string;
  onPress: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const typography = factoryTypography(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      testID={testID}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        alignSelf: "flex-start",
        borderRadius: 8,
        minHeight: compact ? 44 : 32,
        justifyContent: "center",
        paddingHorizontal: 0,
        paddingVertical: 4,
        outlineWidth: focused ? 2 : 0,
        outlineColor: theme.colors.foreground,
        outlineOffset: 2,
        outlineStyle: "solid",
      }}
    >
      <Text
        style={{
          ...typography.ui,
          color: theme.colors.foregroundMuted,
          fontSize: typography.size(13),
        }}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export interface FactoryAidaPaneProps {
  theme: PluginTheme;
  compact: boolean;
  repository: string;
  repositoryKind?: "git" | "non_git" | "directory" | null;
  state: FactoryAidaState;
  refreshing: boolean;
  onRefresh: () => void;
  scanReason?: string | null;
  snapshot?: FactorySnapshot | null;
  /** Station control state: each station's round (generation), binding, stalls and failures. */
  controls?: readonly InspectorControl[];
  stationPlans?: ReadonlyMap<string, StationPlan>;
  /** Enabled host skills; null while unknown. */
  skills?: readonly InspectorSkill[] | null;
  /** The tab to open first; a run opens on What held agents back. */
  initialTab?: InspectorTabId;
}

export function FactoryAidaPane(props: FactoryAidaPaneProps) {
  // The tab survives a new inspection result; the result's own disclosures reset with it.
  const [tab, setTab] = useState<InspectorTabId>(
    props.initialTab ?? (props.snapshot ? "held" : "repo"),
  );
  const generation = props.state.kind === "report" ? props.state.report.generatedAt : null;
  const key = JSON.stringify([props.repository, props.state.kind, generation]);
  return <FactoryAidaPaneView {...props} key={key} tab={tab} onTab={setTab} />;
}

function FactoryAidaPaneView({
  theme,
  compact,
  repository,
  repositoryKind,
  state,
  refreshing,
  onRefresh,
  scanReason,
  snapshot,
  controls,
  stationPlans,
  skills,
  tab,
  onTab,
}: FactoryAidaPaneProps & { tab: InspectorTabId; onTab: (tab: InspectorTabId) => void }) {
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [showAllChecks, setShowAllChecks] = useState(false);
  const [showCoverage, setShowCoverage] = useState(false);
  const [expandedFindings, setExpandedFindings] = useState<ReadonlySet<string>>(new Set());
  const styles = useMemo(() => {
    const colors = theme.colors;
    const typography = factoryTypography(theme);
    const hairline = colors.border;
    return {
      screen: { flex: 1, backgroundColor: colors.surface0 },
      content: {
        padding: compact ? 16 : 24,
        gap: compact ? 16 : 24,
        maxWidth: 1040,
        width: "100%" as const,
        alignSelf: "center" as const,
      },
      header: {
        flexDirection: compact ? ("column" as const) : ("row" as const),
        justifyContent: "space-between" as const,
        alignItems: compact ? ("flex-start" as const) : ("center" as const),
        gap: 12,
      },
      title: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(compact ? 23 : 27),
        fontWeight: "600" as const,
      },
      heading: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(17),
        fontWeight: "500" as const,
      },
      body: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(14),
        lineHeight: typography.size(20),
      },
      muted: {
        ...typography.ui,
        color: colors.foregroundMuted,
        fontSize: typography.size(12),
        lineHeight: typography.size(17),
      },
      label: {
        ...typography.ui,
        color: colors.foregroundMuted,
        fontSize: typography.size(12),
        fontWeight: "500" as const,
      },
      score: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(compact ? 38 : 46),
        fontWeight: "600" as const,
      },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      tabs: {
        flexDirection: "row" as const,
        gap: 4,
        borderBottomWidth: 1,
        borderBottomColor: hairline,
        paddingBottom: 8,
      },
      tab: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        gap: 8,
        minHeight: compact ? 44 : 32,
        minWidth: compact ? 44 : undefined,
        flex: compact ? 1 : undefined,
        paddingHorizontal: compact ? 8 : 12,
        borderRadius: 6,
      },
      tabActive: { backgroundColor: colors.surface1 },
      tabLabel: { ...typography.ui, color: colors.foregroundMuted, fontSize: typography.size(13) },
      tabLabelActive: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(13),
        fontWeight: "600" as const,
      },
      section: { gap: 8 },
      band: {
        borderRadius: 8,
        backgroundColor: colors.surface1,
        paddingHorizontal: 16,
        paddingVertical: 4,
      },
      item: { paddingVertical: 12, gap: 4 },
      itemRule: { borderTopWidth: 1, borderTopColor: hairline },
      mark: { width: 16, textAlign: "center" as const, fontSize: typography.size(13) },
      action: {
        borderRadius: 8,
        minHeight: compact ? 44 : 32,
        justifyContent: "center" as const,
        backgroundColor: colors.surface2 ?? colors.surface1,
        paddingHorizontal: 12,
        paddingVertical: 8,
      },
      actionText: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(13),
      },
      detail: { gap: 8, paddingTop: 8 },
      detailLabel: {
        ...typography.ui,
        color: colors.foreground,
        fontSize: typography.size(12),
        lineHeight: typography.size(17),
        fontWeight: "500" as const,
      },
      success: { ...typography.ui, color: colors.statusSuccess, fontSize: typography.size(12) },
      warning: {
        ...typography.ui,
        color: factoryStatusColor(theme, "warning"),
        fontSize: typography.size(12),
      },
      danger: { ...typography.ui, color: colors.statusDanger, fontSize: typography.size(12) },
      track: {
        height: 4,
        borderRadius: 2,
        backgroundColor: hairline,
        overflow: "hidden" as const,
      },
      fill: { height: 4, borderRadius: 2, backgroundColor: colors.statusSuccess },
    };
  }, [compact, theme]);

  const toneColor = (tone: InspectorTone) =>
    tone === "good"
      ? theme.colors.statusSuccess
      : tone === "attention"
        ? factoryStatusColor(theme, "warning")
        : tone === "problem"
          ? theme.colors.statusDanger
          : theme.colors.foregroundMuted;

  const report = state.kind === "report" ? state.report : null;
  const inspector = useMemo(
    () =>
      bottleneckInspector({
        snapshot,
        controls,
        plans: stationPlans,
        report,
        skills,
        now: Date.now(),
      }),
    [snapshot, controls, stationPlans, report, skills],
  );
  const active = inspector.tabs.find((item) => item.id === tab) ?? inspector.tabs[0]!;
  const scannedRepo = report?.coverage?.scannedRepo === true;
  const findings = report?.findings ?? [];
  const visibleFindings = showAllFindings ? findings : findings.slice(0, 5);
  const checks = report?.readiness?.checks ?? [];
  const otherChecks = inspector.otherChecks;
  const visibleChecks = showAllChecks ? otherChecks : otherChecks.slice(0, 6);
  const analysis = report?.analysis?.version === 1 ? report.analysis : null;
  const recordedSources = analysis?.sourceSessions.filter((source) => source.sessions > 0) ?? [];
  const bounded =
    analysis &&
    (analysis.totalFindings > findings.length || analysis.totalReadinessChecks > checks.length);
  const passed = checks.filter((check) => check.pass).length;
  const score = report?.readiness?.score;
  const busy = refreshing || state.kind === "analyzing";
  let runLabel = "Run inspection";
  if (busy) runLabel = "Running…";
  else if (state.kind === "report") runLabel = "Run again";

  function renderRow(row: InspectorRow, index: number) {
    return (
      <View
        key={row.id}
        style={[styles.item, index > 0 ? styles.itemRule : null]}
        testID={`factory-inspector-row-${row.id}`}
      >
        <View style={[styles.row, { alignItems: "flex-start" }]}>
          <Text {...hidden} style={[styles.mark, { color: toneColor(row.tone) }]}>
            {TONE_MARK[row.tone]}
          </Text>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text style={styles.body}>{row.title}</Text>
            {row.detail ? <Text style={styles.muted}>{row.detail}</Text> : null}
          </View>
        </View>
      </View>
    );
  }

  function renderSection(section: InspectorSection) {
    if (section.rows.length === 0 && section.gaps.length === 0 && !section.note) return null;
    return (
      <View
        key={section.id}
        style={styles.section}
        testID={`factory-inspector-section-${section.id}`}
      >
        <Text style={styles.label} accessibilityRole="header">
          {section.title}
        </Text>
        {section.rows.length ? (
          <View style={styles.band}>{section.rows.map(renderRow)}</View>
        ) : null}
        {section.gaps.map((gap, index) => (
          <Text
            key={gap}
            style={styles.muted}
            testID={`factory-inspector-gap-${section.id}-${String(index)}`}
          >
            {gap}
          </Text>
        ))}
        {section.note ? <Text style={styles.muted}>{section.note}</Text> : null}
      </View>
    );
  }

  function renderTabButton(item: InspectorTab) {
    const on = item.id === active.id;
    const color = on ? theme.colors.foreground : theme.colors.foregroundMuted;
    return (
      <Pressable
        key={item.id}
        accessibilityRole="tab"
        accessibilityLabel={item.question}
        accessibilityState={{ selected: on }}
        aria-selected={on}
        testID={`factory-inspector-tab-${item.id}`}
        onPress={() => onTab(item.id)}
        style={[styles.tab, on ? styles.tabActive : null]}
      >
        <InspectorTabIcon id={item.id} color={color} />
        {compact ? null : (
          <Text style={on ? styles.tabLabelActive : styles.tabLabel}>{item.label}</Text>
        )}
        {item.attention > 0 ? (
          <Text {...hidden} style={[styles.muted, { color }]}>
            {String(item.attention)}
          </Text>
        ) : null}
      </Pressable>
    );
  }

  const stateCards = (
    <>
      {state.kind === "unsupported" ? (
        <View style={styles.section} testID="factory-aida-unsupported">
          <Text style={styles.body}>Repo analysis is unavailable on this host.</Text>
          <Text style={styles.muted}>Update the host to show this perspective.</Text>
        </View>
      ) : null}
      {state.kind === "waiting" ? (
        <View style={styles.section} testID="factory-aida-waiting">
          <Text style={styles.body}>Automatic inspection waits for source</Text>
          <Text style={styles.muted}>{state.message}</Text>
        </View>
      ) : null}
      {state.kind === "analyzing" ? (
        <View style={styles.section} testID="factory-aida-analyzing">
          <Text style={styles.body}>Analyzing this repository…</Text>
          <Text style={styles.muted}>
            Readiness and findings will appear here when the scan finishes.
          </Text>
        </View>
      ) : null}
      {state.kind === "error" ? (
        <View style={styles.section} testID="factory-aida-error">
          <Text style={styles.danger}>Analysis stopped</Text>
          <Text style={styles.body}>{state.message}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry repo analysis"
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={onRefresh}
            style={[styles.action, { alignSelf: "flex-start" }, busy && { opacity: 0.5 }]}
            testID="factory-aida-retry"
          >
            <Text style={styles.actionText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );

  const readiness = report ? (
    <View style={styles.section} testID="factory-aida-readiness">
      <Text style={styles.label} accessibilityRole="header">
        {scannedRepo ? "Repository inspection" : "Preliminary view"}
      </Text>
      <View style={[styles.band, { paddingVertical: 16, gap: 8 }]}>
        <View style={[styles.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
          <View style={{ gap: 4, flexShrink: 1 }}>
            <Text style={styles.body}>Repo readiness</Text>
            <Text style={styles.muted}>{aidaCoverageLabel(report)}</Text>
          </View>
          {typeof score === "number" ? (
            <Text style={styles.score} testID="factory-aida-score">
              {Math.round(score)}
            </Text>
          ) : (
            <Text style={styles.muted}>Score unavailable</Text>
          )}
        </View>
        {typeof score === "number" ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.max(0, Math.min(100, score))}%` }]} />
          </View>
        ) : null}
        {!scannedRepo ? (
          <Text style={styles.warning} testID="factory-aida-limited">
            Source was not scanned. This is not a clean-repo verdict.
          </Text>
        ) : null}
        <Text style={styles.muted} testID="factory-aida-generated">
          {report.generatedAt
            ? `Updated ${new Date(report.generatedAt).toLocaleString()}`
            : "Generation time unavailable"}
          {checks.length ? ` · ${String(passed)}/${String(checks.length)} checks passed` : ""}
        </Text>
        <Text style={styles.muted} testID="factory-aida-scope-caveat">
          Readiness checks use this local working folder, including uncommitted changes in a Git
          repository. Other findings may use local session history. This is not a verification
          result.
        </Text>
        {bounded ? (
          <Text style={styles.warning} testID="factory-aida-report-limit">
            This response is bounded. All returned items are available below; additional findings or
            checks are not included in this response.
          </Text>
        ) : null}
        <InspectorDisclosure
          theme={theme}
          compact={compact}
          label={showCoverage ? "Hide coverage details" : "Show coverage details"}
          expanded={showCoverage}
          onPress={() => setShowCoverage((shown) => !shown)}
          testID="factory-aida-show-coverage"
          title={showCoverage ? "Hide coverage" : "Coverage details"}
        />
        {showCoverage ? (
          <View style={{ gap: 8 }} testID="factory-aida-coverage">
            {report.coverage ? (
              <Text style={styles.muted} testID="factory-aida-coverage-caveat">
                {report.coverage.sources.length
                  ? `Supported session sources: ${report.coverage.sources.join(", ")}. `
                  : ""}
                {aidaCoverageCaveat(report)}
              </Text>
            ) : null}
            <Text style={styles.muted} testID="factory-aida-source-sessions">
              {recordedSources.length
                ? `Recorded session sources: ${recordedSources
                    .map((source) => `${sourceLabels[source.source]} ${String(source.sessions)}`)
                    .join(" · ")}`
                : "Recorded session sources are unconfirmed."}
            </Text>
            <Text style={styles.muted} testID="factory-aida-source-coverage-unknown">
              Coverage of other Factory agents is unconfirmed.
            </Text>
            {analysis ? (
              <View style={{ gap: 4 }} testID="factory-aida-analysis-warnings">
                <Text style={analysis.warningCount ? styles.warning : styles.muted}>
                  {String(analysis.warningCount)} coverage{" "}
                  {analysis.warningCount === 1 ? "warning" : "warnings"}
                </Text>
                {analysis.warnings.map((warning, index) => (
                  <Text key={String(index)} style={styles.muted}>
                    {warning.source ? sourceLabels[warning.source] : "Source not attributed"} ·{" "}
                    {warning.kind}: {String(warning.count)}
                  </Text>
                ))}
                <Text style={styles.muted}>
                  These are analysis coverage limits, not a live station diagnosis or a list of
                  installed providers.
                </Text>
              </View>
            ) : (
              <Text style={styles.muted} testID="factory-aida-warning-unknown">
                Coverage warning details are unavailable from this host.
              </Text>
            )}
          </View>
        ) : null}
      </View>
      <View style={styles.section} testID="factory-aida-checks">
        <Text style={styles.label} accessibilityRole="header">
          Other readiness checks
        </Text>
        <Text style={styles.muted} testID="factory-aida-check-count">
          Showing {String(visibleChecks.length)} of {String(otherChecks.length)} returned checks ·{" "}
          {analysis ? `${String(analysis.totalReadinessChecks)} total` : "total unavailable"}
        </Text>
        {otherChecks.length ? (
          <View style={styles.band}>
            {visibleChecks.map((check: InspectorAidaCheck, index) =>
              renderRow(
                {
                  id: `aida-check:${String(index)}`,
                  title: check.label,
                  detail: check.note?.trim() || null,
                  tone: check.pass ? "good" : "attention",
                },
                index,
              ),
            )}
          </View>
        ) : (
          <Text style={styles.muted}>No other readiness checks returned.</Text>
        )}
        {otherChecks.length > 6 ? (
          <InspectorDisclosure
            theme={theme}
            compact={compact}
            label={
              showAllChecks ? "Show fewer readiness checks" : "Show all returned readiness checks"
            }
            expanded={showAllChecks}
            onPress={() => setShowAllChecks((shown) => !shown)}
            testID="factory-aida-show-checks"
            title={
              showAllChecks
                ? "Show fewer checks"
                : `Show all ${String(otherChecks.length)} returned checks`
            }
          />
        ) : null}
      </View>
    </View>
  ) : null;

  const findingsSection = (
    <View style={styles.section} testID="factory-aida-findings">
      <Text style={styles.label} accessibilityRole="header">
        Repository findings
      </Text>
      {report ? (
        <Text style={styles.muted} testID="factory-aida-finding-count">
          Showing {String(visibleFindings.length)} of {String(findings.length)} returned findings ·{" "}
          {analysis ? `${String(analysis.totalFindings)} total` : "total unavailable"}
        </Text>
      ) : null}
      {visibleFindings.length ? (
        <View style={styles.band}>
          {visibleFindings.map((finding, index) => {
            const key = `${finding.ruleId}:${String(index)}`;
            const expanded = expandedFindings.has(key);
            return (
              <View
                key={key}
                style={[styles.item, index > 0 ? styles.itemRule : null]}
                testID={`factory-aida-finding-${String(index)}`}
              >
                <View style={[styles.row, { justifyContent: "space-between", flexWrap: "wrap" }]}>
                  <Text style={[styles.body, { flexShrink: 1 }]}>{finding.title}</Text>
                  <Text style={styles.muted}>{finding.costLabel}</Text>
                </View>
                <Text style={styles.muted}>{finding.recommendation}</Text>
                <Text style={styles.muted}>
                  {finding.lens} · {finding.severity}
                </Text>
                <InspectorDisclosure
                  theme={theme}
                  compact={compact}
                  label={`${expanded ? "Hide" : "Show"} details for ${finding.title}`}
                  expanded={expanded}
                  onPress={() =>
                    setExpandedFindings((current) => {
                      const next = new Set(current);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    })
                  }
                  testID={`factory-aida-finding-details-${String(index)}`}
                  title={expanded ? "Hide details" : "View details"}
                />
                {expanded ? (
                  <View
                    style={styles.detail}
                    testID={`factory-aida-finding-expanded-${String(index)}`}
                  >
                    <Text style={styles.detailLabel}>Observed</Text>
                    <Text style={styles.muted}>
                      {finding.detail || "Observed detail is unavailable from this host."}
                    </Text>
                    <Text style={styles.detailLabel}>Why it matters</Text>
                    <Text style={styles.muted}>
                      {finding.impact || "Impact detail is unavailable from this host."}
                    </Text>
                    <Text style={styles.detailLabel}>Suggested action</Text>
                    <Text style={styles.body}>{finding.recommendation}</Text>
                    {finding.cost ? (
                      <>
                        <Text style={styles.muted}>
                          {String(finding.cost.occurrences)} occurrences ·{" "}
                          {String(finding.cost.sessions)} affected sessions
                        </Text>
                        <Text style={styles.muted}>
                          Estimated lost time: {elapsedEstimate(finding.cost.wastedMs)}. Not time
                          saved.
                        </Text>
                      </>
                    ) : (
                      <Text style={styles.muted}>
                        Occurrence, affected-session and lost-time estimates are unavailable.
                      </Text>
                    )}
                    {finding.lastSeen != null ? (
                      <Text style={styles.muted}>
                        Last seen {new Date(finding.lastSeen).toLocaleString()}
                      </Text>
                    ) : null}
                    {finding.disclaimer ? (
                      <Text style={styles.muted}>{finding.disclaimer}</Text>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : (
        <Text style={styles.muted} testID="factory-aida-empty">
          {!report
            ? "Findings appear after the repository inspection runs."
            : scannedRepo
              ? "No prioritized findings in this scan."
              : "Findings will appear after repository source is scanned."}
        </Text>
      )}
      {findings.length > 5 ? (
        <InspectorDisclosure
          theme={theme}
          compact={compact}
          label={showAllFindings ? "Show fewer findings" : "Show all returned findings"}
          expanded={showAllFindings}
          onPress={() => setShowAllFindings((shown) => !shown)}
          testID="factory-aida-show-findings"
          title={
            showAllFindings
              ? "Show fewer findings"
              : `Show all ${String(findings.length)} returned findings`
          }
        />
      ) : null}
    </View>
  );

  return (
    <ScrollView style={styles.screen} testID="factory-aida-pane">
      <View style={styles.content}>
        <View style={styles.header}>
          <View style={{ gap: 4, flexShrink: 1 }}>
            <Text testID="factory-inspector-title" style={styles.title}>
              Bottleneck Inspector
            </Text>
            <Text style={styles.muted} numberOfLines={2} testID="factory-aida-repository">
              {repository}
            </Text>
            <Text style={styles.muted} testID="factory-aida-repository-kind">
              {repositoryKind === "git" ? "Local Git working tree" : "Local working folder"}
            </Text>
            {report ? (
              <Text style={styles.muted} testID="factory-aida-last-run">
                {report.generatedAt
                  ? `Last successful run ${new Date(report.generatedAt).toLocaleString()}`
                  : "Last successful run time unavailable"}
              </Text>
            ) : null}
            {scanReason ? (
              <Text style={styles.muted} testID="factory-aida-scan-reason">
                Last inspection: {scanReason}
              </Text>
            ) : null}
          </View>
          {state.kind !== "unsupported" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                state.kind === "report" ? "Run inspection again" : "Run inspection"
              }
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              onPress={onRefresh}
              style={[styles.action, busy && { opacity: 0.5 }]}
              testID="factory-aida-refresh"
            >
              <Text style={styles.actionText}>{runLabel}</Text>
            </Pressable>
          ) : null}
        </View>

        {report?.error ? (
          <Text
            accessibilityRole="alert"
            style={styles.warning}
            testID="factory-aida-report-warning"
          >
            {report.error}
          </Text>
        ) : null}

        <View accessibilityRole="tablist" style={styles.tabs} testID="factory-inspector-tabs">
          {inspector.tabs.map(renderTabButton)}
        </View>

        <View style={{ gap: 4 }} testID={`factory-inspector-panel-${active.id}`}>
          <Text style={styles.heading} accessibilityRole="header">
            {active.question}
          </Text>
          <Text style={styles.muted} testID="factory-inspector-summary">
            {active.summary}
          </Text>
        </View>

        {active.id === "repo" ? (
          <>
            {active.sections.map(renderSection)}
            {stateCards}
            {readiness}
          </>
        ) : null}
        {active.id === "held" ? (
          <>
            {active.sections.slice(0, 3).map(renderSection)}
            {findingsSection}
            {active.sections.slice(3).map(renderSection)}
          </>
        ) : null}
        {active.id === "evals" || active.id === "models"
          ? active.sections.map(renderSection)
          : null}
      </View>
    </ScrollView>
  );
}
