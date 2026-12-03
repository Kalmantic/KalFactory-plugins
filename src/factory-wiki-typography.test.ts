import { describe, expect, test } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import {
  wikiTypography,
  wikiMarkdownHeadingStyle,
  wikiNativeCodeStyle,
} from "./factory-wiki-typography.client";

const colors = {
  accent: "#fff",
  accentForeground: "#000",
  border: "#aaa",
  foreground: "#111",
  foregroundMuted: "#444",
  statusDanger: "#f00",
  statusSuccess: "#080",
  surface0: "#fff",
  surface1: "#eee",
};
function theme(baseSize = 14): PluginTheme {
  return {
    colors,
    typography: {
      baseSize,
      uiFamily: "custom-ui",
      displayFamily: "custom-display",
      dataFamily: "custom-data",
    },
  };
}
describe("shared Wiki prototype typography", () => {
  test("owns exact semantic metrics without selecting screen-local font families", () => {
    expect(wikiTypography(theme())).toEqual({
      pageTitle: { fontFamily: "custom-ui", fontSize: 28, lineHeight: 35, fontWeight: "500" },
      contentHeading: {
        fontFamily: "custom-ui",
        fontSize: 22,
        lineHeight: 28.6,
        fontWeight: "500",
      },
      cardTitle: { fontFamily: "custom-ui", fontSize: 18, lineHeight: 27.9, fontWeight: "500" },
      sectionTitle: { fontFamily: "custom-ui", fontSize: 14, lineHeight: 21, fontWeight: "500" },
      body: { fontFamily: "custom-ui", fontSize: 14, lineHeight: 21.7, fontWeight: "400" },
      secondary: { fontFamily: "custom-ui", fontSize: 12, lineHeight: 18.6, fontWeight: "400" },
    });
  });
  test("scales every role by the shared appearance base size", () => {
    const normal = wikiTypography(theme());
    const larger = wikiTypography(theme(21));
    for (const key of Object.keys(normal) as Array<keyof typeof normal>) {
      expect(larger[key]).toEqual({
        ...normal[key],
        fontSize: normal[key].fontSize * 1.5,
        lineHeight: normal[key].lineHeight * 1.5,
      });
    }
  });
  test("all native Markdown heading roles use the interface family", () => {
    const type = wikiTypography(theme());
    expect([1, 2, 3, 4, 5, 6].map((level) => wikiMarkdownHeadingStyle(type, level))).toEqual([
      type.pageTitle,
      type.contentHeading,
      type.sectionTitle,
      type.sectionTitle,
      type.sectionTitle,
      type.sectionTitle,
    ]);
  });
  test("native code uses data family while preserving existing font size and spacing", () => {
    expect(
      wikiNativeCodeStyle(theme(21), {
        fontFamily: "old-ui",
        fontSize: 16,
        lineHeight: 25,
        fontWeight: "400",
      }),
    ).toEqual({ fontFamily: "custom-data", fontSize: 16, lineHeight: 25, fontWeight: "400" });
  });
  test("old hosts inherit platform families without inventing per-screen fonts", () => {
    const old = { colors };
    expect(wikiTypography(old).pageTitle).toEqual({
      fontSize: 28,
      lineHeight: 35,
      fontWeight: "500",
    });
    const code = { fontSize: 16, fontFamily: "platform-family" };
    expect(wikiNativeCodeStyle(old, code)).toEqual(code);
  });
});
