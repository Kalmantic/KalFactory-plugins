import { bindFactoryFloorStartComposer, type PluginTheme } from "@openkals/plugin";
import React from "react";
import {
  Pressable,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  shouldBindFactoryFloorStartComposer,
  type FloorComposerSlot,
} from "./factory-composer.shared";
import type { FloorHeroMetric, FloorStat } from "./factory-viz.shared";
import { progressPercent } from "./factory-viz.shared";
import {
  factoryStatusColor,
  factorySquadStatusSurface,
  factorySendBackLabel,
  factorySendBackFill,
  type FactoryPrimaryActionTone,
} from "./factory-visual-signals.shared";
import { factoryTypography } from "./factory-typography.client";
import { wikiReadingStyles } from "./factory-wiki-reading-styles.client";

export interface FloorStyles {
  screen: ViewStyle;
  tabs: ViewStyle;
  tab: ViewStyle;
  tabActive: ViewStyle;
  tabDisabled: ViewStyle;
  tabLabel: TextStyle;
  tabLabelActive: TextStyle;
  pane: ViewStyle;
  split: ViewStyle;
  main: ViewStyle;
  side: ViewStyle;
  pad: ViewStyle;
  watchCompactScroll: ViewStyle;
  lab: TextStyle;
  kicker: TextStyle;
  title: TextStyle;
  headline: TextStyle;
  goalHeadline: TextStyle;
  body: TextStyle;
  muted: TextStyle;
  term: TextStyle;
  estimateValue: TextStyle;
  estimateValueProminent: TextStyle;
  estimateInfo: ViewStyle;
  danger: TextStyle;
  working: TextStyle;
  warning: TextStyle;
  card: ViewStyle;
  cardOn: ViewStyle;
  cardWorking: ViewStyle;
  cardWaiting: ViewStyle;
  panel: ViewStyle;
  listRow: ViewStyle;
  heroRow: ViewStyle;
  heroValue: TextStyle;
  heroUnit: TextStyle;
  progressTrack: ViewStyle;
  progressFill: ViewStyle;
  statGrid: ViewStyle;
  statCell: ViewStyle;
  statValue: TextStyle;
  statLabel: TextStyle;
  row: ViewStyle;
  editorial: ViewStyle;
  editorialMain: ViewStyle;
  editorialAside: ViewStyle;
  chipRow: ViewStyle;
  chip: ViewStyle;
  chipOn: ViewStyle;
  chipLabel: TextStyle;
  chipLabelOn: TextStyle;
  groupGrid: ViewStyle;
  wikiSplit: ViewStyle;
  wikiNav: ViewStyle;
  wikiNavRail: ViewStyle;
  wikiNavRailHeader: ViewStyle;
  wikiNavScroller: ViewStyle;
  wikiNavItem: ViewStyle;
  wikiNavOn: ViewStyle;
  wikiNavItemTop: ViewStyle;
  wikiNavLabel: TextStyle;
  wikiNavLabelOn: TextStyle;
  wikiNavMeta: TextStyle;
  wikiNavMetaOn: TextStyle;
  wikiStatusRow: ViewStyle;
  wikiStatusDot: ViewStyle;
  wikiStatusDotReady: ViewStyle;
  wikiStatusDotGap: ViewStyle;
  wikiContent: ViewStyle;
  wikiPage: ViewStyle;
  wikiPageHidden: ViewStyle;
  wikiCurrentHeader: ViewStyle;
  wikiPath: TextStyle;
  wikiDocumentCard: ViewStyle;
  toolbar: ViewStyle;
  field: TextStyle;
  fieldMultiline: TextStyle;
  primary: ViewStyle;
  primaryLabel: TextStyle;
  sendBack: ViewStyle;
  sendBackLabel: TextStyle;
  secondary: ViewStyle;
  secondaryHovered: ViewStyle;
  secondaryLabel: TextStyle;
  disabled: ViewStyle;
  watchProgress: ViewStyle;
  watchProgressSegment: ViewStyle;
  watchProgressDone: ViewStyle;
  watchProgressActive: ViewStyle;
  watchProgressWaiting: ViewStyle;
  watchProgressFailed: ViewStyle;
  squad: ViewStyle;
  squadHeader: ViewStyle;
  squadHeading: TextStyle;
  squadMeta: TextStyle;
  floorBoard: ViewStyle;
  termCard: ViewStyle;
  termCardSuccess: ViewStyle;
  termCardWarning: ViewStyle;
  termCardDanger: ViewStyle;
  termCardOn: ViewStyle;
  termBar: ViewStyle;
  termBarTop: ViewStyle;
  termPv: TextStyle;
  termStatusLabel: TextStyle;
  termSt: TextStyle;
  termStRun: TextStyle;
  termStWarning: TextStyle;
  termStDanger: TextStyle;
  termStDone: TextStyle;
  termStatusBadge: ViewStyle;
  termStatusBadgeRun: ViewStyle;
  termStatusBadgeWarning: ViewStyle;
  termStatusBadgeDanger: ViewStyle;
  termStatusBadgeDone: ViewStyle;
  termStatusDot: ViewStyle;
  termStatusDotRun: ViewStyle;
  termStatusDotWarning: ViewStyle;
  termStatusDotDanger: ViewStyle;
  termStatusDotDone: ViewStyle;
  termBarBtn: ViewStyle;
  termBarGlyph: TextStyle;
  termSpacer: ViewStyle;
  termPin: ViewStyle;
  termPinLabel: TextStyle;
  termBody: ViewStyle;
  termBodyWithFinding: ViewStyle;
  termFinding: TextStyle;
  termName: TextStyle;
  termPurpose: TextStyle;
  termJob: TextStyle;
  termFt: ViewStyle;
  termCur: ViewStyle;
  termCurRun: ViewStyle;
  termCurWarning: ViewStyle;
  termCurDanger: ViewStyle;
  termCompletionPulse: ViewStyle;
  gridPop: ViewStyle;
  gridPopBtn: ViewStyle;
  gridPopOn: ViewStyle;
  gridPopLabel: TextStyle;
  gridMini: ViewStyle;
  gridMiniCell: ViewStyle;
  gridMiniCellOn: ViewStyle;
  steer: ViewStyle;
  stage: ViewStyle;
  inspectWide: ViewStyle;
  inspectCompact: ViewStyle;
  inspectHeader: ViewStyle;
  inspectBody: ViewStyle;
  kv: ViewStyle;
  kvKey: TextStyle;
  kvVal: TextStyle;
  table: ViewStyle;
  tableHead: ViewStyle;
  tableRow: ViewStyle;
  tableCell: ViewStyle;
  tableCellWide: ViewStyle;
  tableHeadLabel: TextStyle;
  thread: ViewStyle;
  threadLead: TextStyle;
  msg: ViewStyle;
  msgWho: TextStyle;
  youRow: ViewStyle;
  bubble: ViewStyle;
  bubbleText: TextStyle;
  convert: ViewStyle;
  convertStack: ViewStyle;
  overlay: ViewStyle;
  dim: ViewStyle;
  sheet: ViewStyle;
  sheetHeader: ViewStyle;
  sheetBody: ViewStyle;
  sheetFooter: ViewStyle;
  ghost: ViewStyle;
  ghostLabel: TextStyle;
  quiet: ViewStyle;
  quietHovered: ViewStyle;
  quietLabel: TextStyle;
  wikiEditor: ViewStyle;
  wikiPreview: ViewStyle;
  empty: ViewStyle;
}

