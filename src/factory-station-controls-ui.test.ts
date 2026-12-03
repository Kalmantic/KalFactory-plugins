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
import { FactoryWorkspacePanel } from "./factory-ui.client";
import type { FactoryStationControlState } from "./factory-station-control.shared";

const rpc = vi.hoisted(() => ({
  adopt: vi.fn(),
  command: vi.fn(),
  cleanupHistory: vi.fn(),
  restoreHistory: vi.fn(),
  controls: vi.fn(),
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
      case "factory.station.control":
        return rpc.stationControl;
      case "factory.station.controls.get":
        return rpc.controls;
      case "factory.station.plans.get":
        return async () => ({ ok: true, plans: [] });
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
      default:
        throw new Error(`Unexpected RPC ${contract.name}`);
    }
  },
  useWorkspace: (
    workspaceId: string,
    select: (workspace: { directory: string; name: string; title: string }) => unknown,
  ) => select({ directory: `/tmp/${workspaceId}`, name: workspaceId, title: workspaceId }),
}));

vi.mock("react-native", () => ({ Text: "span", View: "div" }));
vi.mock("./factory-activity.client", () => ({
  useFactoryActivity: () => activity,
}));
vi.mock("./factory-builder.client", () => ({ FactoryBuilder: () => null }));
vi.mock("./factory-floor-kit.client", () => ({
  FloorComposers: () => null,
  GhostButton: (props: { label: string; onPress: () => void; disabled?: boolean }) =>
    React.createElement(
      "button",
      { onClick: props.onPress, disabled: props.disabled },
      props.label,
    ),
  Muted: () => null,
  SecondaryButton: (props: { label: string; onPress: () => void; disabled?: boolean }) =>
    React.createElement(
      "button",
      { onClick: props.onPress, disabled: props.disabled },
      props.label,
    ),
  createFloorStyles: () => ({
    danger: {},
    pad: {},
    pane: {},
    screen: {},
  }),
}));
vi.mock("./factory-panes.client", () => ({
  ApprovalBar: (props: {
    onDecision: (id: string) => void;
    busy: boolean;
    disabledOptionIds?: readonly string[];
    unavailableMessage?: string | null;
  }) =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement(
        "button",
        {
          onClick: () => props.onDecision("retry"),
          disabled: props.busy || props.disabledOptionIds?.includes("retry"),
        },
        "Retry Factory",
      ),
      props.unavailableMessage ? React.createElement("span", null, props.unavailableMessage) : null,
    ),
  BriefPane: () => null,
  FactoryReviewActionBar: () => null,
  FloorTabs: (props: { onStage: (stage: "output") => void }) =>
    React.createElement("button", { onClick: () => props.onStage("output") }, "Output"),
  OutputPane: (props: { onRun: () => void; runPending: boolean; runError: string | null }) =>
    React.createElement(
      "div",
      null,
      props.runError,
      React.createElement(
        "button",
        { onClick: props.onRun, disabled: props.runPending },
        props.runPending ? "Starting app" : "Start app",
      ),
    ),
  NextRunBar: () => null,
  StartThread: (props: {
    recoverItems: Array<{ factoryId: string; goal: string }>;
    onContinue: (id: string) => void;
  }) =>
    React.createElement(
      "div",
      null,
      ...props.recoverItems.map((item) =>
        React.createElement(
          "button",
          { key: item.factoryId, onClick: () => props.onContinue(item.factoryId) },
          `Continue ${item.goal}`,
        ),
      ),
    ),
  VerificationPane: () => null,
  WatchPane: (props: {
    decisionPrelude?: React.ReactNode;
    stationControls: ReadonlyMap<string, unknown>;
    stationControlsReadError: string | null;
    onStationControl: (task: { id: string }, intent: { kind: "pause" }) => Promise<boolean>;
  }) =>
    React.createElement(
      "div",
      null,
      props.decisionPrelude,
      props.stationControlsReadError ?? `Controls ${String(props.stationControls.size)}`,
      props.stationControls.has("station_maker")
        ? React.createElement(
            "button",
            {
              onClick: () =>
                void props.onStationControl({ id: "station_maker" }, { kind: "pause" }),
            },
            "Pause station",
          )
        : null,
    ),
}));
vi.mock("./factory-wiki.client", () => ({ WikiPane: () => null }));

