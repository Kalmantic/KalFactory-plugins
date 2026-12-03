// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { attentionCause, attentionRows, FactoryAttention } from "./factory-attention.client";

const rpc = vi.hoisted(() => ({ summary: vi.fn() }));

vi.mock("@openkals/plugin", () => ({ useRpc: () => rpc.summary }));
vi.mock("react-native", () => ({
  Pressable: (props: {
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { disabled?: boolean };
    children: React.ReactNode;
    disabled?: boolean;
    onPress: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        disabled: props.disabled,
        onClick: props.onPress,
        role: props.accessibilityRole,
        "data-testid": props.testID,
      },
      props.children,
    ),
  ScrollView: (props: { children: React.ReactNode }) =>
    React.createElement("div", null, props.children),
  Text: (props: { children: React.ReactNode; numberOfLines?: number }) =>
    React.createElement("span", null, props.children),
  View: (props: { children: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": props.testID }, props.children),
}));

const lightTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f4f4f2",
    border: "#ddddda",
    foreground: "#151515",
    foregroundMuted: "#555555",
    accent: "#f3e65e",
    accentForeground: "#151515",
    statusDanger: "#aa3322",
    statusSuccess: "#327243",
  },
};

function row(
  overrides: Partial<Parameters<typeof attentionCause>[0]> = {},
): Parameters<typeof attentionCause>[0] {
  return {
    factoryId: "factory_default",
    workspaceId: "ws-default",
    cwd: "/work/default",
    name: "Default Factory",
    revision: 2,
    status: "needs_attention",
    mode: "greenfield_product",
    engineAttached: false,
    occupiesSlot: false,
    pendingDecisionId: "station_failed",
    pendingDecisionQuestion: "Implementation stopped before verification.",
    stageLabel: "Implementation",
    lastActivityAt: null,
    attentionAgents: [],
    ...overrides,
  };
}

function summary(
  rows: Array<ReturnType<typeof row>>,
  coverage: "complete" | "partial" | "unavailable" = "complete",
) {
  return {
    schemaVersion: 1,
    coverage,
    observedAt: "2026-10-08T17:00:00.000Z",
    rows,
    errors: [],
  };
}

function renderAttention(options: { compact?: boolean; dark?: boolean } = {}) {
  const openWorkspace = vi.fn();
  const openAgent = vi.fn();
  const theme = options.dark
    ? {
        colors: {
          ...lightTheme.colors,
          surface0: "#171715",
          surface1: "#262622",
          border: "#5b5b55",
          foreground: "#f5f5f0",
          foregroundMuted: "#c6c6bf",
        },
      }
    : lightTheme;
  render(
    React.createElement(FactoryAttention, {
      host: {
        id: "host-a",
        label: "QA host",
        openWorkspace,
        openAgent,
        reportUsage: vi.fn(),
      },
      layout: { compact: options.compact ?? false, platform: "web" as const },
      theme,
    }),
  );
  return { openWorkspace, openAgent };
}

