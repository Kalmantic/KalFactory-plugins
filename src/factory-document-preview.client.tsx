import type { PluginTheme } from "@openkals/plugin";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Field, Kicker, Muted, type FloorStyles } from "./factory-floor-kit.client";
import type { WikiViewMode } from "./factory-wiki-mode.shared";
import { parseWikiMarkdown, type WikiMarkdownBlock } from "./factory-wiki-markdown.shared";
import {
  wikiTypography,
  wikiMarkdownHeadingStyle,
  type WikiTypography,
} from "./factory-wiki-typography.client";

export function FactoryDocument({
  theme,
  styles,
  compact,
  platform,
  value,
  editable,
  viewMode,
  onChange,
  previewMinHeight,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  platform: "ios" | "android" | "web";
  value: string;
  editable: boolean;
  viewMode: WikiViewMode;
  onChange?: (value: string) => void;
  previewMinHeight?: number;
}) {
  const [rich, setRich] = useState<null | typeof import("./factory-wiki-bytemd.client")>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (platform !== "web") {
      return;
    }
    let cancelled = false;
    void import("./factory-wiki-bytemd.client")
      .then((mod) => {
        if (!cancelled) {
          setRich(mod);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [platform]);
  if (platform === "web" && rich) {
    return (
      <View style={viewMode === "preview" ? styles.wikiPreview : styles.wikiEditor}>
        <rich.WikiByteMd
          theme={theme}
          value={value}
          editable={editable}
          compact={compact}
          viewMode={viewMode}
          onChange={onChange}
          previewMinHeight={previewMinHeight}
        />
      </View>
    );
  }
  if (platform === "web" && !failed) {
    return <Muted styles={styles}>Loading preview…</Muted>;
  }
  return (
    <WikiPlainDocument
      styles={styles}
      typography={wikiTypography(theme)}
      platform={platform}
      value={value}
      editable={editable}
      viewMode={viewMode}
      onChange={onChange}
    />
  );
}

function WikiPlainDocument({
  styles,
  typography,
  platform,
  value,
  editable,
  viewMode,
  onChange,
}: {
  styles: FloorStyles;
  typography: WikiTypography;
  platform: "ios" | "android" | "web";
  value: string;
  editable: boolean;
  viewMode: WikiViewMode;
  onChange?: (value: string) => void;
}) {
  const showSource = editable && viewMode !== "preview";
  const showPreview = viewMode !== "edit";
  return (
    <View style={{ gap: 12 }}>
      {showSource ? (
        <Field
          styles={styles}
          multiline
          value={value}
          onChangeText={onChange}
          placeholder="Markdown"
          {...(platform === "web" ? { dataSet: { pmono: "true" } } : {})}
        />
      ) : null}
      {showPreview ? (
        <WikiMarkdownView
          styles={styles}
          typography={typography}
          platform={platform}
          source={value}
        />
      ) : null}
    </View>
  );
}

function WikiMarkdownView({
  styles,
  typography,
  platform,
  source,
}: {
  styles: FloorStyles;
  typography: WikiTypography;
  platform: "ios" | "android" | "web";
  source: string;
}) {
  const blocks = parseWikiMarkdown(source);
  if (blocks.length === 0) {
    return <Muted styles={styles}>This page is empty.</Muted>;
  }
  return (
    <View style={{ gap: 8 }}>
      {blocks.map((block, index) => (
        <WikiMarkdownPiece
          key={`${block.type}:${index}`}
          styles={styles}
          typography={typography}
          platform={platform}
          block={block}
        />
      ))}
    </View>
  );
}

function WikiMarkdownPiece({
  styles,
  typography,
  platform,
  block,
}: {
  styles: FloorStyles;
  typography: WikiTypography;
  platform: "ios" | "android" | "web";
  block: WikiMarkdownBlock;
}) {
  if (block.type === "heading") {
    return (
      <Text style={{ ...styles.body, ...wikiMarkdownHeadingStyle(typography, block.level) }}>
        {block.text}
      </Text>
    );
  }
  if (block.type === "paragraph") {
    return <Text style={styles.body}>{block.text}</Text>;
  }
  if (block.type === "list") {
    return (
      <View style={{ gap: 4 }}>
        {block.items.map((item, index) => (
          <Text key={`${item}:${index}`} style={styles.body}>
            {block.ordered ? `${index + 1}. ${item}` : `• ${item}`}
          </Text>
        ))}
      </View>
    );
  }
  const label = block.language === "mermaid" ? "MERMAID" : block.language.toUpperCase() || "CODE";
  return (
    <View style={{ gap: 4 }}>
      <Kicker styles={styles}>{label}</Kicker>
      <Text {...(platform === "web" ? { dataSet: { pmono: "true" } } : {})} style={styles.term}>
        {block.text}
      </Text>
    </View>
  );
}
