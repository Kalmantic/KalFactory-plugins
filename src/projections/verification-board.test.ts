import { describe, expect, test } from "vitest";
import { FactoryPlanSchema, StationAssignmentSchema } from "../contracts.shared";
import { buildRunReport as buildRunReportBase } from "./run-report.shared";
import type { FactoryKnowledge } from "./factory-knowledge.shared";
import {
  artifactFileUri,
  defaultVerificationGroupId,
  defaultVerificationTabId,
  isImageEvidencePath,
  verificationBoard,
  verificationTabStatus,
  verificationHero,
  verificationPairRows,
  verificationFindingRows,
  watchFindingLine,
  renderMakerCheckerFindingsMarkdown,
  upsertMakerCheckerFindings,
  verificationStats,
  verificationSummary,
} from "./verification-board.shared";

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

function buildRunReport(input: Parameters<typeof buildRunReportBase>[0]) {
  return buildRunReportBase({
    ...input,
    engineTasks: input.engineTasks.map((task) => {
      if ("resolvedBinding" in task) return task;
      const provider =
        task.id.includes("review") || task.id.includes("checking")
          ? "claude/opus"
          : "codex/gpt-5.4";
      return {
        ...task,
        resolvedBinding: {
          agentId: `agent_${task.id}`,
          provider,
          independenceClass: provider.startsWith("claude") ? "anthropic-claude" : "openai-codex",
          generation: 1,
        },
      };
    }),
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

function simpleAppEvidenceFixture() {
  const report = buildRunReport({
    plan: FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "independent",
      stations: [
        station("implementation", "codex/gpt-5.4"),
        station("checking", "claude/opus", "implementation"),
      ],
    }),
    engineTasks: [
      { id: "station_implementation", status: "completed" },
      { id: "station_checking", status: "completed" },
    ],
    events: [],
    cwd: "/tmp/factory-app",
  });
  report.chains = report.chains.map((chain) => ({
    ...chain,
    acceptedOutcomeIds: ["add_task", "mark_done", "reject_blank", "persist_reload", "tests_docs"],
  }));
  report.visual = [
    {
      id: "look",
      title: "Product look",
      status: "verified",
      detail: "Validated host receipt for the reviewed capture",
      path: ".openfactory/artifacts/abc/look.json",
    },
  ];
  const knowledge: FactoryKnowledge = {
    requirementTitle: "Tasks",
    requirementBody: "Track a small local task list",
    proofLabel: "Proof",
    proofDetail: "Host receipt",
    nextDecisionTitle: "Floor",
    nextDecisionDetail: "Continue",
    nextDecisionTarget: "floor",
    insights: [],
    designVsShipped: null,
    wiki: [
      {
        id: "tests",
        title: "Test cases",
        status: "ready",
        summary: "Cases",
        blocks: [
          "add_task — add a named task",
          "mark_done",
          "reject_blank — reject whitespace",
          "persist_reload – retains checked state",
          "tests_docs - run and verify locally",
          "add_task_extra — not the approved ID",
          "Additional checks (non-contract)",
        ].map((heading) => ({
          heading,
          body: "The expected user-visible behavior.",
          path: "openwiki/test-cases.md",
        })),
      },
    ],
  };
  return { report, knowledge };
}

describe("verificationBoard", () => {
  test("does not invent provider provenance for an unbound station", () => {
    const report = buildRunReportBase({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "started" },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "binding was unavailable",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    expect(verificationSummary({ report, knowledge: null }).banner).toContain(
      "not recorded vs not recorded on Architecture: binding was unavailable",
    );
  });

  test("counts verified vs human work and keeps Wiki in the human list when missing", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "started" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: { status: 200, body: "<title>App</title>" },
      digest: "abc123",
    });
    const board = verificationBoard(report);
    expect(board.tabs.find((tab) => tab.id === "wiki")).toMatchObject({
      title: "Wiki",
      bucket: "human",
    });
    expect(board.verifiedCount).toBe(board.tabs.filter((tab) => tab.bucket === "verified").length);
    expect(board.humanCount).toBe(board.tabs.filter((tab) => tab.bucket === "human").length);
    expect(board.humanCount).toBeGreaterThan(0);
    expect(
      board.tabs.some((tab) => tab.title === "Architecture" && tab.bucket === "verified"),
    ).toBe(true);
    expect(defaultVerificationTabId(board)).toBe(
      board.tabs.find((tab) => tab.bucket === "human")?.id,
    );
  });

  test("puts a failed Wiki docs check on the human list as Wiki", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      docs: [
        {
          id: "wiki",
          title: "OpenWiki",
          status: "failed",
          detail: "missing",
          path: null,
        },
      ],
    });
    const board = verificationBoard(report);
    expect(board.tabs.filter((tab) => tab.id === "wiki")).toHaveLength(1);
    expect(board.tabs.find((tab) => tab.id === "wiki")).toMatchObject({
      title: "Wiki",
      bucket: "human",
      status: "failed",
    });
  });

  test("shows Wiki as the only human tab when there is no report yet", () => {
    const board = verificationBoard(undefined);
    expect(board.verifiedCount).toBe(0);
    expect(board.humanCount).toBe(1);
    expect(board.tabs).toEqual([
      {
        id: "wiki",
        title: "Wiki",
        bucket: "human",
        status: "failed",
        detail: "OpenWiki tree is not in the workspace yet.",
        path: null,
        kind: "docs",
      },
    ]);
    expect(board.groups.map((group) => group.id)).toEqual([
      "artifacts",
      "agent",
      "specs",
      "visual",
    ]);
    expect(board.groups.map((group) => group.title)).toEqual([
      "Artifacts",
      "Agent",
      "Specs",
      "Visual",
    ]);
    expect(board.groups.find((group) => group.id === "artifacts")?.tabs).toHaveLength(1);
    expect(board.groups.find((group) => group.id === "agent")?.summary).toContain(
      "Independent models",
    );
    expect(board.groups.find((group) => group.id === "specs")?.summary).toContain("User intent");
    expect(defaultVerificationGroupId(board)).toBe("artifacts");
    expect(defaultVerificationTabId(board)).toBe("wiki");
  });

  test("counts the live Freelancer report as verified vs human with Wiki in the todo list", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      docs: [
        {
          id: "readme",
          title: "README",
          status: "failed",
          detail: "No README in the workspace.",
          path: null,
        },
        {
          id: "wiki",
          title: "OpenWiki",
          status: "failed",
          detail: "OpenWiki CLI did not write a wiki tree.",
          path: null,
        },
        {
          id: "docs",
          title: "docs/",
          status: "pending",
          detail: "No docs/ tree. Optional when README exists.",
          path: null,
        },
      ],
    });
    const board = verificationBoard(report);
    expect(board.verifiedCount).toBe(2);
    expect(board.humanCount).toBe(7);
    expect(board.tabs.filter((tab) => tab.bucket === "human").map((tab) => tab.title)).toEqual(
      expect.arrayContaining(["Wiki", "README", "docs/"]),
    );
    expect(board.tabs.find((tab) => tab.id === "wiki")?.bucket).toBe("human");
    const summary = verificationSummary({ report, knowledge: null });
    expect(verificationHero(summary)).toEqual({
      kicker: "Host checks",
      value: String(summary.hostPassed),
      unit: `of ${String(summary.hostChecks)}`,
      ratio: 0,
      caption: summary.banner,
    });
    expect(summary.hostChecks).toBe(7);
    expect(summary.hostPassed).toBe(0);
  });

  test("puts test-case wiki blocks on Specs as numbered criteria", () => {
    const knowledge = {
      requirementTitle: "Journal",
      requirementBody: "Log a snippet",
      proofLabel: "Proof",
      proofDetail: "Waiting",
      nextDecisionTitle: "Floor",
      nextDecisionDetail: "Continue",
      nextDecisionTarget: "floor" as const,
      insights: [],
      designVsShipped: null,
      wiki: [
        {
          id: "tests" as const,
          title: "Test cases",
          status: "ready" as const,
          summary: "Cases",
          blocks: [
            {
              heading: "save-entry",
              body: "Given an empty journal\nWhen the user saves a title and note\nThen the entry is still there after reload",
              path: "openwiki/test-cases.md",
            },
          ],
        },
      ],
    };
    const board = verificationBoard(undefined, knowledge);
    expect(board.groups.find((group) => group.id === "specs")?.tabs).toEqual([
      {
        id: "spec:openwiki/test-cases.md:0",
        title: "Criterion 01",
        bucket: "human",
        status: "pending",
        detail:
          "Still open. Independent checking has not accepted this job.\nsave-entry\nGiven an empty journal\nWhen the user saves a title and note\nThen the entry is still there after reload",
        path: "openwiki/test-cases.md",
        kind: "specs",
        jobId: "save-entry",
      },
    ]);
    expect(verificationSummary({ report: undefined, knowledge }).tests).toBe(1);
    expect(verificationSummary({ report: undefined, knowledge }).title).toBe("Journal");
    expect(verificationSummary({ report: undefined, knowledge }).openJobs).toEqual(["save-entry"]);
    const emptySummary = verificationSummary({ report: undefined, knowledge });
    expect(verificationHero(emptySummary)).toEqual({
      kicker: "Specs",
      value: "1",
      unit: "criterion",
      ratio: 0,
      caption: emptySummary.banner,
    });
  });

  test("closes a spec only after independent accept and real product look", () => {
    const knowledge = {
      requirementTitle: "Journal",
      requirementBody: "Log a snippet",
      proofLabel: "Proof",
      proofDetail: "Waiting",
      nextDecisionTitle: "Floor",
      nextDecisionDetail: "Continue",
      nextDecisionTarget: "floor" as const,
      insights: [],
      designVsShipped: null,
      wiki: [
        {
          id: "tests" as const,
          title: "Test cases",
          status: "ready" as const,
          summary: "Cases",
          blocks: [
            {
              heading: "save-entry",
              body: "Given an empty journal\nWhen the user saves a title and note\nThen the entry is still there after reload",
              path: "openwiki/test-cases.md",
            },
          ],
        },
      ],
    };
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: {
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><img alt="Desk with a notebook" src="/hero.jpg"></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      },
    });
    const board = verificationBoard(report, knowledge);
    expect(board.groups.find((group) => group.id === "specs")?.tabs[0]).toMatchObject({
      jobId: "save-entry",
      bucket: "verified",
      status: "verified",
    });
    expect(verificationSummary({ report, knowledge }).openJobs).toEqual([]);
  });

  test("closes only the Simple app outcomes covered by its accepted host receipt", () => {
    const { report, knowledge } = simpleAppEvidenceFixture();
    const specs = verificationBoard(report, knowledge).groups.find(
      (group) => group.id === "specs",
    )!.tabs;
    expect(specs.map(({ jobId, status }) => ({ jobId, status }))).toEqual([
      { jobId: "add_task — add a named task", status: "verified" },
      { jobId: "mark_done", status: "verified" },
      { jobId: "reject_blank — reject whitespace", status: "verified" },
      { jobId: "persist_reload – retains checked state", status: "verified" },
      { jobId: "tests_docs - run and verify locally", status: "verified" },
      { jobId: "add_task_extra — not the approved ID", status: "pending" },
      { jobId: "Additional checks (non-contract)", status: "pending" },
    ]);
    expect(verificationSummary({ report, knowledge }).openJobs).toEqual([
      "add_task_extra — not the approved ID",
      "Additional checks (non-contract)",
    ]);
  });

  test.each([
    "pending",
    "reject",
    "single_path",
    "unresolved",
    "missing_outcome",
    "missing_look",
  ] as const)(
    "keeps Simple app specs open when %s evidence cannot prove acceptance",
    (condition) => {
      const { report, knowledge } = simpleAppEvidenceFixture();
      if (condition === "pending" || condition === "reject") report.chains[0]!.verdict = condition;
      if (condition === "single_path") report.chains[0]!.independence = "single_path";
      if (condition === "unresolved") delete report.chains[0]!.bindingEvidence;
      if (condition === "missing_outcome") report.chains[0]!.acceptedOutcomeIds = ["mark_done"];
      if (condition === "missing_look") report.visual = [];
      expect(
        verificationBoard(report, knowledge).groups.find((group) => group.id === "specs")!.tabs[0],
      ).toMatchObject({
        jobId: "add_task — add a named task",
        bucket: "human",
        status: "pending",
      });
    },
  );

  test("does not use another accepted chain's outcomes to close a pending Checker", () => {
    const { report, knowledge } = simpleAppEvidenceFixture();
    report.chains[0]!.verdict = "pending";
    report.chains.push({
      ...report.chains[0]!,
      id: "station_other",
      verdict: "accept",
      acceptedOutcomeIds: ["mark_done"],
    });
    const specs = verificationBoard(report, knowledge).groups.find(
      (group) => group.id === "specs",
    )!.tabs;
    expect(specs[0]).toMatchObject({ bucket: "human", status: "pending" });
    expect(specs[1]).toMatchObject({ bucket: "human", status: "pending" });
  });

  test("names which host missed and keeps the correction loop on Agent", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "started" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "started" },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "unowned app.js overlaps the integrator write scope",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const board = verificationBoard(report);
    const miss = board.tabs.find((tab) => tab.kind === "catch");
    expect(miss).toMatchObject({
      title: "Codex missed Architecture",
      bucket: "human",
      kind: "catch",
    });
    expect(miss?.detail).toContain("Claude");
    expect(miss?.detail).toContain("unowned app.js");
    const architecture = board.tabs.find((tab) => tab.id === "station_architecture_review");
    expect(architecture?.detail).toContain("Codex wrote");
    expect(architecture?.detail).toContain("1 correction round");
    const summary = verificationSummary({ report, knowledge: null });
    expect(summary.banner).toBe(
      "Codex vs Claude on Architecture: unowned app.js overlaps the integrator write scope",
    );
    expect(summary.misses).toEqual([
      {
        makerHost: "Codex",
        checkerHost: "Claude",
        gate: "Architecture",
        summary: "unowned app.js overlaps the integrator write scope",
        outcome: "bounce",
      },
    ]);
    expect(summary.correctionRounds).toBe(1);
    expect(verificationHero(summary)).toEqual({
      kicker: "Host checks",
      value: String(summary.hostPassed),
      unit: `of ${String(summary.hostChecks)}`,
      ratio: summary.hostChecks > 0 ? summary.hostPassed / summary.hostChecks : 0,
      caption: summary.banner,
    });
    expect(verificationStats(summary)).toEqual([
      { id: "specs", value: "0", label: "SPECS" },
      { id: "shots", value: "0", label: "SHOTS" },
      { id: "loops", value: "1", label: "LOOPS" },
      { id: "findings", value: "1", label: "FINDINGS" },
    ]);
  });

  test("surfaces a named miss against the original job ids", () => {
    const knowledge = {
      requirementTitle: "Journal",
      requirementBody: "Log a snippet",
      proofLabel: "Proof",
      proofDetail: "Waiting",
      nextDecisionTitle: "Floor",
      nextDecisionDetail: "Continue",
      nextDecisionTarget: "floor" as const,
      insights: [],
      designVsShipped: null,
      wiki: [
        {
          id: "tests" as const,
          title: "Test cases",
          status: "ready" as const,
          summary: "Cases",
          blocks: [
            {
              heading: "save-titled-note",
              body: "Save a titled note",
              path: "openwiki/test-cases.md",
            },
            {
              heading: "list-saved-notes-on-open",
              body: "See saved notes",
              path: "openwiki/test-cases.md",
            },
          ],
        },
      ],
    };
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "started" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "started" },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "GET / is not contracted",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const miss = verificationBoard(report, knowledge).tabs.find((tab) => tab.kind === "catch");
    expect(miss?.title).toBe("Codex missed Architecture");
    expect(miss?.detail).toContain("Original jobs: save-titled-note, list-saved-notes-on-open.");
    expect(verificationSummary({ report, knowledge }).banner).toContain(
      "Codex vs Claude on Architecture (save-titled-note, list-saved-notes-on-open):",
    );
  });

  test("ties a checker bounce to the original job on Specs", () => {
    const knowledge = {
      requirementTitle: "Journal",
      requirementBody: "Log a snippet",
      proofLabel: "Proof",
      proofDetail: "Waiting",
      nextDecisionTitle: "Floor",
      nextDecisionDetail: "Continue",
      nextDecisionTarget: "floor" as const,
      insights: [],
      designVsShipped: null,
      wiki: [
        {
          id: "tests" as const,
          title: "Test cases",
          status: "ready" as const,
          summary: "Cases",
          blocks: [
            {
              heading: "save-entry",
              body: "Given an empty journal\nWhen the user saves a title and note\nThen the entry is still there after reload",
              path: "openwiki/test-cases.md",
            },
          ],
        },
      ],
    };
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "started" },
      ],
      events: [
        {
          authorRole: "integration",
          reviewerRole: "checking",
          outcome: "bounce",
          summary: "save-entry: Codex claimed persist; GET / does not keep the note",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const spec = verificationBoard(report, knowledge).groups.find((group) => group.id === "specs")
      ?.tabs[0];
    expect(spec?.detail).toContain("Codex missed this job");
    expect(spec?.detail).toContain("save-entry");
    expect(spec?.bucket).toBe("human");
    const summary = verificationSummary({ report, knowledge });
    expect(summary.misses[0]).toMatchObject({
      makerHost: "Codex",
      checkerHost: "Claude",
      gate: "Integrated product",
    });
    expect(summary.openJobs).toEqual(["save-entry"]);
    expect(summary.banner).toContain("Codex vs Claude on Integrated product");
  });

  test("names the maker when product look failed without a checker bounce", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: {
        status: 200,
        body: "<html><body><label>Title</label><input><button>Save</button></body></html>",
      },
    });
    expect(verificationSummary({ report, knowledge: null }).banner).toContain(
      "Codex missed product look",
    );
  });

  test("drops Named misses after the checker accepts a bounce", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "GET / is not contracted",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const summary = verificationSummary({ report, knowledge: null });
    expect(summary.misses).toEqual([]);
    expect(summary.findings).toBe(1);
    expect(summary.banner).toContain("Codex vs Claude on Architecture: GET / is not contracted");
    expect(summary.banner).not.toContain("Codex missed Architecture");
    expect(verificationPairRows(report)[0]?.fix).toBe("Creator revised; checker accepted");
    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "Codex",
      reviewerHost: "Claude",
      observation: "GET / is not contracted",
      status: "resolved",
      independence: "independent",
    });
    expect(
      watchFindingLine({ id: "station_architecture_review", role: "architectureReview" }, report),
    ).toContain("Codex → Claude");
    expect(
      watchFindingLine({ id: "station_architecture_review", role: "architectureReview" }, report),
    ).toContain("GET / is not contracted");
    expect(
      watchFindingLine({ id: "station_architecture", role: "architecture" }, report),
    ).toContain("GET / is not contracted");
    expect(verificationPairRows(report)[0]).toMatchObject({
      creator: expect.stringContaining("Codex"),
      reviewer: expect.stringContaining("Claude"),
      observation: "GET / is not contracted",
      fix: "Creator revised; checker accepted",
    });
    expect(verificationPairRows(report)[0]?.observation).not.toBe("Checker accepted.");
  });

  test("keeps Named misses when checking exhausted", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [
        {
          authorRole: "integration",
          reviewerRole: "checking",
          outcome: "exhausted",
          summary: "Say echo is a no-op",
          generation: 5,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const summary = verificationSummary({ report, knowledge: null });
    expect(summary.misses).toEqual([
      {
        makerHost: "Codex",
        checkerHost: "Claude",
        gate: "Integrated product",
        summary: "Say echo is a no-op",
        outcome: "exhausted",
      },
    ]);
    expect(summary.banner).toContain("Say echo is a no-op");
  });

  test("keeps a host-check timeout on Named misses", () => {
    const timeout = "Host check timed out. The app did not become ready in time.";
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      events: [
        {
          authorRole: "integration",
          reviewerRole: "checking",
          outcome: "exhausted",
          summary: timeout,
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const summary = verificationSummary({ report, knowledge: null });
    expect(summary.misses.map((miss) => miss.summary)).toContain(timeout);
    expect(summary.misses[0]?.outcome).toBe("exhausted");
  });

  test("builds Creator | Reviewer | Observation | Fix rows from maker-checker chains", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
        { id: "station_integration", status: "completed" },
        { id: "station_checking", status: "started" },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "GET / is not contracted",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    expect(verificationPairRows(report)).toEqual([
      {
        id: "station_architecture_review",
        creator: "CTO Owen (Codex gpt-5.4) · Architecture",
        reviewer: "Reviewer Quinn (Claude opus) · Architecture review",
        observation: "GET / is not contracted",
        fix: "Creator revised; checker accepted",
      },
      {
        id: "station_checking",
        creator: "Integrator Kim (Codex gpt-5.4) · Integrated product",
        reviewer: "Reviewer Noor (Claude opus) · Independent review",
        observation: "Independent verification pending.",
        fix: "Waiting on checker",
      },
    ]);
  });

  test("shows assigned provider families as pending until execution bindings resolve", () => {
    const report = buildRunReportBase({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "opencode/opencode/glm-5"),
          station("checking", "claude/opus", "implementation"),
        ],
      }),
      engineTasks: [
        { id: "station_implementation", status: "started" },
        { id: "station_checking", status: "queued" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "OpenCode",
      reviewerHost: "Claude",
      independence: "verification pending",
      observation: "Execution binding pending.",
    });
    expect(verificationPairRows(report)[0]).toMatchObject({
      creator: expect.stringContaining("OpenCode"),
      reviewer: expect.stringContaining("Claude"),
    });
    expect(watchFindingLine({ id: "station_implementation", role: "implementation" }, report)).toBe(
      "OpenCode → Claude · different families assigned · verification pending",
    );
  });

  test("keeps assigned-only acceptance human and pending until execution is proven", () => {
    const report = buildRunReportBase({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "opencode/opencode/glm-5"),
          station("checking", "claude/opus", "implementation"),
        ],
      }),
      engineTasks: [
        { id: "station_implementation", status: "completed" },
        { id: "station_checking", status: "completed" },
      ],
      reviewVerdicts: { station_checking: "accept" },
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(report.chains[0]?.verdict).toBe("accept");
    expect(report.chains[0]?.bindingEvidence).toBeUndefined();
    expect(verificationBoard(report).tabs.find((tab) => tab.id === "station_checking")).toEqual({
      id: "station_checking",
      title: "Implementation",
      bucket: "human",
      status: "pending",
      detail:
        "Assigned providers: OpenCode for Creator Kai; Claude for Reviewer Noor. Execution binding pending.",
      path: null,
      kind: "chain",
    });
    expect(verificationFindingRows(report)[0]).toMatchObject({
      status: "open",
      observation: "Execution binding pending.",
    });
    expect(verificationPairRows(report)[0]).toMatchObject({
      observation: "Execution binding pending.",
      fix: "Execution binding pending",
    });
    const projected = JSON.stringify({
      tab: verificationBoard(report).tabs.find((tab) => tab.id === "station_checking"),
      finding: verificationFindingRows(report)[0],
      pair: verificationPairRows(report)[0],
    });
    expect(projected).not.toMatch(/\bwrote\b|\bchecked\b|\baccepted\b/);
  });

  test("uses resolved execution families over assignment and never infers same-family proof", () => {
    const assignedPlan = FactoryPlanSchema.parse({
      revision: 1,
      resolvedAssurance: "single_path",
      stations: [
        station("implementation", "codex/gpt-5.4"),
        station("checking", "codex/gpt-5.3", "implementation"),
      ],
    });
    const unresolved = buildRunReportBase({
      plan: assignedPlan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
    });
    expect(verificationFindingRows(unresolved)[0]).toMatchObject({
      creatorHost: "Codex",
      reviewerHost: "Codex",
      independence: "verification pending",
    });
    expect(
      watchFindingLine({ id: "station_implementation", role: "implementation" }, unresolved),
    ).toBe("Codex → Codex · same family assigned · verification pending");

    const report = buildRunReport({
      plan: assignedPlan,
      engineTasks: [
        {
          id: "station_implementation",
          status: "completed",
          resolvedBinding: {
            provider: "opencode/opencode/glm-5",
            independenceClass: "opencode-agent",
            agentId: "agent_maker",
            generation: 1,
          },
        },
        {
          id: "station_checking",
          status: "completed",
          resolvedBinding: {
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            agentId: "agent_checker",
            generation: 1,
          },
        },
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "OpenCode",
      reviewerHost: "Claude",
      independence: "independent",
    });
    expect(
      verificationBoard(report).tabs.find((tab) => tab.id === "station_checking"),
    ).toMatchObject({
      bucket: "verified",
      status: "accept",
      detail: expect.stringContaining(
        "OpenCode wrote as Creator Kai. Claude checked as Reviewer Noor.",
      ),
    });
    expect(
      verificationBoard(report).tabs.find((tab) => tab.id === "station_checking")?.detail,
    ).not.toContain("Codex");
    expect(
      watchFindingLine({ id: "station_implementation", role: "implementation" }, report),
    ).toContain("OpenCode → Claude · independent");
  });

  test("labels legacy unresolved provider pairs without claiming a family relationship", () => {
    const report = buildRunReportBase({
      plan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
    });
    delete report.chains[0]!.assignedPair;

    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "Provider binding pending",
      reviewerHost: "Provider binding pending",
      independence: "verification pending",
    });
    expect(verificationPairRows(report)[0]).toMatchObject({
      creator: expect.stringContaining("Provider binding pending"),
      reviewer: expect.stringContaining("Provider binding pending"),
    });
    expect(watchFindingLine({ id: "station_architecture", role: "architecture" }, report)).toBe(
      "Provider binding pending",
    );
  });

  test("counts SHOTS from PNG paths, not HTML or JSON receipts", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: { status: 200, body: "<title>App</title>" },
      screenshotCaptured: true,
      digest: "abc123",
    });
    expect(isImageEvidencePath(".openfactory/artifacts/abc123/primary.png")).toBe(true);
    expect(isImageEvidencePath(".openfactory/artifacts/abc123/primary.html")).toBe(false);
    expect(artifactFileUri("/tmp/factory-app", ".openfactory/artifacts/abc123/primary.png")).toBe(
      "file:///tmp/factory-app/.openfactory/artifacts/abc123/primary.png",
    );
    const summary = verificationSummary({ report, knowledge: null });
    expect(summary.screenshots).toBe(1);
    expect(verificationStats(summary).find((item) => item.id === "shots")).toEqual({
      id: "shots",
      value: "1",
      label: "SHOTS",
    });
    expect(report.visual.find((item) => item.id === "shot")?.path).toBe(
      ".openfactory/artifacts/abc123/primary.png",
    );
  });

  test("Visual names a missing primary.png as shot skipped", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: { status: 200, body: "<title>App</title>" },
      screenshotCaptured: false,
      digest: "abc123",
    });
    const board = verificationBoard(report, null);
    const shot = board.tabs.find((tab) => tab.id === "shot");
    expect(shot).toMatchObject({
      status: "skipped",
      detail: "shot skipped",
      path: null,
    });
    expect(verificationTabStatus(shot ?? { status: "pending" })).toBe("shot skipped");
    expect(verificationSummary({ report, knowledge: null }).screenshots).toBe(0);
  });

  test("keeps Claude vs Codex findings after accept and writes docs markdown", () => {
    const report = buildRunReport({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "claude/opus"),
          station("checking", "codex/gpt-5.4", "implementation"),
        ],
      }),
      engineTasks: [
        {
          id: "station_implementation",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_maker",
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            generation: 1,
          },
        },
        {
          id: "station_checking",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_checker",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            generation: 1,
          },
        },
      ],
      events: [
        {
          authorRole: "implementation",
          reviewerRole: "checking",
          outcome: "bounce",
          summary: "Empty submit does not keep the task",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "Claude",
      reviewerHost: "Codex",
      observation: "Empty submit does not keep the task",
      status: "resolved",
    });
    expect(
      watchFindingLine({ id: "station_implementation", role: "implementation" }, report),
    ).toContain("Claude → Codex");
    expect(watchFindingLine({ id: "station_checking", role: "checking" }, report)).toContain(
      "Empty submit does not keep the task",
    );
    expect(verificationPairRows(report)[0]).toMatchObject({
      creator: expect.stringContaining("Claude"),
      reviewer: expect.stringContaining("Codex"),
      observation: "Empty submit does not keep the task",
    });
    expect(verificationPairRows(report)[0]?.observation).not.toBe("Checker accepted.");
    const section = renderMakerCheckerFindingsMarkdown(verificationFindingRows(report));
    expect(section).toContain("## Maker and Checker findings");
    expect(section).toContain("Claude → Codex");
    expect(section).toContain("Empty submit does not keep the task");
    const next = upsertMakerCheckerFindings("# Verification summary\n\nOld narrative.\n", section);
    expect(next).toContain("Old narrative.");
    expect(next).toContain("Claude → Codex");
    const replaced = upsertMakerCheckerFindings(next, section);
    expect(replaced.match(/## Maker and Checker findings/g)).toHaveLength(1);
  });

  test("names OpenCode vs Claude on Verification after first-pass accept", () => {
    const report = buildRunReport({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "opencode/opencode/glm-5"),
          station("checking", "claude/opus", "implementation"),
        ],
      }),
      engineTasks: [
        {
          id: "station_implementation",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_maker",
            provider: "opencode/opencode/glm-5",
            independenceClass: "opencode-agent",
            generation: 1,
          },
        },
        {
          id: "station_checking",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_checker",
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            generation: 1,
          },
        },
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });
    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "OpenCode",
      reviewerHost: "Claude",
      independence: "independent",
      status: "resolved",
    });
    expect(verificationPairRows(report)[0]?.creator).toContain("OpenCode");
    expect(verificationPairRows(report)[0]?.reviewer).toContain("Claude");
    expect(verificationSummary({ report, knowledge: null }).findings).toBe(0);
    expect(verificationSummary({ report, knowledge: null }).misses).toEqual([]);
  });

  test("keeps OpenCode vs Claude bounce text after accept", () => {
    const report = buildRunReport({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "opencode/opencode/glm-5"),
          station("checking", "claude/opus", "implementation"),
        ],
      }),
      engineTasks: [
        {
          id: "station_implementation",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_maker",
            provider: "opencode/opencode/glm-5",
            independenceClass: "opencode-agent",
            generation: 1,
          },
        },
        {
          id: "station_checking",
          status: "completed",
          resolvedBinding: {
            agentId: "agent_checker",
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            generation: 1,
          },
        },
      ],
      events: [
        {
          authorRole: "implementation",
          reviewerRole: "checking",
          outcome: "bounce",
          summary: "Empty submit does not keep the task",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    expect(verificationSummary({ report, knowledge: null }).banner).toContain(
      "OpenCode vs Claude on Implementation: Empty submit does not keep the task",
    );
    expect(verificationFindingRows(report)[0]).toMatchObject({
      creatorHost: "OpenCode",
      reviewerHost: "Claude",
      observation: "Empty submit does not keep the task",
      status: "resolved",
    });
    expect(verificationPairRows(report)[0]).toMatchObject({
      observation: "Empty submit does not keep the task",
      fix: "Creator revised; checker accepted",
    });
    expect(
      watchFindingLine({ id: "station_implementation", role: "implementation" }, report),
    ).toContain("OpenCode → Claude");
    expect(watchFindingLine({ id: "station_checking", role: "checking" }, report)).toContain(
      "Empty submit does not keep the task",
    );
    expect(verificationFindingRows(report)[0]?.observation).not.toBe("Checker accepted.");
  });
});
