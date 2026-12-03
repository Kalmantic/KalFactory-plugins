import { useRpc, type PluginSurfaceProps } from "@openkals/plugin";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { factoryImpactGetRpc, type FactoryImpactResult } from "./factory-impact.shared";
import {
  FACTORY_IMPACT_SCOPE_LABEL,
  factoryImpactAudienceCopy,
  factoryImpactMetrics,
  factoryImpactShare,
  factoryImpactSources,
  formatFactoryImpactCount,
  type FactoryImpactAudience,
  type FactoryImpactMetric,
} from "./factory-impact-presentation.shared";
import { factoryTypography } from "./factory-typography.client";

type LoadState =
  | { phase: "loading"; result: null; message: null }
  | { phase: "ready"; result: FactoryImpactResult; message: null }
  | { phase: "error"; result: null; message: string };
type SourceId = ReturnType<typeof factoryImpactSources>[number]["id"];
const POLL_MS = 30_000;
const AUDIENCES = [
  ["developer", "Developer"],
  ["cto", "CTO"],
  ["ceo", "CEO"],
  ["sources", "Sources"],
] as const;

export function FactoryImpact(props: PluginSurfaceProps) {
  return <FactoryImpactScreen key={props.host.id} {...props} />;
}

function FactoryImpactScreen({ theme, layout, host }: PluginSurfaceProps) {
  const impactRpc = useRpc(factoryImpactGetRpc);
  const rpcRef = useRef(impactRpc);
  rpcRef.current = impactRpc;
  const mountedRef = useRef(false);
  const readingRef = useRef(false);
  const scrollRef = useRef<ScrollView>(null);
  const [state, setState] = useState<LoadState>({ phase: "loading", result: null, message: null });
  const [refreshing, setRefreshing] = useState(false);
  const [audience, setAudience] = useState<FactoryImpactAudience>("developer");
  const [selectedSource, setSelectedSource] = useState<SourceId | null>(null);

  const refresh = useCallback(async () => {
    if (readingRef.current) return;
    readingRef.current = true;
    if (mountedRef.current) setRefreshing(true);
    try {
      const result = await rpcRef.current({});
      if (mountedRef.current) setState({ phase: "ready", result, message: null });
    } catch {
      if (mountedRef.current) {
        setState({
          phase: "error",
          result: null,
          message: "Factory impact could not be loaded from this host.",
        });
      }
    } finally {
      readingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
    };
  }, [refresh]);

  const type = useMemo(() => factoryTypography(theme), [theme]);
  const compact = layout.compact;
  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: {
        width: "100%" as const,
        maxWidth: 1040,
        alignSelf: "center" as const,
        padding: compact ? 16 : 28,
        gap: 28,
      },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        flexWrap: "wrap" as const,
        gap: 12,
      },
      titleRow: {
        flexDirection: compact ? ("column" as const) : ("row" as const),
        alignItems: compact ? ("flex-start" as const) : ("center" as const),
        justifyContent: "space-between" as const,
        gap: 20,
      },
      header: { gap: 9, flex: 1, minWidth: 0 },
      title: {
        ...type.ui,
        color: theme.colors.foreground,
        fontSize: type.size(compact ? 27 : 32),
        lineHeight: type.size(compact ? 33 : 39),
        fontWeight: "500" as const,
        letterSpacing: -0.6,
      },
      sectionTitle: {
        ...type.ui,
        color: theme.colors.foreground,
        fontSize: type.size(21),
        lineHeight: type.size(28),
        fontWeight: "500" as const,
      },
      panelTitle: {
        ...type.ui,
        color: theme.colors.foreground,
        fontSize: type.size(16),
        lineHeight: type.size(23),
        fontWeight: "500" as const,
      },
      body: {
        ...type.ui,
        color: theme.colors.foreground,
        fontSize: type.size(14),
        lineHeight: type.size(21),
      },
      muted: {
        ...type.ui,
        color: theme.colors.foregroundMuted,
        fontSize: type.size(14),
        lineHeight: type.size(21),
      },
      caption: {
        ...type.ui,
        color: theme.colors.foregroundMuted,
        fontSize: type.size(12),
        lineHeight: type.size(18),
      },
      eyebrow: {
        ...type.data,
        color: theme.colors.foregroundMuted,
        fontSize: type.size(11),
        lineHeight: type.size(17),
        letterSpacing: 0.7,
      },
      tabs: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 4,
        padding: 4,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
      },
      tab: {
        minHeight: 44,
        justifyContent: "center" as const,
        alignItems: "center" as const,
        paddingHorizontal: compact ? 12 : 14,
        borderRadius: 8,
      },
      tabSelected: { backgroundColor: theme.colors.surface0 },
      tabText: { ...type.ui, color: theme.colors.foregroundMuted, fontSize: type.size(14) },
      tabTextSelected: { color: theme.colors.foreground },
      button: {
        minHeight: 44,
        paddingHorizontal: 12,
        justifyContent: "center" as const,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        alignSelf: "flex-start" as const,
      },
      link: {
        minHeight: 44,
        justifyContent: "center" as const,
        alignSelf: "flex-start" as const,
        paddingHorizontal: 2,
        borderRadius: 8,
      },
      linkText: {
        ...type.ui,
        color: theme.colors.foreground,
        fontSize: type.size(12),
        lineHeight: type.size(18),
        textDecorationLine: "underline" as const,
      },
      kpis: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 12 },
      kpi: {
        flexGrow: 1,
        flexBasis: compact ? ("100%" as const) : ("22%" as const),
        minWidth: 0,
        minHeight: compact ? 110 : 132,
        padding: 18,
        gap: 8,
        borderRadius: 12,
        borderWidth: 0.5,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      kpiValue: {
        ...type.data,
        color: theme.colors.foreground,
        fontSize: type.size(30),
        lineHeight: type.size(36),
        fontWeight: "500" as const,
      },
      section: { gap: 14 },
      columns: {
        flexDirection: compact ? ("column" as const) : ("row" as const),
        flexWrap: "wrap" as const,
        gap: 14,
      },
      panel: {
        flexGrow: 1,
        flexBasis: compact ? ("100%" as const) : ("45%" as const),
        minWidth: 0,
        padding: compact ? 16 : 20,
        gap: 12,
        borderRadius: 12,
        borderWidth: 0.5,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      notice: { padding: 16, gap: 8, borderRadius: 12, backgroundColor: theme.colors.surface1 },
      facts: { gap: 14 },
      factRow: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "baseline" as const,
        justifyContent: "space-between" as const,
        gap: 8,
      },
      factValue: {
        ...type.data,
        color: theme.colors.foreground,
        fontSize: type.size(18),
        lineHeight: type.size(26),
      },
      track: {
        height: 7,
        borderRadius: 4,
        overflow: "hidden" as const,
        backgroundColor: theme.colors.surface0,
      },
      fill: {
        height: "100%" as const,
        backgroundColor: theme.colors.foregroundMuted,
        borderRadius: 4,
      },
      sourceSelected: { borderColor: theme.colors.foreground, borderWidth: 1 },
      footer: { gap: 8, borderTopWidth: 0.5, borderTopColor: theme.colors.border, paddingTop: 16 },
    }),
    [compact, theme, type],
  );

  const openPerspective = (next: FactoryImpactAudience, source: SourceId | null = null) => {
    setAudience(next);
    setSelectedSource(source);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const viewSource = (source: SourceId, context = "") => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"View source: " + sourceLabels[source]}
      onPress={() => openPerspective("sources", source)}
      style={styles.link}
      testID={"factory-impact-view-source-" + source + (context ? "-" + context : "")}
    >
      <Text style={styles.linkText}>View source</Text>
    </Pressable>
  );
  const sourceLabels: Record<SourceId, string> = {
    factory_inventory: "Factory inventory",
    factory_reviews: "Factory review reports",
    token_ledger: "Token usage",
    github_history: "GitHub history",
    evals_learning: "Evals and learning",
    organization: "Organization attribution",
    billing: "Billing",
  };
  const sourceNeeded = (title: string, detail: string, source: SourceId, context = "") => (
    <View style={styles.panel} key={title} testID={"factory-impact-needed-" + (context || source)}>
      <Text style={styles.caption}>Source needed</Text>
      <Text style={styles.panelTitle}>{title}</Text>
      <Text style={styles.muted}>{detail}</Text>
      {viewSource(source, context)}
    </View>
  );
  const sectionHeading = (number: string, title: string, source: string) => (
    <View style={styles.row}>
      <View style={{ gap: 6 }}>
        <Text style={styles.eyebrow}>{number}</Text>
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      <Text style={styles.caption}>Source: {source}</Text>
    </View>
  );

  const result = state.result;
  const current = result?.current;
  const reviews = result?.reviews;
  const count = (value: number, coverage: FactoryImpactResult["current"]["coverage"]) =>
    formatFactoryImpactCount({ value, coverage });
  const currentCount = (value: number) => count(value, current?.coverage ?? "unavailable");
  const reviewCount = (value: number) => count(value, reviews?.coverage ?? "unavailable");
  const reviewWindowEmpty = reviews?.coverage === "complete" && reviews.eligibleRuns === 0;
  const metricValueLabel = (metric: FactoryImpactMetric) =>
    metric.scope === "review_window" && reviewWindowEmpty ? "No reports yet" : metric.valueLabel;
  const titles = {
    developer: "Your impact",
    cto: "Engineering impact",
    ceo: "Business impact",
    sources: "Sources",
  };
  const share = (
    testID: string,
    label: string,
    numerator: number,
    denominator: number,
    coverage = reviews?.coverage ?? "unavailable",
    scope = "Saved review reports; 30-day run-start window.",
  ) => {
    const value = factoryImpactShare({ numerator, denominator, coverage });
    if (!value) return null;
    return (
      <View style={{ gap: 8 }} testID={testID}>
        <View style={styles.factRow}>
          <Text style={styles.body}>{label}</Text>
          <Text style={styles.caption}>{value.label}</Text>
        </View>
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={label + ": " + value.label + ". " + scope}
          accessibilityValue={{ min: 0, max: denominator, now: numerator }}
          style={styles.track}
        >
          <View style={[styles.fill, { width: `${value.fraction * 100}%` as const }]} />
        </View>
      </View>
    );
  };
  const reviewNotice = () => {
    if (!reviews || reviews.coverage === "unavailable") {
      return (
        <View style={styles.notice} testID="factory-impact-review-unavailable">
          <Text style={styles.muted}>
            Review evidence is unavailable. No zero outcome is implied.
          </Text>
        </View>
      );
    }
    if (reviews.coverage === "complete" && reviews.eligibleRuns === 0) {
      return (
        <View style={styles.notice} testID="factory-impact-review-empty">
          <Text style={styles.panelTitle}>No eligible delivered runs yet</Text>
          <Text style={styles.muted}>
            This 30-day run-start window has no eligible delivered run. Saved review outcomes will
            appear when a run becomes eligible.
          </Text>
        </View>
      );
    }
    if (reviews.coverage === "partial") {
      return (
        <View style={styles.notice} testID="factory-impact-review-partial">
          <Text style={styles.muted}>
            Review evidence is incomplete. Counts are known minimums; no shares are shown.
          </Text>
        </View>
      );
    }
    return null;
  };
  const sources = result ? factoryImpactSources(result) : [];
  const orderedSources = selectedSource
    ? [
        ...sources.filter((source) => source.id === selectedSource),
        ...sources.filter((source) => source.id !== selectedSource),
      ]
    : sources;

  return (
    <View style={styles.screen} testID="factory-impact">
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.row}>
          <Text style={styles.eyebrow}>FACTORY IMPACT · OBSERVED DATA</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Manage impact sources"
            onPress={() => openPerspective("sources")}
            style={styles.link}
            testID="factory-impact-manage-sources"
          >
            <Text style={styles.linkText}>Manage sources</Text>
          </Pressable>
        </View>
        <View style={styles.titleRow}>
          <View style={styles.header}>
            <Text style={styles.title} testID="factory-impact-title">
              {titles[audience]}
            </Text>
            <Text style={styles.muted}>{factoryImpactAudienceCopy[audience].description}</Text>
          </View>
          <View
            accessibilityRole="tablist"
            accessibilityLabel="Impact perspective"
            style={styles.tabs}
          >
            {AUDIENCES.map(([id, label]) => (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityLabel={id === "sources" ? "Sources" : label + " perspective"}
                accessibilityState={{ selected: audience === id }}
                aria-selected={audience === id}
                onPress={() => openPerspective(id)}
                style={[styles.tab, audience === id && styles.tabSelected]}
                testID={"factory-impact-audience-" + id}
              >
                <Text style={[styles.tabText, audience === id && styles.tabTextSelected]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.row}>
          <View style={{ gap: 4, flex: 1 }}>
            <Text style={styles.caption} testID="factory-impact-host-scope">
              {FACTORY_IMPACT_SCOPE_LABEL}: {host.label} · All perspectives use the same host.
            </Text>
            <Text style={styles.caption}>
              Current inventory · Review reports: fixed 30-day run-start window
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh Factory impact"
            accessibilityState={{ disabled: refreshing }}
            disabled={refreshing}
            onPress={() => void refresh()}
            style={styles.button}
            testID="factory-impact-refresh"
          >
            <Text style={styles.body}>{refreshing ? "Refreshing…" : "Refresh"}</Text>
          </Pressable>
        </View>
        {state.phase === "loading" ? (
          <View style={styles.notice} testID="factory-impact-loading">
            <Text style={styles.muted}>Loading observed Factory activity…</Text>
          </View>
        ) : null}
        {state.phase === "error" ? (
          <View style={styles.notice} testID="factory-impact-error">
            <Text style={styles.body}>{state.message}</Text>
            <Text style={styles.muted}>Refresh to try again; no zero result is implied.</Text>
          </View>
        ) : null}
        {result && current?.coverage !== "complete" ? (
          <View style={styles.notice} testID="factory-impact-partial">
            <Text style={styles.muted}>
              {current?.coverage === "unavailable"
                ? "Factory status is unavailable on this host. No zero result is implied."
                : "Some Factory status could not be read. Counts are known minimums."}
            </Text>
          </View>
        ) : null}
        {result && audience !== "sources" ? (
          <>
            <View style={styles.kpis} testID="factory-impact-observed-kpis">
              {factoryImpactMetrics(result, audience).map((metric) => (
                <View
                  key={metric.id}
                  style={styles.kpi}
                  testID={"factory-impact-metric-" + metric.id}
                  accessibilityLabel={
                    metric.label +
                    ": " +
                    metricValueLabel(metric) +
                    ". " +
                    metric.scopeLabel +
                    ". " +
                    metric.detail
                  }
                >
                  <Text style={styles.caption}>{metric.label}</Text>
                  <Text
                    style={
                      metric.coverage === "complete" &&
                      (metric.scope !== "review_window" || !reviewWindowEmpty)
                        ? styles.kpiValue
                        : styles.panelTitle
                    }
                    testID={"factory-impact-value-" + metric.id}
                  >
                    {metricValueLabel(metric)}
                  </Text>
                  <Text style={styles.caption}>{metric.scopeLabel}</Text>
                </View>
              ))}
            </View>
            <View style={styles.section} testID="factory-impact-usage">
              {sectionHeading("01 · USAGE", "Where agent usage goes", "Additional sources needed")}
              <View style={styles.columns}>
                {sourceNeeded(
                  "Tokens and model mix",
                  "Token usage, attribution and model efficiency are not collected in this host report. A Factory count is not a token total.",
                  "token_ledger",
                )}
                {sourceNeeded(
                  "Actual spend",
                  "No billing source is connected to this report. Tokens alone would not establish an invoice or cost saved.",
                  "billing",
                )}
              </View>
            </View>
            <View style={styles.section} testID="factory-impact-velocity">
              {sectionHeading("02 · VELOCITY", "Where work waits", "Current Factory inventory")}
              <View style={styles.columns}>
                <View style={styles.panel} testID="factory-impact-attention-hero">
                  <Text style={styles.panelTitle}>Current work</Text>
                  <View style={styles.facts}>
                    {[
                      ["Needs attention", current!.needsAttention],
                      ["Provider waits", current!.providerWaits],
                      ["Delivered", current!.delivered],
                    ].map(([label, value]) => (
                      <View style={styles.factRow} key={String(label)}>
                        <Text style={styles.body}>{label}</Text>
                        <Text style={styles.factValue}>{currentCount(Number(value))}</Text>
                      </View>
                    ))}
                  </View>
                  <Text style={styles.caption}>
                    A snapshot of saved Factories and confirmed worker state, not time saved or a
                    delivery-speed trend.
                  </Text>
                  {share(
                    "factory-impact-inventory-share",
                    "Factories needing attention",
                    current!.needsAttention,
                    current!.savedFactories,
                    current!.coverage,
                    "Current inventory snapshot.",
                  )}
                  {viewSource("factory_inventory")}
                </View>
                {sourceNeeded(
                  "Merged PRs and time to merge",
                  "Comparable GitHub history and an adoption baseline are not collected here. No uplift, causal claim or personal/team comparison is available.",
                  "github_history",
                )}
              </View>
            </View>
            <View style={styles.section} testID="factory-impact-learning">
              {sectionHeading(
                "03 · LEARNING",
                "What independent review records",
                "Saved Factory run reports",
              )}
              {reviewNotice()}
              {reviews?.coverage !== "unavailable" &&
              !(reviews?.coverage === "complete" && reviews.eligibleRuns === 0) ? (
                <View
                  style={[styles.panel, { flexGrow: 0, flexBasis: "auto" }]}
                  testID="factory-impact-reviews"
                >
                  <View style={styles.facts}>
                    {[
                      ["Runs with reports", reviews!.reportedRuns],
                      ["Accepted review gates", reviews!.acceptedGates],
                      ["Accepted without bounce", reviews!.firstPassAcceptedGates],
                      ["Review bounces", reviews!.reviewBounces],
                    ].map(([label, value]) => (
                      <View style={styles.factRow} key={String(label)}>
                        <Text style={styles.body}>{label}</Text>
                        <Text style={styles.factValue}>{reviewCount(Number(value))}</Text>
                      </View>
                    ))}
                    {share(
                      "factory-impact-report-coverage",
                      "Runs with saved reports",
                      reviews!.reportedRuns,
                      reviews!.eligibleRuns,
                    )}
                    {share(
                      "factory-impact-first-pass",
                      "First-pass accepted review gates",
                      reviews!.firstPassAcceptedGates,
                      reviews!.acceptedGates,
                    )}
                  </View>
                  <Text style={styles.caption}>
                    Saved review gates are not eval results or human GitHub reviews. Recorded
                    bounces do not establish a time or quality improvement.
                  </Text>
                  {viewSource("factory_reviews")}
                </View>
              ) : null}
              <View style={styles.columns}>
                {sourceNeeded(
                  "Eval credibility",
                  "An eval registry, authorship and failure history are not collected in this report. Saved review gates must not be presented as evals written or passed.",
                  "evals_learning",
                  "eval-credibility",
                )}
                {sourceNeeded(
                  "Knowledge captured and reused",
                  "Knowledge origins, reuse events and before/after outcomes need an explicit source. No reuse count or quality gain is inferred.",
                  "evals_learning",
                  "knowledge-reuse",
                )}
              </View>
            </View>
          </>
        ) : null}
        {result && audience === "sources" ? (
          <View style={styles.section} testID="factory-impact-sources">
            <View style={styles.notice}>
              <Text style={styles.panelTitle}>Sources and coverage · selected host</Text>
              <Text style={styles.muted}>
                These are report capabilities, not connection controls. Missing data stays
                unavailable; selecting a perspective does not change identity, permissions or
                collection.
              </Text>
              <Text style={styles.caption} testID="factory-impact-observed-at">
                Observed: {result.observedAt}
              </Text>
              <Text style={styles.caption} testID="factory-impact-review-window">
                Current inventory is a snapshot. Review window: {result.window.startAt} to{" "}
                {result.observedAt} · runs started in the last {result.window.days} days.
              </Text>
            </View>
            <View style={styles.columns}>
              {orderedSources.map((source) => (
                <View
                  key={source.id}
                  style={[styles.panel, source.id === selectedSource && styles.sourceSelected]}
                  testID={"factory-impact-source-" + source.id}
                  accessibilityLabel={source.label + ": " + source.statusLabel}
                >
                  <View style={styles.row}>
                    <Text style={styles.panelTitle}>{source.label}</Text>
                    <Text style={styles.caption}>{source.statusLabel}</Text>
                  </View>
                  <Text style={styles.muted}>{source.detail}</Text>
                  {source.id === "factory_inventory" ? (
                    <Text style={styles.caption}>
                      Coverage: {current!.coverage}.{" "}
                      {current!.coverage === "unavailable"
                        ? "Unreadable fact count is unavailable."
                        : String(current!.unreadableFacts) + " unreadable fact(s)."}
                    </Text>
                  ) : null}
                  {source.id === "factory_reviews" ? (
                    <View style={{ gap: 8 }} testID="factory-impact-exclusions">
                      <Text style={styles.caption}>
                        Coverage: {reviews!.coverage}.{" "}
                        {reviews!.coverage === "unavailable"
                          ? "Excluded and unreadable review counts are unavailable."
                          : "Excluded: " +
                            reviews!.excludedOlderRuns +
                            " older run(s), " +
                            reviews!.excludedLegacyRuns +
                            " run(s) without recorded start time. " +
                            reviews!.unreadableReviewRecords +
                            " review record(s) could not be read."}
                      </Text>
                      {reviewNotice()}
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          </View>
        ) : null}
        {result ? (
          <View style={styles.footer}>
            <Text style={styles.eyebrow}>OBSERVED {result.observedAt}</Text>
            <Text style={styles.caption}>
              Counts carry coverage and scope. Current inventory is not a 30-day total; review
              evidence uses the fixed run-start window.
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
