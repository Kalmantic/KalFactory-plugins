import { useRpc, type PluginSurfaceProps } from "@openkals/plugin";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { output as ZodOutput } from "zod";
import {
  FACTORY_PR_WORKSPACE_PANEL_ID,
  FACTORY_WORKSPACE_PANEL_ID,
  factorySidebarSummaryRpc,
} from "./factory-rpc.shared";
import { factoryTypography } from "./factory-typography.client";

type Summary = ZodOutput<typeof factorySidebarSummaryRpc.output>;
type AttentionRow = Summary["rows"][number] & {
  mode?: "pull_request" | "greenfield_product" | null;
};
type LoadState =
  | { phase: "loading"; summary: null; message: null }
  | { phase: "ready"; summary: Summary; message: null }
  | { phase: "error"; summary: null; message: string };

const POLL_MS = 30_000;

interface AttentionCause {
  label: string;
  title: string;
  urgency: number;
}

/** Decision IDs are Factory-owned facts; unknown IDs stay generic. */
function factoryAttentionCause(row: AttentionRow): AttentionCause | null {
  if (
    row.status !== "needs_attention" &&
    row.status !== "waiting_for_provider" &&
    row.status !== "failed"
  ) {
    return null;
  }
  // A saved attention status without its decision overlay does not identify a cause.
  if (row.status === "needs_attention" && !row.pendingDecisionId) return null;
  switch (row.pendingDecisionId) {
    case "station_failed":
      return { label: "STATION FAILED", title: "A Factory station failed", urgency: 0 };
    case "review_exhausted":
      return { label: "REVIEW BLOCKED", title: "Review could not complete", urgency: 0 };
    case "waiting_for_provider":
      return { label: "PROVIDER WAIT", title: "Waiting for an agent provider", urgency: 0 };
    case "modes_missing":
      return {
        label: "PROVIDER SETUP",
        title: "A required provider mode is unavailable",
        urgency: 0,
      };
    case "accept_plan":
      return { label: "APPROVAL", title: "Plan awaiting approval", urgency: 1 };
    case "accept_gap":
      return { label: "VERIFICATION", title: "Verification gap needs a decision", urgency: 1 };
    case "paid_dependency":
      return { label: "DEPENDENCY", title: "Paid dependency needs a decision", urgency: 1 };
    case "confirm_recovery":
      return { label: "RECOVERY", title: "Recovery needs confirmation", urgency: 1 };
    case "legacy_intent_review":
    case "legacy_intent_damaged":
    case "legacy_intent_mismatched":
      return { label: "HISTORY", title: "Saved Factory history needs review", urgency: 1 };
    default:
      if (row.status === "waiting_for_provider") {
        return { label: "PROVIDER WAIT", title: "Waiting for an agent provider", urgency: 0 };
      }
      if (row.status === "failed") {
        return { label: "FAILED", title: "Factory needs recovery", urgency: 0 };
      }
      return { label: "NEEDS REVIEW", title: "Factory needs a decision", urgency: 2 };
  }
}

export function attentionCause(row: AttentionRow): AttentionCause | null {
  return (
    factoryAttentionCause(row) ??
    (row.attentionAgents.length > 0
      ? { label: "AGENT WAIT", title: "An agent is waiting for permission", urgency: 0 }
      : null)
  );
}

export function attentionRows(rows: readonly AttentionRow[]): AttentionRow[] {
  return rows
    .filter((row) => attentionCause(row) !== null)
    .toSorted(
      (left, right) =>
        (attentionCause(left)?.urgency ?? 9) - (attentionCause(right)?.urgency ?? 9) ||
        left.name.localeCompare(right.name) ||
        left.factoryId.localeCompare(right.factoryId),
    );
}

function floorTarget(row: AttentionRow): {
  panelId: string | undefined;
  label: string;
} {
  if (row.mode === "pull_request") {
    return { panelId: FACTORY_PR_WORKSPACE_PANEL_ID, label: "Open PR Agent Squad" };
  }
  if (row.mode === "greenfield_product") {
    return { panelId: FACTORY_WORKSPACE_PANEL_ID, label: "Open Agent Squad" };
  }
  return { panelId: undefined, label: "Open workspace" };
}

