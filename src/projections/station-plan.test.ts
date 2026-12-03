import { describe, expect, test } from "vitest";
import {
  firstSentence,
  latestTodoPlan,
  planFromChecklist,
  planFromTodoItems,
  projectStationProgress,
  StationPlanSchema,
  stationElapsedMinutes,
  stationProgressLine,
} from "./station-plan.shared";
import { stationChecklistPages } from "../knowledge/station-checklist.shared";
import type { WatchTask } from "./watch-squads.shared";

const maker: WatchTask = {
  id: "station_maker",
  role: "implementation",
  label: "Maker",
  status: "started",
  dependsOn: [],
  instructions:
    "Build the app and tests/ for the current slice. Do not re-plan. Tick the ## Checklist on docs/plan.md as items land.",
};

describe("station plan from the agent's task list", () => {
  test("reads done, current and pending steps, naming the current one by its active form", () => {
    const plan = planFromTodoItems(
      [
        { text: "Design the app shape", completed: true, status: "completed" },
        {
          text: "Write the API tests",
          completed: false,
          status: "in_progress",
          activeForm: "Writing the API tests",
        },
        { text: "Wire the endpoint", completed: false, status: "pending" },
      ],
      "2026-11-12T10:00:00.000Z",
    );
    expect(plan).toEqual({
      source: "agent",
      steps: [
        { text: "Design the app shape", state: "done" },
        { text: "Writing the API tests", state: "current" },
        { text: "Wire the endpoint", state: "pending" },
      ],
      updatedAt: "2026-11-12T10:00:00.000Z",
    });
    expect(StationPlanSchema.safeParse(plan).success).toBe(true);
  });

  test("a Codex plan without status words still counts its completed items", () => {
    const plan = planFromTodoItems(
      [
        { text: "One", completed: true },
        { text: "Two", completed: false },
      ],
      null,
    );
    expect(plan?.steps.map((step) => step.state)).toEqual(["done", "pending"]);
  });

  test("an empty or unreadable list is no plan", () => {
    expect(planFromTodoItems([], null)).toBeNull();
    expect(planFromTodoItems([{ text: "  " }, { nope: 1 }], null)).toBeNull();
    expect(planFromTodoItems("not a list", null)).toBeNull();
  });

  test("the latest todo on a timeline page wins; other items are ignored", () => {
    const plan = latestTodoPlan([
      { timestamp: "t1", item: { type: "todo", items: [{ text: "Old", completed: false }] } },
      { timestamp: "t2", item: { type: "assistant_message", text: "Working on it" } },
      {
        timestamp: "t3",
        item: { type: "todo", items: [{ text: "New", completed: true, status: "completed" }] },
      },
      { timestamp: "t4", item: { type: "tool_call" } },
    ]);
    expect(plan).toEqual({
      source: "agent",
      steps: [{ text: "New", state: "done" }],
      updatedAt: "t3",
    });
    expect(latestTodoPlan([{ timestamp: "t", item: { type: "user_message" } }])).toBeNull();
  });
});

describe("station plan from its checklist page", () => {
  const pages = stationChecklistPages({ role: "discovery", stationId: "station_discovery" });

  test("reads only the rows this station owns, ticked or not", () => {
    const disk: Record<string, string> = {
      "docs/requirements.md": [
        "# Requirements",
        "",
        "## Checklist",
        "",
        "- [x] Name audience, jobs, constraints, and outcomes for the Factory goal",
        "- [ ] Keep attached start-file jobs if they already exist",
        "- [ ] A row someone else added",
        "",
      ].join("\n"),
    };
    const plan = planFromChecklist(pages, (relative) => disk[relative] ?? null);
    expect(plan).toEqual({
      source: "checklist",
      page: "docs/requirements.md",
      steps: [
        {
          text: "Name audience, jobs, constraints, and outcomes for the Factory goal",
          state: "done",
        },
        { text: "Keep attached start-file jobs if they already exist", state: "pending" },
      ],
      updatedAt: null,
    });
  });

  test("a page with no checklist yet is no plan", () => {
    expect(planFromChecklist(pages, () => "# Requirements\n\nJust prose.\n")).toBeNull();
    expect(planFromChecklist(pages, () => null)).toBeNull();
  });
});

describe("station progress projection", () => {
  const spans = [
    {
      id: "s1",
      stationId: "station_maker",
      label: "Maker",
      startedAt: "2026-11-12T10:00:00.000Z",
      endedAt: "2026-11-12T10:10:00.000Z",
    },
    {
      id: "s2",
      stationId: "station_maker",
      label: "Maker",
      startedAt: "2026-11-12T10:20:00.000Z",
      endedAt: null,
    },
    {
      id: "s3",
      stationId: "station_checker",
      label: "Checker",
      startedAt: "2026-11-12T10:00:00.000Z",
      endedAt: null,
    },
  ];
  const now = Date.parse("2026-11-12T10:25:00.000Z");

  test("goal, plan, progress and working time for a live station", () => {
    const progress = projectStationProgress({
      task: maker,
      spans,
      now,
      plan: {
        source: "agent",
        steps: [
          { text: "Design", state: "done" },
          { text: "Writing the API tests", state: "current" },
          { text: "Wire", state: "pending" },
        ],
        updatedAt: null,
      },
    });
    expect(progress.goal).toEqual({
      heading: "Implementation goal",
      summary: "Build the app and tests/ for the current slice.",
      full: "Build the app and tests/ for the current slice. Do not re-plan.",
    });
    expect(progress.progress).toEqual({ done: 1, total: 3, current: "Writing the API tests" });
    expect(progress.elapsedMinutes).toBe(15);
    expect(stationProgressLine(progress.progress)).toBe("1 of 3 · Writing the API tests");
  });

  test("no plan says nothing: no steps, no count, no line", () => {
    const progress = projectStationProgress({ task: maker, spans: [], now, plan: null });
    expect(progress.plan).toBeNull();
    expect(progress.progress).toBeNull();
    expect(progress.elapsedMinutes).toBeNull();
    expect(stationProgressLine(progress.progress)).toBeNull();
  });

  test("a finished station has no step in progress, and its open span is not working time", () => {
    const done = { ...maker, status: "completed" as const };
    const progress = projectStationProgress({
      task: done,
      spans,
      now,
      plan: {
        source: "agent",
        steps: [
          { text: "Design", state: "done" },
          { text: "Wire", state: "current" },
        ],
        updatedAt: null,
      },
    });
    expect(progress.plan?.steps.map((step) => step.state)).toEqual(["done", "pending"]);
    expect(progress.progress).toEqual({ done: 1, total: 2, current: null });
    expect(stationProgressLine(progress.progress)).toBe("1 of 2");
    expect(progress.elapsedMinutes).toBe(10);
    expect(stationElapsedMinutes(spans, "station_checker", "failed", now)).toBeNull();
  });

  test("the goal summary is the charge's first sentence, capped", () => {
    expect(firstSentence("One thing. Then another.")).toBe("One thing.");
    expect(firstSentence("x".repeat(200), 20)).toBe(`${"x".repeat(19)}…`);
  });
});
