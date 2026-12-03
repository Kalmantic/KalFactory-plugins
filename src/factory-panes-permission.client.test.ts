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
import { ApprovalBar, FloorActionStrip, WatchPane } from "./factory-panes.client";
import { ribbonGeometry } from "./factory-floor.client";
import { exhaustedReviewDecision, waitingForProviderDecision } from "./governor/decisions.shared";
import { factoryRunControls } from "./factory-lifecycle.shared";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactoryStationControlState } from "./factory-station-control.shared";
import type { FactoryRunReport } from "./projections/run-report.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { jobForRole, type WatchTask } from "./projections/watch-squads.shared";
import type { StationPlan } from "./projections/station-plan.shared";

vi.mock("@openkals/plugin", () => ({
  useRpc: () => vi.fn(),
  useopenKals: () => ({ agents: { ref: () => ({}) } }),
}));

vi.mock("react-native", () => {
  class AnimatedValue {
    setValue() {}
    stopAnimation() {}
    interpolate() {
      return 0;
    }
  }
  const animation = () => ({ start: () => {}, stop: () => {} });
  return {
    AccessibilityInfo: {
      // Tests run with reduced motion: the Floor shows at once, no boot.
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => {} }),
    },
    Animated: {
      Value: AnimatedValue,
      timing: animation,
      loop: animation,
      sequence: animation,
      parallel: animation,
      add: () => new AnimatedValue(),
      View: (props: { children?: React.ReactNode; testID?: string }) =>
        React.createElement("div", { "data-testid": props.testID }, props.children),
    },
    Easing: {
      inOut: (value: unknown) => value,
      cubic: (value: number) => value,
      bezier: () => (value: number) => value,
      ease: (value: number) => value,
      quad: (value: number) => value,
      linear: (value: number) => value,
    },
    Image: "img",
    Linking: { openURL: vi.fn() },
    Modal: (props: { visible: boolean; children?: React.ReactNode }) =>
      props.visible ? React.createElement("div", null, props.children) : null,
    Pressable: (props: {
      accessibilityLabel?: string;
      accessibilityState?: { expanded?: boolean };
      children?: React.ReactNode | ((state: { pressed: boolean }) => React.ReactNode);
      disabled?: boolean;
      onPress?: () => void;
      style?: unknown;
      testID?: string;
    }) => {
      const state = { pressed: false, hovered: false };
      const style = typeof props.style === "function" ? props.style(state) : props.style;
      return React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "aria-expanded": props.accessibilityState?.expanded,
          "data-testid": props.testID,
          disabled: props.disabled,
          onClick: props.onPress,
          style: Array.isArray(style) ? undefined : (style as React.CSSProperties),
        },
        typeof props.children === "function" ? props.children(state) : props.children,
      );
    },
    ScrollView: (props: {
      children?: React.ReactNode;
      nestedScrollEnabled?: boolean;
      style?: unknown;
      testID?: string;
    }) =>
      React.createElement(
        "div",
        {
          "data-nested-scroll-enabled": String(props.nestedScrollEnabled),
          "data-scroll-view": "true",
          "data-testid": props.testID,
        },
        props.children,
      ),
    Text: (props: { children?: React.ReactNode; testID?: string }) =>
      React.createElement("span", { "data-testid": props.testID }, props.children),
    View: (props: {
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityValue?: { min?: number; max?: number; now?: number };
      children?: React.ReactNode;
      style?: unknown;
      testID?: string;
    }) =>
      React.createElement(
        "div",
        {
          "aria-label": props.accessibilityLabel,
          "aria-valuemin": props.accessibilityValue?.min,
          "aria-valuemax": props.accessibilityValue?.max,
          "aria-valuenow": props.accessibilityValue?.now,
          "data-style": props.style === undefined ? undefined : JSON.stringify(props.style),
          "data-testid": props.testID,
          role: props.accessibilityRole,
        },
        props.children,
      ),
  };
});

vi.mock("./factory-activity.client", () => ({
  StationCompletionPulse: () => null,
  useReducedMotionPreference: () => false,
}));

vi.mock("./factory-provider-mark.client", () => ({ ProviderMark: () => null }));

