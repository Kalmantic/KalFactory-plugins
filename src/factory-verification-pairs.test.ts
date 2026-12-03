// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FactoryPlanSchema, StationAssignmentSchema } from "./contracts.shared";
import { OutputPane, VerificationPane } from "./factory-panes.client";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { verificationReading } from "./projections/factory-verification-reading.shared";
import { buildRunReport } from "./projections/run-report.shared";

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
  }) =>
    React.createElement(
      "button",
      { "aria-label": props.accessibilityLabel, onClick: props.onPress },
      props.children,
    ),
  ScrollView: (props: { children?: React.ReactNode }) =>
    React.createElement("div", null, props.children),
  // React Native accepts a style array; flatten it the way the host does.
  Text: (props: { children?: React.ReactNode; style?: unknown; testID?: string }) =>
    React.createElement(
      "span",
      {
        "data-testid": props.testID,
        style: Array.isArray(props.style)
          ? Object.assign({}, ...props.style.flat(Infinity).filter(Boolean))
          : props.style,
      },
      props.children,
    ),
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
    QuietLinkButton: (props: { label: string; onPress: () => void }) =>
      React.createElement(
        "button",
        { "aria-label": props.label, onClick: props.onPress },
        props.label,
      ),
    SecondaryButton: () => null,
    StatStrip: () => null,
  };
});

function station(role: string, provider: string, reviewsOutput: string | null = null) {
  return StationAssignmentSchema.parse({
    stationId: `station_${role === "checking" ? "checking" : "implementation"}`,
    role,
    skillId: role,
    authority: reviewsOutput ? "verify" : "write",
    provider,
    independenceClass: provider.startsWith("claude") ? "anthropic-claude" : "opencode-agent",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput,
  });
}

const report = buildRunReport({
  plan: FactoryPlanSchema.parse({
    revision: 1,
    resolvedAssurance: "independent",
    stations: [
      station("implementation", "opencode/opencode/glm-5"),
      station("checking", "claude/opus", "implementation"),
    ],
  }),
  engineTasks: [
    {
      id: "station_implementation",
      status: "completed",
      resolvedBinding: {
        agentId: "agent_maker",
        provider: "opencode/opencode/glm-5",
        independenceClass: "opencode-agent",
        generation: 1,
      },
    },
    {
      id: "station_checking",
      status: "completed",
      resolvedBinding: {
        agentId: "agent_checker",
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        generation: 1,
      },
    },
  ],
  events: [
    {
      authorRole: "implementation",
      reviewerRole: "checking",
      outcome: "bounce",
      summary: "Empty submit does not keep the task",
      generation: 1,
    },
  ],
  cwd: "/tmp/factory-app",
});

const snapshot = {
  factoryId: "factory_verify_pairs",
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
  watch: {
    routing: { decidedTeam: [], why: "test", ran: [] },
    tasks: [],
    spans: [],
  },
  runReport: report,
} as FactorySnapshot;

const theme = {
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
    statusWarning: "#c09664",
  },
};

function renderPane(
  compact: boolean,
  currentSnapshot: FactorySnapshot = snapshot,
  paneStyles: FloorStyles = {} as FloorStyles,
) {
  return render(
    React.createElement(VerificationPane, {
      theme,
      styles: paneStyles,
      compact,
      snapshot: currentSnapshot,
      busy: false,
      cwd: "/tmp/factory-app",
      onOpenWiki: vi.fn(),
    }),
  );
}

describe("Verification review details", () => {
  afterEach(() => cleanup());

  test("compact and wide name who built and who checked, in plain words, after opening", () => {
    const catchText = "Empty submit does not keep the task";
    for (const compact of [true, false]) {
      cleanup();
      const { container } = renderPane(compact);
      expect(container.textContent).not.toContain("→");
      expect(container.querySelector('[data-testid^="factory-verification-pair-"]')).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Maker and Checker details" }));
      const pairs = [
        ...container.querySelectorAll<HTMLElement>('[data-testid^="factory-verification-pair-"]'),
      ];
      expect(pairs).toHaveLength(1);
      const pair = pairs[0]!;
      expect(pair.textContent).toMatch(/Built by .+ on Glm 5\. Checked by .+ on Opus\./);
      expect(pair.textContent).toContain("Different model families, so the check is independent.");
      expect(pair.textContent).toContain(catchText);
      expect(pair.textContent).toContain("Sent back once, then accepted.");
      expect(
        screen.getByTestId("factory-verification-finding-station_checking").textContent,
      ).toContain(catchText);
    }
  });

  test("renders a present documentation file in the success text role", () => {
    renderPane(
      false,
      {
        ...snapshot,
        runReport: {
          ...report,
          docs: [
            {
              id: "readme",
              title: "README",
              status: "verified",
              detail: "Documentation checked.",
              path: null,
            },
          ],
        },
      },
      {
        body: { color: "#303841" },
        muted: { color: "#6b6863" },
        working: { color: "#3e704a" },
        danger: { color: "#b44638" },
      } as FloorStyles,
    );

    const row = within(screen.getByTestId("factory-verification-evidence-docs:readme"));
    expect(row.getByText("README")).not.toBeNull();
    expect(getComputedStyle(row.getByText("Present")).color).toBe("rgb(62, 112, 74)");
  });
});

describe("Output reads the Verification verdict", () => {
  afterEach(() => cleanup());

  test.each([
    ["accept", null, null],
    ["pending", "Waiting for the Checker", "rgb(192, 150, 100)"],
    ["reject", "Sent back", "rgb(180, 70, 56)"],
    ["failed", "Stopped before a verdict", "rgb(180, 70, 56)"],
  ] as const)(
    "a %s Checker verdict says the same thing on Output as on Verification",
    (verdict, leftLabel, color) => {
      const current = {
        ...snapshot,
        plane: "output",
        runReport: {
          ...report,
          chains: report.chains.map((chain) => ({
            ...chain,
            verdict,
            bindingEvidence: "resolved" as const,
          })),
        },
      } as FactorySnapshot;
      const { container } = render(
        React.createElement(OutputPane, {
          theme,
          styles: {
            muted: { color: "#6b6863" },
            working: { color: "#3e704a" },
            warning: { color: "#c09664" },
            danger: { color: "#b44638" },
          } as FloorStyles,
          compact: false,
          snapshot: current,
          busy: false,
          runPending: false,
          runError: null,
          cwd: "/tmp/factory-app",
          onRun: vi.fn(),
          onStopPreview: vi.fn(),
          onContinueImproving: vi.fn(),
          onContinueFactory: vi.fn(),
          onStartNewRun: vi.fn(),
          onUpgradeVerification: vi.fn(),
          onOpenVerification: vi.fn(),
        }),
      );
      const { headline } = verificationReading(current).verdict;
      expect(screen.getByTestId("factory-output-state").textContent).toBe(
        `Delivered. ${headline}.`,
      );
      // Output does not repeat the counter strip.
      expect(container.textContent).not.toMatch(/evidence items|Not run|Unavailable/);
      const review = screen.queryByTestId("factory-output-left-check:agent:station_checking");
      if (!leftLabel) {
        expect(review).toBeNull();
        return;
      }
      const label = within(review!).getByText(leftLabel);
      expect(getComputedStyle(label).color).toBe(color);
    },
  );
});
