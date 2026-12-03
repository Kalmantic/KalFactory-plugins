import { describe, expect, test } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import {
  FACTORY_TERMINAL_BACKGROUND,
  factoryStatusColor,
  factoryTerminalStatusColor,
  factoryStatusTone,
  factorySendBackColor,
  factorySendBackFill,
  factorySendBackLabel,
} from "./factory-visual-signals.shared";

describe("Factory visual signals", () => {
  test("keeps the terminal bar dark so station text stays light", () => {
    expect(FACTORY_TERMINAL_BACKGROUND).toBe("#111111");
    expect(contrastRatio("#f4f4f4", FACTORY_TERMINAL_BACKGROUND)).toBeGreaterThanOrEqual(4.5);
  });

  test("keeps every fixed on-dark semantic status role readable on the terminal", () => {
    const theme: PluginTheme = {
      colors: {
        accent: "#f5c518",
        accentForeground: "#14120d",
        border: "#d5d5d5",
        foreground: "#111111",
        foregroundMuted: "#666666",
        statusDanger: "#9d433b",
        statusSuccess: "#067647",
        statusOnDarkSuccess: "#77D88A",
        statusOnDarkWarning: "#FFD166",
        statusOnDarkDanger: "#FF8A80",
        surface0: "#ffffff",
        surface1: "#f7f7f7",
      },
    };

    for (const tone of ["success", "warning", "danger"] as const) {
      expect(
        contrastRatio(factoryTerminalStatusColor(theme, tone), FACTORY_TERMINAL_BACKGROUND),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("keeps the send-back neutral on a host without the send-back fill", () => {
    const theme: PluginTheme = {
      colors: {
        accent: "#f5c518",
        accentForeground: "#14120d",
        border: "#d5d5d5",
        foreground: "#111111",
        foregroundMuted: "#666666",
        statusDanger: "#9d433b",
        statusSuccess: "#067647",
        surface0: "#ffffff",
        surface1: "#f7f7f7",
      },
    };

    // Lemon stays with the one primary action. A send-back on an older host
    // is a neutral row with the failure color in the text.
    expect(factorySendBackFill(theme)).toBe(theme.colors.surface1);
    expect(factorySendBackLabel(theme)).toBe(theme.colors.statusDanger);
    expect(factorySendBackColor(theme)).toBe(theme.colors.statusDanger);
  });

  test("uses the host send-back fill and its label when the host has one", () => {
    const theme: PluginTheme = {
      colors: {
        accent: "#f5c518",
        accentForeground: "#14120d",
        border: "#d5d5d5",
        foreground: "#111111",
        foregroundMuted: "#666666",
        statusDanger: "#9d433b",
        statusSuccess: "#067647",
        surface0: "#ffffff",
        surface1: "#f7f7f7",
        sendbackFill: "#ff5a1f",
        sendbackText: "#ff5a1f",
      },
    };

    expect(factorySendBackFill(theme)).toBe("#ff5a1f");
    expect(factorySendBackLabel(theme)).toBe(theme.colors.accentForeground);
  });

  test("uses foreground for warning text on an older host without statusWarning", () => {
    const oldHostLight: PluginTheme = {
      colors: {
        accent: "#f5c518",
        accentForeground: "#14120d",
        border: "#d5d5d5",
        foreground: "#14120d",
        foregroundMuted: "#666666",
        statusDanger: "#9d433b",
        statusSuccess: "#067647",
        surface0: "#ffffff",
        surface1: "#f7f7f7",
      },
    };
    const oldHostDark: PluginTheme = {
      ...oldHostLight,
      colors: {
        ...oldHostLight.colors,
        foreground: "#fafafa",
        surface0: "#14120d",
        surface1: "#2a2519",
      },
    };
    const newHost: PluginTheme = {
      ...oldHostLight,
      colors: { ...oldHostLight.colors, statusWarning: "#c09664" },
    };

    expect(factoryStatusColor(oldHostLight, "warning")).toBe(oldHostLight.colors.foreground);
    expect(factoryStatusColor(oldHostDark, "warning")).toBe(oldHostDark.colors.foreground);
    expect(
      contrastRatio(factoryStatusColor(oldHostDark, "warning"), oldHostDark.colors.surface1),
    ).toBeGreaterThanOrEqual(4.5);
    expect(factoryStatusColor(newHost, "warning")).toBe("#c09664");
  });

  test("maps terminal and Watch labels to the shared semantic status contract", () => {
    expect(factoryStatusTone("Working")).toBe("success");
    expect(factoryStatusTone("2 of 2 stations completed")).toBe("success");
    expect(factoryStatusTone("Needs permission")).toBe("warning");
    expect(factoryStatusTone("Checker paused")).toBe("warning");
    expect(factoryStatusTone("queued")).toBe("warning");
    expect(factoryStatusTone("accepted")).toBe("warning");
    expect(factoryStatusTone("Agent error")).toBe("danger");
    expect(factoryStatusTone("Checker completed · Agent error")).toBe("danger");
    expect(factoryStatusTone("stopped")).toBe("neutral");
    expect(factoryStatusTone("detached")).toBe("neutral");
    expect(factoryStatusTone("not verified")).toBe("neutral");
    expect(factoryStatusTone("unknown state")).toBe("neutral");
  });
});

function contrastRatio(foreground: string, background: string): number {
  const light = relativeLuminance(foreground);
  const dark = relativeLuminance(background);
  return (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
}

function relativeLuminance(hex: string): number {
  const channels = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((value) =>
    Number.parseInt(value, 16),
  );
  const [red = 0, green = 0, blue = 0] = channels.map((value) => {
    const normalized = value / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}