vi.mock("./factory-floor-kit.client", () => {
  const text = (props: { children?: React.ReactNode }) =>
    React.createElement("span", null, props.children);
  const button = (props: {
    label: string;
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.label,
        "data-testid": props.testID,
        disabled: props.disabled,
        onClick: props.onPress,
      },
      props.label,
    );
  return {
    Body: text,
    Field: "input",
    FloorActionButton: button,
    GhostButton: button,
    Headline: text,
    HeroMetric: () => null,
    Label: text,
    Muted: text,
    PrimaryButton: button,
    SecondaryButton: button,
    StatStrip: () => null,
    floorRail: (compact: boolean) => (compact ? 16 : 24),
  };
});

const styles = {
  main: { flex: 1, minHeight: 0 },
  muted: { color: "#6b6863" },
  pad: { padding: 16 },
  termPv: { color: "#c8c4bc" },
  watchProgressSegment: { backgroundColor: "#999999" },
  watchProgressDone: { backgroundColor: "#008800" },
  watchProgressActive: { borderWidth: 1, borderColor: "#008800" },
  watchProgressWaiting: { backgroundColor: "#aa7700" },
  watchProgressFailed: { backgroundColor: "#bb0000" },
  watchCompactScroll: { flex: 1, minHeight: 0 },
} as FloorStyles;
const task = {
  id: "station_checker",
  role: "checking",
  label: "Checker",
  status: "started" as const,
  provider: "claude/opus",
  dependsOn: [],
  agentId: "agent_checker",
  attentionReason: "permission" as const,
};
const snapshot = {
  activeStationId: task.id,
  activityRevision: 4,
  deliveryLabel: null,
  error: null,
  factoryId: "factory_permission",
  goal: "Review the app",
  mode: "greenfield_product" as const,
  pendingDecision: null,
  plane: "watch" as const,
  revision: 8,
  status: "running" as const,
  watch: {
    tasks: [task],
    spans: [],
    routing: { decidedTeam: ["Checker"], ran: [task.id], why: "Waiting on provider permission" },
  },
};

function renderWatch(
  onOpen: (value: WatchTask) => void,
  current: WatchTask = task,
  options: {
    compact?: boolean;
    intro?: React.ReactNode;
    outsideIntro?: React.ReactNode;
    onInspect?: (value: WatchTask) => void;
    sheetTask?: WatchTask | null;
    AgentPermissions?: React.ComponentProps<typeof WatchPane>["AgentPermissions"];
    executionWorkspaceId?: string | null;
    stationPlans?: ReadonlyMap<string, StationPlan>;
    spans?: FactorySnapshot["watch"]["spans"];
    runReport?: FactoryRunReport;
    control?: FactoryStationControlState;
    controlPending?: boolean;
    controlError?: string;
    engineAttached?: boolean;
    preview?: boolean;
    workEstimate?: FactorySnapshot["workEstimate"];
    otherTasks?: WatchTask[];
    handoffs?: FactorySnapshot["watch"]["handoffs"];
    activeStationId?: string | null;
    status?: FactorySnapshot["status"];
    onStationControl?: React.ComponentProps<typeof WatchPane>["onStationControl"];
    onEstimateBuildWork?: React.ComponentProps<typeof WatchPane>["onEstimateBuildWork"];
  } = {},
) {
  const watch = React.createElement(WatchPane, {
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
    compact: options.compact ?? false,
    intro: options.intro,
    cwd: "/tmp/factory-permission",
    snapshot: {
      ...snapshot,
      executionWorkspaceId:
        options.executionWorkspaceId === null
          ? undefined
          : (options.executionWorkspaceId ?? "workspace_factory"),
      status: options.status ?? snapshot.status,
      activeStationId: options.activeStationId ?? snapshot.activeStationId,
      engineAttached: options.engineAttached ?? true,
      watch: {
        ...snapshot.watch,
        tasks: [current, ...(options.otherTasks ?? [])],
        spans: options.spans ?? snapshot.watch.spans,
        handoffs: options.handoffs,
      },
      runReport: options.runReport,
      workEstimate: options.workEstimate,
    },
    sheetTask: options.sheetTask ?? null,
    AgentPermissions: options.AgentPermissions,
    stationPlans: options.stationPlans,
    busy: false,
    stopping: false,
    pausing: false,
    resuming: false,
    recovering: false,
    runControls: factoryRunControls({
      status: "running",
      engineAttached: true,
      activityRevision: snapshot.activityRevision,
      controls: [],
    }),
    activityRevision: snapshot.activityRevision,
    stationControls: options.control ? new Map([[current.id, options.control]]) : new Map(),
    stationProviderOptions: [],
    stationControlPending: options.controlPending ? { [current.id]: true } : {},
    stationControlErrors: options.controlError ? { [current.id]: options.controlError } : {},
    stationControlsReadError: null,
    preview: options.preview ?? false,
    onInspect: options.onInspect ?? vi.fn(),
    onOpen,
    onStationControl: options.onStationControl ?? vi.fn(async () => false),
    onHideSheet: vi.fn(),
    onStop: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onRecover: vi.fn(),
    onEstimateBuildWork: options.onEstimateBuildWork,
  });
  return render(React.createElement(React.Fragment, null, options.outsideIntro, watch));
}