/** The left edge the stage tabs and the Floor's content share. */
export function floorRail(compact: boolean): number {
  return compact ? 16 : 24;
}

export function createFloorStyles(
  theme: PluginTheme,
  compact: boolean,
  primaryActionTone: FactoryPrimaryActionTone = "accent",
): FloorStyles {
  const pad = floorRail(compact);
  const hairline = theme.colors.border || theme.colors.foregroundMuted;
  const success = factoryStatusColor(theme, "success");
  const warning = factoryStatusColor(theme, "warning");
  const danger = factoryStatusColor(theme, "danger");
  const typography = factoryTypography(theme);
  return {
    screen: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
    tabs: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: pad,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: hairline,
    },
    tab: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 5 },
    tabActive: { backgroundColor: theme.colors.surface1 },
    tabDisabled: { opacity: 0.4 },
    tabLabel: { ...typography.ui, color: theme.colors.foregroundMuted },
    tabLabelActive: { ...typography.ui, color: theme.colors.foreground, fontWeight: "600" },
    pane: { flex: 1, minHeight: 0, position: "relative", overflow: "visible" },
    split: { flex: 1, minHeight: 0, flexDirection: compact ? "column" : "row" },
    main: { flex: 1, minWidth: 0, minHeight: 0 },
    side: compact
      ? { minHeight: 180, borderTopWidth: 1, borderTopColor: hairline }
      : {
          width: 300,
          flexShrink: 0,
          borderLeftWidth: 1,
          borderLeftColor: hairline,
        },
    pad: { padding: pad, gap: 16 },
    watchCompactScroll: { flex: 1, minHeight: 0 },
    lab: { ...typography.ui, color: theme.colors.foregroundMuted, marginBottom: 8 },
    kicker: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontWeight: "500",
      letterSpacing: 1.2,
      fontSize: typography.size(11),
    },
    title: { ...typography.ui, color: theme.colors.foreground, marginBottom: 8 },
    headline: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(compact ? 22 : 28),
      fontWeight: "400",
      marginBottom: 8,
    },
    goalHeadline: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(compact ? 20 : 22),
      lineHeight: typography.size(compact ? 26 : 28),
      fontWeight: "500",
    },
    body: { ...typography.ui, color: theme.colors.foreground },
    muted: { ...typography.ui, color: theme.colors.foregroundMuted },
    term: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(12),
      fontWeight: "600",
    },
    estimateValue: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(14),
      fontWeight: "500",
    },
    estimateValueProminent: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(21),
      fontWeight: "500",
    },
    estimateInfo: {
      minWidth: compact ? 44 : 28,
      minHeight: compact ? 44 : 28,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
    },
    danger: { ...typography.ui, color: danger },
    working: { ...typography.ui, color: success, fontWeight: "600" },
    warning: { ...typography.ui, color: warning, fontWeight: "600" },
    card: { backgroundColor: theme.colors.surface1, borderRadius: 0, padding: 16, gap: 8 },
    cardOn: { borderLeftWidth: 2, borderLeftColor: theme.colors.foreground },
    cardWorking: {},
    cardWaiting: {},
    panel: {
      backgroundColor: theme.colors.surface1,
      borderRadius: 0,
      padding: 16,
      gap: 8,
    },
    listRow: { borderRadius: 0, padding: 16, gap: 8 },
    heroRow: { flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
    heroValue: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(compact ? 40 : 52),
      fontWeight: "500",
      lineHeight: typography.size(compact ? 44 : 56),
    },
    heroUnit: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(16),
      fontWeight: "400",
    },
    progressTrack: {
      height: 8,
      width: "100%",
      flexDirection: "row",
      borderRadius: 0,
      backgroundColor: theme.colors.surface1,
      overflow: "hidden",
    },
    progressFill: {
      height: 8,
      borderRadius: 0,
      backgroundColor: theme.colors.foreground,
    },
    statGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: compact ? 16 : 24,
    },
    statCell: { flexGrow: 1, flexBasis: compact ? 120 : 140, gap: 4 },
    statValue: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(compact ? 22 : 28),
      fontWeight: "500",
    },
    statLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "500",
      letterSpacing: 1.2,
    },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: 12,
    },
    editorial: {
      flexDirection: compact ? "column" : "row",
      alignItems: "stretch",
      gap: 12,
    },
    editorialMain: { flex: 2, minWidth: 0, gap: 8 },
    editorialAside: { flex: 1, minWidth: compact ? 0 : 220, gap: 8 },
    chipRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 8,
    },
    chip: {
      paddingVertical: 6,
      paddingHorizontal: 12,
      borderRadius: 8,
      backgroundColor: theme.colors.surface1,
    },
    chipOn: { backgroundColor: theme.colors.foreground },
    chipLabel: { ...typography.ui, color: theme.colors.foregroundMuted, fontWeight: "500" },
    chipLabelOn: { ...typography.ui, color: theme.colors.surface0, fontWeight: "500" },
    groupGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
    },
    ...wikiReadingStyles(theme, compact),
    toolbar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: compact ? "flex-start" : "space-between",
      flexWrap: compact ? "wrap" : "nowrap",
      gap: 12,
      paddingBottom: 8,
    },
    field: {
      ...typography.ui,
      color: theme.colors.foreground,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      backgroundColor: theme.colors.surface1,
      padding: 10,
      minHeight: 44,
    },
    fieldMultiline: { minHeight: 88, textAlignVertical: "top" },
    primary: {
      backgroundColor: primaryActionTone === "accent" ? theme.colors.accent : theme.colors.surface1,
      borderRadius: 8,
      paddingVertical: 8,
      paddingHorizontal: 12,
      alignSelf: "flex-start",
    },
    primaryLabel: {
      ...typography.ui,
      color:
        primaryActionTone === "accent" ? theme.colors.accentForeground : theme.colors.foreground,
    },
    sendBack: {
      backgroundColor: factorySendBackFill(theme),
      borderRadius: 8,
      paddingVertical: 8,
      paddingHorizontal: 12,
      alignSelf: "flex-start",
    },
    sendBackLabel: { ...typography.ui, color: factorySendBackLabel(theme) },
    secondary: {
      borderRadius: 8,
      paddingVertical: 8,
      paddingHorizontal: 12,
      alignSelf: "flex-start",
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
    },
    secondaryHovered: { backgroundColor: theme.colors.surface2 },
    secondaryLabel: { ...typography.ui, color: theme.colors.foreground },
    disabled: { opacity: 0.5 },
    watchProgress: { width: "100%", flexDirection: "row", gap: 4 },
    watchProgressSegment: {
      flex: 1,
      height: 7,
      minWidth: 2,
      backgroundColor: theme.colors.surface1,
      borderRadius: 4,
    },
    watchProgressDone: { backgroundColor: success },
    watchProgressActive: { borderWidth: 1, borderColor: success },
    watchProgressWaiting: { backgroundColor: warning },
    watchProgressFailed: { backgroundColor: danger },
    squad: {
      width: compact ? "100%" : undefined,
      flex: compact ? undefined : 1,
      minWidth: compact ? undefined : 180,
      gap: 12,
    },
    squadHeader: {
      minHeight: 22,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    squadHeading: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(12),
      fontWeight: "500",
      letterSpacing: 0.8,
    },
    squadMeta: {
      ...typography.data,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
    },
    floorBoard: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "stretch",
    },
    termCard: {
      borderWidth: 0,
      borderRadius: 5,
      backgroundColor: theme.colors.surface1,
      overflow: "hidden",
      minHeight: 0,
    },
    termCardSuccess: { backgroundColor: factorySquadStatusSurface(theme, "success") },
    termCardWarning: { backgroundColor: factorySquadStatusSurface(theme, "warning") },
    termCardDanger: { backgroundColor: factorySquadStatusSurface(theme, "danger") },
    termCardOn: {},
    termBar: {
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 0,
      backgroundColor: "transparent",
    },
    termBarTop: {
      minWidth: 0,
      minHeight: 20,
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
    },
    termPv: {
      ...typography.data,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      minWidth: 0,
      flexShrink: 1,
    },
    termStatusLabel: { minWidth: 0, flexShrink: 1 },
    termSt: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(11),
      fontWeight: "500",
    },
    termStRun: {
      ...typography.ui,
      color: success,
      fontSize: typography.size(11),
      fontWeight: "600",
    },
    termStWarning: {
      ...typography.ui,
      color: warning,
      fontSize: typography.size(11),
      fontWeight: "600",
    },
    termStDanger: {
      ...typography.ui,
      color: danger,
      fontSize: typography.size(11),
      fontWeight: "600",
    },
    termStDone: {
      ...typography.ui,
      color: success,
      fontSize: typography.size(11),
      fontWeight: "500",
    },
    termStatusBadge: {
      alignSelf: "flex-start",
      minHeight: 24,
      paddingHorizontal: 0,
      paddingVertical: 0,
      borderRadius: 0,
      borderWidth: 0,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      backgroundColor: "transparent",
    },
    termStatusBadgeRun: {},
    termStatusBadgeWarning: {},
    termStatusBadgeDanger: {},
    termStatusBadgeDone: {},
    termStatusDot: {
      width: 6,
      height: 6,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: theme.colors.foregroundMuted,
    },
    termStatusDotRun: {
      backgroundColor: success,
      borderWidth: 0,
    },
    termStatusDotWarning: { backgroundColor: warning, borderWidth: 0 },
    termStatusDotDanger: { backgroundColor: danger, borderWidth: 0 },
    termStatusDotDone: {
      backgroundColor: success,
      borderColor: success,
    },
    termBarBtn: {
      width: 32,
      height: 32,
      borderRadius: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    termBarGlyph: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 16 },
    termSpacer: { flex: 1, minWidth: 8 },
    termPin: {
      minHeight: 32,
      paddingHorizontal: 6,
      borderRadius: 0,
      justifyContent: "center",
    },
    termPinLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
    },
    termBody: { minHeight: 0, paddingHorizontal: 14, paddingVertical: 4, gap: 6 },
    termBodyWithFinding: { paddingBottom: 4 },
    termFinding: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      paddingHorizontal: 14,
      paddingBottom: 14,
    },
    termName: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(15),
      lineHeight: typography.size(20),
      fontWeight: "500",
    },
    termPurpose: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontSize: typography.size(12),
      lineHeight: typography.size(18),
    },
    termJob: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(13),
      lineHeight: typography.size(19),
    },
    termFt: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
      paddingHorizontal: 14,
      paddingTop: 4,
      paddingBottom: 8,
      backgroundColor: "transparent",
    },
    termCur: { width: 8, height: 8, borderRadius: 2, backgroundColor: theme.colors.foreground },
    termCurRun: {
      width: 8,
      height: 8,
      borderRadius: 999,
      backgroundColor: success,
    },
    termCurWarning: { width: 8, height: 8, borderRadius: 999, backgroundColor: warning },
    termCurDanger: { width: 8, height: 8, borderRadius: 999, backgroundColor: danger },
    termCompletionPulse: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      zIndex: 2,
      borderWidth: 2,
      borderColor: theme.colors.foreground,
      borderRadius: 0,
    },
    gridPop: {
      width: 148,
      padding: 4,
      borderRadius: 8,
      backgroundColor: theme.colors.surface0,
      gap: 2,
    },
    gridPopBtn: {
      minHeight: compact ? 44 : 32,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    gridPopOn: { backgroundColor: theme.colors.surface1 },
    gridPopLabel: {
      ...typography.ui,
      color: theme.colors.foreground,
      fontSize: typography.size(12),
      flexShrink: 1,
    },
    gridMini: {
      width: 14,
      height: 14,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 1.5,
    },
    gridMiniCell: { borderRadius: 1, backgroundColor: theme.colors.foregroundMuted },
    gridMiniCellOn: { backgroundColor: theme.colors.foreground },
    steer: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.foregroundMuted,
      paddingHorizontal: pad,
      paddingVertical: 12,
      gap: 8,
    },
    stage: { flex: 1, minHeight: 0, position: "relative" },
    inspectWide: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      width: 260,
      zIndex: 3,
      backgroundColor: theme.colors.surface0,
      borderLeftWidth: 1,
      borderLeftColor: theme.colors.foregroundMuted,
    },
    inspectCompact: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      maxHeight: "50%",
      zIndex: 3,
      backgroundColor: theme.colors.surface0,
      borderTopWidth: 1,
      borderTopColor: theme.colors.foregroundMuted,
    },
    inspectHeader: {
      minHeight: 36,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 12,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.foregroundMuted,
    },
    inspectBody: { padding: 16, gap: 8 },
    kv: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
    kvKey: { ...typography.ui, color: theme.colors.foregroundMuted, width: 88 },
    kvVal: { ...typography.ui, color: theme.colors.foreground, flex: 1, minWidth: 0 },
    table: {
      borderRadius: 0,
      overflow: "hidden",
    },
    tableHead: {
      flexDirection: "row",
      gap: 8,
      padding: 10,
      backgroundColor: theme.colors.surface1,
    },
    tableRow: {
      flexDirection: "row",
      gap: 8,
      padding: 10,
    },
    tableCell: { flex: 1, minWidth: 0 },
    tableCellWide: { flex: 1.6, minWidth: 0 },
    tableHeadLabel: {
      ...typography.ui,
      color: theme.colors.foregroundMuted,
      fontWeight: "500",
    },
    thread: { flex: 1, minHeight: 0 },
    threadLead: { ...typography.ui, color: theme.colors.foregroundMuted, marginBottom: 16 },
    msg: { marginBottom: 16, maxWidth: 720 },
    msgWho: { ...typography.ui, color: theme.colors.foregroundMuted, marginBottom: 6 },
    youRow: { alignItems: "flex-end" },
    bubble: {
      borderWidth: 0,
      backgroundColor: theme.colors.surface1,
      borderRadius: 0,
      padding: 16,
      maxWidth: 520,
    },
    bubbleText: { ...typography.ui, color: theme.colors.foreground },
    convert: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 12,
      marginTop: 8,
    },
    convertStack: {
      flexDirection: "column",
      alignItems: "stretch",
      gap: 12,
      marginTop: 8,
    },
    overlay: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.55)",
    },
    dim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
    sheet: {
      flex: 1,
      minHeight: 0,
      margin: compact ? 8 : 20,
      backgroundColor: theme.colors.surface0,
      borderRadius: 0,
      overflow: "hidden",
    },
    sheetHeader: {
      minHeight: 52,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 24,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.foregroundMuted,
    },
    sheetBody: { flex: 1, minHeight: 0, paddingHorizontal: 24, paddingVertical: 16 },
    sheetFooter: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: 8,
      paddingHorizontal: 24,
      paddingVertical: 16,
      borderTopWidth: 1,
      borderTopColor: theme.colors.foregroundMuted,
    },
    ghost: {
      minWidth: 28,
      height: 28,
      paddingHorizontal: 8,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
    },
    ghostLabel: { ...typography.ui, color: theme.colors.foregroundMuted },
    // The label sits on the content rail; the hover fill grows outward from it.
    quiet: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "flex-start",
      gap: 6,
      minHeight: 32,
      marginLeft: -8,
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: 8,
    },
    quietHovered: { backgroundColor: theme.colors.surface1 },
    quietLabel: { ...typography.ui, color: theme.colors.foreground },
    empty: {
      flex: 1,
      minHeight: 160,
      alignItems: "center",
      justifyContent: "center",
      gap: 4,
      paddingHorizontal: 16,
    },
  };
}

