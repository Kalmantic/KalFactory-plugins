import { useRpc, type PluginTheme } from "@openkals/plugin";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, type TextStyle, type ViewStyle } from "react-native";
import type {
  FactoryBuilderEdge,
  FactoryBuilderNode,
  FactoryBuilderState,
} from "./builder/graph.shared";
import {
  builderDependenciesFor,
  builderEdgeKey,
  builderRanks,
  toggleBuilderDependency,
} from "./builder/ui-model.shared";
import { factoryBuilderGetRpc, factoryBuilderSaveRpc } from "./factory-rpc.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import {
  factorySendBackColor,
  factorySendBackFill,
  type FactoryPrimaryActionTone,
} from "./factory-visual-signals.shared";
import { displayNameForStation, labelForRole } from "./projections/watch-squads.shared";
import { factoryTypography } from "./factory-typography.client";

interface FactoryBuilderProps {
  theme: PluginTheme;
  compact: boolean;
  cwd: string;
  workspaceId: string;
  factoryId: string;
  revision: number;
  primaryActionTone: FactoryPrimaryActionTone;
  onClose: () => void;
  onSnapshot: (snapshot: FactorySnapshot) => void;
}

interface BuilderStyles {
  screen: ViewStyle;
  header: ViewStyle;
  headerCopy: ViewStyle;
  kicker: TextStyle;
  title: TextStyle;
  subtitle: TextStyle;
  body: TextStyle;
  muted: TextStyle;
  back: ViewStyle;
  backLabel: TextStyle;
  scroll: ViewStyle;
  page: ViewStyle;
  empty: ViewStyle;
  workflow: ViewStyle;
  workflowHeader: ViewStyle;
  stage: ViewStyle;
  stageHeader: ViewStyle;
  stageCards: ViewStyle;
  stageLabel: TextStyle;
  stageHint: TextStyle;
  connector: ViewStyle;
  connectorLabel: TextStyle;
  node: ViewStyle;
  nodeSelected: ViewStyle;
  nodeTitle: TextStyle;
  nodeMeta: TextStyle;
  nodeDependency: TextStyle;
  badgeRow: ViewStyle;
  badge: ViewStyle;
  badgeRequired: ViewStyle;
  badgeLabel: TextStyle;
  details: ViewStyle;
  detailsHeader: ViewStyle;
  inspectorSection: ViewStyle;
  dependencyList: ViewStyle;
  dependency: ViewStyle;
  dependencyOn: ViewStyle;
  dependencyCopy: ViewStyle;
  dependencyTitle: TextStyle;
  dependencyState: TextStyle;
  error: TextStyle;
  footer: ViewStyle;
  footerCopy: ViewStyle;
  primary: ViewStyle;
  primaryLabel: TextStyle;
  sendBack: ViewStyle;
  sendBackLabel: TextStyle;
  secondary: ViewStyle;
  secondaryLabel: TextStyle;
  disabled: ViewStyle;
}

