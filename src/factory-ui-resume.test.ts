// @vitest-environment jsdom
import React from "react";
import {
  act,
  fireEvent,
  cleanup,
  render,
  screen,
  waitFor,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FactoryWorkspacePanel } from "./factory-ui.client";
import type { PluginWorkspacePanelProps } from "@openkals/plugin";
import { MISMATCHED_CHECKPOINT_MESSAGE } from "./factory-checkpoint-progress.shared";
import { FloorComposers } from "./factory-floor-kit.client";

const rpc = vi.hoisted(() => ({
  adopt: vi.fn(),
  command: vi.fn(),
  buildNow: vi.fn(),
  intakePrepare: vi.fn(async () => ({
    ok: false,
    code: "intake_pr_project_required",
    message: "Open this pull request from a project Factory knows about.",
    workspaceId: null,
    cwd: null,
    name: null,
    snapshot: null,
    intake: null,
  })),
  intakeCapture: vi.fn(async () => ({
    ok: false,
    code: "intake_document_invalid",
    message: "No document was staged.",
    workspaceId: null,
    cwd: null,
    name: null,
    snapshot: null,
    intake: null,
  })),
  cleanupHistory: vi.fn(),
  restoreHistory: vi.fn(),
  controls: vi.fn(),
  pendingTemplate: vi.fn(),
  preflight: vi.fn(),
  previewStop: vi.fn(),
  run: vi.fn(),
  snapshot: vi.fn(),
  start: vi.fn(),
  stationControl: vi.fn(),
}));
const activity = vi.hoisted(() => ({
  claimCompletionPulse: vi.fn(),
  dismissNotice: vi.fn(),
  notices: [],
  observeSnapshot: vi.fn(),
  pulseTokens: [],
  resetActivity: vi.fn(),
}));

vi.mock("@openkals/plugin", () => ({
  useRpc: (contract: { name: string }) => {
    switch (contract.name) {
      case "factory.workspace.adopt":
        return rpc.adopt;
      case "factory.command":
        return rpc.command;
      case "factory.saved_runs.quarantine":
        return rpc.cleanupHistory;
      case "factory.saved_runs.restore":
        return rpc.restoreHistory;
      case "factory.intake.build_now":
        return rpc.buildNow;
      case "factory.intake.prepare":
        return rpc.intakePrepare;
      case "factory.intake.prepare_start":
        return rpc.intakePrepare;
      case "factory.intake.prepare_status":
        return rpc.intakePrepare;
      case "factory.intake.capture":
        return rpc.intakeCapture;
      case "factory.template.pending.get":
        return rpc.pendingTemplate;
      case "factory.preflight":
        return rpc.preflight;
      case "factory.preview.stop":
        return rpc.previewStop;
      case "factory.run":
        return rpc.run;
      case "factory.snapshot":
        return rpc.snapshot;
      case "factory.start":
        return rpc.start;
      case "factory.station.control":
        return rpc.stationControl;
      case "factory.station.controls.get":
        return rpc.controls;
      case "factory.station.plans.get":
        return async () => ({ ok: true, plans: [] });
      default:
        throw new Error(`Unexpected RPC ${contract.name}`);
    }
  },
  useWorkspace: (
    _workspaceId: string,
    select: (workspace: { directory: string; name: string; title: string }) => unknown,
  ) => select({ directory: "/tmp/factory-ui-resume", name: "QA", title: "QA" }),
}));

