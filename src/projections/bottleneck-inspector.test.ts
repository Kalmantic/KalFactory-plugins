import { describe, expect, test } from "vitest";
import type { PluginRepoInsightsResult } from "@openkals/plugin";
import {
  bottleneckInspector,
  NOT_RECORDED,
  type BottleneckInspector,
  type InspectorTabId,
} from "./bottleneck-inspector.shared";
import { FactorySnapshotSchema, type FactorySnapshot } from "./factory-snapshot.shared";
import type { FactoryRunReport } from "./run-report.shared";

const NOW = Date.parse("2026-11-14T12:00:00.000Z");

function snapshot(overrides: Record<string, unknown> = {}): FactorySnapshot {
  return FactorySnapshotSchema.parse({
    factoryId: "factory_t1",
    revision: 3,
    status: "running",
    plane: "watch",
    goal: "Build a tiny todo app",
    mode: "greenfield_product",
    deliveryLabel: null,
    watch: {
      routing: { decidedTeam: [], why: "test", ran: [] },
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          label: "Ada",
          status: "completed",
          provider: "claude/sonnet",
          dependsOn: [],
        },
        {
          id: "station_implementation",
          role: "implementation",
          label: "Kent",
          status: "started",
          provider: "opencode/minimax/MiniMax-M2.7",
          dependsOn: ["station_discovery"],
        },
        {
          id: "station_checking",
          role: "checking",
          label: "Rosa",
          status: "queued",
          provider: "codex/gpt-5.4",
          dependsOn: ["station_implementation"],
        },
      ],
      spans: [
        {
          id: "span_1",
          stationId: "station_discovery",
          label: "Ada",
          startedAt: "2026-11-14T10:00:00.000Z",
          endedAt: "2026-11-14T10:12:00.000Z",
        },
      ],
    },
    ...overrides,
  });
}

function runReport(overrides: Partial<FactoryRunReport> = {}): FactoryRunReport {
  return {
    chains: [
      {
        id: "station_checking",
        label: "Implementation",
        makerName: "Kent",
        makerProvider: "opencode/minimax/MiniMax-M2.7",
        checkerName: "Rosa",
        checkerProvider: "codex/gpt-5.4",
        independence: "independent",
        verdict: "reject",
        bounceCount: 3,
        excerpt: "The list does not persist.",
      },
    ],
    catches: [
      {
        gate: "Implementation",
        checkerName: "Rosa",
        checkerProvider: "codex/gpt-5.4",
        makerName: "Kent",
        makerProvider: "opencode/minimax/MiniMax-M2.7",
        summary: "The list does not persist after reload.",
        outcome: "bounce",
      },
    ],
    catchCount: 1,
    verified: [],
    pending: [],
    notVerified: ["Implementation"],
    humanCounterfactual: "A person would have found this later.",
    visual: [
      {
        id: "health",
        title: "Host capture of GET /health",
        status: "verified",
        detail: "GET /health → 200",
        path: null,
      },
      {
        id: "look",
        title: "Real product look (layout, CSS, and graphics)",
        status: "skipped",
        detail: "shot skipped",
        path: null,
      },
    ],
    runSteps: [],
    deploySteps: [],
    ...overrides,
  };
}

const aida: PluginRepoInsightsResult = {
  state: "ready",
  generatedAt: NOW,
  coverage: {
    sessions: 2,
    scannedRepo: true,
    sources: ["Claude Code"],
    caveat: "",
  },
  readiness: {
    score: 61,
    checks: [
      { label: "A change can be verified", pass: false, note: "no test or build command found" },
      {
        label: "Conventions are written down",
        pass: false,
        note: "no CLAUDE.md, AGENTS.md or equivalent",
      },
      { label: "Files fit in context", pass: true, note: "no authored file over 800 lines" },
      { label: "The tree is navigable", pass: true, note: "1,204 files, nested 6 deep" },
      { label: "Setup is reproducible", pass: true, note: "README, lockfile" },
      { label: "No secret files in reach", pass: true, note: "nothing credential-shaped" },
    ],
  },
  findings: [],
  error: null,
};

function tabOf(inspector: BottleneckInspector, id: InspectorTabId) {
  const found = inspector.tabs.find((item) => item.id === id);
  if (!found) throw new Error(`no tab ${id}`);
  return found;
}

