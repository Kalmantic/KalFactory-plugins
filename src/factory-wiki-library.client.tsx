import type { PluginTheme } from "@openkals/plugin";
import { ScrollView, Text, View } from "react-native";
import { factoryTypography } from "./factory-typography.client";
import { wikiTypography } from "./factory-wiki-typography.client";
import {
  wikiLibraryContext,
  wikiLibraryGeometry,
  wikiLibraryPages,
} from "./factory-wiki-library.shared";
import { wikiReadingStatus, type WikiNavigationPage } from "./factory-wiki-navigation.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { WikiControl, WikiDocumentIcon } from "./factory-wiki-control.client";

export function WikiLibrary({
  theme,
  compact,
  width,
  pages,
  workspaceName,
  snapshot,
  platform,
  onOpen,
  onDiscussContext,
}: {
  theme: PluginTheme;
  compact: boolean;
  width: number;
  pages: readonly WikiNavigationPage[];
  workspaceName: string | null;
  snapshot: FactorySnapshot | null;
  platform: "ios" | "android" | "web";
  onOpen: (pageId: string) => void;
  onDiscussContext?: () => void;
}) {
  const type = factoryTypography(theme);
  const fonts = wikiTypography(theme);
  const geometry = wikiLibraryGeometry({ compact, width });
  const groups = wikiLibraryPages(pages);
  const gamePlan = groups.primary.find((page) => page.sectionId === "gamePlan");
  const text = { ...fonts.secondary, color: theme.colors.foregroundMuted };
  const button = {
    minHeight: 40,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: theme.colors.surface0,
  };
  return (
    <ScrollView
      testID="factory-wiki-library"
      style={{ flex: 1, minHeight: 0 }}
      contentContainerStyle={{
        width: "100%",
        maxWidth: geometry.maxWidth,
        alignSelf: "center",
        paddingHorizontal: geometry.gutter,
        paddingTop: geometry.top,
        paddingBottom: 40,
        gap: 32,
      }}
    >
      <View style={{ gap: 12 }}>
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <Text
            accessibilityRole="header"
            style={{
              ...fonts.pageTitle,
              color: theme.colors.foreground,
            }}
          >
            Wiki
          </Text>
          <Text style={{ ...text, flexShrink: 1 }}>
            {wikiLibraryContext(workspaceName, snapshot?.mode)}
          </Text>
        </View>
        <Text style={text}>The plan, the solution, and the evidence behind them.</Text>
        {snapshot?.knowledge?.documentNotice ? (
          <Text style={text}>{snapshot.knowledge.documentNotice}</Text>
        ) : null}
      </View>
      {groups.primary.length ? (
        <View style={{ flexDirection: geometry.stacked ? "column" : "row", gap: geometry.gap }}>
          {groups.primary.map((page) => {
            const recipe = page.sectionId === "design";
            return (
              <WikiControl
                key={page.id}
                platform={platform}
                color={theme.colors.foreground}
                accessibilityRole="button"
                accessibilityLabel={`Open ${recipe ? "Recipe" : "Game Plan"}, ${wikiReadingStatus(page)}`}
                testID={recipe ? "factory-wiki-library-recipe" : "factory-wiki-library-game-plan"}
                onPress={() => onOpen(page.id)}
                style={{
                  flex: geometry.stacked ? undefined : 1,
                  minWidth: 0,
                  minHeight: geometry.cardMinHeight,
                  padding: geometry.cardPadding,
                  gap: 20,
                  borderRadius: geometry.cardRadius,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: recipe ? theme.colors.surface1 : theme.colors.surface0,
                }}
              >
                <WikiDocumentIcon recipe={recipe} color={theme.colors.foregroundMuted} size={22} />
                <View style={{ gap: 8 }}>
                  <Text
                    style={{
                      ...fonts.cardTitle,
                      color: theme.colors.foreground,
                    }}
                  >
                    {recipe ? "Recipe" : "Game Plan"}
                  </Text>
                  <Text style={text}>
                    {recipe
                      ? "Experience and implementation approach."
                      : "Problem, scope, evidence, and tests."}
                  </Text>
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                    marginTop: "auto",
                  }}
                >
                  <Text style={{ ...text, flexShrink: 1 }}>
                    {recipe ? "Design" : "PM"} · {wikiReadingStatus(page)}
                  </Text>
                  <Text
                    accessible={false}
                    style={{ ...text, fontSize: type.size(22), lineHeight: type.size(22) }}
                  >
                    ↗
                  </Text>
                </View>
              </WikiControl>
            );
          })}
        </View>
      ) : (
        <Text style={text}>Project documents will appear here when they are recorded.</Text>
      )}
      {onDiscussContext || gamePlan ? (
        <View
          testID="factory-wiki-library-context"
          style={{
            padding: geometry.cardPadding,
            gap: 12,
            borderRadius: geometry.cardRadius,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text
            style={{
              ...fonts.sectionTitle,
              color: theme.colors.foreground,
            }}
          >
            Add context to the plan
          </Text>
          <Text style={text}>
            Tests, logs, or notes can help clarify the plan. Additional context is optional.
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            {onDiscussContext ? (
              <WikiControl
                platform={platform}
                color={theme.colors.foreground}
                accessibilityRole="button"
                accessibilityLabel="Discuss with PM"
                onPress={onDiscussContext}
                style={button}
              >
                <Text style={{ ...fonts.secondary, color: theme.colors.foreground }}>
                  Discuss with PM
                </Text>
              </WikiControl>
            ) : null}
            {gamePlan ? (
              <WikiControl
                platform={platform}
                color={theme.colors.foreground}
                accessibilityRole="button"
                accessibilityLabel="Open Game Plan"
                onPress={() => onOpen(gamePlan.id)}
                style={button}
              >
                <Text style={{ ...fonts.secondary, color: theme.colors.foreground }}>
                  Open Game Plan
                </Text>
              </WikiControl>
            ) : null}
          </View>
          <Text style={text}>Opening chat does not approve changes or start Factory work.</Text>
        </View>
      ) : null}
      {groups.supporting.length ? (
        <View style={{ gap: 12 }}>
          <Text
            accessibilityRole="header"
            style={{ ...fonts.sectionTitle, color: theme.colors.foreground }}
          >
            Supporting documents
          </Text>
          {groups.supporting.map((page) => (
            <WikiControl
              key={page.id}
              platform={platform}
              color={theme.colors.foreground}
              accessibilityRole="button"
              accessibilityLabel={`Open ${page.title}, ${wikiReadingStatus(page)}`}
              onPress={() => onOpen(page.id)}
              style={{
                minHeight: 44,
                paddingVertical: 10,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
              }}
            >
              <Text style={{ ...fonts.body, color: theme.colors.foreground, flex: 1 }}>
                {page.title}
              </Text>
              <Text style={text}>{wikiReadingStatus(page)}</Text>
            </WikiControl>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}
