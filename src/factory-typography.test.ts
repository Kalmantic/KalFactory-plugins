import type { PluginTheme } from "@openkals/plugin";
import { describe, expect, test } from "vitest";
import { factoryTypography } from "./factory-typography.client";

function theme(typography?: PluginTheme["typography"]): PluginTheme {
  return {
    colors: {
      accent: "#f5c518",
      accentForeground: "#14120d",
      border: "#dee3d5",
      foreground: "#14120d",
      foregroundMuted: "#666a5c",
      statusDanger: "#ff5a1f",
      statusSuccess: "#067647",
      surface0: "#fafdf7",
      surface1: "#f1f4eb",
    },
    typography,
  };
}

describe("factoryTypography", () => {
  test("preserves platform-readable defaults and authored sizes on old hosts", () => {
    const typography = factoryTypography(theme());

    expect(typography.ui).toEqual({});
    expect(typography.data).toEqual({});
    expect(typography.display).toEqual({});
    expect(typography.scale).toBe(1);
    expect(typography.size(12)).toBe(12);
  });

  test("exposes semantic families and scales the authored 14px ramp on current hosts", () => {
    const typography = factoryTypography(
      theme({
        uiFamily: '"Instrument Sans", sans-serif',
        dataFamily: '"IBM Plex Mono", monospace',
        displayFamily: '"Young Serif", serif',
        baseSize: 21,
      }),
    );

    expect(typography.ui).toEqual({
      fontFamily: '"Instrument Sans", sans-serif',
      fontSize: 21,
    });
    expect(typography.data).toEqual({
      fontFamily: '"IBM Plex Mono", monospace',
      fontSize: 21,
    });
    expect(typography.display).toEqual({ fontFamily: '"Young Serif", serif', fontSize: 21 });
    expect(typography.scale).toBe(1.5);
    expect(typography.size(12)).toBe(18);
    expect(typography.size(13)).toBe(19.5);
  });
});
