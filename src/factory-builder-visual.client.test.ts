// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FactoryBuilder } from "./factory-builder.client";
import { factoryPanelPrimaryActionTone } from "./factory-visual-signals.shared";

const ACCENT = "#f5c518";
const ACCENT_FOREGROUND = "#14120d";
const FOREGROUND = "#111111";
const PANEL = "#f1f4eb";

const rpc = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@openkals/plugin", () => ({
  useRpc: (contract: { name: string }) => {
    if (contract.name === "factory.builder.get") return rpc.get;
    if (contract.name === "factory.builder.save") return rpc.save;
    throw new Error(`Unexpected RPC ${contract.name}`);
  },
}));

vi.mock("react-native", () => {
  const flattenStyle = (style: unknown): React.CSSProperties => {
    if (!style) return {};
    if (Array.isArray(style))
      return style.reduce<React.CSSProperties>(
        (flattened, entry) => Object.assign(flattened, flattenStyle(entry)),
        {},
      );
    return typeof style === "object" ? (style as React.CSSProperties) : {};
  };
  return {
    Pressable: (props: {
      accessibilityLabel?: string;
      accessibilityRole?: string;
      children?: React.ReactNode;
      disabled?: boolean;
      onPress?: () => void;
      style?: unknown;
      testID?: string;
    }) => {
      const style = flattenStyle(props.style);
      return React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "data-background-color": style.backgroundColor,
          "data-testid": props.testID,
          disabled: props.disabled,
          onClick: props.onPress,
        },
        props.children,
      );
    },
    ScrollView: (props: { children?: React.ReactNode }) =>
      React.createElement("div", null, props.children),
    Text: (props: { children?: React.ReactNode; style?: unknown }) => {
      const style = flattenStyle(props.style);
      return React.createElement(
        "span",
        {
          "data-color": style.color,
          "data-font-family": style.fontFamily,
          "data-font-size": style.fontSize,
        },
        props.children,
      );
    },
    View: (props: {
      accessibilityLabel?: string;
      children?: React.ReactNode;
      style?: unknown;
      testID?: string;
    }) =>
      React.createElement(
        "div",
        { "aria-label": props.accessibilityLabel, "data-testid": props.testID },
        props.children,
      ),
  };
});

const theme = {
  colors: {
    accent: ACCENT,
    accentForeground: ACCENT_FOREGROUND,
    border: "#dee3d5",
    foreground: FOREGROUND,
    foregroundMuted: "#666a5c",
    statusDanger: "#ff5a1f",
    statusSuccess: "#067647",
    surface0: "#fafdf7",
    surface1: PANEL,
  },
  typography: {
    uiFamily: "Instrument Sans",
    dataFamily: "IBM Plex Mono",
    displayFamily: "Young Serif",
    baseSize: 21,
  },
};

function showBuilder(host: { supportsPluginPanelPrimaryAction?: boolean }) {
  return render(
    React.createElement(FactoryBuilder, {
      theme,
      compact: false,
      cwd: "/tmp/factory-builder-visual",
      workspaceId: "wks_builder_visual",
      factoryId: "factory_builder_visual",
      revision: 3,
      primaryActionTone: factoryPanelPrimaryActionTone(host),
      onClose: vi.fn(),
      onSnapshot: vi.fn(),
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Factory Builder primary action tone", () => {
  test("follows new-host ownership and stays neutral on legacy hosts", async () => {
    rpc.get.mockResolvedValue({
      ok: true,
      code: "builder_graph_repaired",
      message: "Save once to repair this run order.",
      snapshot: null,
      editable: true,
      state: {
        schemaVersion: 1,
        factoryId: "factory_builder_visual",
        planFingerprint: "builder-visual-fingerprint",
        nodes: [
          {
            id: "station_maker",
            role: "implementation",
            provider: "codex/gpt-6-sol",
            authority: "write",
          },
        ],
        systemEdges: [],
        customEdges: [],
      },
    });

    showBuilder({ supportsPluginPanelPrimaryAction: true });
    const currentHostSave = await screen.findByRole("button", {
      name: "Save run order and return",
    });
    expect(currentHostSave.getAttribute("data-background-color")).toBe(ACCENT);
    expect(currentHostSave.querySelector("span")?.getAttribute("data-color")).toBe(
      ACCENT_FOREGROUND,
    );
    expect(screen.getByText("Run order").getAttribute("data-font-family")).toBe("Instrument Sans");
    expect(screen.getByText("Run order").getAttribute("data-font-size")).toBe("33");
    expect(screen.getByText("FACTORY FLOOR · BEFORE START").getAttribute("data-font-family")).toBe(
      "Instrument Sans",
    );

    cleanup();
    showBuilder({});
    const legacyHostSave = await screen.findByRole("button", {
      name: "Save run order and return",
    });
    expect(legacyHostSave.getAttribute("data-background-color")).toBe(PANEL);
    expect(legacyHostSave.querySelector("span")?.getAttribute("data-color")).toBe(FOREGROUND);
  });

  test("renders a disabled Save action with neutral Panel treatment", async () => {
    rpc.get.mockResolvedValue({
      ok: true,
      code: "builder_graph_repaired",
      message: "This run order cannot be edited here.",
      snapshot: null,
      editable: false,
      state: {
        schemaVersion: 1,
        factoryId: "factory_builder_visual",
        planFingerprint: "builder-visual-fingerprint",
        nodes: [
          {
            id: "station_maker",
            role: "implementation",
            provider: "codex/gpt-6-sol",
            authority: "write",
          },
        ],
        systemEdges: [],
        customEdges: [],
      },
    });

    showBuilder({ supportsPluginPanelPrimaryAction: true });
    const save = (await screen.findByRole("button", {
      name: "Save run order and return",
    })) as HTMLButtonElement;

    expect(save.disabled).toBe(true);
    expect(save.getAttribute("data-background-color")).toBe(PANEL);
    expect(save.querySelector("span")?.getAttribute("data-color")).toBe(FOREGROUND);
  });
});
