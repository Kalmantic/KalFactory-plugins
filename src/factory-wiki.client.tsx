import { useRpc } from "@openkals/plugin";
import type { PluginTheme } from "@openkals/plugin";
import { useEffect, useReducer, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { FactoryDocument } from "./factory-document-preview.client";
import { WikiControl, WikiDocumentIcon } from "./factory-wiki-control.client";
import { WikiNavigationStyle } from "./factory-wiki-navigation.client";
import { WikiLibrary } from "./factory-wiki-library.client";
import { wikiLibraryNavigation, wikiLibraryNavigationAt } from "./factory-wiki-library.shared";
import { Kicker, Muted, SecondaryButton, type FloorStyles } from "./factory-floor-kit.client";
import type { FloorPaneProps } from "./factory-panes.client";
import { factoryWikiWriteRpc } from "./factory-rpc.shared";
import {
  defaultWikiViewMode,
  wikiModeLabel,
  wikiViewModes,
  type WikiViewMode,
} from "./factory-wiki-mode.shared";
import {
  shouldRetainWikiPage,
  wikiNavigationPages,
  wikiNavigationAccessibilityLabel,
  wikiPagePathContext,
  wikiReadingGroups,
  wikiReadingStatus,
  wikiReadingBody,
  type WikiNavigationPage,
} from "./factory-wiki-navigation.shared";
import { isOpenWikiPagePath } from "./factory-wiki-path.shared";
import type { WikiBlock, WikiSectionId } from "./projections/factory-knowledge.shared";
import { wikiTypography, wikiNativeCodeStyle } from "./factory-wiki-typography.client";
import {
  acknowledgeWikiSave,
  createWikiDraft,
  refreshWikiDraft,
} from "./factory-wiki-draft.shared";

export function WikiPane({
  theme,
  styles: floorStyles,
  compact,
  snapshot,
  cwd,
  platform,
  workspaceName = null,
  initialSectionId = null,
  onDiscussContext,
}: FloorPaneProps & {
  cwd: string;
  platform: "ios" | "android" | "web";
  workspaceName?: string | null;
  /** The section a link from another tab asked for; read once, when the pane opens. */
  initialSectionId?: WikiSectionId | null;
  onDiscussContext?: () => void;
}) {
  const writeRpc = useRpc(factoryWikiWriteRpc);
  const sections = snapshot?.knowledge?.wiki ?? [];
  const groups = wikiReadingGroups(wikiNavigationPages(sections));
  const pages = [...groups.primary, ...groups.supporting];
  const [navigation, dispatchNavigation] = useReducer(wikiLibraryNavigation, undefined, () =>
    wikiLibraryNavigationAt(pages, initialSectionId),
  );
  const [width, setWidth] = useState(0);
  const selected = pages.find((page) => page.id === navigation.pageId) ?? pages[0] ?? null;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const type = wikiTypography(theme);
  const styles: FloorStyles = {
    ...floorStyles,
    body: { ...floorStyles.body, ...type.body },
    muted: { ...floorStyles.muted, ...type.secondary },
    headline: { ...floorStyles.headline, ...type.pageTitle },
    title: { ...floorStyles.title, ...type.sectionTitle },
    kicker: { ...floorStyles.kicker, ...type.secondary },
    danger: { ...floorStyles.danger, ...type.secondary },
    secondaryLabel: { ...floorStyles.secondaryLabel, ...type.secondary },
  };
  function openPage(pageId: string) {
    dispatchNavigation({ type: "open", pageId });
    setDetailsOpen(false);
  }
  const navigationItem = (page: WikiNavigationPage) => (
    <WikiNavItem
      key={page.id}
      theme={theme}
      platform={platform}
      styles={styles}
      page={page}
      selected={page.id === selected?.id}
      onPress={() => openPage(page.id)}
    />
  );
  const renderedPages = pages.filter((page) =>
    shouldRetainWikiPage(page.id, selected?.id ?? null, navigation.visitedPageIds),
  );
  return (
    <View
      style={styles.main}
      testID="factory-wiki-reading-room"
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
    >
      <View
        style={navigation.view === "library" ? { flex: 1, minHeight: 0 } : { display: "none" }}
        accessibilityElementsHidden={navigation.view !== "library"}
        importantForAccessibility={navigation.view === "library" ? "auto" : "no-hide-descendants"}
      >
        <WikiLibrary
          theme={theme}
          compact={compact}
          width={width}
          pages={pages}
          workspaceName={workspaceName}
          snapshot={snapshot}
          platform={platform}
          onOpen={openPage}
          onDiscussContext={onDiscussContext}
        />
      </View>
      <View
        style={navigation.view === "reader" ? { flex: 1, minHeight: 0 } : { display: "none" }}
        accessibilityElementsHidden={navigation.view !== "reader"}
        importantForAccessibility={navigation.view === "reader" ? "auto" : "no-hide-descendants"}
      >
        {sections.length === 0 ? (
          <View style={styles.pad}>
            <Kicker styles={styles}>WIKI</Kicker>
            <Text style={styles.headline}>The plan will appear here.</Text>
            <Muted styles={styles}>
              Wiki fills in as discovery, design, and architecture land.
            </Muted>
          </View>
        ) : (
          <View style={styles.wikiSplit}>
            <View style={styles.wikiNavRail} testID="factory-wiki-document-navigation">
              <WikiNavigationStyle theme={theme} platform={platform} />
              <View style={styles.wikiNavRailHeader}>
                <WikiControl
                  platform={platform}
                  color={theme.colors.foregroundMuted}
                  keyboardFocusOnly
                  accessibilityRole="button"
                  accessibilityLabel="All documents"
                  testID="factory-wiki-all-documents"
                  onPress={() => dispatchNavigation({ type: "library" })}
                  style={{
                    minHeight: 40,
                    justifyContent: "center",
                    paddingVertical: 8,
                    paddingHorizontal: 8,
                    borderRadius: 8,
                  }}
                >
                  <Text style={styles.wikiNavMeta}>← All documents</Text>
                </WikiControl>
                <Kicker styles={styles}>WIKI</Kicker>
              </View>
              {compact ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={styles.wikiNavScroller}
                  contentContainerStyle={styles.wikiNav}
                  accessibilityRole="tablist"
                >
                  {pages.map(navigationItem)}
                </ScrollView>
              ) : (
                <ScrollView
                  style={{ flex: 1, minHeight: 0 }}
                  contentContainerStyle={{ gap: 24, paddingBottom: 24 }}
                >
                  {groups.primary.length ? (
                    <View style={styles.wikiNav} accessibilityRole="tablist">
                      {groups.primary.map(navigationItem)}
                    </View>
                  ) : null}
                  {groups.supporting.length ? (
                    <View style={{ gap: 10 }}>
                      <View style={styles.wikiNavRailHeader}>
                        <Kicker styles={styles}>SUPPORTING</Kicker>
                      </View>
                      <View style={styles.wikiNav} accessibilityRole="tablist">
                        {groups.supporting.map(navigationItem)}
                      </View>
                    </View>
                  ) : null}
                </ScrollView>
              )}
            </View>
            {selected ? (
              <ScrollView
                style={{ flex: 1, minWidth: 0, minHeight: 0 }}
                contentContainerStyle={styles.wikiContent}
                testID="factory-wiki-reader"
              >
                <View style={styles.wikiCurrentHeader}>
                  <Kicker styles={styles}>PROJECT DOCUMENT</Kicker>
                  <View
                    style={[styles.row, { justifyContent: "space-between", alignItems: "center" }]}
                  >
                    <Text
                      accessibilityRole="header"
                      style={{
                        ...type.pageTitle,
                        color: theme.colors.foreground,
                        flexShrink: 1,
                      }}
                    >
                      {selected.title}
                    </Text>
                    <WikiPageStatus styles={styles} page={selected} />
                  </View>
                  <Text style={styles.wikiNavMeta}>
                    {snapshot?.mode === "pull_request" ? "PR workspace" : "Build workspace"} ·{" "}
                    {selected.sectionId === "gamePlan"
                      ? "PM"
                      : selected.sectionId === "design"
                        ? "Design"
                        : selected.sectionTitle}
                  </Text>
                  {selected.status === "gap" ? (
                    <Text style={styles.danger}>{selected.summary}</Text>
                  ) : null}
                  {snapshot?.knowledge?.documentNotice ? (
                    <Text style={styles.wikiNavMeta}>{snapshot.knowledge.documentNotice}</Text>
                  ) : null}
                </View>
                {renderedPages.map((page) => {
                  const visible = page.id === selected.id;
                  return (
                    <View
                      key={page.id}
                      style={visible ? styles.wikiPage : styles.wikiPageHidden}
                      accessibilityElementsHidden={!visible}
                      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
                    >
                      {page.blocks.length ? (
                        page.blocks.map((block) => (
                          <WikiBlockCard
                            key={
                              page.blocks.length === 1
                                ? block.path
                                : `${block.path}:${block.heading}`
                            }
                            theme={theme}
                            styles={styles}
                            compact={compact}
                            cwd={cwd}
                            platform={platform}
                            block={block}
                            pageTitle={page.title}
                            singleBlock={page.blocks.length === 1}
                            writePage={writeRpc}
                          />
                        ))
                      ) : (
                        <Muted styles={styles}>
                          This document has not been written yet. Recorded content will appear here.
                        </Muted>
                      )}
                    </View>
                  );
                })}
                <View
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.border,
                    paddingTop: 12,
                    gap: 10,
                  }}
                >
                  <WikiControl
                    platform={platform}
                    color={theme.colors.foreground}
                    accessibilityRole="button"
                    accessibilityLabel="Source and details"
                    accessibilityState={{ expanded: detailsOpen }}
                    aria-expanded={detailsOpen}
                    onPress={() => setDetailsOpen((value) => !value)}
                    style={{
                      minHeight: 36,
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <Text style={styles.wikiNavMeta}>Source and details</Text>
                    <Text style={styles.wikiNavMeta}>{detailsOpen ? "−" : "+"}</Text>
                  </WikiControl>
                  {detailsOpen ? (
                    <View style={{ gap: 8 }}>
                      <Text style={styles.wikiPath}>{wikiPagePathContext(selected)}</Text>
                      <Text style={styles.wikiNavMeta}>{selected.summary}</Text>
                      <Text style={styles.wikiNavMeta}>
                        Recorded content is not proof that checks passed. Proposed checks still need
                        execution.
                      </Text>
                    </View>
                  ) : null}
                </View>
              </ScrollView>
            ) : null}
          </View>
        )}
      </View>
    </View>
  );
}

