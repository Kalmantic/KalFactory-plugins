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
import type { PluginTheme } from "@openkals/plugin";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type { FactoryRunReport } from "./projections/run-report.shared";
import { VerificationReadingPane } from "./factory-verification-reading.client";

const rpc = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@openkals/plugin", () => ({ useRpc: () => rpc.read }));
vi.mock("./factory-floor-kit.client", () => ({
  QuietLinkButton: ({
    label,
    onPress,
    expanded,
    testID,
  }: {
    label: string;
    onPress: () => void;
    expanded?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { onClick: onPress, "aria-expanded": expanded, "data-testid": testID },
      label,
    ),
}));
vi.mock("react-native", () => {
  const primitive =
    (tag: string) =>
    (props: {
      children?: React.ReactNode;
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityState?: { expanded?: boolean; selected?: boolean };
      onPress?: () => void;
      testID?: string;
    }) =>
      React.createElement(
        tag,
        {
          "aria-label": props.accessibilityLabel,
          "aria-expanded": props.accessibilityState?.expanded,
          "aria-selected": props.accessibilityState?.selected,
          "data-testid": props.testID,
          role: props.accessibilityRole === "image" ? "img" : props.accessibilityRole,
          onClick: props.onPress,
        },
        props.children,
      );
  return {
    View: primitive("div"),
    ScrollView: primitive("div"),
    Text: primitive("span"),
    Pressable: primitive("button"),
    Image: ({
      accessibilityLabel,
      source,
    }: {
      accessibilityLabel: string;
      source: { uri: string };
    }) => React.createElement("img", { "aria-label": accessibilityLabel, src: source.uri }),
  };
});

const theme = {
  typography: {
    uiFamily: "Shared preference",
    dataFamily: "Shared data",
    displayFamily: "Shared display",
    baseSize: 17,
  },
  colors: {
    foreground: "#121212",
    foregroundMuted: "#777777",
    surface0: "#ffffff",
    surface1: "#eeeeee",
    border: "#dddddd",
    statusSuccess: "#228844",
    statusDanger: "#bb3311",
    statusWarning: "#997700",
  },
} as unknown as PluginTheme;
const styles = {} as FloorStyles;

function report(): FactoryRunReport {
  return {
    chains: [
      {
        id: "checker",
        label: "Integrated product",
        makerName: "Maker",
        makerProvider: "claude/opus",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.5",
        bindingEvidence: "resolved",
        independence: "independent",
        verdict: "accept",
        bounceCount: 1,
        excerpt: "Accepted after the filter repair.",
      },
    ],
    catches: [
      {
        gate: "Integrated product",
        makerName: "Maker",
        makerProvider: "claude/opus",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.5",
        bindingEvidence: "resolved",
        summary: "Filter export originally missed the selected account.",
        outcome: "bounce",
      },
    ],
    catchCount: 1,
    verified: [],
    pending: [],
    humanCounterfactual: "Not measured.",
    visual: [
      {
        id: "wide",
        title: "Desktop screenshot",
        status: "verified",
        detail: "Recorded wide viewport matches the approved flow.",
        path: "artifacts/wide.png",
      },
      {
        id: "compact",
        title: "Compact viewport",
        status: "skipped",
        detail: "No compact browser was available.",
        path: null,
      },
      {
        id: "health",
        title: "App readiness",
        status: "failed",
        detail: "The recorded health path returned 404.",
        path: null,
      },
    ],
    docs: [],
    runSteps: [],
    deploySteps: [],
  };
}

const knowledge = {
  requirementTitle: "Filtered export",
  requirementBody: "Export the filtered ledger.",
  proofLabel: "Pending",
  proofDetail: "",
  nextDecisionTitle: "Review",
  nextDecisionDetail: "",
  nextDecisionTarget: "verification",
  insights: [],
  outcomes: [
    {
      id: "export.filtered",
      statement: "The download holds only rows matching the active filters",
    },
    { id: "export.complete", statement: "The download holds every matching row, not one page" },
  ],
  wiki: [
    {
      id: "tests",
      title: "Test cases",
      status: "ready",
      summary: "",
      blocks: [
        {
          heading: "export.filtered — Filtered rows",
          body: "Given an account filter, when you export, then only that account's rows download.",
          path: "wiki/test-cases.md",
        },
        {
          heading: "export.complete — Every row",
          body: "Given 300 matching rows, when you export, then all 300 download.",
          path: "wiki/test-cases.md",
        },
      ],
    },
  ],
} as unknown as FactorySnapshot["knowledge"];

function snapshot(
  mode: "pull_request" | "greenfield_product" = "pull_request",
  overrides: Partial<FactorySnapshot> = {},
): FactorySnapshot {
  return {
    factoryId: "factory_reading",
    mode,
    runReport: report(),
    ...overrides,
  } as FactorySnapshot;
}
function setup(value: FactorySnapshot | null = snapshot()) {
  const onOpenWiki = vi.fn();
  const props = {
    theme,
    styles,
    compact: false,
    snapshot: value,
    busy: false,
    cwd: "/tmp/review",
    onOpenWiki,
    actions: React.createElement("button", null, "Run app"),
  };
  return { ...render(React.createElement(VerificationReadingPane, props)), props, onOpenWiki };
}

/** The checks-only report, now with requirements: the catch names the filtered outcome. */
function withRequirements(): FactorySnapshot {
  const recorded = report();
  recorded.chains[0] = {
    ...recorded.chains[0]!,
    acceptedOutcomeIds: ["export.complete"],
  };
  recorded.catches = [
    {
      ...recorded.catches[0]!,
      summary: "export.filtered — Filtered rows: the export ignored the account filter.",
      outcome: "exhausted",
    },
  ];
  recorded.visual.push({
    id: "look",
    title: "Real product look (layout, CSS, and graphics)",
    status: "verified",
    detail: "Layout and graphics match a finished product.",
    path: null,
  });
  recorded.docs = [
    {
      id: "readme",
      title: "README",
      status: "verified",
      detail: "README found.",
      path: "README.md",
    },
  ];
  return snapshot("greenfield_product", { knowledge, runReport: recorded });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test.each(["pull_request", "greenfield_product"] as const)(
  "%s places actions first and leads with a verdict that counts checks",
  (mode) => {
    const { container, onOpenWiki } = setup(snapshot(mode));
    expect(container.querySelector("button")?.textContent).toBe("Run app");
    expect(screen.getByTestId("factory-verification-verdict").textContent).toBe(
      "2 of 4 checks passed · 1 failed · 1 without a result",
    );
    // The failed check opens first, with what it recorded.
    expect(
      screen
        .getByRole("button", { name: "The app starts and answers its health check — Failed" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByText("The recorded health path returned 404.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Game Plan in Wiki" }));
    expect(onOpenWiki).toHaveBeenCalledOnce();
  },
);

test("requirements lead, in the brief's words, and open to how each was checked", () => {
  setup(withRequirements());
  expect(screen.getByTestId("factory-verification-verdict").textContent).toBe(
    "1 of 2 requirements verified · 1 failed · 1 check failed",
  );
  const failed = screen.getByRole("button", {
    name: "The download holds only rows matching the active filters — Failed",
  });
  expect(failed.getAttribute("aria-expanded")).toBe("true");
  const row = screen.getByTestId("factory-verification-requirement-export.filtered");
  expect(row.textContent).toContain("How it is tested");
  expect(row.textContent).toContain("only that account's rows download");
  expect(row.textContent).toContain("Independent review by the Checker");
  expect(row.textContent).toContain("Not fixed: The export ignored the account filter.");
  expect(screen.queryByText(/^export\.filtered$/)).toBeNull();
  expect(
    screen
      .getByRole("button", {
        name: "The download holds every matching row, not one page — Verified",
      })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

test("documentation is a separate group and is not counted", () => {
  setup(withRequirements());
  const docs = screen.getByTestId("factory-verification-documentation");
  expect(docs.textContent).toContain("README");
  expect(docs.textContent).toContain("1 of 1 present · not counted as checks");
  expect(screen.getByTestId("factory-verification-host-summary").textContent).toBe(
    "2 of 4 checks passed",
  );
});

test("who ran each review stays closed and reads in plain words", () => {
  setup();
  const details = screen.getByRole("button", { name: "Maker and Checker details" });
  expect(details.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByTestId("factory-verification-pair-checker")).toBeNull();
  expect(document.body.textContent).not.toMatch(/binding|→/);
  fireEvent.click(details);
  const pair = screen.getByTestId("factory-verification-pair-checker");
  expect(pair.textContent).toContain("Built by Maker on Opus. Checked by Checker on GPT-5.5.");
  expect(pair.textContent).toContain("Different model families, so the check is independent.");
  expect(screen.getByTestId("factory-verification-finding-checker").textContent).toContain(
    "Filter export originally missed the selected account.",
  );
  expect(pair.textContent).toContain("Sent back once, then accepted.");
});

test("reads a screenshot only when opened, then shows actual captured bytes", async () => {
  rpc.read.mockResolvedValue({ ok: true, uri: "data:image/png;base64,YWJj" });
  setup();
  expect(rpc.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Desktop screenshot — Passed" }));
  await act(async () => {});
  expect(rpc.read).toHaveBeenCalledExactlyOnceWith({
    cwd: "/tmp/review",
    path: "artifacts/wide.png",
  });
  expect(screen.getByRole("img", { name: "Desktop screenshot" }).getAttribute("src")).toBe(
    "data:image/png;base64,YWJj",
  );
});

test("switching Factory rejects a previous screenshot response", async () => {
  let finish: ((value: { ok: boolean; uri: string }) => void) | undefined;
  rpc.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = setup();
  fireEvent.click(screen.getByRole("button", { name: "Desktop screenshot — Passed" }));
  view.rerender(
    React.createElement(VerificationReadingPane, {
      ...view.props,
      snapshot: snapshot("greenfield_product", { factoryId: "factory_changed" }),
      cwd: "/tmp/another",
    }),
  );
  await act(async () => {
    finish?.({ ok: true, uri: "data:image/png;base64,b2xk" });
  });
  expect(screen.queryByRole("img", { name: "Desktop screenshot" })).toBeNull();
});

test("an unavailable image retains its recorded status and explains loading failure", async () => {
  rpc.read.mockRejectedValue(new Error("offline"));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Desktop screenshot — Passed" }));
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).toContain("Could not load the recorded screenshot");
  expect(screen.queryByRole("img", { name: "Desktop screenshot" })).toBeNull();
});

test("missing reports say what is not recorded instead of sample successes", () => {
  setup(null);
  expect(screen.getByTestId("factory-verification-empty-state").textContent).toContain(
    "No verification results yet",
  );
  expect(screen.queryByTestId("factory-verification-host-summary")).toBeNull();
  expect(screen.getByTestId("factory-verification-evidence-missing:report").textContent).toBe(
    "No checks have been recorded for this run yet.",
  );
  expect(screen.getByTestId("factory-verification-evidence-missing:wiki")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

test("a receipt recorded twice is shown twice and counted once, at its worst state", async () => {
  rpc.read.mockResolvedValue({ ok: false, uri: null });
  const recorded = report();
  const repeated = recorded.visual[0]!;
  recorded.visual = [repeated, { ...repeated, title: "Repeated desktop receipt" }];
  recorded.docs = [
    {
      ...repeated,
      title: "Conflicting desktop receipt",
      status: "failed",
      detail: "The retained receipt also records a failure.",
    },
  ];
  setup(snapshot("pull_request", { runReport: recorded }));
  await act(async () => {});
  expect(screen.getByTestId("factory-verification-host-summary").textContent).toBe(
    "1 of 2 checks passed",
  );
  expect(screen.getByRole("button", { name: "Desktop screenshot — Passed" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Repeated desktop receipt — Passed" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Conflicting desktop receipt — Failed" })).toBeTruthy();
});
