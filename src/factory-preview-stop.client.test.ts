// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { OutputPane } from "./factory-panes.client";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { managedPiRecoveryDecision } from "./governor/decisions.shared";

vi.mock("@openkals/plugin", () => ({ useRpc: vi.fn() }));
vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Pressable: "button",
  ScrollView: "div",
  Text: "span",
  View: "div",
}));
vi.mock("./factory-floor-kit.client", () => {
  const Button = (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, disabled: props.disabled, onClick: props.onPress },
      props.label,
    );
  return {
    Headline: (props: { children: React.ReactNode }) =>
      React.createElement("h1", null, props.children),
    Label: (props: { children: React.ReactNode }) =>
      React.createElement("h2", null, props.children),
    Muted: (props: { children: React.ReactNode }) =>
      React.createElement("span", null, props.children),
    PrimaryButton: Button,
    SecondaryButton: Button,
    GhostButton: Button,
    QuietLinkButton: Button,
  };
});

const snapshot: FactorySnapshot = {
  factoryId: "factory_previewstop",
  revision: 1,
  status: "verified",
  plane: "output",
  goal: "Build a previewable app",
  mode: "greenfield_product",
  deliveryLabel: "verified",
  pendingDecision: null,
  receipts: {
    intent: true,
    approach: true,
    experience: true,
    technical: true,
    dependency: true,
    integrity: true,
    knowledge: true,
    runnable: true,
  },
  runnable: {
    startCommand: ["node", "server.mjs"],
    cwd: "/tmp/preview-stop",
    crashed: false,
    ready: true,
    exitCode: null,
    signal: null,
    httpStatus: 200,
    primaryPath: "/",
  },
  previewUrl: "http://127.0.0.1:3400/",
  previewAutoStartSuppressed: false,
  error: null,
  activeStationId: null,
  steerTarget: null,
  watch: {
    routing: { decidedTeam: [], why: "Ready", ran: [] },
    tasks: [],
    spans: [],
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each(["archived", "verified"] as const)(
  "uncertain Pi work in %s offers no restart or continuation",
  (status) => {
    render(
      React.createElement(OutputPane, {
        theme: {
          colors: {
            accent: "#1167b1",
            accentForeground: "#fff",
            border: "#ddd",
            foreground: "#111",
            foregroundMuted: "#666",
            statusDanger: "#b42318",
            statusSuccess: "#067647",
            surface0: "#fff",
            surface1: "#f7f7f7",
          },
        },
        styles: {} as FloorStyles,
        compact: false,
        snapshot: {
          ...snapshot,
          status,
          pendingDecision: managedPiRecoveryDecision("Manual recovery is required."),
        },
        busy: false,
        runPending: false,
        runError: null,
        cwd: "/tmp/preview-stop",
        onRun: vi.fn(),
        onStopPreview: vi.fn(),
        onContinueImproving: vi.fn(),
        onContinueFactory: vi.fn(),
        onStartNewRun: vi.fn(),
        onUpgradeVerification: vi.fn(),
      }),
    );
    expect(screen.queryByRole("button", { name: "Restart Factory" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue this Factory" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue improving" })).toBeNull();
    expect(screen.getByText(/Manual recovery is required\. Open Agent Squad/)).not.toBeNull();
  },
);

test("renders Stop app separately from Factory lifecycle actions while a preview is active", () => {
  const onStopPreview = vi.fn();
  render(
    React.createElement(OutputPane, {
      theme: {
        colors: {
          accent: "#1167b1",
          accentForeground: "#fff",
          border: "#d5d5d5",
          foreground: "#111",
          foregroundMuted: "#666",
          statusDanger: "#b42318",
          statusSuccess: "#067647",
          surface0: "#fff",
          surface1: "#f7f7f7",
        },
      },
      styles: {} as FloorStyles,
      compact: false,
      snapshot: { ...snapshot, reviewBranch: "pr-42-factory_previewstop" },
      busy: false,
      runPending: false,
      runError: null,
      cwd: "/tmp/preview-stop",
      onRun: vi.fn(),
      onStopPreview,
      onContinueImproving: vi.fn(),
      onContinueFactory: vi.fn(),
      onStartNewRun: vi.fn(),
      onUpgradeVerification: vi.fn(),
    }),
  );

  expect(screen.getByText("Review branch")).not.toBeNull();
  expect(screen.getByText("pr-42-factory_previewstop")).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Stop app" }));
  expect(onStopPreview).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Continue improving" })).not.toBeNull();
});

test("disables restart and stop together while one preview operation is in flight", () => {
  render(
    React.createElement(OutputPane, {
      theme: {
        colors: {
          accent: "#1167b1",
          accentForeground: "#fff",
          border: "#d5d5d5",
          foreground: "#111",
          foregroundMuted: "#666",
          statusDanger: "#b42318",
          statusSuccess: "#067647",
          surface0: "#fff",
          surface1: "#f7f7f7",
        },
      },
      styles: {} as FloorStyles,
      compact: false,
      snapshot,
      busy: false,
      runPending: true,
      runError: null,
      cwd: "/tmp/preview-stop",
      onRun: vi.fn(),
      onStopPreview: vi.fn(),
      onContinueImproving: vi.fn(),
      onContinueFactory: vi.fn(),
      onStartNewRun: vi.fn(),
      onUpgradeVerification: vi.fn(),
    }),
  );

  expect((screen.getByRole("button", { name: "Restarting…" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Stopping…" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("announces the visible start reason only when the app cannot be started", () => {
  const unavailableSnapshot: FactorySnapshot = {
    ...snapshot,
    previewUrl: null,
    runnable: { ...snapshot.runnable!, startCommand: [] },
  };
  const props = {
    theme: {
      colors: {
        accent: "#1167b1",
        accentForeground: "#fff",
        border: "#d5d5d5",
        foreground: "#111",
        foregroundMuted: "#666",
        statusDanger: "#b42318",
        statusSuccess: "#067647",
        surface0: "#fff",
        surface1: "#f7f7f7",
      },
    },
    styles: {} as FloorStyles,
    compact: false,
    snapshot: unavailableSnapshot,
    busy: false,
    runPending: false,
    runError: null,
    cwd: "/tmp/preview-stop",
    onRun: vi.fn(),
    onStopPreview: vi.fn(),
    onContinueImproving: vi.fn(),
    onContinueFactory: vi.fn(),
    onStartNewRun: vi.fn(),
    onUpgradeVerification: vi.fn(),
  };
  const view = render(React.createElement(OutputPane, props));

  const reason = "A recorded app start command or running preview is not available yet.";
  expect(screen.getByText(reason).textContent).toBe(reason);
  expect(
    (
      screen.getByRole("button", {
        name: `Start this app — ${reason}`,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  view.rerender(React.createElement(OutputPane, { ...props, busy: true }));
  expect(
    (screen.getByRole("button", { name: "Start this app" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.queryByRole("button", { name: /A recorded app start command/ })).toBeNull();

  view.rerender(React.createElement(OutputPane, { ...props, runPending: true }));
  expect((screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(screen.queryByRole("button", { name: /A recorded app start command/ })).toBeNull();

  view.rerender(
    React.createElement(OutputPane, {
      ...props,
      snapshot: {
        ...unavailableSnapshot,
        runnable: { ...unavailableSnapshot.runnable!, startCommand: ["node", "server.mjs"] },
      },
    }),
  );
  expect(
    (screen.getByRole("button", { name: "Start this app" }) as HTMLButtonElement).disabled,
  ).toBe(false);
});
