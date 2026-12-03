// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import { BriefReadingPane } from "./factory-brief-reading.client";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

const openURL = vi.hoisted(() => vi.fn(async (_url: string) => undefined));

vi.mock("react-native", () => {
  const element =
    (tag: string) =>
    (props: {
      children?: React.ReactNode;
      style?: unknown;
      testID?: string;
      accessibilityLabel?: string;
      accessibilityRole?: string;
    }) =>
      React.createElement(
        tag,
        {
          "data-testid": props.testID,
          "data-style": JSON.stringify(props.style),
          "aria-label": props.accessibilityLabel,
          role: props.accessibilityRole === "header" ? "heading" : props.accessibilityRole,
        },
        props.children,
      );
  const Pressable = (props: {
    children?: React.ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { selected?: boolean };
    onPress?: () => void;
  }) =>
    React.createElement(
      "button",
      {
        "data-testid": props.testID,
        "aria-label": props.accessibilityLabel,
        "aria-selected": props.accessibilityState?.selected,
        role: props.accessibilityRole,
        onClick: props.onPress,
      },
      props.children,
    );
  return {
    ScrollView: element("div"),
    View: element("div"),
    Text: element("span"),
    Pressable,
    Linking: { openURL },
  };
});
vi.mock("./factory-floor-kit.client", () => {
  const button = (props: {
    label: string;
    detail?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    expanded?: boolean;
    onPress: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel ?? props.label,
        "aria-expanded": props.expanded,
        "data-testid": props.testID,
        disabled: props.disabled,
        onClick: props.onPress,
      },
      props.label,
    );
  return { PrimaryButton: button, QuietLinkButton: button };
});

const theme: PluginTheme = {
  colors: {
    surface0: "#fff",
    surface1: "#eee",
    border: "#ddd",
    foreground: "#111",
    foregroundMuted: "#666",
    accent: "#123",
    accentForeground: "#fff",
    statusDanger: "#900",
    statusSuccess: "#090",
  },
  typography: {
    uiFamily: "User configured UI",
    dataFamily: "User configured data",
    displayFamily: "User configured display",
    baseSize: 14,
  },
};

const BRIEF = `# Factory brief

## Outcome

A dispatch board for a small courier team. It replaces the shared spreadsheet.

## Audience and jobs

- **Dispatcher** — assigns pickups — sees every open job on one board
- **Driver** — works through the day's stops — gets one ordered route

## Scope

One board.

## Acceptance criteria

- **assign_job** — A dispatcher can assign a pickup.
`;

