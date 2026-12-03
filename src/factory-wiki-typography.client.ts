import type { PluginTheme } from "@openkals/plugin";
import type { TextStyle } from "react-native";
import { factoryTypography } from "./factory-typography.client";

type WikiTextStyle = TextStyle & {
  fontSize: number;
  lineHeight: number;
  fontWeight: "400" | "500";
};
export interface WikiTypography {
  pageTitle: WikiTextStyle;
  contentHeading: WikiTextStyle;
  cardTitle: WikiTextStyle;
  sectionTitle: WikiTextStyle;
  body: WikiTextStyle;
  secondary: WikiTextStyle;
}

/** Prototype metrics are semantic roles; compact layouts alter geometry, not typography. */
export function wikiTypography(theme: PluginTheme): WikiTypography {
  const type = factoryTypography(theme);
  const role = (
    family: TextStyle,
    size: number,
    lineHeight: number,
    weight: "400" | "500",
  ): WikiTextStyle => ({
    ...family,
    fontSize: type.size(size),
    lineHeight: type.size(lineHeight),
    fontWeight: weight,
  });
  return {
    pageTitle: role(type.ui, 28, 35, "500"),
    contentHeading: role(type.ui, 22, 28.6, "500"),
    cardTitle: role(type.ui, 18, 27.9, "500"),
    sectionTitle: role(type.ui, 14, 21, "500"),
    body: role(type.ui, 14, 21.7, "400"),
    secondary: role(type.ui, 12, 18.6, "400"),
  };
}

export function wikiMarkdownHeadingStyle(type: WikiTypography, level: number): WikiTextStyle {
  if (level === 1) return type.pageTitle;
  if (level === 2) return type.contentHeading;
  return type.sectionTitle;
}

/** Code keeps its existing size policy while taking the shared data family. */
export function wikiNativeCodeStyle(theme: PluginTheme, existing: TextStyle): TextStyle {
  const data = factoryTypography(theme).data;
  return data.fontFamily ? { ...existing, fontFamily: data.fontFamily } : existing;
}