vi.mock("react-native", () => ({
  Text: ({
    accessibilityRole,
    children,
    ...props
  }: {
    accessibilityRole?: string;
    children?: React.ReactNode;
  }) => React.createElement("span", { ...props, role: accessibilityRole }, children),
  View: "div",
  ScrollView: "div",
  Pressable: (props: { children?: React.ReactNode; onPress?: () => void }) =>
    React.createElement("button", { onClick: props.onPress }, props.children),
}));
vi.mock("./factory-activity.client", () => ({
  useFactoryActivity: () => activity,
}));
vi.mock("./factory-builder.client", () => ({ FactoryBuilder: () => null }));
vi.mock("./factory-floor-kit.client", () => ({
  GhostButton: (props: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: props.onPress }, props.label),
  FloorComposers: vi.fn(() => null),
  Muted: (props: { children?: React.ReactNode }) =>
    React.createElement("div", null, props.children),
  SecondaryButton: (props: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: props.onPress }, props.label),
  createFloorStyles: () => ({
    danger: {},
    pad: {},
    pane: {},
    screen: {},
  }),
}));
vi.mock("./factory-panes.client", () => ({
  FactoryReviewActionBar: (props: { operationError?: string | null }) =>
    props.operationError ? React.createElement("p", null, props.operationError) : null,
  ApprovalBar: (props: {
    decision: {
      id: string;
      options?: Array<{ id: string; label: string }>;
      question?: string;
      whyNow?: string;
    };
    onDecision: (id: string) => void;
  }) =>
    props.decision.id === "review_exhausted"
      ? React.createElement(
          "div",
          { "data-testid": "factory-classic-decision" },
          React.createElement("div", null, props.decision.question),
          React.createElement("div", null, props.decision.whyNow),
          ...(props.decision.options ?? []).map((option) =>
            React.createElement(
              "button",
              { key: option.id, onClick: () => props.onDecision(option.id) },
              option.label,
            ),
          ),
        )
      : props.decision.id === "accept_plan"
        ? React.createElement(
            "div",
            { "data-testid": "factory-plan-approval" },
            React.createElement(
              "button",
              { onClick: () => props.onDecision("accept_plan") },
              "Start Factory",
            ),
          )
        : props.decision.id === "legacy_intent_review"
          ? React.createElement(
              "button",
              { onClick: () => props.onDecision("review_legacy_intent") },
              "Review and continue",
            )
          : null,
  FloorActionStrip: (props: { decision: { id: string }; onDecision: (id: string) => void }) =>
    props.decision.id === "archived_restart"
      ? React.createElement(
          React.Fragment,
          null,
          React.createElement("button", { onClick: () => props.onDecision("retry") }, "Restart"),
          React.createElement(
            "button",
            { onClick: () => props.onDecision("new_run") },
            "Start a new run",
          ),
        )
      : null,
  BriefPane: () => null,
  FloorTabs: (props: { onStage: (stage: "floor") => void }) =>
    React.createElement("button", { onClick: () => props.onStage("floor") }, "Agent Squad"),
  OutputPane: (props: {
    actions?: React.ReactNode;
    onContinueFactory: () => void;
    onContinueImproving: () => void;
  }) =>
    React.createElement(
      React.Fragment,
      null,
      props.actions,
      React.createElement("button", { onClick: props.onContinueFactory }, "Continue Factory"),
      React.createElement("button", { onClick: props.onContinueImproving }, "Continue improving"),
    ),
  NextRunBar: () =>
    React.createElement("div", { "data-testid": "factory-next-run" }, "Next run offer"),
  StartThread: (props: { draft: string }) =>
    React.createElement("div", null, props.draft === "" ? "empty start thread" : props.draft),
  VerificationPane: () => null,
  WatchPane: (props: {
    compact?: boolean;
    intro?: React.ReactNode;
    decisionPrelude?: React.ReactNode;
    snapshot?: { watch: { tasks: Array<{ status: string }> } };
    onRecover?: () => void;
    onStop?: () => void;
    hideStop?: boolean;
    runControls?: {
      canRecover?: boolean;
      recoverLabel?: string;
      recoverLead?: string | null;
      canStop?: boolean;
      stopLabel?: string;
    };
  }) => {
    const header = React.createElement(
      React.Fragment,
      null,
      React.createElement("div", { "data-testid": "factory-watch-status" }, "watch overlay"),
      ...(props.snapshot?.watch.tasks
        .filter((task) => task.status === "completed")
        .map((task, index) =>
          React.createElement(
            "div",
            { key: index, "data-testid": "factory-term-status-done" },
            "DONE",
          ),
        ) ?? []),
      props.runControls?.recoverLead
        ? React.createElement("div", null, props.runControls.recoverLead)
        : null,
      props.runControls?.canRecover
        ? React.createElement(
            "button",
            { onClick: props.onRecover },
            props.runControls.recoverLabel ?? "Recover",
          )
        : null,
      props.runControls?.canStop && !props.hideStop
        ? React.createElement(
            "button",
            { onClick: props.onStop },
            props.runControls.stopLabel ?? "Stop Factory",
          )
        : null,
    );
    const card = React.createElement("div", { "data-testid": "factory-watch-card" }, "Watch card");
    return props.compact
      ? React.createElement(
          "div",
          { "data-scroll-owner": "true", "data-testid": "factory-watch-scroll" },
          props.intro,
          header,
          props.decisionPrelude,
          card,
        )
      : React.createElement(
          React.Fragment,
          null,
          props.intro,
          header,
          props.decisionPrelude,
          React.createElement(
            "div",
            { "data-scroll-owner": "true", "data-testid": "factory-watch-cards-scroll" },
            card,
          ),
        );
  },
}));
vi.mock("./factory-wiki.client", () => ({ WikiPane: () => null }));

const archivedSnapshot = {
  activeStationId: null,
  deliveryLabel: "delivered_single_path",
  error: null,
  factoryId: "factory_resume_error",
  goal: "Build a cart that persists on reload",
  pendingDecision: { id: "archived_restart", options: [] },
  revision: 7,
  status: "archived",
  watch: { tasks: [] },
};

const theme = {
  colors: {
    accent: "#111",
    accentForeground: "#fff",
    border: "#ddd",
    foreground: "#111",
    foregroundMuted: "#666",
    statusDanger: "#b42318",
    statusSuccess: "#067647",
    surface0: "#fff",
    surface1: "#f7f7f7",
  },
};

function panelElement(
  compact = false,
  panelContext?: PluginWorkspacePanelProps["panelContext"],
  openWorkspace = vi.fn(),
  setPanelContext = vi.fn(),
) {
  return React.createElement(FactoryWorkspacePanel, {
    context: "workspace",
    host: {
      id: "qa-host",
      label: "QA host",
      openAgent: vi.fn(),
      openWorkspace,
      setPanelContext,
      reportUsage: vi.fn(),
    },
    layout: { compact, platform: "web" },
    theme,
    workspaceId: "wks_resume_error",
    ...(panelContext !== undefined ? { panelContext } : {}),
  });
}

function renderPanel(compact = false, panelContext?: PluginWorkspacePanelProps["panelContext"]) {
  return render(panelElement(compact, panelContext));
}

