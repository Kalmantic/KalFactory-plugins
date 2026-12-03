import type { PluginTheme } from "@openkals/plugin";
import { Text, View, type StyleProp, type TextStyle } from "react-native";
import {
  parseInlineMarkdown,
  parseWikiMarkdown,
  type WikiMarkdownBlock,
} from "./factory-wiki-markdown.shared";
import {
  wikiMarkdownHeadingStyle,
  wikiNativeCodeStyle,
  wikiTypography,
} from "./factory-wiki-typography.client";

/** A document's own `# Title` line, which repeats the screen heading above it. */
export function withoutDocumentTitle(source: string): string {
  return source.replace(/^\s*# [^\n]*\n+/, "");
}

/**
 * Markdown as formatted text on every platform: briefs, assumptions and planner
 * notes are written in Markdown, and a reader should never see `###` or `- `.
 * `compact` keeps every heading at section size for excerpts inside a card.
 */
export function MarkdownText({
  theme,
  source,
  textStyle,
  density = "page",
  maxBlocks,
  testID,
}: {
  theme: PluginTheme;
  source: string;
  textStyle: StyleProp<TextStyle>;
  density?: "page" | "compact";
  /** An excerpt: the first blocks only, for a summary that opens on request. */
  maxBlocks?: number;
  testID?: string;
}) {
  const parsed = parseWikiMarkdown(source);
  const blocks = maxBlocks === undefined ? parsed : parsed.slice(0, maxBlocks);
  if (blocks.length === 0) return null;
  return (
    <View style={{ gap: density === "compact" ? 6 : 8 }} testID={testID}>
      {blocks.map((block, index) => (
        <MarkdownBlock
          key={`${block.type}:${index}`}
          theme={theme}
          block={block}
          textStyle={textStyle}
          density={density}
        />
      ))}
    </View>
  );
}

function MarkdownBlock({
  theme,
  block,
  textStyle,
  density,
}: {
  theme: PluginTheme;
  block: WikiMarkdownBlock;
  textStyle: StyleProp<TextStyle>;
  density: "page" | "compact";
}) {
  const type = wikiTypography(theme);
  if (block.type === "heading") {
    const heading =
      density === "compact" ? type.sectionTitle : wikiMarkdownHeadingStyle(type, block.level);
    return (
      <Text
        accessibilityRole="header"
        style={[textStyle, heading, { color: theme.colors.foreground }]}
      >
        <InlineMarkdown theme={theme} text={block.text} />
      </Text>
    );
  }
  if (block.type === "paragraph") {
    return (
      <Text style={textStyle}>
        <InlineMarkdown theme={theme} text={block.text} />
      </Text>
    );
  }
  if (block.type === "list") {
    return (
      <View style={{ gap: 4 }}>
        {block.items.map((item, index) => (
          <View key={`${item}:${index}`} style={{ flexDirection: "row", gap: 8 }}>
            <Text style={textStyle}>{block.ordered ? `${index + 1}.` : "•"}</Text>
            <Text style={[textStyle, { flex: 1 }]}>
              <InlineMarkdown theme={theme} text={item} />
            </Text>
          </View>
        ))}
      </View>
    );
  }
  return (
    <Text selectable style={[textStyle, wikiNativeCodeStyle(theme, {})]}>
      {block.text}
    </Text>
  );
}

function InlineMarkdown({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <>
      {parseInlineMarkdown(text).map((span, index) => {
        const key = `${span.kind}:${index}`;
        if (span.kind === "strong") {
          return (
            <Text key={key} style={{ fontWeight: "600", color: theme.colors.foreground }}>
              {span.text}
            </Text>
          );
        }
        if (span.kind === "emphasis") {
          return (
            <Text key={key} style={{ fontStyle: "italic" }}>
              {span.text}
            </Text>
          );
        }
        if (span.kind === "code") {
          return (
            <Text key={key} style={wikiNativeCodeStyle(theme, {})}>
              {span.text}
            </Text>
          );
        }
        return <Text key={key}>{span.text}</Text>;
      })}
    </>
  );
}
