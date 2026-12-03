// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { StartThread } from "./factory-panes.client";
import type { FloorStyles } from "./factory-floor-kit.client";

vi.mock("@openkals/plugin", () => ({ useRpc: vi.fn() }));

vi.mock("react-native", () => ({
  Image: "img",
  Linking: { openURL: vi.fn() },
  Modal: (props: { visible: boolean; children?: React.ReactNode }) =>
    props.visible ? React.createElement("div", null, props.children) : null,
  Pressable: (props: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        disabled: props.disabled,
        onClick: props.onPress,
      },
      props.children,
    ),
  ScrollView: (props: { children?: React.ReactNode }) =>
    React.createElement("div", null, props.children),
  Text: (props: { children?: React.ReactNode; style?: React.CSSProperties }) =>
    React.createElement("span", { "data-color": props.style?.color }, props.children),
  View: (props: { children?: React.ReactNode }) => React.createElement("div", null, props.children),
}));

vi.mock("./factory-activity.client", () => ({
  StationCompletionPulse: () => null,
  useReducedMotionPreference: () => false,
}));

vi.mock("./factory-provider-mark.client", () => ({ ProviderMark: () => null }));

vi.mock("./factory-floor-kit.client", () => {
  const text = (props: { children?: React.ReactNode }) =>
    React.createElement("span", null, props.children);
  const button = (tone: "primary" | "secondary" | "sendBack") =>
    function MockButton(props: {
      label: string;
      disabled?: boolean;
      onPress?: () => void;
      styles: Record<string, React.CSSProperties>;
    }) {
      const style = props.styles[props.disabled ? "secondary" : tone];
      return React.createElement(
        "button",
        {
          "aria-label": props.label,
          "data-background-color": style?.backgroundColor,
          disabled: props.disabled,
          onClick: props.onPress,
        },
        props.label,
      );
    };
  return {
    Body: text,
    Field: "input",
    GhostButton: button("secondary"),
    Headline: text,
    HeroMetric: () => null,
    Label: text,
    Muted: text,
    PrimaryButton: button("primary"),
    SecondaryButton: button("secondary"),
    SendBackButton: button("sendBack"),
    StatStrip: () => null,
  };
});

const NEUTRAL_FILL = "#f1f1f1";
const SEND_BACK_FILL = "#ff6f3d";
const SEND_BACK_TEXT = "#c7431b";

const styles = {
  danger: { color: SEND_BACK_TEXT },
  primary: { backgroundColor: "#ffe36e" },
  secondary: { backgroundColor: NEUTRAL_FILL },
  sendBack: { backgroundColor: SEND_BACK_FILL },
} as FloorStyles;

function renderThread(
  props: Partial<React.ComponentProps<typeof StartThread>> & {
    onAudience?: (id: string) => void;
  } = {},
) {
  const onAudience = props.onAudience ?? vi.fn();
  render(
    React.createElement(StartThread, {
      styles,
      cwd: "/tmp/factory-start-thread",
      packId: "software-application.v1",
      health: props.health ?? "valid",
      recoverItems: props.recoverItems ?? [
        {
          factoryId: "factory_prior",
          status: "archived",
          goal: "Build a cart that persists on reload",
        },
      ],
      cleanupCandidates: props.cleanupCandidates ?? [],
      cleanupBusy: props.cleanupBusy ?? false,
      cleanupError: props.cleanupError ?? null,
      quarantinedRuns: props.quarantinedRuns ?? [],
      restoreSavedRunBusy: props.restoreSavedRunBusy ?? null,
      busy: false,
      messages: props.messages ?? [],
      draft: props.draft ?? "",
      audience: props.audience ?? null,
      recover: props.recover !== undefined ? props.recover : "fresh",
      workflow: props.workflow ?? "app",
      onAudience,
      onPath: props.onPath ?? vi.fn(),
      onRecover: props.onRecover ?? vi.fn(),
      onContinue: props.onContinue ?? vi.fn(),
      onCleanup: props.onCleanup ?? vi.fn(),
      onRestoreSavedRun: props.onRestoreSavedRun ?? vi.fn(),
    }),
  );
  return { onAudience };
}