export function Chip({ styles, label, on }: { styles: FloorStyles; label: string; on?: boolean }) {
  return (
    <View style={[styles.chip, on ? styles.chipOn : null]}>
      <Text style={on ? styles.chipLabelOn : styles.chipLabel}>{label}</Text>
    </View>
  );
}

export function Label({ styles, children }: { styles: FloorStyles; children: string }) {
  return <Text style={styles.lab}>{children}</Text>;
}

export function Kicker({ styles, children }: { styles: FloorStyles; children: string }) {
  return <Text style={styles.kicker}>{children}</Text>;
}

export function Headline({ styles, children }: { styles: FloorStyles; children: string }) {
  return <Text style={styles.headline}>{children}</Text>;
}

export function Body({ styles, children }: { styles: FloorStyles; children: string }) {
  return <Text style={styles.body}>{children}</Text>;
}

export function Muted({ styles, children }: { styles: FloorStyles; children: string }) {
  return <Text style={styles.muted}>{children}</Text>;
}

export function EmptyState({
  styles,
  title,
  detail,
}: {
  styles: FloorStyles;
  title: string;
  detail?: string;
}) {
  return (
    <View style={styles.empty}>
      <Text style={styles.muted}>{title}</Text>
      {detail ? <Text style={styles.muted}>{detail}</Text> : null}
    </View>
  );
}

