import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@openkals/plugin";
import { MarkdownText } from "../markdown-text.client";
import { factoryTypography } from "../factory-typography.client";
import type { CostlyConfirmation } from "../costly-action.shared";
import type { ProposalStationView, ProposalView } from "./proposal-view.shared";

export interface ProposalPoolEntry {
  provider: string;
  independenceClass: string | null;
  isDefault: boolean;
  signedOut: boolean;
}

export interface ProposalStandardsLink {
  kind: "designSystem" | "brand" | "guidelines" | "artifacts";
  path: string;
}

const STANDARDS_LABEL: Record<ProposalStandardsLink["kind"], string> = {
  designSystem: "Design system",
  brand: "Brand",
  guidelines: "Guidelines",
  artifacts: "Artifacts",
};

export interface ProposalStationDraft {
  name: string;
  charge: string;
  authority: "read" | "network_read" | "write" | "verify";
  binding: string | null;
}

const AUTHORITIES = [
  { value: "read", label: "Reads" },
  { value: "write", label: "Writes" },
  { value: "verify", label: "Verifies" },
  { value: "network_read", label: "Reads the network" },
] as const;

const LAYER_LABEL: Record<string, string> = {
  pack_lens: "pack lens",
  role_library: "role library",
  goal_responsibility: "this goal",
  user_edit: "your edit",
};

function createStyles(theme: PluginTheme, compact: boolean) {
  const typography = factoryTypography(theme);
  return {
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(20, 18, 13, 0.45)",
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    sheet: {
      width: "90%" as const,
      height: "90%" as const,
      backgroundColor: theme.colors.surface0,
      borderWidth: 1,
      borderColor: theme.colors.border,
      overflow: "hidden" as const,
    },
    header: {
      padding: compact ? 16 : 24,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      gap: 6,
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
    caption: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
    },
    content: { flex: 1, minHeight: 0 },
    column: { padding: compact ? 16 : 24, gap: 16 },
    summary: { gap: 6 },
    summaryRow: { flexDirection: "row" as const, gap: 12, alignItems: "flex-start" as const },
    summaryLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
      width: 104,
    },
    station: {
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: compact ? 12 : 16,
      gap: 6,
    },
    stationRow: {
      flexDirection: "row" as const,
      justifyContent: "space-between" as const,
      alignItems: "center" as const,
      gap: 12,
      flexWrap: "wrap" as const,
    },
    layer: { gap: 2, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: theme.colors.border },
    layerWinning: { borderLeftColor: theme.colors.foreground },
    layerOrigin: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
    },
    chip: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
      paddingHorizontal: 6,
      paddingVertical: 2,
      backgroundColor: theme.colors.surface1,
    },
    button: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      paddingHorizontal: 14,
      minHeight: 32,
      justifyContent: "center" as const,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    actionButton: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      paddingHorizontal: 16,
      minHeight: 44,
      justifyContent: "center" as const,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    // One filled accent on the screen, and only on the action that can run.
    primary: { backgroundColor: theme.colors.accent, borderWidth: 0 },
    primaryText: { color: theme.colors.accentForeground },
    // A selected choice is an Ink bar, not a filled accent.
    selected: { borderLeftWidth: 2, borderLeftColor: theme.colors.foreground },
    buttonText: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
    },
    footer: {
      padding: compact ? 16 : 20,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
      flexDirection: "row" as const,
      justifyContent: "space-between" as const,
      alignItems: "center" as const,
      gap: 12,
      flexWrap: "wrap" as const,
    },
    input: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 10,
      backgroundColor: theme.colors.surface0,
    },
    field: { gap: 6 },
    pool: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
      paddingTop: 12,
      gap: 8,
    },
    poolRow: {
      flexDirection: "row" as const,
      justifyContent: "space-between" as const,
      gap: 12,
      alignItems: "center" as const,
      flexWrap: "wrap" as const,
    },
    error: {
      ...typography.ui,
      color: theme.colors.statusDanger,
      fontSize: typography.size(13),
      lineHeight: typography.size(19),
    },
  };
}

export type ProposalStyles = ReturnType<typeof createStyles>;

