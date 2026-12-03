// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FloorTabs } from "./factory-panes.client";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

vi.mock("@openkals/plugin", () => ({ useRpc: () => vi.fn(async () => ({ ok: false })) }));

vi.mock("react-native", () => ({
  Image: "img",
  Linking: { openURL: vi.fn() },
  Modal: (props: { visible: boolean; children?: React.ReactNode }) =>
    props.visible ? React.createElement("div", null, props.children) : null,
  Pressable: (props: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        "data-testid": props.testID,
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
}));

vi.mock("./factory-activity.client", () => ({
  StationCompletionPulse: () => null,
  useReducedMotionPreference: () => false,
}));

vi.mock("./factory-provider-mark.client", () => ({ ProviderMark: () => null }));

vi.mock("./factory-floor-kit.client", () => {
  const text = (props: { children?: React.ReactNode }) =>
    React.createElement("span", null, props.children);
  return {
    Body: text,
    Field: "input",
    FloorActionButton: () => null,
    GhostButton: () => null,
    Headline: text,
    HeroMetric: () => null,
    Label: text,
    Muted: text,
    PrimaryButton: () => null,
    SecondaryButton: () => null,
    StatStrip: () => null,
  };
});

const snapshot = {
  factoryId: "factory_stage_tabs",
  revision: 1,
  status: "verified",
  plane: "verification",
  goal: "Build a tested focus-list app",
  mode: "greenfield_product",
  deliveryLabel: "verified",
  pendingDecision: null,
  error: null,
  activeStationId: null,
  receipts: {
    approach: true,
    intent: true,
    experience: true,
    technical: true,
    runnable: true,
    dependency: true,
    knowledge: true,
    integrity: true,
  },
  runnable: null,
  previewUrl: null,
  steerTarget: null,
  watch: { routing: { decidedTeam: [], why: "test", ran: [] }, tasks: [], spans: [] },
} as unknown as FactorySnapshot;

describe("Floor stage tabs", () => {
  afterEach(() => cleanup());

  test.each([
    ["pull_request", false],
    ["pull_request", true],
    ["greenfield_product", false],
    ["greenfield_product", true],
  ] as const)("%s exposes Bottleneck Inspector while analyzing=%s", (mode, aidaAnalyzing) => {
    let opens = 0;
    render(
      React.createElement(FloorTabs, {
        styles: {} as FloorStyles,
        derived: "output",
        stage: "floor",
        snapshot: { ...snapshot, mode },
        onStage: () => {},
        aidaAnalyzing,
        aidaSelected: true,
        onAida: () => {
          opens += 1;
        },
      }),
    );
    const tab = screen.getByTestId("factory-tab-aida");
    expect(tab.getAttribute("aria-label")).toBe("Bottleneck Inspector");
    expect(tab.textContent).toBe(
      aidaAnalyzing ? "Bottleneck Inspector · analyzing" : "Bottleneck Inspector",
    );
    expect(screen.getByTestId("factory-stage-floor").textContent).toBe("Agent Squad");
    expect(
      Array.from(
        document.querySelectorAll(
          '[data-testid^="factory-stage-"], [data-testid="factory-tab-aida"]',
        ),
      ).map((element) => element.getAttribute("data-testid")),
    ).toEqual([
      "factory-stage-floor",
      "factory-tab-aida",
      "factory-stage-brief",
      "factory-stage-wiki",
      "factory-stage-verification",
      "factory-stage-output",
    ]);
    expect(screen.queryByText("AIDA")).toBeNull();
    expect(screen.queryByText("Agent Factory")).toBeNull();
    fireEvent.click(tab);
    expect(opens).toBe(1);
  });

  test("Brief stays on factory-stage-brief so the Wiki Brief page tab cannot steal the click", () => {
    render(
      React.createElement(FloorTabs, {
        styles: {} as FloorStyles,
        derived: "output",
        stage: "wiki",
        snapshot,
        onStage: vi.fn(),
      }),
    );
    expect(screen.getByTestId("factory-stage-brief").getAttribute("aria-label")).toBe("Brief");
    expect(screen.getByTestId("factory-stage-wiki").getAttribute("aria-label")).toBe("Wiki");
    expect(screen.getByTestId("factory-stage-floor").getAttribute("aria-label")).toBe(
      "Agent Squad",
    );
    expect(screen.getByTestId("factory-stage-verification").getAttribute("aria-label")).toBe(
      "Verification",
    );
  });
});
