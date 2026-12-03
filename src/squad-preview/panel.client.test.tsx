// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "../../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginWorkspacePanelProps } from "@openkals/plugin";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { SquadPreviewPanel } from "./panel.client";
const mocks = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@openkals/plugin", () => ({
  useRpc:
    () =>
    (...args: unknown[]) =>
      mocks.read(...args),
}));
vi.mock("../factory-floor-kit.client", () => ({
  createFloorStyles: () => ({}),
  SecondaryButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("displays the saved roles and only opens planning when explicitly requested", async () => {
  const template = {
    ...APP_MAKER_CHECKER_TEMPLATE,
    name: "Squad",
    roleCitations: {
      [APP_MAKER_CHECKER_TEMPLATE.stations[0]!.id]: [
        {
          title: "Source chat",
          agentId: "a",
          sequenceStart: 1,
          sequenceEnd: 2,
          timestamp: "today",
        },
      ],
    },
  };
  mocks.read.mockResolvedValue({ ok: true, template });
  const props = {
    workspaceId: "w",
    panelContext: { templateId: "squad.v1" },
    host: { id: "h", openWorkspace: mocks.open },
    theme: {},
    layout: { compact: false },
  } as unknown as PluginWorkspacePanelProps;
  render(<SquadPreviewPanel {...props} />);
  await screen.findByText("Squad");
  expect(screen.getByText(template.stations[0]!.instructions)).toBeTruthy();
  expect(screen.getByText(/Source chat/)).toBeTruthy();
  expect(mocks.read).toHaveBeenCalledWith({ workspaceId: "w", templateId: "squad.v1" });
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(mocks.open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Plan a run"));
  expect(mocks.open).toHaveBeenCalledWith("w", "factory-planning");
});
it("shows a server rejection without offering planning", async () => {
  mocks.read.mockResolvedValue({
    ok: false,
    message: "This squad is unavailable in this project.",
  });
  render(
    <SquadPreviewPanel
      {...({
        workspaceId: "w",
        panelContext: { templateId: "squad.v1" },
        host: { id: "h", openWorkspace: mocks.open },
        theme: {},
        layout: { compact: false },
      } as unknown as PluginWorkspacePanelProps)}
    />,
  );
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("unavailable"));
  expect(screen.queryByText("Plan a run")).toBeNull();
});
