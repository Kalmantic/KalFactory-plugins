import { describe, expect, test } from "vitest";
import { FactoryPlanSchema, StationAssignmentSchema } from "../contracts.shared";
import { emptyReceipts } from "./floor-overlay.shared";
import {
  briefHero,
  briefInsights,
  briefStats,
  factoryBrief,
  shortBriefTitle,
} from "./factory-brief.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { buildRunReport } from "./run-report.shared";
import { knowledgeInput } from "./factory-knowledge.server";
import { watchHeaderPresentation } from "./watch-squads.shared";

const emptyKnowledgeDisk = {
  intent: null,
  experience: null,
  approach: null,
  architecture: null,
  architectureReview: null,
  productFiles: [],
  evidencePresent: [],
  wikiDocs: [],
};

function station(role: string, provider: string, reviewsOutput: string | null = null) {
  const slug = role.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replace(/^_/, "");
  return StationAssignmentSchema.parse({
    stationId: `station_${slug}`,
    role,
    skillId: role,
    authority: reviewsOutput ? "verify" : "write",
    provider,
    independenceClass: provider.startsWith("claude") ? "anthropic-claude" : "openai-codex",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput,
  });
}

const plan = FactoryPlanSchema.parse({
  revision: 1,
  resolvedAssurance: "independent",
  stations: [
    station("architecture", "codex/gpt-5.4"),
    station("architectureReview", "claude/opus", "architecture"),
    station("integration", "codex/gpt-5.4"),
    station("checking", "claude/opus", "integration"),
  ],
});

function snapshot(overrides: Partial<FactorySnapshot> = {}): FactorySnapshot {
  return {
    factoryId: "factory_brief01",
    revision: 1,
    status: "running",
    plane: "watch",
    goal: "Build a fashion boutique.\nKeep checkout local.",
    mode: "greenfield_product",
    deliveryLabel: null,
    pendingDecision: null,
    receipts: emptyReceipts(),
    runnable: null,
    previewUrl: null,
    error: null,
    activeStationId: null,
    steerTarget: null,
    watch: {
      routing: { decidedTeam: [], why: "test", ran: [] },
      tasks: [
        {
          id: "station_governor",
          role: "governor",
          label: "PM Maya",
          status: "completed",
          dependsOn: [],
        },
        {
          id: "station_architecture",
          role: "architecture",
          label: "Architect Owen",
          status: "completed",
          dependsOn: [],
        },
        {
          id: "station_integration",
          role: "integration",
          label: "Integrator Kim",
          status: "started",
          dependsOn: ["station_architecture"],
        },
      ],
      spans: [
        {
          id: "span_architecture",
          stationId: "station_architecture",
          label: "Architect Owen",
          startedAt: "2026-08-24T10:00:00.000Z",
          endedAt: "2026-08-24T10:05:00.000Z",
        },
      ],
    },
    ...overrides,
  };
}

