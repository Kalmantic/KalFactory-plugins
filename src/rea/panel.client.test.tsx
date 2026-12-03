// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "../../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginWorkspacePanelProps } from "@openkals/plugin";
import { FactoryReaPanel } from "./panel.client";
const ui = vi.hoisted(() => ({
  workspace: { directory: "/owned", projectId: "p", projectRootPath: "/owned", kind: "directory" },
  ports: new Map<string, (input: unknown) => Promise<unknown>>(),
}));
vi.mock("@openkals/plugin", () => ({
  useWorkspace: (_id: string, selector: (w: typeof ui.workspace) => unknown) =>
    selector(ui.workspace),
  useRpc: (contract: { name: string }) => ui.ports.get(contract.name),
}));
vi.mock("../factory-floor-kit.client", () => ({
  createFloorStyles: () => ({
    screen: {},
    pad: {},
    panel: {},
    kicker: {},
    title: {},
    body: {},
    muted: {},
    danger: {},
    row: {},
  }),
  Field: ({
    value,
    onChangeText,
    accessibilityLabel,
    editable,
  }: {
    value: string;
    onChangeText: (s: string) => void;
    accessibilityLabel: string;
    editable: boolean;
  }) =>
    React.createElement("input", {
      "aria-label": accessibilityLabel,
      value,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChangeText(e.target.value),
      disabled: !editable,
    }),
  PrimaryButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
  }) => React.createElement("button", { onClick: onPress, disabled }, label),
  SecondaryButton: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled: boolean;
  }) => React.createElement("button", { onClick: onPress, disabled }, label),
}));
const props = {
  host: { id: "h" },
  workspaceId: "w",
  theme: {},
  layout: { compact: false },
} as unknown as PluginWorkspacePanelProps;
const unavailable = {
  state: "unavailable",
  reason: "runtime_unverified",
  bundleConfigured: true,
  bundleExpectedVersion: "6.5.0",
  runtimeVerified: false,
  version: null,
  capabilities: [],
};
afterEach(() => {
  cleanup();
  ui.ports.clear();
});
function fixture() {
  let verified = false;
  let job: unknown = null;
  const availability = vi.fn(async () =>
    verified
      ? {
          ...unavailable,
          state: "ready",
          reason: "ready",
          runtimeVerified: true,
          version: "6.5.0",
          capabilities: ["static_directory"],
        }
      : unavailable,
  );
  const verify = vi.fn(async () => {
    verified = true;
    job = { jobId: "v", state: "verified", cleanupComplete: true, code: null, report: null };
    return { ok: true, jobId: "v", state: "verifying" };
  });
  const start = vi.fn(async (_input: unknown) => {
    job = { jobId: "a", state: "running", cleanupComplete: false, code: null, report: null };
    return { ok: true, jobId: "a", state: "validating" };
  });
  const get = vi.fn(async () => (job ? { ok: true, job } : { ok: false, code: "not_found" }));
  const cancel = vi.fn(async (_input: unknown) => {
    job = {
      jobId: "a",
      state: "cancelled",
      cleanupComplete: true,
      code: "cancelled",
      report: null,
    };
    return { ok: true, job };
  });
  for (const [name, fn] of Object.entries({
    "factory.rea.availability": availability,
    "factory.rea.verify.request": verify,
    "factory.rea.start": start,
    "factory.rea.get": get,
    "factory.rea.cancel": cancel,
  }))
    ui.ports.set(name, fn);
  return { availability, verify, start, get, cancel };
}
test("actual panel requires explicit Verify and consent, submits captured owner/target, and cancels retained job", async () => {
  const f = fixture();
  render(
    <React.StrictMode>
      <FactoryReaPanel {...props} />
    </React.StrictMode>,
  );
  const verify = screen.getByRole("button", { name: "Verify bundled runtime" });
  await waitFor(() => expect((verify as HTMLButtonElement).disabled).toBe(false));
  const consent = screen.getByRole("checkbox", { name: "Consent to static analysis" });
  expect(consent.getAttribute("aria-checked")).toBe("false");
  expect((consent as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(consent);
  expect(consent.getAttribute("aria-checked")).toBe("false");
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  fireEvent.click(verify);
  await screen.findByText("Bundled runtime verified.");
  const input = screen.getByLabelText("Extracted directory");
  fireEvent.change(input, { target: { value: "src" } });
  const analyze = screen.getByRole("button", { name: "Analyze extracted directory" });
  expect((analyze as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(consent);
  expect(consent.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(consent);
  expect(consent.getAttribute("aria-checked")).toBe("false");
  expect((analyze as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(consent);
  fireEvent.change(input, { target: { value: "other" } });
  expect(consent.getAttribute("aria-checked")).toBe("false");
  fireEvent.change(input, { target: { value: "src" } });
  expect(consent.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(consent);
  expect(consent.getAttribute("aria-checked")).toBe("true");
  await waitFor(() => expect((analyze as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(analyze);
  await waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(consent.getAttribute("aria-checked")).toBe("false"));
  expect(f.start.mock.calls[0][0]).toMatchObject({
    workspaceId: "w",
    cwd: "/owned",
    relativeDirectory: "src",
    consent: true,
  });
  const cancel = screen.getByRole("button", { name: "Cancel analysis" });
  await waitFor(() => expect((cancel as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(cancel);
  await screen.findByText("Analysis cancelled.");
  expect(f.cancel.mock.calls[0][0]).toEqual({ workspaceId: "w", cwd: "/owned", jobId: "a" });
});
test("workspace replacement remounts actual form and clears old target and consent", async () => {
  fixture();
  const view = render(<FactoryReaPanel {...props} />);
  const verify = screen.getByRole("button", { name: "Verify bundled runtime" });
  await waitFor(() => expect((verify as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(verify);
  await screen.findByText("Bundled runtime verified.");
  fireEvent.change(screen.getByLabelText("Extracted directory"), { target: { value: "src" } });
  const consent = screen.getByRole("checkbox", { name: "Consent to static analysis" });
  fireEvent.click(consent);
  expect(consent.getAttribute("aria-checked")).toBe("true");
  view.rerender(<FactoryReaPanel {...props} workspaceId="other" />);
  expect((screen.getByLabelText("Extracted directory") as HTMLInputElement).value).toBe("");
  expect(
    screen
      .getByRole("checkbox", { name: "Consent to static analysis" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(
    (screen.getByRole("button", { name: "Analyze extracted directory" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

test.each(["ready", "partial"] as const)(
  "renders %s reports as labelled untrusted text, without interpreting markup",
  async (state) => {
    const f = fixture();
    const { REA_ARCHIVE_SHA256, SemanticFamilies } = await import("./contracts.shared");
    const statistics = Object.fromEntries(
      [
        "relevant_files",
        "nested_asar_containers",
        "text_bytes_read",
        "invalid_utf8_files",
        "parsed_javascript_files",
        "visited_ast_nodes",
        "findings",
        "modules",
        "parse_failures",
      ].map((k) => [k, 0]),
    );
    const electron = {
      ...Object.fromEntries(
        [
          "browser_windows",
          "explicit_web_preferences",
          "preload_entrypoints",
          "context_bridge_apis",
          "exposed_api_members",
          "sender_validation_observations",
          "utility_processes",
          "resolved_utility_entrypoints",
          "native_addon_bindings",
          "resolved_native_addon_bindings",
        ].map((k) => [k, 0]),
      ),
      ipc: Object.fromEntries(
        [
          "operations",
          "literal_channels",
          "dynamic_channel_operations",
          "renderer_transmissions",
          "renderer_listeners",
          "main_handlers",
          "paired_renderer_transmissions",
          "ambiguous_renderer_transmissions",
          "unpaired_literal_renderer_transmissions",
        ].map((k) => [k, 0]),
      ),
    };
    const report = {
      version: 1,
      jobId: "reported",
      state,
      cleanupComplete: true,
      tool: { package: "rea-agents", version: "6.5.0", archiveSha256: REA_ARCHIVE_SHA256 },
      source: {
        workspaceId: "w",
        label: "src",
        snapshotDigest: "a".repeat(64),
        fileCount: 0,
        bytes: 0,
      },
      evidence: {
        id: `ev_${"a".repeat(64)}`,
        rawOutputSha256: "a".repeat(64),
        artifactSha256: "a".repeat(64),
        inventoryManifestId: `agm_${"a".repeat(64)}`,
      },
      statistics,
      electron,
      coverage: {
        application: { status: "complete", truncated: false, omitted_count: 0, limits: [] },
        semantic: {
          status: "complete",
          truncated: false,
          omitted_nodes: 0,
          omitted_relations: 0,
          limits: [],
          families: SemanticFamilies.map((family) => ({
            family,
            status: "complete",
            retained_relations: 0,
            omitted_relations: 0,
            unknownCount: 0,
          })),
        },
        semanticUnknownCount: 0,
      },
      limitations: ["<script>untrusted observation"],
      omittedLimitations: 0,
      untrustedContent: true,
      staticOnly: true,
    };
    f.get.mockImplementation(async () => ({
      ok: true,
      job: { jobId: "reported", state, cleanupComplete: true, code: null, report },
    }));
    render(<FactoryReaPanel {...props} />);
    await screen.findByText("<script>untrusted observation");
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText("Untrusted static observations · src")).toBeTruthy();
    expect(
      screen.getByText(state === "partial" ? "Partial static report" : "Static report"),
    ).toBeTruthy();
  },
);
