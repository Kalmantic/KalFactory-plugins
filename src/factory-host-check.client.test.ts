// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { FactoryHostCheck } from "./factory-host-check.client";
import type { FloorStyles } from "./factory-floor-kit.client";

const rpc = vi.hoisted(() => ({ get: vi.fn(), reprove: vi.fn() }));
vi.mock("@openkals/plugin", () => ({
  useRpc: (contract: { name: string }) => (contract.name.endsWith(".get") ? rpc.get : rpc.reprove),
}));
vi.mock("react-native", () => ({
  View: "div",
  Text: (props: { children: React.ReactNode; accessibilityRole?: string }) =>
    React.createElement("span", { role: props.accessibilityRole }, props.children),
  TextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable: boolean;
    onChangeText: (text: string) => void;
  }) =>
    React.createElement("input", {
      "aria-label": props.accessibilityLabel,
      value: props.value,
      disabled: !props.editable,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
        props.onChangeText(event.target.value),
    }),
}));
vi.mock("./factory-floor-kit.client", () => {
  const Button = (props: { label: string; disabled: boolean; onPress: () => void }) =>
    React.createElement(
      "button",
      { disabled: props.disabled, onClick: props.onPress },
      props.label,
    );
  return { PrimaryButton: Button, SecondaryButton: Button };
});

const context = {
  available: true,
  reason: null,
  revision: 12,
  captureDigest: "a".repeat(40),
  startCommand: ["node", "server.mjs"],
  startCommandDigest: `sha256:${"b".repeat(64)}`,
  attemptedPath: "/health",
};

function setup() {
  const onSnapshot = vi.fn();
  const view = render(
    React.createElement(FactoryHostCheck, {
      cwd: "/tmp/host-check",
      workspaceId: "wks_test",
      factoryId: "factory_test",
      styles: {} as FloorStyles,
      onSnapshot,
    }),
  );
  return { ...view, onSnapshot };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("fetches only on explicit open and submits one scoped, capture-fenced check", async () => {
  rpc.get.mockResolvedValue(context);
  rpc.reprove.mockResolvedValue({
    ok: false,
    message: "App still did not respond",
    context,
    snapshot: null,
  });
  setup();
  expect(rpc.get).not.toHaveBeenCalled();
  const open = screen.getByRole("button", { name: "Host check settings" });
  await act(async () => {
    fireEvent.click(open);
    fireEvent.click(open);
  });
  expect(rpc.get).toHaveBeenCalledExactlyOnceWith({
    cwd: "/tmp/host-check",
    workspaceId: "wks_test",
    factoryId: "factory_test",
  });
  expect(screen.getByText("The last host check tried /health.")).not.toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Readiness path" }), {
    target: { value: "/" },
  });
  const check = screen.getByRole("button", { name: "Retry host check" });
  await act(async () => {
    fireEvent.click(check);
    fireEvent.click(check);
  });
  expect(rpc.reprove).toHaveBeenCalledExactlyOnceWith({
    requestId: expect.stringMatching(/^host_check_/),
    cwd: "/tmp/host-check",
    workspaceId: "wks_test",
    factoryId: "factory_test",
    expectedRevision: 12,
    expectedCaptureDigest: "a".repeat(40),
    expectedStartCommandDigest: `sha256:${"b".repeat(64)}`,
    readyPath: "/",
  });
  expect(screen.getByRole("alert").textContent).toBe("App still did not respond");
  fireEvent.click(screen.getByRole("button", { name: "Retry host check" }));
  await act(async () => {});
  expect(rpc.reprove.mock.calls[1]?.[0].requestId).toBe(rpc.reprove.mock.calls[0]?.[0].requestId);
});

test("invalid paths cannot start a host check", async () => {
  rpc.get.mockResolvedValue(context);
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Host check settings" }));
  await act(async () => {});
  fireEvent.change(screen.getByRole("textbox", { name: "Readiness path" }), {
    target: { value: "https://example.com/" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry host check" }));
  expect(screen.getByRole("alert").textContent).toBe("Enter a local path such as / or /health.");
  expect(rpc.reprove).not.toHaveBeenCalled();
});

test("unavailable evidence explains why reproof cannot start", async () => {
  rpc.get.mockResolvedValue({
    ...context,
    available: false,
    reason: "No trusted capture is available",
  });
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Host check settings" }));
  await act(async () => {});
  expect(screen.getByText("No trusted capture is available")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Retry host check" })).toBeNull();
  expect(rpc.reprove).not.toHaveBeenCalled();
});

test("does not apply an unfinished check after its Factory is closed", async () => {
  let resolve!: (value: unknown) => void;
  rpc.get.mockResolvedValue(context);
  rpc.reprove.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const view = setup();
  fireEvent.click(screen.getByRole("button", { name: "Host check settings" }));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Retry host check" }));
  view.unmount();
  await act(async () => resolve({ ok: true, context, snapshot: { factoryId: "factory_test" } }));
  expect(view.onSnapshot).not.toHaveBeenCalled();
});