describe("factoryBrief", () => {
  test("expanding requirements retains the full goal even when knowledge has a clipped summary", () => {
    const goal = "Preserve every user requirement. ".repeat(30);
    const brief = factoryBrief(
      snapshot({
        goal,
        knowledge: {
          requirementTitle: "User requirements",
          requirementBody: "A clipped summary…",
          proofLabel: "Pending",
          proofDetail: "Review pending",
          nextDecisionTitle: "Review",
          nextDecisionDetail: "Review pending",
          nextDecisionTarget: "verification",
          insights: [],
          designVsShipped: null,
          wiki: [],
        },
      }),
    );
    expect(brief.requirementBody).toBe(goal.trim());
  });
  test("keeps the heading short without discarding the requirement body", () => {
    const goal =
      "Build an accessible habit tracker called Little Wins. Users can add habits, mark them done, reset today, and keep history.";
    const brief = factoryBrief(snapshot({ goal }));
    expect(shortBriefTitle(brief.requirementTitle, "Little Wins")).toBe("Little Wins");
    expect(shortBriefTitle(goal)).toBe("Build an accessible habit tracker called Little Wins.");
    expect(shortBriefTitle("Very long project description ".repeat(10)).length).toBeLessThanOrEqual(
      64,
    );
    expect(brief.requirementBody).toBe(goal);
  });
  test("strips Floor bootstrap lines from the customer requirement", () => {
    const brief = factoryBrief(
      snapshot({
        goal: "Build the app, then change it from Floor.\nWho it's for: learners.\n\nBuild a shloka teacher.",
      }),
    );
    expect(brief.goal).toBe("Build a shloka teacher.");
    expect(brief.requirementTitle).toBe("Build a shloka teacher.");
    expect(brief.requirementBody).toBe("Build a shloka teacher.");
    expect(brief.statusLabel).toBe("running");
    expect(brief.proofChips.map((chip) => chip.id)).toEqual(
      expect.arrayContaining(["proof", "last"]),
    );
  });

  test("uses Agent Squad for the visible progress summary while retaining floor targets", () => {
    const brief = factoryBrief(snapshot());
    expect(briefHero(brief)).toMatchObject({
      kicker: "Agent Squad",
      caption: "1 of 2 Agent Squad stations done.",
    });
    expect(brief.continueItems.find((item) => item.id === "station_integration")?.target).toBe(
      "floor",
    );
  });

  test("counts progress, verified vs human, continue titles, and last built", () => {
    const current = snapshot({
      error: "No start command was found on the captured artifact",
      runReport: buildRunReport({
        plan,
        engineTasks: [
          {
            id: "station_architecture",
            status: "completed",
            resolvedBinding: {
              provider: "codex/gpt-5.4",
              independenceClass: "openai-codex",
              agentId: "agent_architecture",
              generation: 1,
            },
          },
          {
            id: "station_architecture_review",
            status: "completed",
            resolvedBinding: {
              provider: "claude/opus",
              independenceClass: "anthropic-claude",
              agentId: "agent_architecture_review",
              generation: 1,
            },
          },
          { id: "station_integration", status: "started" },
          { id: "station_checking", status: "queued" },
        ],
        events: [],
        cwd: "/tmp/factory-brief",
      }),
    });
    const brief = factoryBrief(current);
    expect(brief.goal).toBe("Build a fashion boutique.");
    expect(brief.status).toBe("running");
    expect(brief.deliveryLabel).toBeNull();
    expect(brief.stationsDone).toBe(1);
    expect(brief.stationsTotal).toBe(2);
    expect(brief.lastBuilt).toEqual({ label: "Architect Owen" });
    expect(brief.verifiedCount).toBe(1);
    expect(brief.humanCount).toBeGreaterThan(0);
    expect(brief.continueItems.map((item) => item.id)).toEqual(
      expect.arrayContaining(["error", "station_integration", "wiki"]),
    );
    expect(brief.continueItems.find((item) => item.id === "wiki")).toEqual({
      id: "wiki",
      title: "Wiki",
      target: "wiki",
    });
    expect(brief.continueItems.find((item) => item.id === "station_integration")).toEqual({
      id: "station_integration",
      title: "Integrator Kim",
      target: "floor",
    });
    expect(brief.continueItems.find((item) => item.id === "error")?.target).toBe("floor");
    expect(brief.continueCount).toBe(brief.continueItems.length);
    expect(briefHero(brief)).toEqual({
      kicker: "Agent Squad",
      value: "1",
      unit: "of 2",
      ratio: 1 / 2,
      caption: "1 of 2 Agent Squad stations done.",
    });
    expect(briefStats(brief)).toEqual([
      { id: "verified", value: "1", label: "VERIFIED" },
      { id: "human", value: String(brief.humanCount), label: "FOR HUMANS" },
      { id: "open", value: String(brief.continueCount), label: "OPEN" },
      { id: "last", value: "Owen", label: "LAST BUILT" },
    ]);
    expect(briefInsights(brief)).toEqual([]);
  });

  test("with no snapshot still lists Wiki as continue", () => {
    const brief = factoryBrief(null);
    expect(brief.continueItems).toEqual([{ id: "wiki", title: "Wiki", target: "wiki" }]);
    expect(brief.requirementTitle).toBe("What should we build?");
    expect(brief.nextDecisionTarget).toBe("wiki");
    expect(brief.designVsShipped).toBeNull();
  });

  test("Floor, Brief, and knowledge count the same worker stations", () => {
    const current = snapshot();
    const brief = factoryBrief(current);
    const knowledge = knowledgeInput(current, emptyKnowledgeDisk);
    expect(watchHeaderPresentation(current.watch.tasks, false).label).toMatch(
      /^1 of 2 stations done/,
    );
    expect(brief.stationsDone).toBe(1);
    expect(brief.stationsTotal).toBe(2);
    expect(knowledge.stationsDone).toBe(brief.stationsDone);
    expect(knowledge.stationsTotal).toBe(brief.stationsTotal);
    expect(brief.insights).toContain("1 of 2 Agent Squad stations done.");
  });

  test("a completed coordinator is neither built work nor a worker station", () => {
    const current = snapshot();
    current.watch.tasks = current.watch.tasks.filter((task) => task.role === "governor");
    const brief = factoryBrief(current);
    const knowledge = knowledgeInput(current, emptyKnowledgeDisk);
    expect(brief).toMatchObject({ stationsDone: 0, stationsTotal: 0, lastBuilt: null });
    expect(knowledge).toMatchObject({ stationsDone: 0, stationsTotal: 0, lastBuilt: null });
    expect(brief.insights).toEqual([]);
    expect(watchHeaderPresentation(current.watch.tasks, false).label).toBe(
      "No worker stations planned",
    );
  });
});