export function HeroMetric({ styles, metric }: { styles: FloorStyles; metric: FloorHeroMetric }) {
  const pct = progressPercent(metric.ratio);
  return (
    <View style={{ gap: 12 }}>
      <Kicker styles={styles}>{metric.kicker.toUpperCase()}</Kicker>
      <View style={styles.heroRow}>
        <Text style={styles.heroValue}>{metric.value}</Text>
        <Text style={styles.heroUnit}>{metric.unit}</Text>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: pct }}
        style={styles.progressTrack}
      >
        <View style={[styles.progressFill, { flexGrow: pct, flexShrink: 0, flexBasis: 0 }]} />
        <View style={{ flexGrow: Math.max(0, 100 - pct), flexShrink: 0, flexBasis: 0 }} />
      </View>
      <Muted styles={styles}>{metric.caption}</Muted>
    </View>
  );
}

export function StatStrip({ styles, stats }: { styles: FloorStyles; stats: readonly FloorStat[] }) {
  return (
    <View style={styles.statGrid}>
      {stats.map((stat) => (
        <View key={stat.id} style={styles.statCell}>
          <Text style={styles.statValue}>{stat.value}</Text>
          <Text style={styles.statLabel}>{stat.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function PrimaryButton({
  styles,
  label,
  accessibilityLabel,
  disabled,
  testID,
  onPress,
}: {
  styles: FloorStyles;
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        disabled ? styles.secondary : styles.primary,
        disabled ? styles.disabled : pressFeedback(state),
      ]}
    >
      <Text style={disabled ? styles.secondaryLabel : styles.primaryLabel}>{label}</Text>
    </Pressable>
  );
}

export function SendBackButton({
  styles,
  label,
  disabled,
  testID,
  onPress,
}: {
  styles: FloorStyles;
  label: string;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[disabled ? styles.secondary : styles.sendBack, disabled ? styles.disabled : null]}
    >
      <Text style={disabled ? styles.secondaryLabel : styles.sendBackLabel}>{label}</Text>
    </Pressable>
  );
}

export function SecondaryButton({
  styles,
  label,
  disabled,
  testID,
  onPress,
}: {
  styles: FloorStyles;
  label: string;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.secondary,
        disabled ? styles.disabled : null,
        !disabled && hoveredState(state) ? styles.secondaryHovered : null,
        disabled ? null : pressFeedback(state),
      ]}
    >
      <Text style={styles.secondaryLabel}>{label}</Text>
    </Pressable>
  );
}

/** react-native-web adds `hovered` to the press state; native never sets it. */
function hoveredState(state: object): boolean {
  return Boolean((state as { hovered?: boolean }).hovered);
}

/** A press dims the control a little so every button answers the touch. */
function pressFeedback(state: { pressed: boolean }) {
  return state.pressed ? { opacity: 0.85 } : null;
}

export type FloorActionTone = "resume" | "pause" | "stop" | "diagnostics" | "recover" | "leave";

const FLOOR_ACTION_GLYPH: Record<FloorActionTone, string> = {
  resume: "▶",
  pause: "⏸",
  stop: "■",
  diagnostics: "⧉",
  recover: "↻",
  leave: "–",
};

export function FloorActionButton({
  theme,
  label,
  tone,
  disabled,
  testID,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  tone: FloorActionTone;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const colors = floorActionToneColors(theme, tone);
  const typography = factoryTypography(theme);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderRadius: 999,
          minHeight: 30,
          paddingVertical: 6,
          paddingHorizontal: 11,
          alignSelf: "flex-start",
          borderWidth: 0,
          // Borderless: the action reads as text with its icon until the
          // pointer or a press asks for it.
          backgroundColor:
            !disabled && (hoveredState(state) || state.pressed)
              ? theme.colors.surface1
              : "transparent",
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Text style={{ ...typography.ui, color: colors.foreground, fontSize: typography.size(12) }}>
        {FLOOR_ACTION_GLYPH[tone]}
      </Text>
      <Text
        style={{
          ...typography.ui,
          color: colors.foreground,
          fontSize: typography.size(12),
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function floorActionToneColors(
  theme: PluginTheme,
  tone: FloorActionTone,
): { background: string; border: string; foreground: string } {
  return {
    background: theme.colors.surface0,
    border: "transparent",
    foreground: tone === "stop" ? factoryStatusColor(theme, "danger") : theme.colors.foreground,
  };
}

export function Field({
  styles,
  multiline,
  ...props
}: TextInputProps & {
  styles: Pick<FloorStyles, "field" | "fieldMultiline">;
  multiline?: boolean;
}) {
  return (
    <TextInput
      {...props}
      multiline={multiline}
      style={[styles.field, multiline ? styles.fieldMultiline : null, props.style]}
    />
  );
}

export function FloorComposers({
  slot,
  startDraft,
  disabled,
  onStartDraft,
  onStartSubmit,
  hasSteerAgent = false,
  requiresManualRecovery = false,
}: {
  slot: FloorComposerSlot;
  startDraft: string;
  disabled?: boolean;
  onStartDraft: (value: string) => void;
  onStartSubmit: (input?: {
    attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }>;
  }) => void;
  hasSteerAgent?: boolean;
  requiresManualRecovery?: boolean;
}) {
  const onStartDraftRef = React.useRef(onStartDraft);
  const onStartSubmitRef = React.useRef(onStartSubmit);
  const requiresManualRecoveryRef = React.useRef(requiresManualRecovery);
  onStartDraftRef.current = onStartDraft;
  onStartSubmitRef.current = onStartSubmit;
  requiresManualRecoveryRef.current = requiresManualRecovery;
  const onChangeText = React.useCallback((value: string) => {
    onStartDraftRef.current(value);
  }, []);
  const onSubmit = React.useCallback(
    (input?: { attachments?: Array<{ fileName: string; sourcePath?: string; body?: string }> }) => {
      if (!requiresManualRecoveryRef.current) onStartSubmitRef.current(input);
    },
    [],
  );

  React.useLayoutEffect(() => {
    if (!shouldBindFactoryFloorStartComposer(slot, { hasSteerAgent, requiresManualRecovery })) {
      bindFactoryFloorStartComposer(null);
      return;
    }
    bindFactoryFloorStartComposer({
      value: startDraft,
      disabled: Boolean(disabled || requiresManualRecovery),
      ...(requiresManualRecovery ? { isSubmitLoading: false } : {}),
      onChangeText,
      onSubmit,
    });
  }, [disabled, hasSteerAgent, requiresManualRecovery, onChangeText, onSubmit, slot, startDraft]);

  React.useEffect(() => {
    return () => {
      bindFactoryFloorStartComposer(null);
    };
  }, []);

  return null;
}

/**
 * A link-weight action: plain text with an optional glyph, a soft fill on hover
 * and a dim on press. For moving to another tab, opening a link, or a disclosure.
 */
export function QuietLinkButton({
  styles,
  label,
  detail,
  stacked,
  glyph,
  accessibilityLabel,
  accessibilityRole = "button",
  disabled,
  expanded,
  testID,
  onPress,
}: {
  styles: FloorStyles;
  label: string;
  /** A muted second part of the label, such as the address a link opens. */
  detail?: string;
  /** Puts `detail` on its own line, for a column too narrow to hold both. */
  stacked?: boolean;
  glyph?: string;
  accessibilityLabel?: string;
  accessibilityRole?: "button" | "link";
  disabled?: boolean;
  expanded?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{
        disabled: Boolean(disabled),
        ...(expanded === undefined ? {} : { expanded }),
      }}
      // react-native-web reads the expanded state from the ARIA prop, not accessibilityState.
      aria-expanded={expanded}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [
        styles.quiet,
        disabled ? styles.disabled : null,
        !disabled && hoveredState(state) ? styles.quietHovered : null,
        disabled ? null : pressFeedback(state),
      ]}
    >
      <View
        style={{
          flexShrink: 1,
          minWidth: 0,
          flexDirection: stacked ? "column" : "row",
          columnGap: 8,
          rowGap: 2,
        }}
      >
        <Text style={styles.quietLabel}>{label}</Text>
        {detail ? (
          <Text style={[styles.muted, { flexShrink: 1 }]} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {glyph ? <Text style={styles.muted}>{glyph}</Text> : null}
    </Pressable>
  );
}

export function GhostButton({
  styles,
  label,
  disabled,
  onPress,
  expanded,
  testID,
}: {
  styles: FloorStyles;
  label: string;
  disabled?: boolean;
  onPress: () => void;
  expanded?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={[styles.ghost, disabled ? styles.disabled : null]}
    >
      <Text style={styles.ghostLabel}>{label}</Text>
    </Pressable>
  );
}