const snapshot = {
  activeStationId: "station_maker",
  activityRevision: 4,
  deliveryLabel: null,
  error: null,
  factoryId: "factory_controls",
  goal: "Test controls",
  mode: "greenfield_product",
  pendingDecision: null,
  plane: "watch",
  revision: 8,
  status: "running",
  watch: { tasks: [], routing: { decidedTeam: [], ran: [], why: "Test" } },
};

function controlsResult(overrides: Partial<{ ok: boolean; message: string | null }> = {}) {
  return {
    code: overrides.ok === false ? "station_controls_unavailable" : null,
    controls: [] as FactoryStationControlState[],
    message: overrides.message ?? null,
    ok: overrides.ok ?? true,
    providerOptions: [],
    snapshot,
  };
}

function renderPanel(workspaceId = "wks_one") {
  return render(
    React.createElement(FactoryWorkspacePanel, {
      context: "workspace",
      host: {
        id: "qa-host",
        label: "QA host",
        openAgent: vi.fn(),
        openWorkspace: vi.fn(),
        reportUsage: vi.fn(),
      },
      layout: { compact: false, platform: "web" },
      theme: {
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
      },
      workspaceId,
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("Factory station-control reads", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  test("explicit Retry carries the reviewed activity revision and workspace", async () => {
    const blocked = {
      ...snapshot,
      status: "needs_attention",
      retryActivityRevision: 4,
      activeStationId: null,
      pendingDecision: { id: "retry_provider", options: [{ id: "retry", label: "Retry" }] },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: blocked });
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: blocked });
    rpc.command.mockResolvedValue({ ok: true, snapshot: blocked });

    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retry Factory" }));
    await act(async () => {});
    expect(rpc.command).toHaveBeenCalledExactlyOnceWith({
      cwd: "/tmp/wks_one",
      workspaceId: "wks_one",
      factoryId: snapshot.factoryId,
      command: expect.objectContaining({
        kind: "accept_plan",
        expectedRevision: 8,
        expectedActivityRevision: 4,
      }),
    });
  });

  test("does not send Retry while an explicit checkpoint revision is not projected", async () => {
    const blocked = {
      ...snapshot,
      activityRevision: undefined,
      retryActivityRevision: 4,
      status: "needs_attention",
      activeStationId: null,
      pendingDecision: { id: "retry_provider", options: [{ id: "retry", label: "Retry" }] },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: blocked });
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: blocked });

    renderPanel();

    const retry = await screen.findByRole("button", { name: "Retry Factory" });
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getByText("Factory progress is unavailable. Refresh Agent Squad before retrying."),
    ).toBeTruthy();
    fireEvent.click(retry);
    await act(async () => {});
    expect(rpc.command).not.toHaveBeenCalled();
  });

  test("keeps a no-checkpoint recovery Retry available", async () => {
    const blocked = {
      ...snapshot,
      activityRevision: undefined,
      status: "needs_attention",
      activeStationId: null,
      pendingDecision: { id: "retry_provider", options: [{ id: "retry", label: "Retry" }] },
    };
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: blocked });
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: blocked });
    rpc.command.mockResolvedValue({ ok: true, snapshot: blocked });

    renderPanel();

    const retry = await screen.findByRole("button", { name: "Retry Factory" });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);
    await act(async () => {});
    expect(rpc.command).toHaveBeenCalledExactlyOnceWith({
      cwd: "/tmp/wks_one",
      workspaceId: "wks_one",
      factoryId: snapshot.factoryId,
      command: {
        id: "cmd_accept_plan_factory_controls_8",
        kind: "accept_plan",
        expectedRevision: 8,
      },
    });
  });

  test("reads once on mount, does not storm on rerender, and serializes paused-station polling", async () => {
    vi.useFakeTimers();
    const slow = deferred<ReturnType<typeof controlsResult>>();
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
    rpc.controls
      .mockResolvedValueOnce({
        ...controlsResult(),
        controls: [
          {
            controlState: "pausing",
            generation: 1,
            pauseError: null,
            provider: "claude/opus",
            stationId: "station_maker",
            status: "started",
          },
        ],
      })
      .mockReturnValueOnce(slow.promise);

    const rendered = renderPanel();
    await act(async () => {});
    expect(rpc.preflight).toHaveBeenCalledWith({ cwd: "/tmp/wks_one", workspaceId: "wks_one" });
    expect(rpc.snapshot.mock.calls.every(([input]) => input.workspaceId === "wks_one")).toBe(true);
    expect(rpc.controls).toHaveBeenCalledTimes(1);

    rendered.rerender(
      React.createElement(FactoryWorkspacePanel, {
        context: "workspace",
        host: {
          id: "qa-host",
          label: "QA host",
          openAgent: vi.fn(),
          openWorkspace: vi.fn(),
          reportUsage: vi.fn(),
        },
        layout: { compact: false, platform: "web" },
        theme: {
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
        },
        workspaceId: "wks_one",
      }),
    );
    expect(rpc.controls).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(rpc.controls).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(rpc.controls).toHaveBeenCalledTimes(2);
    await act(async () => {
      slow.resolve(controlsResult());
    });
  });

  test("ignores an old-workspace response and serially reads the current scope", async () => {
    const first = deferred<ReturnType<typeof controlsResult>>();
    const second = deferred<ReturnType<typeof controlsResult>>();
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
    rpc.controls.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const rendered = renderPanel("wks_old");
    await act(async () => {});
    rendered.rerender(
      React.createElement(FactoryWorkspacePanel, {
        context: "workspace",
        host: {
          id: "qa-host",
          label: "QA host",
          openAgent: vi.fn(),
          openWorkspace: vi.fn(),
          reportUsage: vi.fn(),
        },
        layout: { compact: false, platform: "web" },
        theme: {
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
        },
        workspaceId: "wks_current",
      }),
    );

    await act(async () => {
      first.resolve({
        ...controlsResult(),
        controls: [
          {
            stationId: "old_workspace_station",
            generation: 1,
            status: "started",
            controlState: null,
            pauseError: null,
            provider: "claude/opus",
          },
        ],
      });
    });
    expect(rpc.controls).toHaveBeenCalledTimes(2);
    expect(rpc.controls).toHaveBeenLastCalledWith({
      cwd: "/tmp/wks_current",
      factoryId: snapshot.factoryId,
      workspaceId: "wks_current",
    });
    expect(screen.getByText("Controls 0")).not.toBeNull();
    await act(async () => {
      second.resolve(controlsResult());
    });
  });

  test("renders a station-control read failure instead of leaving a rejected read unhandled", async () => {
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
    rpc.controls.mockResolvedValue(
      controlsResult({ ok: false, message: "Station controls are unavailable on this host." }),
    );

    renderPanel();
    await act(async () => {});
    expect(screen.getByText("Station controls are unavailable on this host.")).not.toBeNull();
  });

  test("submits a station command once for two same-tick presses", async () => {
    const pending = deferred<ReturnType<typeof controlsResult>>();
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
    rpc.controls.mockResolvedValue({
      ...controlsResult(),
      controls: [
        {
          controlState: null,
          generation: 3,
          pauseError: null,
          provider: "claude/opus",
          stationId: "station_maker",
          status: "started",
        },
      ],
    });
    rpc.stationControl.mockReturnValue(pending.promise);

    renderPanel();
    await act(async () => {});
    const pause = screen.getByRole("button", { name: "Pause station" });
    act(() => {
      fireEvent.click(pause);
      fireEvent.click(pause);
    });
    expect(rpc.stationControl).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(controlsResult());
    });
  });

  test("catches a rejected transport read and shows recovery guidance", async () => {
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot });
    rpc.controls.mockRejectedValue(new Error("Connection closed"));

    renderPanel();
    await act(async () => {});
    expect(
      screen.getByText("Station controls are unavailable. Refresh Agent Squad and try again."),
    ).not.toBeNull();
    expect(rpc.controls).toHaveBeenCalledTimes(1);
  });

  test("shows unbound legacy history without reading or adopting it until Continue", async () => {
    const legacySnapshot = { ...snapshot, factoryId: "factory_legacy" };
    rpc.preflight.mockResolvedValue({
      ok: true,
      health: "valid",
      resume: "exact",
      factoryIds: [],
      unboundFactories: [
        { factoryId: "factory_legacy", status: "running", goal: "Legacy project", revision: 9 },
      ],
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.adopt.mockResolvedValue({ ok: true, snapshot: legacySnapshot });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: legacySnapshot });
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: legacySnapshot });

    renderPanel();
    await act(async () => {});
    expect(rpc.snapshot).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue Legacy project" }));
    await act(async () => {});
    expect(rpc.adopt).toHaveBeenCalledExactlyOnceWith({
      cwd: "/tmp/wks_one",
      workspaceId: "wks_one",
      factoryId: "factory_legacy",
      expectedRevision: 9,
    });
  });

  test("does not overlap slow snapshot polls", async () => {
    vi.useFakeTimers();
    const slow = deferred<{ ok: boolean; snapshot: typeof snapshot }>();
    rpc.preflight.mockResolvedValue({
      factoryIds: [snapshot.factoryId],
      health: "valid",
      ok: true,
      resume: "exact",
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValueOnce({ ok: true, snapshot }).mockReturnValue(slow.promise);
    rpc.controls.mockResolvedValue(controlsResult());
    renderPanel();
    await act(async () => {});
    expect(rpc.snapshot).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(rpc.snapshot).toHaveBeenCalledTimes(2);
    await act(async () => {
      slow.resolve({ ok: true, snapshot });
    });
  });

  test("keeps legacy recovery reachable when a completed bound Factory is displayed", async () => {
    const bound = { ...snapshot, status: "verified" };
    const legacy = { ...snapshot, factoryId: "factory_legacy" };
    rpc.preflight.mockResolvedValue({
      ok: true,
      health: "valid",
      resume: "exact",
      factoryIds: [snapshot.factoryId],
      unboundFactories: [
        { factoryId: "factory_legacy", status: "running", goal: "Legacy project", revision: 9 },
      ],
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockImplementation(async ({ factoryId }: { factoryId: string }) => ({
      ok: true,
      snapshot: factoryId === legacy.factoryId ? legacy : bound,
    }));
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: bound });
    rpc.adopt.mockResolvedValue({ ok: true, snapshot: legacy });
    renderPanel();
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Continue Legacy project" })).toBeNull();
    expect(rpc.adopt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Choose a saved Factory" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue Legacy project" }));
    await act(async () => {});
    expect(rpc.adopt).toHaveBeenCalledTimes(1);
  });

  test("ends restoration with a visible connection error when preflight fails", async () => {
    rpc.preflight.mockRejectedValue(new Error("Selected host disconnected"));
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    renderPanel();
    await act(async () => {});
    expect(screen.getByText("Selected host disconnected")).not.toBeNull();
    expect(rpc.snapshot).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
  });

  test("keeps unreadable unowned history visible without loading or adopting it", async () => {
    rpc.preflight.mockResolvedValue({
      ok: true,
      health: "absent",
      resume: "none",
      factoryIds: [],
      damagedFactories: [{ factoryId: "factory_damaged", health: "corrupt", ownership: "unknown" }],
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Saved history needs attention" }));
    expect(screen.getByText("factory_damaged · corrupt")).not.toBeNull();
    expect(rpc.snapshot).not.toHaveBeenCalled();
    expect(rpc.adopt).not.toHaveBeenCalled();
    expect(rpc.start).not.toHaveBeenCalled();
    expect(rpc.command).not.toHaveBeenCalled();
  });

  test("scopes app startup, rejects duplicate clicks, and makes connection failure retryable", async () => {
    const slow = deferred<{ ok: boolean; message: string }>();
    const delivered = { ...snapshot, status: "verified" };
    rpc.preflight.mockResolvedValue({
      ok: true,
      health: "valid",
      resume: "exact",
      factoryIds: [snapshot.factoryId],
    });
    rpc.pendingTemplate.mockResolvedValue({ ok: true, pendingPackId: null });
    rpc.snapshot.mockResolvedValue({ ok: true, snapshot: delivered });
    rpc.controls.mockResolvedValue({ ...controlsResult(), snapshot: delivered });
    rpc.run.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error("offline"));
    renderPanel();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Output" }));
    const start = screen.getByRole("button", { name: "Start app" });
    act(() => {
      fireEvent.click(start);
      fireEvent.click(start);
    });
    expect(rpc.run).toHaveBeenCalledExactlyOnceWith({
      cwd: "/tmp/wks_one",
      workspaceId: "wks_one",
      factoryId: snapshot.factoryId,
    });
    await act(async () => slow.resolve({ ok: false, message: "Host rejected startup" }));
    expect(screen.getByText("Host rejected startup")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start app" }));
    await act(async () => {});
    expect(
      screen.getByText("Could not start the app. Check the host connection and try again."),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Start app" }).hasAttribute("disabled")).toBe(false);
    expect(rpc.run).toHaveBeenCalledTimes(2);
  });
});
