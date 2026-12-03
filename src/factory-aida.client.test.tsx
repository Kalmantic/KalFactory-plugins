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
import type { PluginRepoInsightsResult, PluginTheme } from "@openkals/plugin";
import { FactoryAidaPane } from "./factory-aida.client";
import type { FactoryAidaState } from "./factory-aida.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const theme: PluginTheme = {
  colors: {
    surface0: "#f7f7f2",
    surface1: "#efefe8",
    border: "#e2e2da",
    foreground: "#1b1c19",
    foregroundMuted: "#55574f",
    accent: "#3f6b4a",
    accentForeground: "#ffffff",
    statusDanger: "#a4470f",
    statusSuccess: "#3f6b4a",
    statusWarning: "#80612c",
  },
};

const report: PluginRepoInsightsResult = {
  state: "ready",
  generatedAt: 1_760_000_000_000,
  coverage: {
    sessions: 1,
    scannedRepo: true,
    sources: ["Claude Code"],
    caveat: "",
  },
  readiness: {
    score: 70,
    checks: [
      {
        label: "A change can be verified",
        pass: true,
        note: "2 verification commands, 9 test files",
      },
      { label: "Conventions are written down", pass: false, note: "no CLAUDE.md" },
    ],
  },
  findings: [
    {
      ruleId: "r1",
      lens: "Quality",
      severity: "high",
      title: "Retries without a test",
      recommendation: "Add a focused test",
      costLabel: "~20 min",
    },
  ],
  error: null,
};

const run = FactorySnapshotSchema.parse({
  factoryId: "factory_t1",
  revision: 2,
  status: "running",
  plane: "watch",
  goal: "Build a tiny todo app",
  mode: "greenfield_product",
  deliveryLabel: null,
  watch: {
    routing: { decidedTeam: [], why: "test", ran: [] },
    tasks: [
      {
        id: "station_implementation",
        role: "implementation",
        label: "Kent",
        status: "started",
        provider: "opencode/minimax/MiniMax-M2.7",
        dependsOn: [],
      },
    ],
    spans: [],
  },
});

function pane(props: {
  state?: FactoryAidaState;
  snapshot?: typeof run | null;
  compact?: boolean;
}) {
  const onRefresh = vi.fn();
  render(
    <FactoryAidaPane
      theme={theme}
      compact={props.compact ?? false}
      repository="k/todo"
      state={props.state ?? { kind: "waiting", message: "First source checkpoint pending." }}
      refreshing={false}
      onRefresh={onRefresh}
      snapshot={props.snapshot ?? null}
      controls={
        props.snapshot
          ? [
              {
                stationId: "station_implementation",
                generation: 3,
                provider: "opencode/minimax/MiniMax-M2.7",
              },
            ]
          : undefined
      }
    />,
  );
  return { onRefresh };
}

function tab(id: string) {
  return screen.getByTestId(`factory-inspector-tab-${id}`);
}

test("four icon tabs, each named by its question, and one selected at a time", () => {
  pane({ state: { kind: "report", report } });
  const tabs = within(screen.getByTestId("factory-inspector-tabs")).getAllByRole("tab");
  expect(tabs.map((item) => item.getAttribute("aria-label"))).toEqual([
    "Is the repo ready?",
    "What held agents back",
    "How good are the evals",
    "Model fit",
  ]);
  // Without a run the Inspector opens on the repository.
  expect(tab("repo").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByTestId("factory-inspector-panel-repo").textContent).toContain(
    "Is the repo ready?",
  );
  expect(screen.getByTestId("factory-inspector-row-tests:command").textContent).toContain(
    "A test or build command exists",
  );
  expect(screen.getByTestId("factory-aida-score").textContent).toBe("70");
  expect(screen.getByTestId("factory-aida-checks").textContent).toContain(
    "Conventions are written down",
  );

  fireEvent.click(tab("held"));
  expect(tab("held").getAttribute("aria-selected")).toBe("true");
  expect(tab("repo").getAttribute("aria-selected")).toBe("false");
  expect(screen.queryByTestId("factory-aida-score")).toBeNull();
  expect(screen.getByTestId("factory-aida-findings").textContent).toContain(
    "Retries without a test",
  );

  fireEvent.click(tab("evals"));
  expect(screen.getByTestId("factory-inspector-panel-evals")).toBeTruthy();
  expect(screen.queryByTestId("factory-aida-findings")).toBeNull();

  fireEvent.click(tab("models"));
  expect(screen.getByTestId("factory-inspector-panel-models")).toBeTruthy();
});

test("empty states: each tab says what is not recorded in one quiet line", () => {
  pane({});
  expect(screen.getByTestId("factory-aida-waiting").textContent).toContain(
    "First source checkpoint pending.",
  );
  expect(screen.getByTestId("factory-inspector-gap-start-0").textContent).toBe(
    "Whether a build or dev server starts: not recorded for this run.",
  );
  fireEvent.click(tab("held"));
  expect(screen.getByTestId("factory-aida-empty").textContent).toBe(
    "Findings appear after the repository inspection runs.",
  );
  expect(screen.getByTestId("factory-inspector-section-stations").textContent).toContain(
    "Stations: not recorded for this run.",
  );
  fireEvent.click(tab("evals"));
  expect(screen.getByTestId("factory-inspector-summary").textContent).toBe(
    "Not recorded for this run",
  );
  expect(screen.getByTestId("factory-inspector-section-coverage").textContent).toContain(
    "Requirements and checks: not recorded for this run.",
  );
  fireEvent.click(tab("models"));
  expect(screen.getByTestId("factory-inspector-gap-by-model-0").textContent).toBe(
    "Models used: not recorded for this run.",
  );
});

test("a run opens on What held agents back and keeps the tab across a new inspection", () => {
  const props = {
    theme,
    compact: true,
    repository: "k/todo",
    refreshing: false,
    onRefresh: () => {},
    snapshot: run,
    controls: [
      {
        stationId: "station_implementation",
        generation: 3,
        provider: "opencode/minimax/MiniMax-M2.7",
      },
    ],
  };
  const { rerender } = render(<FactoryAidaPane {...props} state={{ kind: "analyzing" }} />);
  expect(tab("held").getAttribute("aria-selected")).toBe("true");
  expect(
    screen.getByTestId("factory-inspector-row-station:station_implementation").textContent,
  ).toContain("2 retries (3 rounds)");
  fireEvent.click(tab("models"));
  // A finished inspection remounts the report view; the selected tab is kept outside it.
  rerender(<FactoryAidaPane {...props} state={{ kind: "report", report }} />);
  expect(tab("models").getAttribute("aria-selected")).toBe("true");
  // Compact tabs are icons with accessible names; the visible label is for wide layouts.
  expect(tab("models").textContent).not.toContain("Model fit");
  expect(
    screen.getByTestId("factory-inspector-row-models:station:station_implementation").textContent,
  ).toContain("Kent · MiniMax-M2.7");
});
