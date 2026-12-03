import type { PluginTheme } from "@openkals/plugin";

export const FACTORY_TERMINAL_BACKGROUND = "#111111";

export type FactoryStatusTone = "success" | "warning" | "danger" | "neutral";

const TERMINAL_STATUS_FALLBACK: Record<Exclude<FactoryStatusTone, "neutral">, string> = {
  success: "#77D88A",
  warning: "#FFD166",
  danger: "#FF8A80",
};

export type FactoryPrimaryActionTone = "accent" | "neutral";

export function factoryPanelPrimaryActionTone(host: {
  readonly supportsPluginPanelPrimaryAction?: boolean;
}): FactoryPrimaryActionTone {
  return host.supportsPluginPanelPrimaryAction === true ? "accent" : "neutral";
}

export function factorySendBackColor(theme: PluginTheme): string {
  const colors = theme.colors as PluginTheme["colors"] & { sendbackText?: string };
  return colors.sendbackText ?? theme.colors.statusDanger;
}

export function factorySendBackFill(theme: PluginTheme): string {
  const colors = theme.colors as PluginTheme["colors"] & { sendbackFill?: string };
  // The host supplies Tangerine for the one send-back fill. An older host gets
  // a neutral row, and the send-back keeps its color in the text instead.
  return colors.sendbackFill ?? theme.colors.surface1;
}

/** The label color that reads on the send-back fill. */
export function factorySendBackLabel(theme: PluginTheme): string {
  const colors = theme.colors as PluginTheme["colors"] & { sendbackFill?: string };
  return colors.sendbackFill ? theme.colors.accentForeground : factorySendBackColor(theme);
}

export function factoryStatusColor(
  theme: PluginTheme,
  tone: Exclude<FactoryStatusTone, "neutral">,
): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning ?? theme.colors.foreground;
  return theme.colors.statusDanger;
}

/** Approved Agent Squad-only wash; ordinary host cards and terminal chrome stay unchanged. */
export function factorySquadStatusSurface(theme: PluginTheme, tone: FactoryStatusTone): string {
  const ground = theme.colors.surface0;
  if (tone === "neutral") return theme.colors.surface1;
  const rgb = (color: string) => {
    const match = /^#([0-9a-f]{6})$/i.exec(color);
    return match
      ? [0, 2, 4].map((offset) => Number.parseInt(match[1]!.slice(offset, offset + 2), 16))
      : null;
  };
  const base = rgb(ground);
  const dark = base ? base.reduce((sum, channel) => sum + channel, 0) < 384 : false;
  const status =
    !dark && tone === "warning"
      ? (theme.colors.statusOnDarkWarning ?? factoryStatusColor(theme, tone))
      : !dark && tone === "danger"
        ? (theme.colors.statusOnDarkDanger ?? factoryStatusColor(theme, tone))
        : factoryStatusColor(theme, tone);
  const ink = rgb(status);
  if (!base || !ink) return theme.colors.surface1;
  const amount = dark || tone === "warning" ? 0.14 : tone === "danger" ? 0.12 : 0.08;
  return `#${base
    .map((channel, index) =>
      Math.round(channel * (1 - amount) + ink[index]! * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function factoryTerminalStatusColor(
  theme: PluginTheme,
  tone: Exclude<FactoryStatusTone, "neutral">,
): string {
  if (tone === "success")
    return theme.colors.statusOnDarkSuccess ?? TERMINAL_STATUS_FALLBACK.success;
  if (tone === "warning")
    return theme.colors.statusOnDarkWarning ?? TERMINAL_STATUS_FALLBACK.warning;
  return theme.colors.statusOnDarkDanger ?? TERMINAL_STATUS_FALLBACK.danger;
}

/** Maps display labels without changing the underlying Factory lifecycle state. */
export function factoryStatusTone(label: string): FactoryStatusTone {
  const value = label.toLowerCase();
  if (/\b(failed|failure|error)\b/.test(value)) {
    return "danger";
  }
  if (/\b(waiting|queued|accepted|paused|pausing|permission|awaiting|resume)\b/.test(value)) {
    return "warning";
  }
  if (
    /\b(not verified|not running|no agent turn running|no active agent|agent closed|status unavailable|detached|stopped|archived|idle|unavailable|planned)\b/.test(
      value,
    )
  ) {
    return "neutral";
  }
  if (
    /\b(working|running|starting|live|completed|complete|verified|succeeded|done)\b/.test(value)
  ) {
    return "success";
  }
  return "neutral";
}