function createBuilderStyles(
  theme: PluginTheme,
  compact: boolean,
  primaryActionTone: FactoryPrimaryActionTone,
): BuilderStyles {
  const border = theme.colors.border || theme.colors.foregroundMuted;
  const typography = factoryTypography(theme);
  return {
    screen: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
    header: {
      minHeight: 76,
      paddingHorizontal: compact ? 16 : 24,
      paddingVertical: 12,
      flexDirection: "row",
      alignItems: "center",
      gap: 16,
      borderBottomWidth: 1,
      borderBottomColor: border,
    },
    headerCopy: { flex: 1, minWidth: 0, gap: 2 },
    kicker: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "600",
      letterSpacing: 1.1,
    },
    title: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(22),
      fontWeight: "600",
    },
    subtitle: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      lineHeight: typography.size(20),
    },
    body: { ...typography.ui, color: theme.colors.foreground },
    muted: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      lineHeight: typography.size(20),
    },
    back: {
      minWidth: 44,
      minHeight: 44,
      paddingHorizontal: 12,
      borderRadius: 0,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
    },
    backLabel: { ...typography.ui, color: theme.colors.foreground, fontWeight: "500" },
    scroll: { flex: 1, minHeight: 0 },
    page: {
      width: "100%",
      maxWidth: 920,
      alignSelf: "center",
      paddingHorizontal: compact ? 16 : 28,
      paddingVertical: compact ? 20 : 28,
      gap: compact ? 24 : 32,
    },
    empty: {
      minHeight: 280,
      alignItems: "center",
      justifyContent: "center",
      padding: 24,
      gap: 8,
    },
    workflow: { gap: 14 },
    workflowHeader: { gap: 4 },
    stage: { gap: 10 },
    stageHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
    },
    stageCards: {
      width: "100%",
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "stretch",
      justifyContent: "center",
      gap: 12,
    },
    stageLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "600",
      letterSpacing: 1,
    },
    stageHint: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "500",
    },
    connector: { alignSelf: "center", alignItems: "center", paddingVertical: 2 },
    connectorLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "600",
      letterSpacing: 1,
    },
    node: {
      width: compact ? "100%" : 320,
      minHeight: 124,
      padding: 16,
      borderRadius: 0,
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
      gap: 6,
    },
    nodeSelected: {
      borderLeftWidth: 2,
      borderLeftColor: theme.colors.foreground,
    },
    nodeTitle: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(16),
      fontWeight: "600",
    },
    nodeMeta: {
      ...typography.data,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
    },
    nodeDependency: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(12),
      marginTop: 2,
    },
    badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
    badge: {
      borderRadius: 0,
      paddingHorizontal: 8,
      paddingVertical: 3,
      backgroundColor: theme.colors.surface0,
      borderWidth: 0,
    },
    badgeRequired: { borderColor: theme.colors.foregroundMuted },
    badgeLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
    },
    details: {
      padding: compact ? 16 : 20,
      borderRadius: 0,
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
      gap: 20,
    },
    detailsHeader: { gap: 4 },
    inspectorSection: { gap: 8 },
    dependencyList: { gap: 8 },
    dependency: {
      minHeight: 56,
      borderRadius: 0,
      paddingHorizontal: 12,
      paddingVertical: 9,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
    },
    dependencyOn: { borderLeftWidth: 2, borderLeftColor: theme.colors.foreground },
    dependencyCopy: { flex: 1, minWidth: 0, gap: 2 },
    dependencyTitle: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontWeight: "500",
    },
    dependencyState: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
    },
    error: {
      ...typography.ui,
      color: factorySendBackColor(theme),
      lineHeight: typography.size(20),
    },
    footer: {
      minHeight: 72,
      paddingHorizontal: compact ? 16 : 24,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderTopColor: border,
      flexDirection: compact ? "column" : "row",
      alignItems: compact ? "stretch" : "center",
      gap: 12,
      backgroundColor: theme.colors.surface0,
    },
    footerCopy: { flex: compact ? undefined : 1, minWidth: 0, gap: 2 },
    primary: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: 0,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: primaryActionTone === "accent" ? theme.colors.accent : theme.colors.surface1,
    },
    primaryLabel: {
      ...typography.ui,
      color:
        primaryActionTone === "accent" ? theme.colors.accentForeground : theme.colors.foreground,
      fontWeight: "600",
    },
    sendBack: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: 0,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: factorySendBackFill(theme),
    },
    sendBackLabel: {
      ...typography.ui,
      color: theme.colors.accentForeground,
      fontWeight: "600",
    },
    secondary: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: 0,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
    },
    secondaryLabel: { ...typography.ui, color: theme.colors.foreground, fontWeight: "600" },
    disabled: { opacity: 0.5 },
  };
}

function sameEdges(
  left: readonly FactoryBuilderEdge[],
  right: readonly FactoryBuilderEdge[],
): boolean {
  const leftKeys = left.map(builderEdgeKey).sort();
  const rightKeys = right.map(builderEdgeKey).sort();
  return (
    leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index])
  );
}

function stationName(node: FactoryBuilderNode): string {
  return displayNameForStation(node.role, node.id);
}