function prepareSnapshot(snapshot: { factoryId: string } & Record<string, unknown>) {
  rpc.preflight.mockResolvedValue({
    factoryIds: [snapshot.factoryId],
    health: "valid",
    ok: true,
    resume: "exact",
  });
  rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
  rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function expectBefore(first: Element, second: Element) {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
}

describe("Floor Watch prelude order", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const planSnapshot = {
    ...archivedSnapshot,
    deliveryLabel: null,
    goal: "Compact plan brief intro",
    pendingDecision: { id: "accept_plan", options: [] },
    status: "forming",
    watch: { tasks: [] },
  };
  const nextRunSnapshot = {
    ...archivedSnapshot,
    deliveryLabel: null,
    goal: "Compact next-run brief intro",
    pendingDecision: null,
    status: "needs_attention",
    watch: {
      tasks: [{ id: "station_maker", role: "implementation", status: "completed" }],
    },
  };
  const reviewQuestion = [
    "The Checker rejected the product after the bounded repair limit.",
    "The complete requirement-backed finding remains available for this decision.",
    "Choose whether to start a linked repair run or retain the rejection for later.",
  ].join("\n\n");
  const reviewBody =
    "This run cannot be accepted. Start a bounded repair run, or defer the retained rejection.";
  const reviewSnapshot = {
    ...archivedSnapshot,
    activityRevision: 14,
    deliveryLabel: null,
    goal: "Compact review-exhausted brief intro",
    pendingDecision: {
      id: "review_exhausted",
      question: reviewQuestion,
      whyNow: reviewBody,
      options: [
        { id: "new_run", label: "Start a repair run", tradeoff: "Try a different approach" },
        { id: "stop", label: "Defer to next iteration", tradeoff: "Retain the rejection" },
      ],
    },
    status: "needs_attention",
    watch: { tasks: [] },
  };

  test("keeps compact Brief and progress before plan approval and cards inside one scroll owner", async () => {
    prepareSnapshot(planSnapshot);
    renderPanel(true);

    const intro = await screen.findByText(planSnapshot.goal);
    const approval = screen.getByTestId("factory-plan-approval");
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const scroll = screen.getByTestId("factory-watch-scroll");
    expect(scroll.contains(intro)).toBe(true);
    expect(scroll.contains(approval)).toBe(true);
    expect(scroll.contains(status)).toBe(true);
    expect(scroll.contains(card)).toBe(true);
    expectBefore(intro, status);
    expectBefore(status, approval);
    expectBefore(approval, card);
    expect(screen.queryByTestId("factory-watch-cards-scroll")).toBeNull();
  });

  test.each([true, false])("shows only the PR goal in the %s layout", async (compact) => {
    const goal =
      "Check issues in the repo\nPR size: unknown. No local diff yet. Stay in the pull request's scope.";
    prepareSnapshot({ ...nextRunSnapshot, mode: "pull_request", goal });
    renderPanel(compact);

    const heading = await screen.findByText("Check issues in the repo");
    expect(heading.getAttribute("accessibilityLabel")).toBe("Check issues in the repo");
    expect(screen.queryByText(/PR size: unknown/)).toBeNull();
  });

  test("keeps compact Brief before next-run offer before Watch inside one scroll owner", async () => {
    prepareSnapshot(nextRunSnapshot);
    renderPanel(true);

    const intro = await screen.findByText(nextRunSnapshot.goal);
    const nextRun = screen.getByTestId("factory-next-run");
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const scroll = screen.getByTestId("factory-watch-scroll");
    expect(scroll.contains(intro)).toBe(true);
    expect(scroll.contains(nextRun)).toBe(true);
    expect(scroll.contains(status)).toBe(true);
    expect(scroll.contains(card)).toBe(true);
    expectBefore(intro, status);
    expectBefore(status, nextRun);
    expectBefore(nextRun, card);
  });

  test("keeps the complete compact exhausted-review decision after progress and before cards", async () => {
    prepareSnapshot(reviewSnapshot);
    rpc.command.mockResolvedValue({
      ok: false,
      message: "Repair request retained for retry.",
      snapshot: null,
    });
    renderPanel(true);

    const decision = await screen.findByTestId("factory-classic-decision");
    const question = decision.children[0];
    const body = decision.children[1];
    const repair = screen.getByRole("button", { name: "Start a repair run" });
    const defer = screen.getByRole("button", { name: "Defer to next iteration" });
    const intro = screen.getByText(reviewSnapshot.goal);
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const scroll = screen.getByTestId("factory-watch-scroll");
    expect(scroll.contains(decision)).toBe(true);
    expect(question?.textContent).toBe(reviewQuestion);
    expect(body?.textContent).toBe(reviewBody);
    expect(decision.contains(repair)).toBe(true);
    expect(decision.contains(defer)).toBe(true);
    expect(scroll.contains(intro)).toBe(true);
    expectBefore(intro, status);
    expectBefore(status, decision);
    expectBefore(decision, card);
    expect(document.querySelectorAll('[data-scroll-owner="true"]')).toHaveLength(1);
    expect(screen.queryByTestId("factory-watch-cards-scroll")).toBeNull();

    fireEvent.click(repair);
    await waitFor(() => expect(rpc.command).toHaveBeenCalledTimes(1));
  });

  test("keeps wide plan approval after the Goal and progress, outside the cards scroll", async () => {
    prepareSnapshot(planSnapshot);
    renderPanel();

    const intro = await screen.findByText(planSnapshot.goal);
    const approval = screen.getByTestId("factory-plan-approval");
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const cardsScroll = screen.getByTestId("factory-watch-cards-scroll");
    expectBefore(intro, status);
    expectBefore(status, approval);
    expectBefore(approval, card);
    expect(cardsScroll.contains(intro)).toBe(false);
    expect(cardsScroll.contains(approval)).toBe(false);
    expect(cardsScroll.contains(status)).toBe(false);
    expect(cardsScroll.contains(card)).toBe(true);
  });

  test("keeps wide next-run offer after the Goal and progress, outside the cards scroll", async () => {
    prepareSnapshot(nextRunSnapshot);
    renderPanel();

    const intro = await screen.findByText(nextRunSnapshot.goal);
    const nextRun = screen.getByTestId("factory-next-run");
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const cardsScroll = screen.getByTestId("factory-watch-cards-scroll");
    expectBefore(intro, status);
    expectBefore(status, nextRun);
    expectBefore(nextRun, card);
    expect(cardsScroll.contains(intro)).toBe(false);
    expect(cardsScroll.contains(nextRun)).toBe(false);
    expect(cardsScroll.contains(status)).toBe(false);
    expect(cardsScroll.contains(card)).toBe(true);
  });

  test("keeps the complete wide exhausted-review decision after progress, outside the cards scroll", async () => {
    prepareSnapshot(reviewSnapshot);
    renderPanel();

    const decision = await screen.findByTestId("factory-classic-decision");
    const question = decision.children[0];
    const body = decision.children[1];
    const repair = screen.getByRole("button", { name: "Start a repair run" });
    const defer = screen.getByRole("button", { name: "Defer to next iteration" });
    const intro = screen.getByText(reviewSnapshot.goal);
    const status = screen.getByTestId("factory-watch-status");
    const card = screen.getByTestId("factory-watch-card");
    const cardsScroll = screen.getByTestId("factory-watch-cards-scroll");
    expect(question?.textContent).toBe(reviewQuestion);
    expect(body?.textContent).toBe(reviewBody);
    expect(decision.contains(repair)).toBe(true);
    expect(decision.contains(defer)).toBe(true);
    expectBefore(intro, status);
    expectBefore(status, decision);
    expectBefore(decision, card);
    expect(cardsScroll.contains(decision)).toBe(false);
    expect(cardsScroll.contains(intro)).toBe(false);
    expect(cardsScroll.contains(status)).toBe(false);
    expect(cardsScroll.contains(card)).toBe(true);
    expect(screen.queryByTestId("factory-watch-scroll")).toBeNull();
  });
});