export function FactoryProposalOverlay(props: {
  visible: boolean;
  theme: PluginTheme;
  compact: boolean;
  view: ProposalView;
  pool: readonly ProposalPoolEntry[];
  signedOutProviders: readonly string[];
  standards: readonly ProposalStandardsLink[];
  busy: boolean;
  /** A provider blocker stops the start until it is resolved. */
  blocked: string | null;
  error: string | null;
  onBack: () => void;
  onStart: () => void;
  onSkip: () => void;
  onEditDraft: (stationId: string, draft: ProposalStationDraft) => void;
  onSaveTeam: () => void;
  savedTeamName: string | null;
  pendingStart: CostlyConfirmation | null;
  onConfirmStart: () => void;
  onDismissStart: () => void;
}) {
  const styles = useMemo(
    () => createStyles(props.theme, props.compact),
    [props.theme, props.compact],
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [poolOpen, setPoolOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const toggle = useCallback((stationId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(stationId)) next.delete(stationId);
      else next.add(stationId);
      return next;
    });
  }, []);

  if (!props.visible) return null;

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!props.busy) props.onBack();
      }}
    >
      <View style={styles.backdrop} testID="factory-proposal-backdrop">
        <View style={styles.sheet} testID="factory-proposal-overlay">
          <View style={styles.header}>
            <Text style={styles.title}>Shape a team for this goal</Text>
            <Text style={styles.muted}>Nothing starts until you approve.</Text>
            {props.view.goal ? (
              <MarkdownText
                theme={props.theme}
                source={props.view.goal}
                textStyle={styles.body}
                density="compact"
                maxBlocks={2}
              />
            ) : null}
          </View>
          <ScrollView
            style={styles.content}
            contentContainerStyle={styles.column}
            testID="factory-proposal-body"
          >
            <View style={styles.summary} testID="factory-proposal-summary">
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Team shape</Text>
                <Text style={styles.body}>{props.view.teamShape}</Text>
              </View>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Independence</Text>
                <Text style={styles.body}>{props.view.independence}</Text>
              </View>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Authority</Text>
                <Text style={styles.body}>{props.view.authority}</Text>
              </View>
            </View>
            {props.view.stations.map((station) => (
              <ProposalStation
                key={station.id}
                station={station}
                styles={styles}
                compact={props.compact}
                expanded={expanded.has(station.id)}
                editing={editing === station.id}
                pool={props.pool}
                onToggle={() => toggle(station.id)}
                onEdit={() => setEditing(station.id)}
                onCancelEdit={() => setEditing(null)}
                onSave={(draft) => {
                  props.onEditDraft(station.id, draft);
                  setEditing(null);
                }}
              />
            ))}
            {props.standards.length ? (
              <View style={styles.pool} testID="factory-proposal-standards">
                <Text style={styles.body}>Standards this run follows</Text>
                {props.standards.map((link) => (
                  <View key={`${link.kind}:${link.path}`} style={styles.poolRow}>
                    <Text style={styles.muted}>{STANDARDS_LABEL[link.kind]}</Text>
                    <Text style={styles.caption}>{link.path}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            <View style={styles.pool} testID="factory-proposal-pool">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={poolOpen ? "Hide provider pool" : "Show provider pool"}
                accessibilityState={{ expanded: poolOpen }}
                onPress={() => setPoolOpen((open) => !open)}
              >
                <Text style={styles.body}>
                  Provider pool · {props.pool.length} binding{props.pool.length === 1 ? "" : "s"}
                </Text>
              </Pressable>
              {props.signedOutProviders.length ? (
                <Text style={styles.muted}>
                  Signed out: {props.signedOutProviders.join(", ")}. Sign in before starting.
                </Text>
              ) : null}
              {poolOpen ? (
                <View style={{ gap: 8 }}>
                  {props.pool.map((entry) => (
                    <View key={entry.provider} style={styles.poolRow}>
                      <Text style={styles.body}>{entry.provider}</Text>
                      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                        {entry.independenceClass ? (
                          <Text style={styles.chip}>{entry.independenceClass}</Text>
                        ) : null}
                        {entry.isDefault ? <Text style={styles.chip}>host default</Text> : null}
                        {entry.signedOut ? <Text style={styles.chip}>signed out</Text> : null}
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
            {props.error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {props.error}
              </Text>
            ) : null}
            <View style={{ gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Save this team as a reusable template"
                disabled={props.busy}
                onPress={props.onSaveTeam}
                style={[styles.button, props.busy ? { opacity: 0.5 } : null]}
                testID="factory-proposal-save-team"
              >
                <Text style={styles.buttonText}>Save this team as a template</Text>
              </Pressable>
              {props.savedTeamName ? (
                <Text style={styles.muted} testID="factory-proposal-saved-team">
                  Saved as {props.savedTeamName}. It is in your saved workflows.
                </Text>
              ) : null}
            </View>
          </ScrollView>
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to planning"
              disabled={props.busy}
              onPress={props.onBack}
              style={[styles.actionButton, props.busy ? { opacity: 0.5 } : null]}
              testID="factory-proposal-back"
            >
              <Text style={styles.buttonText}>Back</Text>
            </Pressable>
            {props.pendingStart ? (
              <>
                <View style={{ gap: 4 }}>
                  <Text style={styles.body}>{props.pendingStart.title}</Text>
                  <Text style={styles.muted}>Host: {props.pendingStart.hostName}</Text>
                  <Text style={styles.muted}>{props.pendingStart.estimate}</Text>
                  <Text style={styles.muted}>{props.pendingStart.cancelBehavior}</Text>
                </View>
                <View style={{ flexDirection: "row", gap: 12 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel the start"
                    onPress={props.onDismissStart}
                    style={styles.actionButton}
                    testID="factory-proposal-confirm-cancel"
                  >
                    <Text style={styles.buttonText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={props.pendingStart.confirmLabel ?? "Start Factory"}
                    onPress={props.onConfirmStart}
                    style={[styles.actionButton, styles.primary]}
                    testID="factory-proposal-confirm-start"
                  >
                    <Text style={[styles.buttonText, styles.primaryText]}>
                      {props.pendingStart.confirmLabel ?? "Start Factory"}
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                {props.blocked ? (
                  <Text style={styles.muted} testID="factory-proposal-blocked">
                    {props.blocked}
                  </Text>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Skip the proposal and start now"
                  disabled={props.busy || Boolean(props.blocked)}
                  onPress={props.onSkip}
                  style={[
                    styles.actionButton,
                    props.busy || props.blocked ? { opacity: 0.5 } : null,
                  ]}
                  testID="factory-proposal-skip"
                >
                  <Text style={styles.buttonText}>Skip and start</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Start the proposed team"
                  disabled={props.busy || Boolean(props.blocked)}
                  onPress={props.onStart}
                  style={[
                    styles.actionButton,
                    // The one filled accent belongs to an action that can run.
                    props.busy || props.blocked ? null : styles.primary,
                    props.busy || props.blocked ? { opacity: 0.5 } : null,
                  ]}
                  testID="factory-proposal-start"
                >
                  <Text
                    style={[
                      styles.buttonText,
                      props.busy || props.blocked ? null : styles.primaryText,
                    ]}
                  >
                    {props.busy ? "Starting…" : "Start the team"}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

function ProposalStation(props: {
  station: ProposalStationView;
  styles: ProposalStyles;
  compact: boolean;
  expanded: boolean;
  editing: boolean;
  pool: readonly ProposalPoolEntry[];
  onToggle: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSave: (draft: ProposalStationDraft) => void;
}) {
  const { station, styles } = props;
  const [name, setName] = useState(station.name);
  const [charge, setCharge] = useState(station.merged);
  const [authority, setAuthority] = useState(station.authority);
  const [binding, setBinding] = useState<string | null>(station.binding);

  // Reset the form when an edit opens, not whenever the proposal refreshes:
  // the view rebuilds its station objects on every poll, and resetting on
  // identity threw away a model the user had just picked.
  useEffect(() => {
    if (!props.editing) return;
    setName(station.name);
    setCharge(station.merged);
    setAuthority(station.authority);
    setBinding(station.binding);
  }, [props.editing, station.id]);

  if (props.editing) {
    return (
      <View style={styles.station} testID={`factory-proposal-editor-${station.id}`}>
        <Text style={styles.body}>Edit {station.name}</Text>
        <View style={styles.field}>
          <Text style={styles.summaryLabel}>Name</Text>
          <TextInput
            accessibilityLabel="Station name"
            value={name}
            onChangeText={setName}
            editable={!props.compact || true}
            style={styles.input}
            testID={`factory-proposal-name-${station.id}`}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.summaryLabel}>Charge</Text>
          <TextInput
            accessibilityLabel="Station charge"
            multiline
            value={charge}
            onChangeText={setCharge}
            style={[styles.input, { minHeight: 96 }]}
            testID={`factory-proposal-charge-${station.id}`}
          />
          <Text style={styles.caption}>
            Saving adds a “your edit” layer on top of the layers below it.
          </Text>
        </View>
        <View style={styles.field}>
          <Text style={styles.summaryLabel}>Authority</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {AUTHORITIES.map((option) => (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: authority === option.value }}
                onPress={() => setAuthority(option.value)}
                style={[styles.button, authority === option.value ? styles.selected : null]}
                testID={`factory-proposal-authority-${station.id}-${option.value}`}
              >
                <Text style={styles.buttonText}>{option.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.field}>
          <Text style={styles.summaryLabel}>Provider binding</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: binding === null }}
              onPress={() => setBinding(null)}
              style={[styles.button, binding === null ? styles.selected : null]}
              testID={`factory-proposal-binding-${station.id}-auto`}
            >
              <Text style={styles.buttonText}>Host default</Text>
            </Pressable>
            {props.pool.map((entry) => (
              <Pressable
                key={entry.provider}
                accessibilityRole="radio"
                accessibilityState={{ checked: binding === entry.provider }}
                disabled={entry.signedOut}
                onPress={() => setBinding(entry.provider)}
                style={[
                  styles.button,
                  binding === entry.provider ? styles.selected : null,
                  entry.signedOut ? { opacity: 0.5 } : null,
                ]}
                testID={`factory-proposal-binding-${station.id}-${entry.provider}`}
              >
                <Text style={styles.buttonText}>{entry.provider}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.caption}>A signed-out provider cannot be bound.</Text>
        </View>
        <View style={styles.stationRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel the station edit"
            onPress={props.onCancelEdit}
            style={styles.button}
            testID={`factory-proposal-cancel-${station.id}`}
          >
            <Text style={styles.buttonText}>Cancel</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Save ${station.name}`}
            onPress={() => props.onSave({ name, charge, authority, binding })}
            style={styles.button}
            testID={`factory-proposal-save-${station.id}`}
          >
            <Text style={styles.buttonText}>Save</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const winning = station.layers.at(-1);
  return (
    <View style={styles.station} testID={`factory-proposal-station-${station.id}`}>
      <View style={styles.stationRow}>
        <Text style={styles.body}>{station.name}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${station.name}`}
          onPress={props.onEdit}
          style={styles.button}
          testID={`factory-proposal-edit-${station.id}`}
        >
          <Text style={styles.buttonText}>Edit</Text>
        </Pressable>
      </View>
      {station.responsibility ? <Text style={styles.muted}>{station.responsibility}</Text> : null}
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <Text style={styles.chip}>{station.binding ?? "host default"}</Text>
        <Text style={styles.chip}>{station.authorityLabel}</Text>
        <Text style={styles.chip}>{station.role}</Text>
      </View>
      {/* The decision first; the prompt layers behind it open on request. */}
      {station.layers.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            props.expanded
              ? `Hide the charge stack for ${station.name}`
              : `Show the charge stack for ${station.name}`
          }
          accessibilityState={{ expanded: props.expanded }}
          onPress={props.onToggle}
        >
          <Text style={styles.muted}>
            {props.expanded ? "Hide charge stack" : "Show charge stack"}
          </Text>
        </Pressable>
      ) : null}
      {!props.expanded ? null : (
        <View style={{ gap: 6 }} testID={`factory-proposal-layers-${station.id}`}>
          {station.layers.map((layer, index) => (
            <View
              key={`${layer.origin}:${index}`}
              style={[
                styles.layer,
                index === station.layers.length - 1 ? styles.layerWinning : null,
              ]}
            >
              <Text style={styles.layerOrigin}>{LAYER_LABEL[layer.origin] ?? layer.origin}</Text>
              <Text style={styles.caption} numberOfLines={3}>
                {layer.text}
              </Text>
            </View>
          ))}
          {winning ? (
            <Text style={styles.caption}>
              {LAYER_LABEL[winning.origin] ?? winning.origin} wins.
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