function snapshot(
  mode: FactorySnapshot["mode"],
  overrides: Partial<FactorySnapshot> = {},
): FactorySnapshot {
  return {
    factoryId: "factory_brief_render",
    revision: 1,
    status: "running",
    plane: "brief",
    goal: BRIEF,
    mode,
    deliveryLabel: null,
    watch: {
      tasks: [
        { id: "a", role: "build", label: "Board", status: "completed", dependsOn: [] },
        { id: "b", role: "review", label: "Check", status: "started", dependsOn: ["a"] },
      ],
      spans: [],
      routing: { decidedTeam: [], ran: [], why: "Recorded plan" },
    },
    knowledge: {
      requirementTitle: "A recorded project",
      requirementBody: "Short summary",
      proofLabel: "Pending",
      proofDetail: "No proof recorded",
      nextDecisionTitle: "Review the Game Plan",
      nextDecisionDetail: "Confirm before continuing",
      nextDecisionTarget: "wiki",
      insights: ["1 of 2 Agent Squad stations done.", "Last built Board."],
      designVsShipped: null,
      outcomes: [
        { id: "assign_job", statement: "A dispatcher can assign a pickup." },
        { id: "see_route", statement: "A driver sees today's stops." },
      ],
      links: [
        { id: "repository", label: "Project repository", url: "https://github.com/acme/board" },
        { id: "linear:OPS-1", label: "Linear OPS-1", url: "https://linear.app/acme/issue/OPS-1" },
      ],
      wiki: [
        {
          id: "gamePlan",
          title: "Game Plan",
          status: "ready",
          summary: "Recorded",
          blocks: [{ heading: "Game Plan", body: BRIEF, path: "docs/brief.md" }],
        },
        {
          id: "design",
          title: "Recipe",
          status: "ready",
          summary: "Recorded",
          blocks: [
            {
              heading: "Recorded assumptions",
              body: "A scope assumption that still needs confirmation",
              path: "docs/design.md",
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function pane(
  props: Partial<React.ComponentProps<typeof BriefReadingPane>> & {
    snapshot: FactorySnapshot | null;
  },
) {
  const onContinue = vi.fn();
  render(
    React.createElement(BriefReadingPane, {
      platform: "ios",
      theme,
      styles: {} as FloorStyles,
      compact: false,
      busy: false,
      onContinue,
      ...props,
    }),
  );
  return onContinue;
}

afterEach(() => {
  cleanup();
  openURL.mockClear();
});

test.each([
  ["wide", false],
  ["compact", true],
] as const)("a product run opens on its Overview, in order, at %s width", (_width, compact) => {
  pane({ snapshot: snapshot("greenfield_product"), compact, factoryName: "Dispatch board" });
  expect(
    screen.getAllByRole("tab").map((tab) => [tab.textContent, tab.getAttribute("aria-selected")]),
  ).toEqual(
    // A phone shows the short names, so the four tabs and the next action share one row.
    compact
      ? [
          ["Overview", "true"],
          ["Plan", "false"],
          ["Done", "false"],
          ["Brief", "false"],
        ]
      : [
          ["Overview", "true"],
          ["Project plan", "false"],
          ["What defines done", "false"],
          ["Full brief", "false"],
        ],
  );
  // The full name stays the tab's accessible name at every width.
  expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
    "Overview",
    "Project plan",
    "What defines done",
    "Full brief",
  ]);
  expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "What is being built",
    "Dispatch board",
    "Who it is for",
    "How it helps each actor",
    "Links",
  ]);
  expect(screen.getByTestId("factory-brief-summary").textContent).toBe(
    "A dispatch board for a small courier team. It replaces the shared spreadsheet.",
  );
  expect(screen.getByTestId("factory-brief-status").textContent).toBe("Running");
  expect(screen.getByTestId("factory-brief-personas").textContent).toBe("DDispatcherDDriver");
  const actors = within(screen.getByTestId("factory-brief-actors"));
  expect(actors.getByText("Sees every open job on one board")).not.toBeNull();
  expect(actors.getByText("Works through the day's stops")).not.toBeNull();
  // The table's column heads appear once when wide; compact repeats the two labels per actor.
  expect(actors.queryAllByText("Their job")).toHaveLength(compact ? 2 : 1);
  expect(actors.queryAllByText("Actor")).toHaveLength(compact ? 0 : 1);
  expect(screen.queryByTestId("factory-brief-plan")).toBeNull();
  expect(screen.queryByTestId("factory-brief-done")).toBeNull();
});

test("the project plan is the customer's deliverables, with the stations last and quiet", () => {
  pane({ snapshot: snapshot("greenfield_product"), factoryName: "Dispatch board" });
  fireEvent.click(screen.getByTestId("factory-brief-tab-plan"));
  expect(screen.getByTestId("factory-brief-tab-plan").getAttribute("aria-selected")).toBe("true");
  const plan = within(screen.getByTestId("factory-brief-plan"));
  expect(screen.getByTestId("factory-brief-plan-progress").textContent).toBe(
    "0 of 2 deliverables verified",
  );
  expect(plan.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "Minimum lovable product",
    "How the run works",
    "Who works on it",
  ]);
  const phase = within(screen.getByTestId("factory-brief-phase-mlp"));
  expect(phase.getByText("A dispatcher can assign a pickup.")).not.toBeNull();
  expect(phase.getAllByText("In progress")).toHaveLength(2);
  expect(phase.getByText("Owned by Board · Checked by Check")).not.toBeNull();
  // No station bar: the stations are a short list under the plan.
  expect(plan.queryByRole("progressbar")).toBeNull();
  const team = within(screen.getByTestId("factory-brief-team"));
  expect(team.getByText("Done")).not.toBeNull();
  expect(team.getByText("Working")).not.toBeNull();
  expect(screen.queryByTestId("factory-brief-overview")).toBeNull();
});

test("a written Delivery plan shows its phases, owners and how the run works", () => {
  const goal = BRIEF.replace(
    "## Scope",
    "## Delivery plan\n\n### Minimum lovable product\n\nOne board.\n\n- Assign a pickup in two actions — owner: Board\n- A driver's route for today — owner: Route\n\n### Later\n\n- Live tracking — owner: Route\n\n### How the run works\n\nBoard builds it and Check checks it.\n\n## Scope",
  );
  pane({ snapshot: snapshot("greenfield_product", { goal }) });
  fireEvent.click(screen.getByTestId("factory-brief-tab-plan"));
  const plan = within(screen.getByTestId("factory-brief-plan"));
  expect(plan.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "Minimum lovable product",
    "Later",
    "How the run works",
    "Who works on it",
  ]);
  expect(plan.getByText("Assign a pickup in two actions")).not.toBeNull();
  expect(plan.getAllByText("Route")).toHaveLength(1);
  expect(plan.getByText("Owned by Route")).not.toBeNull();
  expect(screen.getByTestId("factory-brief-how-it-runs").textContent).toBe(
    "Board builds it and Check checks it.",
  );
  const text = screen.getByTestId("factory-brief-reading").textContent ?? "";
  expect(text).not.toMatch(/##|\*\*|owner:/);
});

test("what defines done keeps the ring and the checklist", () => {
  pane({ snapshot: snapshot("greenfield_product") });
  fireEvent.click(screen.getByTestId("factory-brief-tab-done"));
  const done = within(screen.getByTestId("factory-brief-done"));
  expect(done.getByRole("progressbar").getAttribute("aria-label")).toBe("0 of 2 verified");
  expect(done.getByText("A driver sees today's stops.")).not.toBeNull();
  expect(done.getAllByText("Open")).toHaveLength(2);
});

test("nothing is said twice and no Markdown or bookkeeping reaches the reader", () => {
  pane({ snapshot: snapshot("greenfield_product"), factoryName: "Dispatch board" });
  for (const tab of ["overview", "plan", "done"]) {
    fireEvent.click(screen.getByTestId(`factory-brief-tab-${tab}`));
    const text = screen.getByTestId("factory-brief-reading").textContent ?? "";
    expect(text.split("A dispatch board for a small courier team.").length).toBeLessThanOrEqual(2);
    expect(text).not.toMatch(/##|\*\*|- \*/);
    for (const gone of [
      "Planning sources",
      "Recorded planning sections",
      "Not recorded",
      "Open continuation items",
      "Also open",
      "Recorded context",
      "Agent Squad stations done",
      "stations done",
      "Last built",
      "Next step",
    ]) {
      expect(text).not.toContain(gone);
    }
  }
  expect(screen.queryByTestId("factory-brief-detail")).toBeNull();
});

test("a pull-request run with no audience shows what changes and links on its Overview", () => {
  const goal =
    "# Pull request brief\n\n## Outcome\n\nReview and complete PR #39: export the ledger.\n\n## Audience and jobs\n\nDerive from the PR and repository.\n";
  pane({ snapshot: snapshot("pull_request", { goal }), factoryName: "Ledger · PR #39" });
  expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "What changes",
    "Ledger · PR #39",
    "Links",
  ]);
  expect(screen.queryByTestId("factory-brief-personas")).toBeNull();
  expect(screen.queryByTestId("factory-brief-actors")).toBeNull();
  fireEvent.click(screen.getByTestId("factory-brief-tab-plan"));
  expect(
    within(screen.getByTestId("factory-brief-phase-mlp")).getByText("This pull request"),
  ).not.toBeNull();
});

test("a free-prose audience is formatted text under Who it is for, with no table", () => {
  const goal =
    "# Factory brief\n\n## Outcome\n\nCount reps.\n\n## Audience and jobs\n\n- **Audience:** one person at the gym.\n  - Hands busy.\n";
  pane({ snapshot: snapshot("greenfield_product", { goal }) });
  const audience = screen.getByTestId("factory-brief-audience");
  expect(audience.textContent).toContain("Audience: one person at the gym.");
  expect(audience.textContent).toContain("Hands busy.");
  expect(audience.textContent).not.toMatch(/\*\*|- /);
  expect(screen.queryByTestId("factory-brief-actors")).toBeNull();
  expect(screen.queryByText("How it helps each actor")).toBeNull();
});

test.each(["pull_request", "greenfield_product"] as const)(
  "%s top action uses its actual target before the reading content",
  (mode) => {
    const onContinue = pane({ snapshot: snapshot(mode), compact: mode === "pull_request" });
    const action = screen.getByTestId("factory-brief-next-action");
    expect(action.getAttribute("aria-label")).toBe("Open Wiki: Review the Game Plan");
    expect(
      action.compareDocumentPosition(screen.getByTestId("factory-brief-overview")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    fireEvent.click(action);
    expect(onContinue).toHaveBeenCalledExactlyOnceWith("wiki");
  },
);

test("the plan and done links open their Wiki pages, and outside links open their address", () => {
  const plan = {
    id: "plan" as const,
    title: "Project plan",
    status: "ready" as const,
    summary: "Recorded",
    blocks: [{ heading: "Plan", body: "1. Board", path: "docs/plan.md" }],
  };
  const tests = {
    id: "tests" as const,
    title: "Test cases",
    status: "ready" as const,
    summary: "Recorded",
    blocks: [{ heading: "assign_job", body: "- Then", path: "docs/test-cases.md" }],
  };
  const current = snapshot("greenfield_product");
  current.knowledge = { ...current.knowledge!, wiki: [...current.knowledge!.wiki, plan, tests] };
  const onContinue = pane({ snapshot: current });
  fireEvent.click(screen.getByTestId("factory-brief-tab-plan"));
  fireEvent.click(screen.getByTestId("factory-brief-open-plan"));
  fireEvent.click(screen.getByTestId("factory-brief-tab-done"));
  fireEvent.click(screen.getByTestId("factory-brief-open-done"));
  expect(onContinue.mock.calls).toEqual([
    ["wiki", "plan"],
    ["wiki", "tests"],
  ]);
  fireEvent.click(screen.getByTestId("factory-brief-tab-overview"));
  const links = within(screen.getByTestId("factory-brief-links")).getAllByRole("button");
  expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
    "Project repository: github.com/acme/board",
    "Linear OPS-1: linear.app/acme/issue/OPS-1",
  ]);
  fireEvent.click(links[1]!);
  expect(openURL).toHaveBeenCalledExactlyOnceWith("https://linear.app/acme/issue/OPS-1");
});

test("the Full brief tab holds the full request and supporting documents without starting work", () => {
  const current = snapshot("greenfield_product");
  const onContinue = pane({ snapshot: current });
  expect(screen.queryByTestId("factory-brief-detail-toggle")).toBeNull();
  expect(screen.queryByText("A scope assumption that still needs confirmation")).toBeNull();
  expect(screen.queryByText("One board.")).toBeNull();
  fireEvent.click(screen.getByTestId("factory-brief-tab-full"));
  const original = screen.getByTestId("factory-brief-original-content").textContent ?? "";
  for (const part of ["Outcome", "Scope", "One board.", "Acceptance criteria"]) {
    expect(original).toContain(part);
  }
  expect(original).not.toContain("# Factory brief");
  expect(screen.getByText("A scope assumption that still needs confirmation")).not.toBeNull();
  // The published Game Plan is the request itself, so it is not printed a second time.
  expect(screen.queryByText("Game Plan")).toBeNull();
  expect(screen.getAllByText("One board.")).toHaveLength(1);
  fireEvent.click(screen.getByTestId("factory-brief-tab-overview"));
  expect(screen.queryByTestId("factory-brief-detail")).toBeNull();
  expect(onContinue).not.toHaveBeenCalled();
  expect(openURL).not.toHaveBeenCalled();
});

test("busy blocks the next action, and a missing snapshot says so on each tab", () => {
  const onContinue = pane({ snapshot: null, compact: true, busy: true });
  const action = screen.getByTestId("factory-brief-next-action") as HTMLButtonElement;
  expect(action.disabled).toBe(true);
  fireEvent.click(action);
  expect(onContinue).not.toHaveBeenCalled();
  expect(screen.getByText("No project requirement recorded yet")).not.toBeNull();
  expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "What is being built",
    "What should we build?",
  ]);
  for (const [tab, line] of [
    ["plan", "No delivery plan recorded yet."],
    ["done", "No done checklist recorded yet."],
    ["full", "No brief recorded yet."],
  ] as const) {
    fireEvent.click(screen.getByTestId(`factory-brief-tab-${tab}`));
    expect(screen.getByTestId("factory-brief-empty").textContent).toBe(line);
  }
});

test("hero size scales from the common font setting while retaining supplied text styles", () => {
  const scaled = { ...theme, typography: { ...theme.typography!, baseSize: 21 } };
  pane({
    snapshot: snapshot("greenfield_product"),
    theme: scaled,
    styles: { headline: { fontFamily: "Configured shared face" } } as FloorStyles,
    factoryName: "A recorded project",
  });
  const headingStyles = JSON.parse(
    screen.getByText("A recorded project").getAttribute("data-style")!,
  );
  expect(headingStyles[0].fontFamily).toBe("Configured shared face");
  expect(headingStyles[1].fontSize).toBe(48);
});