function WikiNavItem({
  theme,
  platform,
  styles,
  page,
  selected,
  onPress,
}: {
  theme: PluginTheme;
  platform: "ios" | "android" | "web";
  styles: FloorStyles;
  page: WikiNavigationPage;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <WikiControl
      platform={platform}
      color={theme.colors.foregroundMuted}
      keyboardFocusOnly
      accessibilityRole="tab"
      accessibilityLabel={wikiNavigationAccessibilityLabel(page)}
      accessibilityState={{ selected }}
      aria-selected={selected}
      testID={`factory-wiki-nav-${page.id}`}
      onPress={onPress}
      style={[styles.wikiNavItem, selected ? styles.wikiNavOn : null]}
    >
      <WikiDocumentIcon
        recipe={page.sectionId === "design"}
        color={selected ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
      <View style={styles.wikiNavItemTop}>
        <Text style={selected ? styles.wikiNavLabelOn : styles.wikiNavLabel}>{page.title}</Text>
        {selected ? (
          <View
            style={[
              styles.wikiStatusDot,
              page.status === "ready"
                ? styles.wikiStatusDotReady
                : page.status === "gap"
                  ? styles.wikiStatusDotGap
                  : null,
            ]}
          />
        ) : null}
      </View>
    </WikiControl>
  );
}

function WikiPageStatus({ styles, page }: { styles: FloorStyles; page: WikiNavigationPage }) {
  return (
    <View style={styles.wikiStatusRow}>
      <View
        style={[
          styles.wikiStatusDot,
          page.status === "ready" ? styles.wikiStatusDotReady : null,
          page.status === "gap" ? styles.wikiStatusDotGap : null,
        ]}
      />
      <Text style={page.status === "gap" ? styles.danger : styles.wikiNavMeta}>
        {wikiReadingStatus(page)}
      </Text>
    </View>
  );
}

function WikiBlockCard({
  theme,
  styles,
  compact,
  cwd,
  platform,
  block,
  pageTitle,
  singleBlock,
  writePage,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  cwd: string;
  platform: "ios" | "android" | "web";
  block: WikiBlock;
  pageTitle: string;
  singleBlock: boolean;
  writePage: (input: { cwd: string; path: string; body: string }) => Promise<{
    ok: boolean;
    message: string | null;
  }>;
}) {
  const editable = isOpenWikiPagePath(block.path);
  const [document, setDocument] = useState(() => createWikiDraft(block.body));
  const draft = document.draft;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [viewMode, setViewMode] = useState<WikiViewMode>(defaultWikiViewMode);
  const modes = wikiViewModes({ editable, compact });
  useEffect(() => {
    setDocument((state) => refreshWikiDraft(state, block.body));
    setSaved(false);
  }, [block.body]);
  useEffect(() => {
    if (compact && viewMode === "split") setViewMode("edit");
  }, [compact, viewMode]);
  async function onSave() {
    if (pending) return;
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const result = await writePage({ cwd, path: block.path, body: draft });
      if (!result.ok) {
        setError(result.message ?? "Could not save this wiki page");
        return;
      }
      setDocument((state) => acknowledgeWikiSave(state, draft));
      setSaved(true);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save this wiki page. Try again.",
      );
    } finally {
      setPending(false);
    }
  }
  const dirty = draft !== document.baseline;
  const type = wikiTypography(theme);
  const controlStyles = {
    ...styles,
    secondary: { ...styles.secondary, borderRadius: 8, minHeight: 36 },
    field: { ...wikiNativeCodeStyle(theme, styles.field), borderRadius: 8 },
    body: { ...styles.body, ...type.body },
    headline: { ...styles.headline, ...type.pageTitle },
    title: { ...styles.title, ...type.contentHeading },
    term: wikiNativeCodeStyle(theme, styles.term),
  };
  return (
    <View style={styles.wikiDocumentCard}>
      {!singleBlock ? <Text style={styles.title}>{block.heading}</Text> : null}
      <WikiModeSwitch
        styles={styles}
        platform={platform}
        color={theme.colors.foreground}
        modes={modes}
        value={viewMode}
        onChange={setViewMode}
      />
      <FactoryDocument
        theme={theme}
        styles={controlStyles}
        compact={compact}
        platform={platform}
        value={
          viewMode === "preview"
            ? wikiReadingBody(editable ? draft : block.body, pageTitle)
            : editable
              ? draft
              : block.body
        }
        editable={editable}
        viewMode={viewMode}
        onChange={(next) => {
          setDocument((state) => ({ ...state, draft: next }));
          setSaved(false);
        }}
      />
      {editable && (viewMode !== "preview" || dirty || saved) ? (
        <View style={styles.row}>
          <SecondaryButton
            styles={controlStyles}
            label={pending ? "Saving…" : "Save"}
            disabled={pending || !dirty}
            onPress={() => void onSave()}
          />
          {saved && !dirty ? (
            <Text accessibilityLiveRegion="polite" style={styles.muted}>
              Saved
            </Text>
          ) : dirty ? (
            <Muted styles={styles}>Unsaved changes</Muted>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function WikiModeSwitch({
  styles,
  platform,
  color,
  modes,
  value,
  onChange,
}: {
  styles: FloorStyles;
  platform: "ios" | "android" | "web";
  color: string;
  modes: readonly WikiViewMode[];
  value: WikiViewMode;
  onChange: (mode: WikiViewMode) => void;
}) {
  if (modes.length < 2) {
    return null;
  }
  return (
    <View style={styles.chipRow} accessibilityRole="tablist">
      {modes.map((mode) => {
        const on = mode === value;
        return (
          <WikiControl
            platform={platform}
            color={color}
            key={mode}
            accessibilityRole="tab"
            accessibilityLabel={wikiModeLabel(mode)}
            accessibilityState={{ selected: on }}
            aria-selected={on}
            onPress={() => onChange(mode)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              minHeight: 32,
              justifyContent: "center",
              borderRadius: 8,
              backgroundColor: on ? styles.wikiNavOn.backgroundColor : "transparent",
            }}
          >
            <Text style={on ? styles.wikiNavLabelOn : styles.wikiNavLabel}>
              {wikiModeLabel(mode)}
            </Text>
          </WikiControl>
        );
      })}
    </View>
  );
}
