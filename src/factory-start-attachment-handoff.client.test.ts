// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  render,
  waitFor,
  screen,
  fireEvent,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import { FactoryPrWorkspacePanel, FactoryWorkspacePanel } from "./factory-ui.client";
import type { FactoryStartAttachment } from "./factory-start-attachments.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { managedPiRecoveryDecision } from "./governor/decisions.shared";
interface Binding {
  value: string;
  disabled: boolean;
  isSubmitLoading?: boolean;
  onChangeText: (value: string) => void;
  onSubmit: (input?: { attachments?: FactoryStartAttachment[] }) => void;
}
const boundary = vi.hoisted(() => ({
  binding: null as Binding | null,
  start: vi.fn(),
  prepare: vi.fn(),
  capture: vi.fn(),
  adapters: new Map<string, unknown>(),
  snapshot: null as FactorySnapshot | null,
}));
vi.mock("@openkals/plugin", () => ({
  bindFactoryFloorStartComposer: (value: Binding | null) => {
    boundary.binding = value;
  },
  // The Floor's dock reads the coordinator's timeline (6cfccf7); this host has none.
  useopenKals: () => ({ agents: { ref: () => ({}) } }),
  useWorkspace: (
    _id: string,
    select: (workspace: { directory: string; title: string; name: string }) => unknown,
  ) =>
    select({
      directory: "/owned/attachment-fixture",
      title: "Owned fixture",
      name: "Owned fixture",
    }),
  useRpc: (contract: { name: string }) => {
    if (!boundary.adapters.has(contract.name))
      boundary.adapters.set(
        contract.name,
        contract.name === "factory.start"
          ? boundary.start
          : contract.name === "factory.intake.prepare"
            ? boundary.prepare
            : contract.name === "factory.intake.capture"
              ? boundary.capture
              : async () => {
                  if (contract.name === "factory.preflight")
                    return {
                      ok: true,
                      health: "valid",
                      factoryIds: boundary.snapshot ? [boundary.snapshot.factoryId] : [],
                      resume: boundary.snapshot ? "exact" : "none",
                      savedRuns: [],
                    };
                  if (contract.name === "factory.template.pending.get")
                    return { ok: true, pendingPackId: null };
                  if (contract.name === "factory.snapshot")
                    return { ok: true, snapshot: boundary.snapshot };
                  if (contract.name === "factory.station.controls.get")
                    return {
                      ok: true,
                      controls: [],
                      providerOptions: [],
                      snapshot: boundary.snapshot,
                    };
                  throw new Error("Unexpected fixture RPC " + contract.name);
                },
      );
    return boundary.adapters.get(contract.name);
  },
}));
vi.mock("react-native", async () => ({
  ...(await vi.importActual("../../Software-Factory-Core/node_modules/react-native-web")),
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    addEventListener: () => ({ remove() {} }),
  },
}));
const theme = {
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
} as PluginTheme;
const attachment = { fileName: "linear-OWN-1.md", body: "# OWN-1\nOwned selected issue snapshot" };
function intakeResult() {
  return {
    ok: true,
    code: null,
    message: null,
    workspaceId: "wks_owned",
    cwd: "/owned/attachment-fixture",
    name: "Owned fixture",
    intake: { id: "intake_owned" },
  };
}
function binding() {
  expect(boundary.binding).not.toBeNull();
  return boundary.binding!;
}
function renderFloor(pr = true) {
  return render(
    React.createElement(pr ? FactoryPrWorkspacePanel : FactoryWorkspacePanel, {
      context: "workspace",
      workspaceId: "workspace_owned",
      host: {
        id: "host_owned",
        label: "Owned host",
        openWorkspace: vi.fn(),
        openAgent: vi.fn(),
        reportUsage: vi.fn(),
        readLaunchProviderDefault: async () => null,
        listProjects: async () => [],
      },
      theme,
      layout: { platform: "web", compact: false },
    }),
  );
}
async function mount(pr = true, disabled = false) {
  renderFloor(pr);
  await waitFor(() => expect(binding().disabled).toBe(disabled));
}
async function submit(
  attachments: FactoryStartAttachment[],
  text = "Fix the owned Linear issue",
  waitForCall: () => void = () => expect(boundary.start).toHaveBeenCalledTimes(1),
) {
  act(() => binding().onChangeText(text));
  act(() => binding().onSubmit({ attachments }));
  await waitFor(waitForCall);
}
afterEach(() => {
  cleanup();
  boundary.binding = null;
  boundary.adapters.clear();
  boundary.snapshot = null;
  vi.clearAllMocks();
});
test("first selected attachment reaches the planned intake from the real Floor composer binding", async () => {
  boundary.prepare.mockResolvedValue(intakeResult());
  boundary.capture.mockResolvedValue(intakeResult());
  await mount();
  await submit([attachment], "Fix the owned Linear issue", () =>
    expect(boundary.capture).toHaveBeenCalledTimes(1),
  );
  expect(boundary.start).not.toHaveBeenCalled();
  expect(boundary.capture.mock.calls[0]?.[0]).toMatchObject({
    cwd: "/owned/attachment-fixture",
    intakeId: "intake_owned",
    documents: [{ fileName: "linear-OWN-1.md", body: attachment.body }],
  });
});
test("explicit empty selection clears attachments from an earlier submitted draft", async () => {
  boundary.prepare.mockResolvedValue(intakeResult());
  boundary.capture.mockResolvedValue(intakeResult());
  await mount();
  await submit([attachment], "Fix the owned Linear issue", () =>
    expect(boundary.capture).toHaveBeenCalledTimes(1),
  );
  await waitFor(() => expect(binding().disabled).toBe(false));
  boundary.capture.mockClear();
  boundary.prepare.mockClear();
  await submit([], "Start without the previous issue", () =>
    expect(boundary.prepare).toHaveBeenCalledTimes(1),
  );
  expect(boundary.capture).not.toHaveBeenCalled();
});
test("deferred audience and manual Start retain the selection from the submitted draft", async () => {
  boundary.start.mockResolvedValue({
    ok: false,
    message: "Owned test stops before workers",
    code: "invalid_request",
  });
  await mount(false);
  act(() => binding().onChangeText("Build a small issue viewer"));
  act(() => binding().onSubmit({ attachments: [attachment] }));
  expect(boundary.start).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Just me" }));
  expect(boundary.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Build, then change" }));
  await waitFor(() => expect(boundary.start).toHaveBeenCalledTimes(1));
  expect(boundary.start.mock.calls[0]?.[0].attachments).toEqual([attachment]);
});

function livePiSnapshot(): FactorySnapshot {
  return {
    factoryId: "factory_pi_recovery",
    revision: 3,
    status: "needs_attention",
    plane: "watch",
    goal: "Build the configured app",
    mode: "greenfield_product",
    deliveryLabel: null,
    pendingDecision: managedPiRecoveryDecision("The previous Pi work needs manual recovery."),
    activeStationId: "station_pi",
    steerTarget: { stationId: "station_pi", agentId: "agent_pi" },
    watch: {
      routing: { decidedTeam: ["pi"], why: "Configured Pi maker", ran: ["pi"] },
      spans: [],
      tasks: [
        {
          id: "station_pi",
          role: "maker",
          label: "Pi maker",
          status: "failed",
          agentId: "agent_pi",
          dependsOn: [],
        },
      ],
    },
  };
}

test("manual Pi recovery keeps a disabled Floor binding instead of falling through to station messaging", async () => {
  boundary.snapshot = livePiSnapshot();
  await mount(false, true);
  expect(binding().isSubmitLoading).toBe(false);
  expect(
    screen.getByRole("button", { name: "Export diagnostics" }).getAttribute("aria-label"),
  ).toBe("Export diagnostics");
  act(() => binding().onChangeText("Resume the previous Pi work"));
  act(() => binding().onSubmit());
  expect(boundary.start).not.toHaveBeenCalled();
});