export function FactoryAttention(props: PluginSurfaceProps) {
  return <FactoryAttentionScreen key={props.host.id} {...props} />;
}

function FactoryAttentionScreen({ theme, layout, host }: PluginSurfaceProps) {
  const summaryRpc = useRpc(factorySidebarSummaryRpc);
  const rpcRef = useRef(summaryRpc);
  rpcRef.current = summaryRpc;
  const mountedRef = useRef(false);
  const readingRef = useRef(false);
  const [state, setState] = useState<LoadState>({ phase: "loading", summary: null, message: null });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    if (readingRef.current) return;
    readingRef.current = true;
    if (mountedRef.current) setRefreshing(true);
    try {
      const summary = await rpcRef.current({});
      if (mountedRef.current) setState({ phase: "ready", summary, message: null });
    } catch {
      if (mountedRef.current) {
        setState({
          phase: "error",
          summary: null,
          message: "Factory status could not be loaded from this host.",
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

  const typography = useMemo(() => factoryTypography(theme), [theme]);
  const compact = layout.compact;
  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: {
        width: "100%" as const,
        maxWidth: 920,
        alignSelf: "center" as const,
        padding: compact ? 16 : 28,
        gap: compact ? 16 : 20,
      },
      heading: { gap: 8 },
      eyebrow: {
        ...typography.data,
        color: theme.colors.foregroundMuted,
        fontSize: typography.size(11),
        letterSpacing: 1,
      },
      title: {
        ...typography.ui,
        color: theme.colors.foreground,
        fontSize: typography.size(compact ? 24 : 30),
        fontWeight: "700" as const,
      },
      body: {
        ...typography.ui,
        color: theme.colors.foregroundMuted,
        fontSize: typography.size(14),
        lineHeight: typography.size(20),
      },
      notice: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        padding: 14,
        gap: 6,
      },
      noticeText: {
        ...typography.ui,
        color: theme.colors.foreground,
        fontSize: typography.size(14),
      },
      toolbar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
      },
      refresh: {
        minHeight: 44,
        paddingHorizontal: 14,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
      refreshText: {
        ...typography.ui,
        color: theme.colors.foreground,
        fontSize: typography.size(14),
      },
      list: { gap: 12 },
      actions: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
      card: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
      cardHeader: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 8,
        flexDirection: compact ? ("column" as const) : ("row" as const),
        backgroundColor: theme.colors.surface1,
      },
      cardBody: {
        padding: compact ? 14 : 18,
        gap: 10,
      },
      cardTitle: {
        ...typography.ui,
        color: theme.colors.foreground,
        fontSize: typography.size(16),
        fontWeight: "600" as const,
      },
      context: {
        ...typography.data,
        color: theme.colors.foregroundMuted,
        fontSize: typography.size(12),
      },
      action: {
        minHeight: 44,
        alignSelf: "flex-start" as const,
        justifyContent: "center" as const,
        paddingHorizontal: 16,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      actionText: {
        ...typography.ui,
        color: theme.colors.foreground,
        fontSize: typography.size(14),
        fontWeight: "600" as const,
      },
    }),
    [compact, theme, typography],
  );

  const summary = state.summary;
  const rows = useMemo(() => attentionRows((summary?.rows ?? []) as AttentionRow[]), [summary]);
  const coverage = summary?.coverage ?? "unavailable";
  const isComplete = state.phase === "ready" && coverage === "complete";

  return (
    <View style={styles.screen} testID="factory-attention">
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.heading}>
          <Text style={styles.eyebrow}>YOUR WORK</Text>
          <Text style={styles.title}>Needs your attention</Text>
          <Text style={styles.body}>
            Open an agent waiting for permission directly. Factory decisions and recovery actions
            open the workspace Agent Squad, where you choose the saved run before acting.
          </Text>
        </View>
        <View style={styles.toolbar}>
          <Text style={styles.body}>
            {isComplete
              ? rows.length === 1
                ? "1 item needs review"
                : `${rows.length} items need review`
              : state.phase === "loading"
                ? "Loading Factory status…"
                : "Factory status is incomplete"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh Factory attention"
            accessibilityState={{ disabled: refreshing }}
            disabled={refreshing}
            onPress={() => void refresh()}
            style={styles.refresh}
            testID="factory-attention-refresh"
          >
            <Text style={styles.refreshText}>{refreshing ? "Refreshing…" : "Refresh"}</Text>
          </Pressable>
        </View>
        {state.phase === "error" || (state.phase === "ready" && coverage === "unavailable") ? (
          <View style={styles.notice} testID="factory-attention-unavailable">
            <Text style={styles.noticeText}>
              {state.phase === "error"
                ? state.message
                : "Factory status is unavailable on this host."}
            </Text>
            <Text style={styles.body}>
              Refresh to try again. No all-clear status can be confirmed.
            </Text>
          </View>
        ) : null}
        {state.phase === "ready" && coverage === "partial" ? (
          <View style={styles.notice} testID="factory-attention-partial">
            <Text style={styles.noticeText}>Some Factory status could not be read.</Text>
            <Text style={styles.body}>Only known attention items are shown below.</Text>
          </View>
        ) : null}
        {state.phase === "ready" && coverage !== "unavailable" && rows.length === 0 ? (
          <View style={styles.notice} testID="factory-attention-empty">
            <Text style={styles.noticeText}>
              {coverage === "complete"
                ? "No Factories need attention right now."
                : "No known attention items; other Factory status is unavailable."}
            </Text>
          </View>
        ) : null}
        {state.phase === "ready" && coverage !== "unavailable" ? (
          <View style={styles.list} testID="factory-attention-list">
            {rows.map((row) => {
              const cause = attentionCause(row);
              if (!cause) return null;
              const factoryCause = factoryAttentionCause(row);
              const target = floorTarget(row);
              const canOpenFloor = Boolean(row.workspaceId);
              return (
                <View
                  key={`${row.cwd}:${row.factoryId}`}
                  style={styles.card}
                  testID={`factory-attention-card-${encodeURIComponent(row.cwd)}-${row.factoryId}`}
                >
                  <View style={styles.cardHeader}>
                    <Text style={styles.eyebrow}>{cause.label}</Text>
                    <Text style={styles.context} numberOfLines={2}>
                      {row.name}
                      {row.stageLabel ? ` · ${row.stageLabel}` : ""}
                    </Text>
                  </View>
                  <View style={styles.cardBody}>
                    <Text style={styles.cardTitle}>{cause.title}</Text>
                    {row.pendingDecisionQuestion ? (
                      <Text style={styles.body}>{row.pendingDecisionQuestion}</Text>
                    ) : null}
                    {factoryCause && !canOpenFloor ? (
                      <Text style={styles.body}>
                        The execution workspace is unavailable. Open a registered Factory workspace
                        to inspect this saved run.
                      </Text>
                    ) : null}
                    <View style={styles.actions}>
                      {row.attentionAgents.map((agent) => (
                        <Pressable
                          key={agent.agentId}
                          accessibilityRole="button"
                          accessibilityLabel={`Open ${agent.stationLabel} agent for ${row.name}`}
                          onPress={() => host.openAgent(agent.agentId)}
                          style={styles.action}
                        >
                          <Text style={styles.actionText}>Open {agent.stationLabel} agent</Text>
                        </Pressable>
                      ))}
                      {factoryCause ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${target.label} for ${row.name}`}
                          accessibilityState={{ disabled: !canOpenFloor }}
                          disabled={!canOpenFloor}
                          onPress={() => {
                            if (row.workspaceId)
                              host.openWorkspace(row.workspaceId, target.panelId);
                          }}
                          style={styles.action}
                        >
                          <Text style={styles.actionText}>{target.label}</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