describe("permission-blocked Factory station", () => {
  afterEach(() => cleanup());

  test("keeps a long Checker rejection available without occupying the default view", () => {
    const decision = exhaustedReviewDecision("Four acceptance checks remain unresolved.");
    render(
      React.createElement(ApprovalBar, {
        styles,
        decision,
        busy: false,
        onDecision: vi.fn(),
      }),
    );

    expect(screen.getByText("Review found unresolved issues")).not.toBeNull();
    expect(screen.queryByText("Four acceptance checks remain unresolved.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show review finding" }));
    expect(screen.getByText("Four acceptance checks remain unresolved.")).not.toBeNull();
    expect(screen.getByTestId("factory-review-finding-details").textContent).toContain(
      "This run cannot be retried as accepted work",
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide review finding" }));
    expect(screen.queryByText("Four acceptance checks remain unresolved.")).toBeNull();
  });

  test("keeps the Governor instructions collapsed in station details", () => {
    const governor: WatchTask = {
      id: "station_governor",
      role: "governor",
      label: "Governor",
      status: "waiting",
      provider: "",
      dependsOn: [],
    };
    renderWatch(vi.fn(), governor, { sheetTask: governor });

    expect(screen.queryByTestId("factory-agent-sheet-goal")).toBeNull();
    const show = screen.getByTestId("factory-agent-sheet-goal-toggle");
    expect(show.getAttribute("aria-label")).toBe("Show Governor goal");
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    expect(screen.getByTestId("factory-agent-sheet-goal").textContent).toBe(jobForRole(governor));
    const hide = screen.getByTestId("factory-agent-sheet-goal-toggle");
    expect(hide.getAttribute("aria-label")).toBe("Hide Governor goal");
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hide);
    expect(screen.queryByTestId("factory-agent-sheet-goal")).toBeNull();
  });

  // The Floor and its dock, as the prototype draws them. In tests react-native-svg is absent,
  // so the Floor draws its plain station list: every station, its state, pressable.

  test("a permission wait opens station details so approval stays on the Floor", () => {
    const onInspect = vi.fn();
    const onOpen = vi.fn();
    renderWatch(onOpen, task, { onInspect });
    const row = screen.getByText(/Checker · Needs your permission/);
    expect(row).not.toBeNull();
    expect(screen.getByText(/1 needs you/)).not.toBeNull();
    fireEvent.click(row.closest("button")!);
    expect(onInspect).toHaveBeenCalledWith(task);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("an open sheet follows the current agent and binds permission actions to its station attempt", () => {
    const renderPermissions = vi.fn(
      (
        props: React.ComponentProps<
          NonNullable<React.ComponentProps<typeof WatchPane>["AgentPermissions"]>
        >,
      ) => React.createElement("span", { "data-agent": props.agentId }, "Station approvals"),
    );
    const onOpen = vi.fn();
    renderWatch(onOpen, task, {
      sheetTask: { ...task, agentId: "previous_checker" },
      AgentPermissions: renderPermissions,
      control: {
        stationId: task.id,
        generation: 2,
        status: "started",
        controlState: null,
        pauseError: null,
        provider: "claude/opus",
      },
    });
    expect(screen.getByText("Station approvals")).not.toBeNull();
    expect(renderPermissions.mock.calls[0]?.[0]).toEqual({
      agentId: task.agentId,
      workspaceId: "workspace_factory",
      expectedLabels: {
        "openkals.factory.id": snapshot.factoryId,
        "openkals.factory.station": task.id,
        "openkals.factory.generation": "2",
      },
    });
    fireEvent.click(screen.getByTestId("factory-agent-sheet-open"));
    expect(onOpen).toHaveBeenCalledWith(task);
  });

  test("a permission wait without verified attempt identity keeps actions unavailable", () => {
    const renderPermissions = vi.fn(() => React.createElement("span", null, "Station approvals"));
    renderWatch(vi.fn(), task, { sheetTask: task, AgentPermissions: renderPermissions });
    expect(screen.getByText(/Waiting to verify this station/)).not.toBeNull();
    expect(renderPermissions).not.toHaveBeenCalled();
  });

  test("a sheet does not keep an old permission wait after its station has moved on", () => {
    const renderPermissions = vi.fn(() => React.createElement("span", null, "Station approvals"));
    renderWatch(
      vi.fn(),
      { ...task, attentionReason: undefined },
      { sheetTask: task, AgentPermissions: renderPermissions },
    );
    expect(screen.queryByTestId("factory-station-permissions")).toBeNull();
    expect(renderPermissions).not.toHaveBeenCalled();
  });

  test("a station with no agent yet opens its sheet instead", () => {
    const onInspect = vi.fn();
    const onOpen = vi.fn();
    const unbound = { ...task, agentId: undefined };
    renderWatch(onOpen, unbound, { onInspect });
    fireEvent.click(screen.getByText(/Checker · /).closest("button")!);
    expect(onInspect).toHaveBeenCalledWith(unbound);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("a provider wait names only the station the run is stuck on", () => {
    const other = {
      ...task,
      id: "station_maker",
      role: "implementation",
      label: "Maker",
      status: "waiting" as const,
      attentionReason: undefined,
    };
    renderWatch(
      vi.fn(),
      { ...task, status: "failed" as const, attentionReason: undefined },
      {
        status: "waiting_for_provider",
        otherTasks: [other],
      },
    );
    expect(screen.getByText(/Checker · Waiting for a model/)).not.toBeNull();
    expect(screen.queryByText(/Maker · Waiting for a model/)).toBeNull();
    expect(screen.getByTestId("factory-floor-eta").textContent).toBe("Waiting for a model");
  });

  test("progress counts worker stations only, one segment each", () => {
    const governor = {
      ...task,
      id: "station_governor",
      role: "governor",
      label: "Coordinator",
      attentionReason: undefined,
    };
    const done = {
      ...task,
      id: "station_maker",
      role: "implementation",
      label: "Maker",
      status: "completed" as const,
      attentionReason: undefined,
    };
    renderWatch(vi.fn(), task, { otherTasks: [governor, done] });
    const progress = screen.getByTestId("factory-watch-progress");
    expect(progress.getAttribute("aria-valuemax")).toBe("2");
    expect(progress.getAttribute("aria-valuenow")).toBe("1");
    expect(progress.children).toHaveLength(2);
  });

  test("estimating asks once, says when it fails, and can be asked again", async () => {
    let fail = true;
    const onEstimateBuildWork = vi.fn(async () => {
      if (fail) throw new Error("Could not read this Factory. Try again.");
      return { minutes: 12, basis: "observed" as const, calculatedAt: new Date().toISOString() };
    });
    renderWatch(
      vi.fn(),
      { ...task, attentionReason: undefined },
      {
        onEstimateBuildWork,
        workEstimate: {
          overallMinutes: 30,
          basis: "heuristic",
          calculatedAt: new Date().toISOString(),
          stations: [],
        } as unknown as FactorySnapshot["workEstimate"],
      },
    );
    const button = screen.getByTestId("factory-overall-estimate");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(onEstimateBuildWork).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Could not read this Factory. Try again.")).not.toBeNull();
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByTestId("factory-overall-estimate"));
    });
    expect(onEstimateBuildWork).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Could not read this Factory. Try again.")).toBeNull();
  });

  test("a stopped run is calm: the dock says Stopped and no step needs you", () => {
    renderWatch(
      vi.fn(),
      { ...task, status: "canceled" as const, attentionReason: undefined },
      {
        status: "archived",
      },
    );
    expect(screen.getByTestId("factory-floor-eta").textContent).toBe("Stopped");
    expect(screen.queryByText(/needs you/)).toBeNull();
  });

  const estimate = {
    overallMinutes: 30,
    basis: "heuristic",
    calculatedAt: new Date().toISOString(),
    stations: [],
  } as unknown as FactorySnapshot["workEstimate"];

  test("a stopped run with work left can be estimated again, in focus mode too", () => {
    const onEstimateBuildWork = vi.fn(async () => ({
      minutes: 12,
      basis: "observed" as const,
      calculatedAt: new Date().toISOString(),
    }));
    renderWatch(
      vi.fn(),
      { ...task, status: "canceled" as const, attentionReason: undefined },
      { status: "archived", workEstimate: estimate, onEstimateBuildWork },
    );
    expect(screen.getByTestId("factory-overall-estimate")).not.toBeNull();
    fireEvent.click(screen.getByTestId("factory-floor-expand"));
    fireEvent.click(screen.getByTestId("factory-overall-estimate"));
    expect(onEstimateBuildWork).toHaveBeenCalledTimes(1);
  });

  test("a stopped run says how long is left once it resumes", () => {
    renderWatch(
      vi.fn(),
      { ...task, status: "canceled" as const, attentionReason: undefined },
      {
        status: "archived",
        workEstimate: {
          overallMinutes: null,
          remainingIfResumedMinutes: 30,
          basis: "observed",
          calculatedAt: new Date().toISOString(),
          stations: [],
        } as unknown as FactorySnapshot["workEstimate"],
      },
    );
    expect(screen.getByText(/30 min left if resumed/)).not.toBeNull();
  });

  test("a running run whose engine is gone says Not attached, not Stopped or Paused", () => {
    renderWatch(
      vi.fn(),
      { ...task, attentionReason: undefined },
      { status: "running", engineAttached: false },
    );
    expect(screen.getByTestId("factory-floor-eta").textContent).toBe("Not attached");
  });

  test("the conversation can take the screen, and the Floor comes back from its mini-map", () => {
    renderWatch(vi.fn(), task, { otherTasks: [] });
    expect(screen.getByTestId("factory-watch-cards-scroll")).not.toBeNull();
    fireEvent.click(screen.getByTestId("factory-floor-expand"));
    expect(screen.queryByTestId("factory-watch-cards-scroll")).toBeNull();
    expect(screen.getByTestId("factory-floor-thread")).not.toBeNull();
    fireEvent.click(screen.getByTestId("factory-floor-minimap"));
    expect(screen.getByTestId("factory-watch-cards-scroll")).not.toBeNull();
    expect(screen.queryByTestId("factory-floor-thread")).toBeNull();
  });

  test("the station sheet opens the agent's conversation only when there is an agent", () => {
    const onOpen = vi.fn();
    const { unmount } = renderWatch(onOpen, task, { sheetTask: task });
    fireEvent.click(screen.getByTestId("factory-agent-sheet-open"));
    expect(onOpen).toHaveBeenCalledWith(task);
    unmount();
    const unbound = { ...task, agentId: undefined };
    renderWatch(vi.fn(), unbound, { sheetTask: unbound });
    expect(screen.queryByTestId("factory-agent-sheet-open")).toBeNull();
  });
});