function rows(inspector: BottleneckInspector, id: InspectorTabId) {
  return tabOf(inspector, id).sections.flatMap((section) => section.rows);
}

function gaps(inspector: BottleneckInspector, id: InspectorTabId) {
  return tabOf(inspector, id).sections.flatMap((section) => section.gaps);
}

describe("bottleneck inspector without recorded data", () => {
  const empty = bottleneckInspector({ snapshot: null, now: NOW });

  test("answers four questions in a fixed order", () => {
    expect(empty.tabs.map((item) => [item.id, item.question])).toEqual([
      ["repo", "Is the repo ready?"],
      ["held", "What held agents back"],
      ["evals", "How good are the evals"],
      ["models", "Model fit"],
    ]);
  });

  test("says each unrecorded fact in one line and invents no rows with numbers", () => {
    for (const item of empty.tabs) {
      expect(item.attention).toBe(0);
      for (const row of item.sections.flatMap((section) => section.rows)) {
        expect(row.title).not.toMatch(/\d/);
      }
    }
    expect(gaps(empty, "repo")).toEqual(
      expect.arrayContaining([
        `Test command: ${NOT_RECORDED} Run the inspection to read it.`,
        `Whether the run ran the tests: ${NOT_RECORDED}`,
        `Whether related repos and dependencies were reachable: ${NOT_RECORDED}`,
        `Whether a build or dev server starts: ${NOT_RECORDED}`,
      ]),
    );
    expect(gaps(empty, "held")).toEqual(
      expect.arrayContaining([
        `Stations: ${NOT_RECORDED}`,
        `Handoffs: ${NOT_RECORDED}`,
        `Skills on this host: ${NOT_RECORDED}`,
        `Skills and tools the run developed: ${NOT_RECORDED}`,
      ]),
    );
    expect(gaps(empty, "evals")).toEqual([`Requirements and checks: ${NOT_RECORDED}`]);
    expect(gaps(empty, "models")).toEqual([`Models used: ${NOT_RECORDED}`]);
    expect(tabOf(empty, "models").summary).toBe("Not recorded for this run");
  });

  test("a run without controls says retries, loops and handoffs are not recorded", () => {
    const inspector = bottleneckInspector({ snapshot: snapshot(), now: NOW });
    expect(gaps(inspector, "evals")).toEqual(
      expect.arrayContaining([
        `Requirements: ${NOT_RECORDED}`,
        `Checks on the running app: ${NOT_RECORDED}`,
        `Review gates: ${NOT_RECORDED}`,
      ]),
    );
    expect(gaps(inspector, "held")).toEqual(
      expect.arrayContaining([
        `Stalls: ${NOT_RECORDED}`,
        `Missing upstream pages: ${NOT_RECORDED}`,
        `Retries per station: ${NOT_RECORDED}`,
        `Handoff receipts: ${NOT_RECORDED}`,
        `Upstream work redone: ${NOT_RECORDED}`,
      ]),
    );
    expect(gaps(inspector, "models")).toContain(`Loops and generations: ${NOT_RECORDED}`);
    // Ada's span is recorded time; the model rows carry it without inventing rounds.
    const ada = rows(inspector, "models").find(
      (row) => row.id === "models:station:station_discovery",
    );
    expect(ada?.detail).toBe("0 repairs · 12 min");
  });
});