describe("archived Factory restart error", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("keeps the restart failure visible after reapplying the archived snapshot", async () => {
    rpc.preflight.mockResolvedValue({
      factoryIds: [archivedSnapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: archivedSnapshot });
    rpc.command.mockResolvedValue({
      code: "waiting_for_provider",
      message: "Restart is blocked until the provider is available.",
      ok: false,
      snapshot: null,
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Continue Factory" }));

    await waitFor(() => {
      expect(
        screen.getByText("Restart is blocked until the provider is available."),
      ).not.toBeNull();
    });
    expect(rpc.command).toHaveBeenCalledTimes(1);
  });

  test("retries a linked repair request and shows its approval without submitting a new goal", async () => {
    const exhausted = {
      ...archivedSnapshot,
      status: "needs_attention",
      activityRevision: 63,
      goal: "Build a cart that persists on reload",
      pendingDecision: {
        id: "review_exhausted",
        question: "Codex missed: cart state is not persisted",
        options: [{ id: "new_run", label: "Start a repair run", tradeoff: "" }],
      },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [exhausted.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: exhausted });
    rpc.command
      .mockResolvedValueOnce({
        ok: false,
        message: "Repair request disconnected. Retry.",
        snapshot: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        snapshot: {
          ...exhausted,
          factoryId: "factory_linked_repair",
          linkedFromFactoryId: exhausted.factoryId,
          status: "forming",
          deliveryLabel: null,
          revision: 1,
          pendingDecision: { id: "accept_plan", options: [] },
        },
      });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Start a repair run" }));

    expect(await screen.findByText("Repair request disconnected. Retry.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start a repair run" }));
    expect(await screen.findByRole("button", { name: "Start Factory" })).not.toBeNull();
    expect(rpc.command).toHaveBeenCalledTimes(2);
    expect(rpc.command.mock.calls[0]?.[0]).toEqual({
      cwd: "/tmp/factory-ui-resume",
      workspaceId: "wks_resume_error",
      factoryId: exhausted.factoryId,
      command: {
        id: "cmd_start_repair_factory_resume_error_63",
        kind: "start_repair",
        expectedRevision: 7,
        expectedActivityRevision: 63,
      },
    });
    expect(rpc.command.mock.calls[1]?.[0]).toEqual(rpc.command.mock.calls[0]?.[0]);
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("Restart from Output continues on the Floor Watch overlay", async () => {
    const running = {
      ...archivedSnapshot,
      status: "running",
      pendingDecision: null,
      revision: 8,
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [archivedSnapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: archivedSnapshot });
    rpc.command.mockResolvedValue({ ok: true, snapshot: running });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Continue Factory" }));

    expect(await screen.findByText("watch overlay")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Continue Factory" })).toBeNull();
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(rpc.command).toHaveBeenCalledTimes(1);
    expect(rpc.command.mock.calls[0]?.[0]).toMatchObject({
      factoryId: archivedSnapshot.factoryId,
      command: {
        id: "cmd_accept_plan_factory_resume_error_7",
        kind: "accept_plan",
        expectedRevision: 7,
      },
    });
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("Restart from Floor stays on Watch instead of returning to Output", async () => {
    const running = {
      ...archivedSnapshot,
      status: "running",
      pendingDecision: null,
      revision: 8,
      runnable: { ready: true, crashed: false, startCommand: ["npm", "start"] },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [archivedSnapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: archivedSnapshot });
    rpc.command.mockResolvedValue({ ok: true, snapshot: running });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Agent Squad" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restart" }));

    expect(await screen.findByText("watch overlay")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Continue Factory" })).toBeNull();
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(rpc.command.mock.calls[0]?.[0]).toMatchObject({
      command: {
        id: "cmd_accept_plan_factory_resume_error_7",
        kind: "accept_plan",
        expectedRevision: 7,
      },
    });
  });

  test("Continue improving of a delivered Factory returns to Floor for Start Factory", async () => {
    const delivered = {
      ...archivedSnapshot,
      status: "verified",
      deliveryLabel: "verified",
      pendingDecision: null,
    };
    const child = {
      ...delivered,
      factoryId: "factory_continue",
      linkedFromFactoryId: delivered.factoryId,
      status: "forming",
      deliveryLabel: null,
      pendingDecision: { id: "accept_plan", options: [] },
      revision: 1,
      runnable: { ready: true, crashed: false, startCommand: ["npm", "start"] },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [delivered.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: delivered });
    rpc.command.mockResolvedValue({ ok: true, snapshot: child });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Continue improving" }));

    expect(await screen.findByRole("button", { name: "Start Factory" })).not.toBeNull();
    expect(screen.getByText("watch overlay")).not.toBeNull();
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(rpc.command).toHaveBeenCalledTimes(1);
    expect(rpc.command.mock.calls[0]?.[0]).toEqual({
      cwd: "/tmp/factory-ui-resume",
      workspaceId: "wks_resume_error",
      factoryId: delivered.factoryId,
      command: {
        id: "cmd_continue_improving_factory_resume_error_7",
        kind: "continue_improving",
        expectedRevision: 7,
      },
    });
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("a refused Continue improving shows its error once, under the Output actions", async () => {
    const delivered = {
      ...archivedSnapshot,
      status: "verified",
      deliveryLabel: "verified",
      pendingDecision: null,
    };
    const cap = "3 Test runs are running. Stop one, or raise the limit in Settings → Factory.";
    rpc.preflight.mockResolvedValue({
      factoryIds: [delivered.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: delivered });
    rpc.command.mockResolvedValue({
      ok: false,
      code: "parallel_instance_limit",
      message: cap,
      snapshot: null,
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Continue improving" }));

    expect(await screen.findByText(cap)).not.toBeNull();
    expect(screen.getAllByText(cap)).toHaveLength(1);
  });

  test("opens the separate child review workspace after continuation", async () => {
    const delivered = {
      ...archivedSnapshot,
      mode: "pull_request",
      status: "verified",
      deliveryLabel: "verified",
      pendingDecision: null,
    };
    const child = {
      ...delivered,
      factoryId: "factory_child",
      linkedFromFactoryId: delivered.factoryId,
      status: "forming",
      deliveryLabel: null,
      pendingDecision: { id: "accept_plan", options: [] },
      revision: 1,
      executionWorkspaceId: "wks_child",
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [delivered.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: delivered });
    rpc.command.mockResolvedValue({ ok: true, snapshot: child });
    const openWorkspace = vi.fn();
    render(panelElement(false, undefined, openWorkspace));
    fireEvent.click(await screen.findByRole("button", { name: "Continue improving" }));
    await waitFor(() => expect(openWorkspace).toHaveBeenCalledWith("wks_child", "factory-pr"));
    expect(rpc.command).toHaveBeenCalledTimes(1);
  });

  test("Continue improving a gapped historical run returns to Floor for Start Factory", async () => {
    const delivered = {
      ...archivedSnapshot,
      status: "verified_with_gaps",
      deliveryLabel: "verified_with_gaps",
      pendingDecision: null,
    };
    const child = {
      ...delivered,
      factoryId: "factory_continue_gaps",
      linkedFromFactoryId: delivered.factoryId,
      status: "forming",
      deliveryLabel: null,
      pendingDecision: { id: "accept_plan", options: [] },
      revision: 1,
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [delivered.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: delivered });
    rpc.command.mockResolvedValue({ ok: true, snapshot: child });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Continue improving" }));

    expect(await screen.findByRole("button", { name: "Start Factory" })).not.toBeNull();
    expect(screen.getByText("watch overlay")).not.toBeNull();
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(rpc.command.mock.calls[0]?.[0]).toEqual({
      cwd: "/tmp/factory-ui-resume",
      workspaceId: "wks_resume_error",
      factoryId: delivered.factoryId,
      command: {
        id: "cmd_continue_improving_factory_resume_error_7",
        kind: "continue_improving",
        expectedRevision: 7,
      },
    });
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("Review and continue of a Simple app returns to Floor for Start Factory", async () => {
    const legacy = {
      ...archivedSnapshot,
      status: "needs_attention",
      deliveryLabel: "delivered_single_path",
      pendingDecision: { id: "legacy_intent_review", options: [] },
      runnable: { ready: true, crashed: false, startCommand: ["npm", "start"] },
    };
    const child = {
      ...legacy,
      factoryId: "factory_legacy_review",
      linkedFromFactoryId: legacy.factoryId,
      status: "forming",
      deliveryLabel: null,
      pendingDecision: { id: "accept_plan", options: [] },
      revision: 1,
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [legacy.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: legacy });
    rpc.command.mockResolvedValue({ ok: true, snapshot: child });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Review and continue" }));

    expect(await screen.findByRole("button", { name: "Start Factory" })).not.toBeNull();
    expect(screen.getByText("watch overlay")).not.toBeNull();
    expect(rpc.command.mock.calls[0]?.[0]).toEqual({
      cwd: "/tmp/factory-ui-resume",
      workspaceId: "wks_resume_error",
      factoryId: legacy.factoryId,
      command: {
        id: "cmd_review_legacy_intent_factory_resume_error_7",
        kind: "review_legacy_intent",
        expectedRevision: 7,
      },
    });
  });

  test("Start a new run leaves the checkpoint and opens an empty start thread", async () => {
    rpc.preflight.mockResolvedValue({
      factoryIds: [archivedSnapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({
      ok: true,
      snapshot: { ...archivedSnapshot, goal: "Build a cart that persists on reload" },
    });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Agent Squad" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start a new run" }));

    expect(await screen.findByText("empty start thread")).not.toBeNull();
    expect(rpc.start).not.toHaveBeenCalled();
    expect(rpc.command).not.toHaveBeenCalled();
  });
});

describe("mismatched Factory progress", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test.each([false, true])(
    "auto-starts a linked Factory when the saved checkpoint mismatches (exact tab: %s)",
    async (exactTab) => {
      const mismatched = {
        ...archivedSnapshot,
        ...(exactTab ? { factoryId: "factory_recoverable", status: "needs_attention" } : {}),
        error: MISMATCHED_CHECKPOINT_MESSAGE,
      };
      const linked = {
        ...archivedSnapshot,
        factoryId: "factory_linkednew",
        linkedFromFactoryId: mismatched.factoryId,
        status: "forming",
        error: null,
        pendingDecision: { id: "accept_plan", options: [] },
        revision: 1,
      };
      const running = {
        ...linked,
        status: "running",
        pendingDecision: null,
        revision: 2,
      };
      rpc.preflight.mockResolvedValue({
        factoryIds: [mismatched.factoryId],
        health: "valid",
        ok: true,
        resume: "exact",
      });
      rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
      rpc.snapshot.mockImplementation(async (input: { factoryId: string }) => ({
        ok: true,
        snapshot: input.factoryId === linked.factoryId ? running : mismatched,
      }));
      rpc.command.mockImplementation(async (input: { command: { kind: string } }) => {
        if (input.command.kind === "continue_improving") {
          return { ok: true, snapshot: linked };
        }
        if (input.command.kind === "accept_plan") {
          return { ok: true, snapshot: running };
        }
        return { ok: false, message: `unexpected ${input.command.kind}` };
      });

      const setPanelContext = vi.fn();
      const view = render(
        panelElement(
          false,
          exactTab ? { factoryId: mismatched.factoryId, cwd: "/tmp/factory-ui-resume" } : undefined,
          undefined,
          setPanelContext,
        ),
      );

      await waitFor(() => {
        expect(rpc.command).toHaveBeenCalledTimes(2);
      });
      expect(rpc.command.mock.calls[0]?.[0]).toEqual({
        cwd: "/tmp/factory-ui-resume",
        workspaceId: "wks_resume_error",
        factoryId: mismatched.factoryId,
        command: {
          id: `cmd_continue_improving_${mismatched.factoryId}_${mismatched.revision}`,
          kind: "continue_improving",
          expectedRevision: 7,
        },
      });
      expect(rpc.command.mock.calls[1]?.[0]).toMatchObject({
        cwd: "/tmp/factory-ui-resume",
        workspaceId: "wks_resume_error",
        factoryId: "factory_linkednew",
        command: {
          kind: "accept_plan",
          expectedRevision: 1,
        },
      });
      expect(rpc.start).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(screen.queryByText(MISMATCHED_CHECKPOINT_MESSAGE)).toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Leave stopped" })).toBeNull();
      if (exactTab) {
        await waitFor(() =>
          expect(setPanelContext).toHaveBeenCalledWith({
            factoryId: linked.factoryId,
            cwd: "/tmp/factory-ui-resume",
          }),
        );
        view.rerender(
          panelElement(false, setPanelContext.mock.lastCall![0], undefined, setPanelContext),
        );
        await waitFor(() =>
          expect(rpc.snapshot).toHaveBeenCalledWith(
            expect.objectContaining({ factoryId: linked.factoryId }),
          ),
        );
        expect(rpc.command).toHaveBeenCalledTimes(2);
      } else expect(setPanelContext).not.toHaveBeenCalled();
    },
  );

  test.each(["closed", "missing"])(
    "keeps a recoverable composer binding when the recorded station agent is %s",
    async (agentActivity) => {
      prepareSnapshot({
        ...archivedSnapshot,
        status: "needs_attention",
        pendingDecision: null,
        error: null,
        watch: {
          tasks: [
            {
              id: "station_maker",
              role: "implementation",
              label: "Maker",
              status: "started",
              agentId: "retained-agent-id",
              agentActivity,
              provider: "claude/claude-haiku-4-5",
              dependsOn: [],
            },
          ],
        },
      });
      renderPanel();
      await waitFor(() =>
        expect(vi.mocked(FloorComposers).mock.lastCall?.[0]).toMatchObject({
          slot: "steer",
          hasSteerAgent: false,
        }),
      );
    },
  );

  test("keeps an exact damaged tab when the host cannot retain its replacement identity", async () => {
    prepareSnapshot({
      ...archivedSnapshot,
      factoryId: "factory_recoverable",
      status: "needs_attention",
      error: MISMATCHED_CHECKPOINT_MESSAGE,
    });
    const element = panelElement(false, {
      factoryId: "factory_recoverable",
      cwd: "/tmp/factory-ui-resume",
    });
    render(
      React.cloneElement(element, { host: { ...element.props.host, setPanelContext: undefined } }),
    );
    expect(
      await screen.findByText("Update the app to recover this Factory in its saved tab."),
    ).not.toBeNull();
    expect(rpc.command).not.toHaveBeenCalled();
  });

  test("an occupancy cap on a linked start is shown once and is not retried", async () => {
    const mismatched = {
      ...archivedSnapshot,
      status: "needs_attention",
      error: MISMATCHED_CHECKPOINT_MESSAGE,
    };
    const cap = "TeaTimer is running. Stop it, or raise the limit in Settings → Factory.";
    rpc.preflight.mockResolvedValue({
      factoryIds: [mismatched.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: mismatched });
    rpc.command.mockResolvedValue({
      ok: false,
      code: "parallel_instance_limit",
      message: cap,
      snapshot: null,
    });

    renderPanel();

    expect(await screen.findByText(cap)).not.toBeNull();
    expect(rpc.command).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(rpc.command).toHaveBeenCalledTimes(1);
    expect(screen.getByText(cap)).not.toBeNull();
  });
});

describe("provider error on Floor", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("Choose a saved Factory clears No eligible provider binding remains from the start thread", async () => {
    const failed = {
      ...archivedSnapshot,
      status: "failed",
      error: "No eligible provider binding remains",
      pendingDecision: null,
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [failed.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
      unboundFactories: [
        { factoryId: "factory_legacy", status: "running", goal: "Legacy project", revision: 9 },
      ],
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: failed });

    renderPanel();

    expect(await screen.findByText("No eligible provider binding remains")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose a saved Factory" }));
    expect(screen.queryByText("No eligible provider binding remains")).toBeNull();
  });
});

describe("Floor Recover", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("Recover continues a gitless overlay without opening an empty start thread", async () => {
    const stuck = {
      ...archivedSnapshot,
      status: "needs_attention",
      error: "this folder does not have git initialized",
      pendingDecision: { id: "confirm_recovery", options: [] },
    };
    const continued = {
      ...stuck,
      error: null,
      status: "running",
      pendingDecision: null,
      revision: 8,
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [stuck.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: stuck });
    rpc.command.mockResolvedValue({ ok: true, snapshot: continued });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Agent Squad" }));
    fireEvent.click(await screen.findByRole("button", { name: "Recover" }));

    await waitFor(() => {
      expect(rpc.command).toHaveBeenCalledTimes(1);
    });
    expect(rpc.command.mock.calls[0]?.[0]).toMatchObject({
      factoryId: stuck.factoryId,
      command: { kind: "recover", expectedRevision: 7 },
    });
    expect(rpc.start).not.toHaveBeenCalled();
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(screen.queryByText(/does not have git/i)).toBeNull();
  });
});

describe("read-only saved-run restore", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("opens the exact requested saved squad without selecting a primary or adopting it", async () => {
    const requested = {
      ...archivedSnapshot,
      factoryId: "factory_requested",
      goal: "Exact saved squad",
    };
    prepareSnapshot({ ...archivedSnapshot, factoryId: "factory_primary" });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: requested });
    renderPanel(false, { factoryId: requested.factoryId, cwd: "/tmp/factory-ui-resume" });
    expect(await screen.findByTestId("factory-watch-status")).not.toBeNull();
    expect(rpc.snapshot).toHaveBeenCalledWith({
      cwd: "/tmp/factory-ui-resume",
      workspaceId: "wks_resume_error",
      factoryId: requested.factoryId,
    });
    expect(rpc.preflight).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("rejects a squad from another workspace before any Factory RPC", async () => {
    renderPanel(false, { factoryId: "factory_requested", cwd: "/another/project" });
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "This squad belongs to a different workspace. Open it from its project.",
    );
    expect(rpc.snapshot).not.toHaveBeenCalled();
    expect(rpc.preflight).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
  });

  test("keeps an unavailable exact squad visible as an error without opening a different run", async () => {
    rpc.snapshot.mockResolvedValue({
      ok: false,
      snapshot: null,
      message: "Saved squad no longer exists.",
    });
    renderPanel(false, { factoryId: "factory_requested", cwd: "/tmp/factory-ui-resume" });
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Saved squad no longer exists.",
    );
    expect(screen.queryByText("empty start thread")).toBeNull();
    expect(rpc.preflight).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
    expect(rpc.start).not.toHaveBeenCalled();
  });

  test("does not replace damaged exact squad history with a linked Factory", async () => {
    const requested = {
      ...archivedSnapshot,
      factoryId: "factory_requested",
      error: MISMATCHED_CHECKPOINT_MESSAGE,
    };
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: requested });
    renderPanel(false, { factoryId: requested.factoryId, cwd: "/tmp/factory-ui-resume" });
    expect(await screen.findByTestId("factory-watch-status")).not.toBeNull();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      MISMATCHED_CHECKPOINT_MESSAGE,
    );
    expect(rpc.start).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
  });

  test("rejects a mismatched snapshot instead of displaying its run", async () => {
    rpc.snapshot.mockResolvedValue({
      ok: true,
      snapshot: { ...archivedSnapshot, factoryId: "factory_other" },
    });
    renderPanel(false, { factoryId: "factory_requested", cwd: "/tmp/factory-ui-resume" });
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "The selected squad is unavailable. Open it again from its project.",
    );
    expect(screen.queryByTestId("factory-watch-status")).toBeNull();
    expect(rpc.preflight).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
  });

  test("ignores a late saved-run response after selecting a different squad", async () => {
    const previous = deferred<{ ok: boolean; snapshot: typeof archivedSnapshot }>();
    const next = {
      ...archivedSnapshot,
      factoryId: "factory_next",
      goal: "The next selected squad",
    };
    rpc.snapshot.mockImplementation((input: { factoryId: string }) =>
      input.factoryId === "factory_previous"
        ? previous.promise
        : Promise.resolve({ ok: true, snapshot: next }),
    );
    const view = renderPanel(false, {
      factoryId: "factory_previous",
      cwd: "/tmp/factory-ui-resume",
    });
    await waitFor(() => expect(rpc.snapshot).toHaveBeenCalledTimes(1));
    view.rerender(
      panelElement(false, { factoryId: next.factoryId, cwd: "/tmp/factory-ui-resume" }),
    );
    expect(await screen.findByText(next.goal)).not.toBeNull();
    await act(async () =>
      previous.resolve({
        ok: true,
        snapshot: { ...archivedSnapshot, factoryId: "factory_previous", goal: "Previous squad" },
      }),
    );
    expect(screen.getByText(next.goal)).not.toBeNull();
    expect(screen.queryByText("Previous squad")).toBeNull();
    expect(rpc.preflight).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
  });

  test("keeps an explicit Floor choice while a verified snapshot finishes restoring", async () => {
    const delivered = {
      ...archivedSnapshot,
      factoryId: "factory_verified",
      status: "verified",
      deliveryLabel: "verified",
      pendingDecision: null,
      watch: {
        tasks: [
          { id: "station_maker", role: "implementation", status: "completed" },
          { id: "station_checker", role: "checking", status: "completed" },
        ],
      },
    };
    const preflight = deferred<{
      factoryIds: string[];
      primaryFactoryId: string;
      health: string;
      ok: boolean;
      resume: string;
    }>();
    const snapshot = deferred<{ ok: boolean; snapshot: typeof delivered }>();
    rpc.preflight.mockReturnValue(preflight.promise);
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockReturnValue(snapshot.promise);

    renderPanel();
    await waitFor(() => expect(rpc.preflight).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Agent Squad" }));

    await act(async () => {
      preflight.resolve({
        factoryIds: [delivered.factoryId],
        primaryFactoryId: delivered.factoryId,
        health: "valid",
        ok: true,
        resume: "exact",
      });
    });
    await waitFor(() => expect(rpc.snapshot).toHaveBeenCalledTimes(1));
    await act(async () => {
      snapshot.resolve({ ok: true, snapshot: delivered });
    });

    expect(screen.getByTestId("factory-watch-status")).not.toBeNull();
    expect(screen.getAllByTestId("factory-term-status-done")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Continue Factory" })).toBeNull();
  });

  test("loads only the preflight primary and does not snapshot historical runs", async () => {
    const delivered = {
      ...archivedSnapshot,
      factoryId: "factory_live",
      status: "verified",
      deliveryLabel: "verified",
      error: null,
      pendingDecision: null,
      watch: {
        tasks: [
          { role: "implementation", status: "completed" },
          { role: "checking", status: "completed" },
        ],
      },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [delivered.factoryId, "factory_other"],
      primaryFactoryId: delivered.factoryId,
      savedRuns: [
        {
          factoryId: delivered.factoryId,
          status: delivered.status,
          goal: delivered.goal,
          revision: delivered.revision,
          createdAt: "2026-09-17T12:00:00.000Z",
          chronology: "recorded",
        },
        {
          factoryId: "factory_other",
          status: "archived",
          goal: "Historical run",
          revision: 8,
          createdAt: "2026-09-16T12:00:00.000Z",
          chronology: "recorded",
        },
      ],
      health: "valid",
      resume: "exact",
      ok: true,
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockImplementation(async (input: { factoryId: string }) => {
      if (input.factoryId !== delivered.factoryId) throw new Error("Historical run was mutated");
      return { ok: true, snapshot: delivered };
    });
    renderPanel();
    expect(await screen.findByRole("button", { name: "Continue Factory" })).not.toBeNull();
    expect(rpc.snapshot).toHaveBeenCalled();
    expect(
      rpc.snapshot.mock.calls.every(
        (call) => (call[0] as { factoryId: string }).factoryId === delivered.factoryId,
      ),
    ).toBe(true);
    expect(rpc.command).not.toHaveBeenCalled();
  });
});

describe("live Floor brief", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("shows the growing goal on Floor while the Factory is forming", async () => {
    const forming = {
      ...archivedSnapshot,
      status: "forming",
      deliveryLabel: null,
      error: null,
      goal: "Build a tea timer",
      pendingDecision: { id: "accept_plan", options: [] },
      watch: {
        tasks: [
          {
            id: "station_discovery",
            role: "discovery",
            status: "started",
            agentActivity: "running",
          },
        ],
      },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [forming.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: forming });

    renderPanel();

    expect(await screen.findByText("Scope is writing the Factory brief.")).not.toBeNull();
    expect(await screen.findByText("Build a tea timer")).not.toBeNull();
  });
});
