import type { PluginTheme } from "@openkals/plugin";
import type { FloorStyles } from "./factory-floor-kit.client";
import { wikiTypography } from "./factory-wiki-typography.client";

type WikiStyleName = Extract<keyof FloorStyles, `wiki${string}`>;

/** Reading Room owns its geometry; ordinary Factory cards keep their existing treatment. */
export function wikiReadingStyles(
  theme: PluginTheme,
  compact: boolean,
): Pick<FloorStyles, WikiStyleName> {
  const t = wikiTypography(theme);
  const muted = theme.colors.foregroundMuted;
  return {
    wikiSplit: { flex: 1, minHeight: 0, minWidth: 0, flexDirection: compact ? "column" : "row" },
    wikiNav: compact ? { flexDirection: "row", gap: 6 } : { gap: 4 },
    wikiNavRail: compact
      ? { padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.border }
      : {
          width: 212,
          flexShrink: 0,
          paddingHorizontal: 12,
          paddingTop: 24,
          gap: 12,
          borderRightWidth: 1,
          borderRightColor: theme.colors.border,
        },
    wikiNavRailHeader: { paddingHorizontal: 8, paddingBottom: 6 },
    wikiNavScroller: { minHeight: 0 },
    wikiNavItem: {
      minHeight: 40,
      paddingVertical: 8,
      paddingHorizontal: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "transparent",
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    // Selection is a 2px Ink bar, the same rule the app uses everywhere.
    wikiNavOn: {
      backgroundColor: theme.colors.surface1,
      borderColor: theme.colors.border,
      borderLeftWidth: 2,
      borderLeftColor: theme.colors.foreground,
    },
    wikiNavItemTop: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
    wikiNavLabel: { ...t.secondary, color: muted, flexShrink: 1 },
    wikiNavLabelOn: { ...t.secondary, color: theme.colors.foreground, flexShrink: 1 },
    wikiNavMeta: { ...t.secondary, color: muted },
    wikiNavMetaOn: { ...t.secondary, color: theme.colors.foreground },
    wikiStatusRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
      backgroundColor: theme.colors.surface1,
    },
    wikiStatusDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: muted },
    wikiStatusDotReady: { backgroundColor: theme.colors.statusSuccess },
    wikiStatusDotGap: { backgroundColor: theme.colors.statusWarning ?? muted },
    wikiContent: {
      width: "100%",
      maxWidth: 844,
      alignSelf: "center",
      paddingHorizontal: compact ? 16 : 30,
      paddingTop: compact ? 24 : 32,
      paddingBottom: 40,
      gap: 30,
    },
    wikiPage: { gap: 24 },
    wikiPageHidden: { display: "none" },
    wikiCurrentHeader: { gap: 10 },
    wikiPath: { ...t.secondary, color: muted },
    // Spacing, not a border: the block keeps its own top spacing.
    wikiDocumentCard: { gap: 18, paddingTop: 8 },
    wikiEditor: {
      minHeight: compact ? 280 : 420,
      minWidth: 0,
      borderRadius: 8,
      overflow: "hidden",
    },
    wikiPreview: { width: "100%", minWidth: 0 },
  };
}