describe("Repo ready?", () => {
  test("places the inspection's checks under their topics and keeps the rest apart", () => {
    const inspector = bottleneckInspector({ snapshot: null, report: aida, now: NOW });
    const repo = rows(inspector, "repo");
    expect(repo.find((row) => row.id === "tests:command")).toMatchObject({
      title: "No test or build command",
      detail: "no test or build command found",
      tone: "attention",
    });
    expect(repo.map((row) => row.title)).toEqual(
      expect.arrayContaining([
        "Files fit in context",
        "The tree is navigable",
        "Setup is reproducible",
      ]),
    );
    expect(inspector.otherChecks.map((check) => check.label)).toEqual([
      "Conventions are written down",
      "No secret files in reach",
    ]);
    expect(gaps(inspector, "repo")).not.toContain(`Test command: ${NOT_RECORDED}`);
    // The missing test command and the unwritten conventions both need a look.
    expect(tabOf(inspector, "repo").summary).toBe("2 things to look at");
  });

  test("a started app, a crashed app and the brief's linked repos", () => {
    const started = bottleneckInspector({
      snapshot: snapshot({
        runnable: {
          startCommand: ["npm", "start"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/health",
        },
        runReport: runReport({
          changedFiles: { base: "a", commit: "b", files: [], fileCount: 14, contractFiles: [] },
        }),
      }),
      now: NOW,
    });
    const startedRows = rows(started, "repo");
    expect(startedRows.find((row) => row.id === "start:runnable")).toMatchObject({
      title: "The app started",
      detail: "npm start · GET /health → 200",
      tone: "good",
    });
    expect(startedRows.find((row) => row.id === "size:changed")?.title).toBe(
      "This run changed 14 files",
    );

    const crashed = bottleneckInspector({
      snapshot: snapshot({
        runnable: {
          startCommand: ["npm", "start"],
          cwd: "/tmp/app",
          crashed: true,
          ready: false,
          exitCode: 1,
          signal: null,
          httpStatus: null,
          primaryPath: "/health",
        },
      }),
      now: NOW,
    });
    expect(rows(crashed, "repo").find((row) => row.id === "start:runnable")).toMatchObject({
      title: "The app did not start",
      detail: "npm start crashed with exit code 1.",
      tone: "problem",
    });
    expect(tabOf(crashed, "repo").attention).toBe(1);
    expect(rows(crashed, "held").some((row) => row.id === "skill:start")).toBe(true);
  });
});

describe("What held agents back", () => {
  const controls = [
    { stationId: "station_discovery", generation: 3, provider: "claude/sonnet" },
    {
      stationId: "station_implementation",
      generation: 4,
      provider: "opencode/minimax/MiniMax-M2.7",
    },
    { stationId: "station_checking", generation: 1, provider: "codex/gpt-5.4" },
  ];
  const wiki = [
    {
      id: "requirements",
      title: "Requirements",
      status: "missing",
      summary: "Not written.",
      blocks: [],
    },
  ];
  const knowledge = {
    requirementTitle: "Todo",
    requirementBody: "A todo list.",
    proofLabel: "Proof",
    proofDetail: "None yet.",
    nextDecisionTitle: "Wait",
    nextDecisionDetail: "The run is going.",
    nextDecisionTarget: "floor",
    insights: [],
    designVsShipped: null,
    wiki,
  };
  const handoff = {
    sourceStationId: "station_discovery",
    targetStationId: "station_implementation",
    sourceGeneration: 1,
    targetGeneration: 1,
    sourceKind: "contract",
    sourcePath: ".openfactory/intent-contract.v1.json",
    sourceDigest: "a".repeat(64),
    targetAgentId: "agent_1",
    targetProvider: "opencode/minimax/MiniMax-M2.7",
    targetAgentGeneration: 1,
    targetMessageId: "m1",
    acceptedAt: "2026-11-14T10:13:00.000Z",
    summary: "Intent contract",
  };
  const base = snapshot({
    knowledge,
    runReport: runReport(),
    recoveryEvidence: [
      {
        id: "provider:station_implementation:2:7",
        stationId: "station_implementation",
        kind: "provider_switch",
        state: "recorded",
        title: "Kent: provider switched",
        detail: "claude/sonnet → opencode/minimax/MiniMax-M2.7.",
      },
    ],
    medic: {
      line: "Moved Kent to another model.",
      state: "healed",
      at: "2026-11-14T11:00:00.000Z",
    },
  });
  const withHandoff = FactorySnapshotSchema.parse({
    ...base,
    watch: { ...base.watch, handoffs: [handoff] },
  });
  const plans = new Map([
    [
      "station_implementation",
      {
        source: "agent" as const,
        steps: [
          { text: "Write docs/requirements.md from the brief", state: "done" as const },
          { text: "Build the list", state: "current" as const },
        ],
        updatedAt: null,
      },
    ],
  ]);
  const inspector = bottleneckInspector({
    snapshot: withHandoff,
    controls,
    plans,
    report: aida,
    skills: [{ name: "Playwright", description: "Drive a browser." }],
    now: NOW,
  });
  const held = rows(inspector, "held");

  test("per station: retries, repairs and provider switches", () => {
    expect(held.find((row) => row.id === "station:station_implementation")).toMatchObject({
      title: "Kent",
      detail: "3 retries (4 rounds) · 3 repairs · provider switched once",
      tone: "attention",
    });
    expect(held.find((row) => row.id === "station:station_discovery")?.detail).toBe(
      "2 retries (3 rounds)",
    );
    expect(held.find((row) => row.id === "station:quiet")?.title).toBe(
      "1 other station recorded no holdup",
    );
    expect(held.find((row) => row.id === "now:medic")?.title).toBe("Factory Medic healed the run");
  });

  test("handoffs: a missing upstream page, a stale contract and redone upstream work", () => {
    expect(held.find((row) => row.id.startsWith("handoff:missing:"))).toMatchObject({
      title: "Ada finished without docs/requirements.md",
      detail: "Kent went on without it.",
    });
    expect(held.find((row) => row.id.startsWith("handoff:stale:"))).toMatchObject({
      title: "Kent works from an older Ada contract",
      detail: "It received round 1; Ada is on round 3.",
    });
    expect(held.find((row) => row.id.startsWith("handoff:redo:"))?.title).toBe(
      "Kent wrote docs/requirements.md itself",
    );
    expect(held.find((row) => row.id === "handoff:accepted")?.title).toBe(
      "1 handoff accepted with named source files",
    );
  });

  test("skills: what exists, what was not recorded, and suggestions without an approve action", () => {
    expect(held.find((row) => row.id === "skill:available")).toMatchObject({
      title: "1 skill offered to every station",
      detail: "Playwright",
    });
    const skills = tabOf(inspector, "held").sections.find((section) => section.id === "skills")!;
    expect(skills.gaps).toEqual([`Skills and tools the run developed: ${NOT_RECORDED}`]);
    expect(skills.rows.map((row) => row.id)).toEqual(
      expect.arrayContaining(["skill:tests", "skill:conventions", "skill:review:station_checking"]),
    );
    expect(skills.note).toMatch(/^Suggestions only\./);
  });

  test("no enabled skills reads as none, not as unknown", () => {
    const none = bottleneckInspector({ snapshot: base, skills: [], now: NOW });
    expect(rows(none, "held").find((row) => row.id === "skill:none")?.title).toBe(
      "No skills are enabled on this host",
    );
  });
});

describe("How good are the evals", () => {
  test("real findings, a protocol mistake, a single-path gate and what was not verified", () => {
    const report = runReport();
    const inspector = bottleneckInspector({
      snapshot: snapshot({
        status: "needs_attention",
        error: "Station failed: checking — incomplete_handoff: The Checker returned no receipt.",
        runReport: {
          ...report,
          chains: [{ ...report.chains[0]!, independence: "single_path" }],
        },
      }),
      now: NOW,
    });
    const evals = rows(inspector, "evals");
    expect(evals.find((row) => row.id === "evals:real")?.title).toBe(
      "Checkers sent work back once",
    );
    expect(evals.find((row) => row.id === "evals:protocol")).toMatchObject({
      title: "Protocol mistake: incomplete_handoff",
      detail: "The Checker returned no receipt.",
      tone: "problem",
    });
    expect(evals.find((row) => row.id === "evals:single:station_checking")?.title).toBe(
      "Implementation review ran single-path",
    );
    expect(evals.find((row) => row.id === "evals:visual:look")?.tone).toBe("attention");
    expect(evals.find((row) => row.id === "evals:not:0")?.title).toBe("Implementation");
    expect(gaps(inspector, "evals")).toContain(
      `Protocol mistakes before the latest failure: ${NOT_RECORDED}`,
    );
  });

  test("a failure that is about the work is not a protocol mistake", () => {
    const inspector = bottleneckInspector({
      snapshot: snapshot({
        error: "Station failed: checking — review_rejected: List does not save.",
      }),
      now: NOW,
    });
    expect(rows(inspector, "evals").some((row) => row.id === "evals:protocol")).toBe(false);
  });
});

describe("Model fit", () => {
  test("recommends a stronger model or a more detailed slice for a station that looped", () => {
    const inspector = bottleneckInspector({
      snapshot: snapshot({ runReport: runReport() }),
      controls: [
        { stationId: "station_discovery", generation: 1, provider: "claude/sonnet" },
        {
          stationId: "station_implementation",
          generation: 4,
          provider: "opencode/minimax/MiniMax-M2.7",
        },
        { stationId: "station_checking", generation: 1, provider: "codex/gpt-5.4" },
      ],
      now: NOW,
    });
    const models = rows(inspector, "models");
    expect(models.find((row) => row.id === "models:model:MiniMax-M2.7")?.detail).toBe(
      "1 station · 4 rounds · 3 repairs",
    );
    expect(models.find((row) => row.id === "models:recommend:station_implementation")?.title).toBe(
      "Kent on MiniMax-M2.7 took 3 repairs; a more detailed slice or a stronger model would cut that.",
    );
    expect(tabOf(inspector, "models").attention).toBeGreaterThan(0);
  });

  test("stations that loop alike get no recommendation", () => {
    const inspector = bottleneckInspector({
      snapshot: snapshot(),
      controls: [
        { stationId: "station_discovery", generation: 2, provider: "claude/sonnet" },
        {
          stationId: "station_implementation",
          generation: 2,
          provider: "opencode/minimax/MiniMax-M2.7",
        },
        { stationId: "station_checking", generation: 2, provider: "codex/gpt-5.4" },
      ],
      now: NOW,
    });
    const section = tabOf(inspector, "models").sections.find(
      (item) => item.id === "recommendations",
    )!;
    expect(section.rows).toEqual([]);
    expect(section.note).toBe("No station looped noticeably more than its peers.");
  });
});

describe("facts the run records about itself", () => {
  const passed = {
    command: ["npm", "test"],
    ran: true,
    passed: true,
    exitCode: 0,
    at: "2026-11-14T10:20:30.000Z",
    stationId: "station_checking",
  };

  test("whether the tests ran: passed, failed, not run, and no tests on this run", () => {
    const testRow = (testRun: FactoryRunReport["testRun"]) =>
      rows(
        bottleneckInspector({
          snapshot: snapshot({ runReport: runReport({ testRun }) }),
          now: NOW,
        }),
        "repo",
      ).find((row) => row.id === "tests:run");
    expect(testRow(passed)).toEqual({
      id: "tests:run",
      title: "The host ran the tests and they passed",
      detail: "npm test · exit 0 · 2026-11-14 10:20 UTC",
      tone: "good",
    });
    expect(testRow({ ...passed, passed: false, exitCode: 1 })).toMatchObject({
      title: "The host ran the tests and they failed",
      detail: "npm test · exit 1 · 2026-11-14 10:20 UTC",
      tone: "problem",
    });
    expect(
      testRow({
        ...passed,
        ran: false,
        passed: false,
        exitCode: null,
        detail: "Host verification requires a real npm test script.",
      }),
    ).toMatchObject({
      title: "The host could not run the tests",
      detail: "Host verification requires a real npm test script.",
      tone: "attention",
    });
    // A receipt from before exit codes were kept: the facts it has, nothing invented.
    expect(testRow({ ...passed, exitCode: null, at: null })?.detail).toBe("npm test");
    expect(testRow(null)).toMatchObject({
      title: "This run's checks do not run the tests",
      tone: "neutral",
    });

    const recorded = bottleneckInspector({
      snapshot: snapshot({ runReport: runReport({ testRun: passed }) }),
      now: NOW,
    });
    expect(gaps(recorded, "repo")).not.toContain(`Whether the run ran the tests: ${NOT_RECORDED}`);
    expect(gaps(recorded, "repo").some((gap) => gap.startsWith("Test command:"))).toBe(false);
    const older = bottleneckInspector({ snapshot: snapshot({ runReport: runReport() }), now: NOW });
    expect(gaps(older, "repo")).toContain(`Whether the run ran the tests: ${NOT_RECORDED}`);
    expect(rows(older, "repo").some((row) => row.id === "tests:run")).toBe(false);
  });

  test("reachability says the run does not check it, rather than a gap", () => {
    const inspector = bottleneckInspector({ snapshot: snapshot(), now: NOW });
    expect(
      rows(inspector, "repo").find((row) => row.id === "dependencies:reachability"),
    ).toMatchObject({ title: "The run does not check reachability", tone: "neutral" });
    expect(gaps(inspector, "repo")).not.toContain(
      `Whether related repos and dependencies were reachable: ${NOT_RECORDED}`,
    );
  });

  test("stalls and earlier failures per station, from the station controls", () => {
    const controls = [
      {
        stationId: "station_discovery",
        generation: 1,
        provider: "claude/sonnet",
        stalls: 0,
        failures: [],
      },
      {
        stationId: "station_implementation",
        generation: 3,
        provider: "opencode/minimax/MiniMax-M2.7",
        stalls: 2,
        failures: [
          { code: "incomplete_handoff", at: "2026-11-14T10:30:00.000Z", generation: 1 },
          { code: "review_rejected", at: "2026-11-14T10:40:00.000Z", generation: 2 },
          { code: "incomplete_handoff", at: "2026-11-14T10:50:00.000Z", generation: 3 },
        ],
      },
      { stationId: "station_checking", generation: 1, provider: "codex/gpt-5.4", stalls: 1 },
    ];
    const inspector = bottleneckInspector({ snapshot: snapshot(), controls, now: NOW });
    const held = rows(inspector, "held");
    expect(held.find((row) => row.id === "station:station_implementation")).toMatchObject({
      detail: "2 retries (3 rounds) · stalled 2 times · 3 failed attempts",
      tone: "attention",
    });
    expect(held.find((row) => row.id === "station:station_checking")?.detail).toBe("Stalled once");
    expect(gaps(inspector, "held")).not.toContain(`Stalls: ${NOT_RECORDED}`);

    const evals = rows(inspector, "evals");
    expect(evals.find((row) => row.id === "evals:protocol-history:station_implementation")).toEqual(
      {
        id: "evals:protocol-history:station_implementation",
        title: "Kent broke the receipt protocol 2 times",
        detail: "incomplete_handoff ×2 · last 2026-11-14 10:50 UTC",
        tone: "attention",
      },
    );
    expect(evals.some((row) => row.id === "evals:protocol-history:station_discovery")).toBe(false);
    expect(gaps(inspector, "evals")).not.toContain(
      `Protocol mistakes before the latest failure: ${NOT_RECORDED}`,
    );

    // Controls from a run that predates the history: the gaps stay.
    const older = bottleneckInspector({
      snapshot: snapshot(),
      controls: controls.map(({ stationId, generation, provider }) => ({
        stationId,
        generation,
        provider,
      })),
      now: NOW,
    });
    expect(gaps(older, "held")).toContain(`Stalls: ${NOT_RECORDED}`);
    expect(gaps(older, "evals")).toContain(
      `Protocol mistakes before the latest failure: ${NOT_RECORDED}`,
    );
  });

  test("skills stations wrote: by station, none, and not worked out", () => {
    const skillsOf = (skillFiles: FactoryRunReport["skillFiles"]) =>
      tabOf(
        bottleneckInspector({
          snapshot: snapshot({ runReport: runReport({ skillFiles }) }),
          now: NOW,
        }),
        "held",
      ).sections.find((section) => section.id === "skills")!;

    const written = skillsOf([
      {
        path: ".claude/skills/run-tests/SKILL.md",
        status: "added",
        stationId: "station_implementation",
      },
      {
        path: ".claude/skills/run-tests/run.sh",
        status: "modified",
        stationId: "station_implementation",
      },
      { path: ".agents/skills/deploy/SKILL.md", status: "deleted" },
    ]);
    expect(written.rows.find((row) => row.id === "skill:written:station_implementation")).toEqual({
      id: "skill:written:station_implementation",
      title: "Kent wrote 2 skill files",
      detail: ".claude/skills/run-tests/SKILL.md (added), .claude/skills/run-tests/run.sh",
      tone: "neutral",
    });
    expect(written.rows.find((row) => row.id === "skill:written:run")?.title).toBe(
      "The run changed 1 skill file no station capture names",
    );
    expect(written.gaps).not.toContain(`Skills and tools the run developed: ${NOT_RECORDED}`);

    expect(skillsOf([]).rows.find((row) => row.id === "skill:written:none")?.title).toBe(
      "No station wrote a skill",
    );
    expect(skillsOf(undefined).gaps).toContain(
      `Skills and tools the run developed: ${NOT_RECORDED}`,
    );
  });
});