describe("Needs your attention Factory surface", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test.each([
    { compact: false, dark: false },
    { compact: true, dark: true },
  ])(
    "uses real decision cards and existing Floor destinations in $compact compact mode",
    async (options) => {
      rpc.summary.mockResolvedValue(
        summary([
          row({
            factoryId: "factory_approval",
            workspaceId: "ws-pr",
            name: "PR Factory",
            mode: "pull_request",
            pendingDecisionId: "accept_plan",
            pendingDecisionQuestion: "Approve this plan?",
          }),
          row({ factoryId: "factory_stuck", workspaceId: "ws-app", name: "App Factory" }),
          row({
            factoryId: "factory_working",
            workspaceId: "ws-work",
            name: "Working Factory",
            status: "running",
            pendingDecisionId: null,
          }),
        ]),
      );
      const { openWorkspace } = renderAttention(options);

      expect(await screen.findByText("A Factory station failed")).not.toBeNull();
      expect(screen.getByText("Plan awaiting approval")).not.toBeNull();
      expect(screen.getByText("Implementation stopped before verification.")).not.toBeNull();
      expect(screen.getByText("2 items need review")).not.toBeNull();
      expect(screen.queryByText("Working Factory")).toBeNull();
      expect(screen.queryByText(/agent-hours|restart all|start next item/i)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Open Agent Squad for App Factory" }));
      fireEvent.click(screen.getByRole("button", { name: "Open PR Agent Squad for PR Factory" }));
      expect(openWorkspace).toHaveBeenNthCalledWith(1, "ws-app", "factory-floor");
      expect(openWorkspace).toHaveBeenNthCalledWith(2, "ws-pr", "factory-pr");
    },
  );

  test("partial coverage and missing workspace never become an all-clear or an enabled action", async () => {
    rpc.summary.mockResolvedValue(
      summary([row({ factoryId: "factory_unbound", workspaceId: null, mode: null })], "partial"),
    );
    const { openWorkspace } = renderAttention();

    expect(await screen.findByText("Some Factory status could not be read.")).not.toBeNull();
    expect(screen.getByText("Only known attention items are shown below.")).not.toBeNull();
    expect(screen.queryByText("1 item need review")).toBeNull();
    expect(screen.getByText(/execution workspace is unavailable/i)).not.toBeNull();
    const action = screen.getByRole("button", { name: "Open workspace for Default Factory" });
    expect(action.hasAttribute("disabled")).toBe(true);
    fireEvent.click(action);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  test("uses singular review copy for one confirmed item", async () => {
    rpc.summary.mockResolvedValue(summary([row({ factoryId: "factory_one" })]));
    renderAttention();

    expect(await screen.findByText("1 item needs review")).not.toBeNull();
  });

  test("reports unavailable data and retries without showing stale cards", async () => {
    rpc.summary
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(summary([row({ factoryId: "factory_recovered" })]));
    renderAttention();

    expect(
      await screen.findByText("Factory status could not be loaded from this host."),
    ).not.toBeNull();
    expect(screen.queryByText("A Factory station failed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh Factory attention" }));
    await waitFor(() => expect(rpc.summary).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("A Factory station failed")).not.toBeNull();
  });

  test("does not mark a partial zero as no attention", async () => {
    rpc.summary.mockResolvedValue(summary([], "partial"));
    renderAttention();
    expect(
      await screen.findByText("No known attention items; other Factory status is unavailable."),
    ).not.toBeNull();
    expect(screen.queryByText("No Factories need attention right now.")).toBeNull();
  });

  test("missing decision overlay is coverage uncertainty, not an invented attention card", async () => {
    rpc.summary.mockResolvedValue(
      summary(
        [
          row({
            factoryId: "factory_missing_overlay",
            status: "needs_attention",
            pendingDecisionId: null,
            pendingDecisionQuestion: null,
          }),
        ],
        "partial",
      ),
    );
    renderAttention();

    expect(await screen.findByText("Some Factory status could not be read.")).not.toBeNull();
    expect(
      screen.getByText("No known attention items; other Factory status is unavailable."),
    ).not.toBeNull();
    expect(
      screen.queryByTestId("factory-attention-card-%2Fwork%2Fdefault-factory_missing_overlay"),
    ).toBeNull();
    expect(screen.queryByText("Factory needs a decision")).toBeNull();
  });

  test("two saved runs in one workspace remain separate cards without an exact-run navigation promise", async () => {
    rpc.summary.mockResolvedValue(
      summary([
        row({
          factoryId: "factory_first",
          workspaceId: "ws-shared",
          name: "First run",
          pendingDecisionId: "station_failed",
        }),
        row({
          factoryId: "factory_second",
          workspaceId: "ws-shared",
          name: "Second run",
          pendingDecisionId: "accept_plan",
        }),
      ]),
    );
    const { openWorkspace } = renderAttention();

    expect(await screen.findByText("A Factory station failed")).not.toBeNull();
    expect(screen.getByText("Plan awaiting approval")).not.toBeNull();
    expect(screen.getByText(/choose the saved run before acting/i)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Agent Squad for First run" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Agent Squad for Second run" }));
    expect(openWorkspace).toHaveBeenNthCalledWith(1, "ws-shared", "factory-floor");
    expect(openWorkspace).toHaveBeenNthCalledWith(2, "ws-shared", "factory-floor");
  });

  test("same factory ID in different repositories renders two distinct cards", async () => {
    rpc.summary.mockResolvedValue(
      summary([
        row({ factoryId: "factory_same", cwd: "/work/one", name: "One repo" }),
        row({ factoryId: "factory_same", cwd: "/work/two", name: "Two repo" }),
      ]),
    );
    renderAttention();

    expect(await screen.findByText("One repo · Implementation")).not.toBeNull();
    expect(screen.getByText("Two repo · Implementation")).not.toBeNull();
    expect(screen.getByTestId("factory-attention-card-%2Fwork%2Fone-factory_same")).not.toBeNull();
    expect(screen.getByTestId("factory-attention-card-%2Fwork%2Ftwo-factory_same")).not.toBeNull();
    expect(screen.getAllByRole("button", { name: /Open Agent Squad for .* repo/ })).toHaveLength(2);
  });

  test.each([
    { compact: false, dark: false },
    { compact: true, dark: true },
  ])("opens the exact waiting agent without an unrelated Floor action", async (options) => {
    rpc.summary.mockResolvedValue(
      summary([
        row({
          status: "running",
          pendingDecisionId: null,
          pendingDecisionQuestion: null,
          attentionAgents: [
            { agentId: "agent_maker", stationId: "maker", stationLabel: "Implementation" },
            { agentId: "agent_checker", stationId: "checker", stationLabel: "Verification" },
          ],
        }),
      ]),
    );
    const { openAgent, openWorkspace } = renderAttention(options);

    expect(await screen.findByText("An agent is waiting for permission")).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open Implementation agent for Default Factory" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open Verification agent for Default Factory" }),
    );
    expect(openAgent).toHaveBeenNthCalledWith(1, "agent_maker");
    expect(openAgent).toHaveBeenNthCalledWith(2, "agent_checker");
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Open Agent Squad/ })).toBeNull();
  });

  test("keeps a Factory-owned decision separate from a waiting agent", async () => {
    rpc.summary.mockResolvedValue(
      summary([
        row({
          pendingDecisionId: "accept_plan",
          attentionAgents: [
            { agentId: "agent_maker", stationId: "maker", stationLabel: "Implementation" },
          ],
        }),
      ]),
    );
    const { openAgent, openWorkspace } = renderAttention();

    expect(await screen.findByText("Plan awaiting approval")).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open Implementation agent for Default Factory" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Agent Squad for Default Factory" }));
    expect(openAgent).toHaveBeenCalledWith("agent_maker");
    expect(openWorkspace).toHaveBeenCalledWith("ws-default", "factory-floor");
  });
});

describe("attention causes", () => {
  test("preserves unknown decisions as generic and sorts blockages before approvals", () => {
    const unknown = row({ factoryId: "factory_unknown", pendingDecisionId: "future_decision" });
    const approval = row({ factoryId: "factory_approval", pendingDecisionId: "accept_plan" });
    const blocked = row({ factoryId: "factory_blocked", pendingDecisionId: "station_failed" });
    expect(attentionCause(unknown)?.title).toBe("Factory needs a decision");
    expect(attentionRows([unknown, approval, blocked]).map((item) => item.factoryId)).toEqual([
      "factory_blocked",
      "factory_approval",
      "factory_unknown",
    ]);
  });
});
