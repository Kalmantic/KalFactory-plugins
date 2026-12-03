// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { WatchPane } from "./factory-panes.client";
import { factoryRunControls } from "./factory-lifecycle.shared";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactoryStationControlState } from "./factory-station-control.shared";

vi.mock("@openkals/plugin", () => ({
  useRpc: () => vi.fn(),
  useopenKals: () => ({ agents: { ref: () => ({}) } }),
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
    Image: "img",
    Linking: { openURL: vi.fn() },
    Modal: (props: { visible: boolean; children?: React.ReactNode }) =>
      props.visible ? React.createElement("div", null, props.children) : null,
    Pressable: (props: {
      accessibilityLabel?: string;
      children?: React.ReactNode;
      disabled?: boolean;
      onPress?: () => void;
      style?: unknown;
    }) =>
      React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "data-background-color": flattenStyle(props.style).backgroundColor,
          disabled: props.disabled,
          onClick: props.onPress,
        },
        props.children,
      ),
    ScrollView: (props: { children?: React.ReactNode }) =>
      React.createElement("div", null, props.children),
    Text: (props: { children?: React.ReactNode }) =>
      React.createElement("span", null, props.children),
    View: (props: { children?: React.ReactNode; testID?: string }) =>
      React.createElement("div", { "data-testid": props.testID }, props.children),
  };
});

vi.mock("./factory-activity.client", () => ({
  StationCompletionPulse: () => null,
  useReducedMotionPreference: () => false,
}));

vi.mock("./factory-floor-kit.client", async (importOriginal) => {
  const { floorRail } = await importOriginal<typeof import("./factory-floor-kit.client")>();
  const text = (props: { children?: React.ReactNode }) =>
    React.createElement("span", null, props.children);
  const button = (props: { label: string; disabled?: boolean; onPress?: () => void }) =>
    React.createElement(
      "button",
      { disabled: props.disabled, onClick: props.onPress },
      props.label,
    );
  return {
    Body: text,
    Field: "input",
    FloorActionButton: button,
    floorRail,
    GhostButton: button,
    Headline: text,
    HeroMetric: () => null,
    Label: text,
    Muted: text,
    PrimaryButton: button,
    SecondaryButton: button,
    StatStrip: () => null,
  };
});

const styles = {
  disabled: {},
  muted: { color: "#6b6863" },
  secondary: { backgroundColor: "#f2f0eb" },
  secondaryLabel: { color: "#303841" },
  termPv: { color: "#c8c4bc" },
} as FloorStyles;
const task = {
  id: "station_reviewer",
  role: "checking",
  label: "Reviewer Ari",
  status: "failed" as const,
  provider: "claude/claude-opus-4-6",
  dependsOn: [],
  agentId: "agent_reviewer",
};
const control: FactoryStationControlState = {
  stationId: task.id,
  generation: 2,
  status: "failed",
  controlState: null,
  pauseError: null,
  provider: "claude/claude-opus-4-6",
};
const snapshot = {
  activeStationId: task.id,
  activityRevision: 9,
  deliveryLabel: null,
  error: "This station failed. Factory selects another eligible provider when one remains.",
  factoryId: "factory_switch",
  goal: "Ship the app",
  mode: "greenfield_product" as const,
  pendingDecision: null,
  plane: "watch" as const,
  revision: 12,
  status: "needs_attention" as const,
  watch: {
    tasks: [task],
    spans: [],
    routing: { decidedTeam: ["Reviewer Ari"], ran: [task.id], why: "Station failed" },
  },
};

describe("failed-station provider switch", () => {
  afterEach(() => cleanup());

  test("applies the chosen provider on the first press", async () => {
    const onStationControl = vi.fn(async () => true);
    render(
      React.createElement(WatchPane, {
        theme: {
          colors: {
            surface0: "#ffffff",
            surface1: "#f2f0eb",
            foreground: "#303841",
            foregroundMuted: "#6b6863",
            border: "#e6e3dc",
            accent: "#303841",
            accentForeground: "#ffffff",
            statusDanger: "#b44638",
            statusSuccess: "#3e704a",
          },
        },
        styles,
        compact: false,
        cwd: "/tmp/factory-switch-provider",
        snapshot,
        // The station's sheet holds its controls.
        sheetTask: task,
        busy: false,
        stopping: false,
        pausing: false,
        resuming: false,
        recovering: false,
        runControls: factoryRunControls({
          status: "running",
          engineAttached: true,
          activityRevision: snapshot.activityRevision,
          controls: [control],
        }),
        activityRevision: snapshot.activityRevision,
        stationControls: new Map([[task.id, control]]),
        stationProviderOptions: [
          "claude/claude-opus-4-6",
          "claude/claude-fable-5",
          "claude/claude-haiku-4-5",
        ],
        stationControlPending: {},
        stationControlErrors: {},
        stationControlsReadError: null,
        preview: false,
        onInspect: vi.fn(),
        onOpen: vi.fn(),
        onStationControl,
        onHideSheet: vi.fn(),
        onStop: vi.fn(),
        onPause: vi.fn(),
        onResume: vi.fn(),
        onRecover: vi.fn(),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Station controls" }));
    const providerChoices = [
      screen.getByRole("button", { name: "Use claude/claude-fable-5" }),
      screen.getByRole("button", { name: "Use claude/claude-haiku-4-5" }),
    ];
    expect(screen.getAllByTestId("factory-provider-mark-generic")).toHaveLength(4);
    expect(providerChoices.map((choice) => choice.textContent)).toEqual([
      "Use claude/claude-fable-5",
      "Use claude/claude-haiku-4-5",
    ]);
    expect(providerChoices.map((choice) => choice.getAttribute("data-background-color"))).toEqual([
      "#f2f0eb",
      "#f2f0eb",
    ]);
    expect(
      providerChoices.every((choice) =>
        choice.querySelector('[data-testid="factory-provider-mark-generic"]'),
      ),
    ).toBe(true);
    expect(document.querySelectorAll("img")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Use claude/claude-fable-5" }));
    await act(async () => {});

    expect(onStationControl).toHaveBeenCalledExactlyOnceWith(task, {
      kind: "switch_provider",
      provider: "claude/claude-fable-5",
    });
    expect(screen.queryByRole("button", { name: "Switch provider" })).toBeNull();
  });
});