describe("provider recovery action", () => {
  afterEach(cleanup);
  test("offers accessible provider setup only for an identified authentication issue", () => {
    const open = vi.fn();
    const props = {
      theme: {
        colors: { surface0: "#ffffff", surface1: "#eeeeee", statusDanger: "#b44638" },
      } as never,
      styles,
      compact: false,
      decision: waitingForProviderDecision(),
      busy: false,
      cwd: "/tmp",
      factoryId: "factory_permission",
      onDecision: vi.fn(),
      openProviderSetup: open,
      providerRetryIssue: {
        code: "authentication",
        phase: "catalog",
        providerId: "claude",
      } as const,
    };
    const view = render(React.createElement(FloorActionStrip, props));
    expect(screen.getByText(/claude needs authentication/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up provider" }));
    expect(open).toHaveBeenCalledWith("claude");
    view.rerender(
      React.createElement(FloorActionStrip, {
        ...props,
        providerRetryIssue: { code: "timeout", phase: "refresh" },
      }),
    );
    expect(screen.queryByRole("button", { name: "Set up provider" })).toBeNull();
    expect(screen.getByText(/may still be running/i)).toBeTruthy();
    view.rerender(
      React.createElement(FloorActionStrip, {
        ...props,
        providerRetryIssue: { code: "timeout", phase: "refresh" },
        lastStationProviderIssue: {
          code: "authentication",
          phase: "station",
          providerId: "claude",
        },
      }),
    );
    expect(screen.getByText(/last station reported.*needed authentication/i)).toBeTruthy();
    expect(screen.getByText(/may still be running/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up provider" }));
    expect(open).toHaveBeenLastCalledWith("claude");
  });
});

describe("the ribbon's height", () => {
  test("one-person steps make a short ribbon; a crowded step gets the room it needs", () => {
    const small = ribbonGeometry([1, 1], false);
    const crowded = ribbonGeometry([1, 5], false);
    expect(small.height).toBeLessThan(260);
    expect(crowded.height).toBeGreaterThan(small.height);
    // The crowded step's label starts below its tile and fits inside the ribbon.
    const label = crowded.nodes[1]!.label;
    expect((label.top ?? 0) + 26 + 3 * 20 + 18).toBeLessThanOrEqual(crowded.height);
  });
});

describe("a station's goal, plan and progress", () => {
  afterEach(() => cleanup());

  const maker: WatchTask = {
    id: "station_maker",
    role: "implementation",
    label: "Maker",
    status: "started",
    provider: "codex/gpt-5.5",
    dependsOn: [],
    agentId: "agent_maker",
    instructions:
      "Build the app and tests/ for the current slice. Do not re-plan. Tick the ## Checklist on docs/plan.md as items land.",
  };
  const plan: StationPlan = {
    source: "agent",
    steps: [
      { text: "Design the app shape", state: "done" },
      { text: "Writing the API tests", state: "current" },
      { text: "Wire the endpoint", state: "pending" },
    ],
    updatedAt: null,
  };
  const plans = new Map([[maker.id, plan]]);

  test("a working station's row reads its plan, and the plan line opens the station", () => {
    const onInspect = vi.fn();
    const onOpen = vi.fn();
    renderWatch(onOpen, maker, { stationPlans: plans, onInspect });
    const line = screen.getByTestId("factory-floor-station-plan-station_maker");
    expect(line.textContent).toBe("1 of 3 · Writing the API tests");
    fireEvent.click(line);
    expect(onInspect).toHaveBeenCalledWith(maker);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("a station with no recorded plan shows no plan line", () => {
    renderWatch(vi.fn(), maker);
    expect(screen.queryByTestId("factory-floor-station-plan-station_maker")).toBeNull();
  });

  test("the sheet leads with the goal, then progress, then the plan with done steps folded", () => {
    renderWatch(vi.fn(), maker, {
      stationPlans: plans,
      sheetTask: maker,
      spans: [
        {
          id: "span_maker",
          stationId: maker.id,
          label: "Maker",
          startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
          endedAt: null,
        },
      ],
    });
    expect(screen.getByTestId("factory-station-goal-summary").textContent).toBe(
      "Build the app and tests/ for the current slice.",
    );
    expect(screen.getByTestId("factory-station-elapsed").textContent).toBe("12 min");
    expect(screen.getByTestId("factory-station-progress-count").textContent).toBe("1 of 3");
    expect(screen.getByTestId("factory-station-plan-current").textContent).toBe(
      "Writing the API tests",
    );
    expect(screen.getByTestId("factory-station-plan-pending").textContent).toBe(
      "Wire the endpoint",
    );
    // Finished steps wait behind "1 done".
    expect(screen.queryByTestId("factory-station-plan-done-step")).toBeNull();
    const toggle = screen.getByTestId("factory-station-plan-done-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("Show 1 done");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByTestId("factory-station-plan-done-step").textContent).toBe(
      "Design the app shape",
    );
    // The full charge stays behind its disclosure.
    expect(screen.queryByTestId("factory-agent-sheet-goal")).toBeNull();
    fireEvent.click(screen.getByTestId("factory-agent-sheet-goal-toggle"));
    expect(screen.getByTestId("factory-agent-sheet-goal").textContent).toBe(jobForRole(maker));
  });

  test("without a plan the sheet keeps the goal and invents no steps", () => {
    renderWatch(vi.fn(), maker, { sheetTask: maker });
    expect(screen.getByTestId("factory-station-goal-summary")).not.toBeNull();
    expect(screen.getByText("No plan shared yet")).not.toBeNull();
    expect(screen.queryByTestId("factory-station-progress")).toBeNull();
    expect(screen.queryByTestId("factory-station-plan")).toBeNull();
  });
});