describe("StartThread new run", () => {
  afterEach(() => {
    cleanup();
  });

  test("Start a new run matches a brand-new Floor until a goal is sent", () => {
    renderThread();

    expect(
      screen.getByText(
        "Say what to build, or paste a GitHub pull request, GitHub issue, or Linear issue. Factory asks a few choices, then you pick a path.",
      ),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "/tmp/factory-start-thread · software-application.v1 · type a goal and Send to start — nothing runs until you approve · valid",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Who is this for?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Just me" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prototype first" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  test("a typed draft does not open audience before Send", () => {
    renderThread({ draft: "a fairytale todo app" });

    expect(screen.queryByText("Who is this for?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Just me" })).toBeNull();
  });

  test("asks who it is for only after a goal is sent", () => {
    const { onAudience } = renderThread({
      messages: [{ id: "you-0", who: "you", text: "a fairytale todo app" }],
    });

    expect(screen.getByText("Who is this for?")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Just me" }));
    expect(onAudience).toHaveBeenCalledTimes(1);
    expect(onAudience).toHaveBeenCalledWith("myself");
  });

  test("picking the audience after a sent goal offers the same paths as a new Factory", () => {
    renderThread({
      audience: "myself",
      messages: [{ id: "you-0", who: "you", text: "a fairytale todo app" }],
    });

    expect(screen.queryByText("Who is this for?")).toBeNull();
    expect(screen.getByRole("button", { name: "Prototype first" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Build, then change" })).not.toBeNull();
  });

  test("Build, then change stays hidden until Continue or Start a new run is chosen", () => {
    const onPath = vi.fn();
    renderThread({
      audience: "myself",
      recover: null,
      messages: [{ id: "you-0", who: "you", text: "a fairytale todo app" }],
      onPath,
    });

    expect(
      screen.getByText(
        "Choose Continue or Start a new run before Prototype or Build, then change.",
      ),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Build, then change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prototype first" })).toBeNull();
    expect(onPath).not.toHaveBeenCalled();
  });

  test("an unsupported saved ledger offers only Start a new run", () => {
    renderThread({
      health: "unsupported_version",
      recoverItems: [],
      recover: null,
    });

    expect(
      screen.getByText(
        "This Factory uses an unsupported configuration version. Start a new run that keeps the brief and project files. Do not resume the old ledger.",
      ),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Start a new run" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Continue this Factory" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
  });

  test("uses one send-back fill only while cleanup confirmation is open", () => {
    const cleanupCandidates = [
      { factoryId: "factory_old_a", expectedRevision: 3 },
      { factoryId: "factory_old_b", expectedRevision: 7 },
    ];
    const onCleanup = vi.fn();
    renderThread({
      cleanupCandidates,
      cleanupError: "The previous cleanup attempt could not move the saved runs.",
      recover: null,
      onCleanup,
    });

    const invitation = screen.getByRole("button", {
      name: "Clean up 2 older saved runs",
    });
    expect(invitation.getAttribute("data-background-color")).toBe(NEUTRAL_FILL);
    expect(document.querySelectorAll(`[data-background-color="${SEND_BACK_FILL}"]`)).toHaveLength(
      0,
    );
    expect(
      screen
        .getByText("The previous cleanup attempt could not move the saved runs.")
        .getAttribute("data-color"),
    ).toBe(SEND_BACK_TEXT);

    fireEvent.click(invitation);

    const move = screen.getByRole("button", {
      name: "Move 2 runs to recovery storage",
    });
    const keep = screen.getByRole("button", { name: "Keep saved runs" });
    expect(move.getAttribute("data-background-color")).toBe(SEND_BACK_FILL);
    expect(keep.getAttribute("data-background-color")).toBe(NEUTRAL_FILL);
    expect(document.querySelectorAll(`[data-background-color="${SEND_BACK_FILL}"]`)).toHaveLength(
      1,
    );

    fireEvent.click(keep);

    expect(onCleanup).not.toHaveBeenCalled();
    expect(document.querySelectorAll(`[data-background-color="${SEND_BACK_FILL}"]`)).toHaveLength(
      0,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clean up 2 older saved runs" }));
    fireEvent.click(screen.getByRole("button", { name: "Move 2 runs to recovery storage" }));
    expect(onCleanup).toHaveBeenCalledTimes(1);
    expect(onCleanup).toHaveBeenCalledWith(cleanupCandidates);
  });
});