export function FactoryBuilder({
  theme,
  compact,
  cwd,
  workspaceId,
  factoryId,
  revision,
  primaryActionTone,
  onClose,
  onSnapshot,
}: FactoryBuilderProps) {
  const getRpc = useRpc(factoryBuilderGetRpc);
  const saveRpc = useRpc(factoryBuilderSaveRpc);
  const styles = useMemo(
    () => createBuilderStyles(theme, compact, primaryActionTone),
    [theme, compact, primaryActionTone],
  );
  const [state, setState] = useState<FactoryBuilderState | null>(null);
  const [savedEdges, setSavedEdges] = useState<FactoryBuilderEdge[]>([]);
  const [customEdges, setCustomEdges] = useState<FactoryBuilderEdge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadedRevision, setLoadedRevision] = useState(revision);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editable, setEditable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardPrompt, setDiscardPrompt] = useState(false);
  const [needsRepair, setNeedsRepair] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDiscardPrompt(false);
    void (async () => {
      try {
        const result = await getRpc({ cwd, workspaceId, factoryId });
        if (cancelled) {
          return;
        }
        if (!result.ok || !result.state) {
          setState(null);
          setEditable(false);
          setNeedsRepair(false);
          setError(result.message ?? "Could not load this workflow.");
          return;
        }
        const builderState = result.state;
        setState(builderState);
        setSavedEdges(builderState.customEdges);
        setCustomEdges(builderState.customEdges);
        setEditable(result.editable);
        setError(result.message);
        setNeedsRepair(Boolean(result.code?.startsWith("builder_graph_")));
        setLoadedRevision(result.snapshot?.revision ?? revision);
        setSelectedId((current) => {
          if (builderState.nodes.some((node) => node.id === current)) {
            return current;
          }
          const firstRequiredTarget = builderState.nodes.find((node) =>
            builderState.systemEdges.some((edge) => edge.to === node.id),
          );
          return firstRequiredTarget?.id ?? builderState.nodes[0]?.id ?? null;
        });
        if (result.snapshot) {
          onSnapshot(result.snapshot);
        }
      } catch (caught) {
        if (!cancelled) {
          setState(null);
          setEditable(false);
          setNeedsRepair(false);
          setError(caught instanceof Error ? caught.message : "Could not load this workflow.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd, workspaceId, factoryId, getRpc, onSnapshot, revision]);

  const ranks = useMemo(
    () => (state ? builderRanks(state.nodes, state.systemEdges, customEdges) : []),
    [customEdges, state],
  );
  const selected = state?.nodes.find((node) => node.id === selectedId) ?? null;
  const dirty = !sameEdges(savedEdges, customEdges);
  const invalidGraph = Boolean(state && state.nodes.length > 0 && ranks.length === 0);

  function toggleDependency(from: string, to: string) {
    if (!state || !editable || saving) {
      return;
    }
    const next = toggleBuilderDependency({
      from,
      to,
      nodes: state.nodes,
      systemEdges: state.systemEdges,
      customEdges,
    });
    setError(next.error);
    if (!next.error) {
      setCustomEdges(next.customEdges);
      setDiscardPrompt(false);
    }
  }

  async function saveAndClose() {
    if (!state || (!dirty && !needsRepair) || !editable) {
      return;
    }
    setSaving(true);
    setError(null);
    setDiscardPrompt(false);
    try {
      const result = await saveRpc({
        cwd,
        workspaceId,
        factoryId,
        id: `builder_${Date.now()}`,
        expectedRevision: loadedRevision,
        state: {
          planFingerprint: state.planFingerprint,
          customEdges,
        },
      });
      if (!result.ok || !result.state) {
        setError(result.message ?? "Could not save this workflow.");
        if (result.snapshot) {
          setLoadedRevision(result.snapshot.revision);
          onSnapshot(result.snapshot);
        }
        return;
      }
      setState(result.state);
      setSavedEdges(result.state.customEdges);
      setCustomEdges(result.state.customEdges);
      setEditable(result.editable);
      setNeedsRepair(false);
      if (result.snapshot) {
        setLoadedRevision(result.snapshot.revision);
        onSnapshot(result.snapshot);
      }
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save this workflow.");
    } finally {
      setSaving(false);
    }
  }

  function requestClose() {
    if (dirty) {
      setDiscardPrompt(true);
      return;
    }
    onClose();
  }

  function renderNode(node: FactoryBuilderNode) {
    const dependencies = state
      ? builderDependenciesFor(node.id, state.systemEdges, customEdges)
      : { system: [], custom: [] };
    const dependencyNames = [...dependencies.system, ...dependencies.custom]
      .map((id) => state?.nodes.find((candidate) => candidate.id === id))
      .filter((candidate): candidate is FactoryBuilderNode => Boolean(candidate))
      .map(stationName);
    const selectedNode = node.id === selectedId;
    return (
      <Pressable
        key={node.id}
        testID={`factory-builder-station-${node.id}`}
        accessibilityRole="button"
        accessibilityLabel={`${stationName(node)}, ${labelForRole(node.role)}, ${node.provider}${
          dependencyNames.length > 0
            ? `, starts after ${dependencyNames.join(", ")}`
            : ", starts with the Factory"
        }`}
        accessibilityState={{ selected: selectedNode }}
        onPress={() => setSelectedId(node.id)}
        style={[styles.node, selectedNode ? styles.nodeSelected : null]}
      >
        <Text style={styles.nodeTitle}>{stationName(node)}</Text>
        <Text style={styles.nodeMeta}>
          {labelForRole(node.role)} · model selected automatically
        </Text>
        <Text style={styles.nodeDependency}>
          {dependencyNames.length > 0
            ? `Starts after ${dependencyNames.join(", ")}`
            : "Starts with the Factory"}
        </Text>
        {dependencies.system.length > 0 ? (
          <Text style={styles.nodeMeta}>Required handoff</Text>
        ) : dependencies.custom.length > 0 ? (
          <Text style={styles.nodeMeta}>
            {dependencies.custom.length} optional wait{dependencies.custom.length === 1 ? "" : "s"}
          </Text>
        ) : null}
      </Pressable>
    );
  }

  const dependencyChoices = useMemo(() => {
    if (!state || !selected) {
      return [];
    }
    return state.nodes
      .filter((node) => node.id !== selected.id)
      .map((node) => {
        const edge = { from: node.id, to: selected.id };
        const key = builderEdgeKey(edge);
        const required = state.systemEdges.some((candidate) => builderEdgeKey(candidate) === key);
        const added = customEdges.some((candidate) => builderEdgeKey(candidate) === key);
        const attempt =
          !required && !added
            ? toggleBuilderDependency({
                from: node.id,
                to: selected.id,
                nodes: state.nodes,
                systemEdges: state.systemEdges,
                customEdges,
              })
            : null;
        return { node, required, added, createsLoop: Boolean(attempt?.error) };
      })
      .filter((choice) => choice.required || choice.added || !choice.createsLoop);
  }, [customEdges, selected, state]);
  const showFooter = Boolean(
    state && (discardPrompt || error || !editable || needsRepair || dirty),
  );

  return (
    <View style={styles.screen} testID="factory-builder">
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to Agent Squad"
          onPress={requestClose}
          style={styles.back}
        >
          <Text style={styles.backLabel}>Back</Text>
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.kicker}>FACTORY FLOOR · BEFORE START</Text>
          <Text style={styles.title}>Run order</Text>
          {!compact ? (
            <Text style={styles.subtitle}>
              Required handoffs stay locked. Add a wait only when another station must finish first.
            </Text>
          ) : null}
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.page}>
        {loading ? (
          <View style={styles.empty}>
            <Text style={styles.body}>Loading workflow…</Text>
          </View>
        ) : null}
        {!loading && !state ? (
          <View style={styles.empty}>
            <Text style={styles.body}>This Factory does not have an editable plan.</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </View>
        ) : null}
        {!loading && state ? (
          <>
            <View style={styles.workflow} accessibilityLabel="Factory workflow stations">
              <View style={styles.workflowHeader}>
                <Text style={styles.kicker}>WORKFLOW</Text>
                <Text style={styles.subtitle}>
                  Stations in the same stage can work together. Select a station to inspect it.
                </Text>
              </View>
              {invalidGraph ? (
                <View style={styles.empty}>
                  <Text style={styles.error}>
                    This workflow has a dependency loop. Reopen or reset the saved graph.
                  </Text>
                </View>
              ) : (
                ranks.map((rank, index) => (
                  <View key={`rank-${String(index)}`}>
                    <View style={styles.stage}>
                      <View style={styles.stageHeader}>
                        <Text style={styles.stageLabel}>STAGE {index + 1}</Text>
                        {rank.length > 1 ? (
                          <Text style={styles.stageHint}>RUNS TOGETHER</Text>
                        ) : null}
                      </View>
                      <View style={styles.stageCards}>{rank.map(renderNode)}</View>
                    </View>
                    {index < ranks.length - 1 ? (
                      <View style={styles.connector} accessibilityElementsHidden>
                        <Text style={styles.connectorLabel}>↓ THEN</Text>
                      </View>
                    ) : null}
                  </View>
                ))
              )}
            </View>

            {selected ? (
              <View style={styles.details} testID="factory-builder-inspector">
                <View style={styles.detailsHeader}>
                  <Text style={styles.kicker}>SELECTED STATION</Text>
                  <Text style={styles.title}>{stationName(selected)}</Text>
                  <Text style={styles.muted}>
                    {labelForRole(selected.role)} · model selected automatically
                  </Text>
                </View>
                <View style={styles.inspectorSection}>
                  <Text style={styles.body}>Starts after</Text>
                  <Text style={styles.muted}>
                    Required handoffs come from the template. Optional waits apply only to this run.
                  </Text>
                  <View style={styles.dependencyList}>
                    {dependencyChoices.map(({ node, required, added }) => {
                      const on = required || added;
                      if (required) {
                        return (
                          <View
                            key={node.id}
                            accessible
                            accessibilityLabel={`${stationName(selected)} starts after ${stationName(node)}, required by template`}
                            style={[styles.dependency, styles.dependencyOn]}
                          >
                            <View style={styles.dependencyCopy}>
                              <Text style={styles.dependencyTitle}>{stationName(node)}</Text>
                              <Text style={styles.dependencyState}>Required by template</Text>
                            </View>
                            <Text style={styles.body}>Required</Text>
                          </View>
                        );
                      }
                      const disabled = !editable || saving;
                      return (
                        <Pressable
                          key={node.id}
                          testID={`factory-builder-dependency-${node.id}-${selected.id}`}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`${stationName(selected)} starts after ${stationName(node)}`}
                          accessibilityState={{ checked: on, disabled }}
                          disabled={disabled}
                          onPress={() => toggleDependency(node.id, selected.id)}
                          style={[styles.dependency, on ? styles.dependencyOn : null]}
                        >
                          <View style={styles.dependencyCopy}>
                            <Text style={styles.dependencyTitle}>{stationName(node)}</Text>
                            <Text style={styles.dependencyState}>
                              {added ? "Added for this run" : "Add optional wait"}
                            </Text>
                          </View>
                          <Text style={styles.body}>{added ? "✓" : "+"}</Text>
                        </Pressable>
                      );
                    })}
                    {dependencyChoices.length === 0 ? (
                      <Text style={styles.muted}>
                        No optional waits are available for this station.
                      </Text>
                    ) : null}
                  </View>
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {showFooter ? (
        <View style={styles.footer}>
          <View style={styles.footerCopy}>
            {discardPrompt ? (
              <Text style={styles.error}>Discard the unsaved run-order change?</Text>
            ) : error ? (
              <Text style={styles.error}>{error}</Text>
            ) : (
              <Text style={styles.muted}>
                {!editable
                  ? "This plan is no longer editable."
                  : needsRepair
                    ? "Save once to repair this run order."
                    : dirty
                      ? "One or more optional waits changed."
                      : "Required handoffs are ready."}
              </Text>
            )}
          </View>
          {discardPrompt ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Keep editing"
                onPress={() => setDiscardPrompt(false)}
                style={styles.secondary}
              >
                <Text style={styles.secondaryLabel}>Keep editing</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Discard run-order changes"
                onPress={onClose}
                style={styles.sendBack}
              >
                <Text style={styles.sendBackLabel}>Discard</Text>
              </Pressable>
            </>
          ) : dirty || needsRepair ? (
            <Pressable
              testID="factory-builder-save"
              accessibilityRole="button"
              accessibilityLabel={saving ? "Saving run order" : "Save run order and return"}
              accessibilityState={{ disabled: !editable || saving }}
              disabled={!editable || saving}
              onPress={() => void saveAndClose()}
              style={[
                !editable || saving ? styles.secondary : styles.primary,
                !editable || saving ? styles.disabled : null,
              ]}
            >
              <Text style={!editable || saving ? styles.secondaryLabel : styles.primaryLabel}>
                {saving ? "Saving…" : "Save and return"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
