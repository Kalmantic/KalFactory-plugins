import { describe, expect, test } from "vitest";
import { FactoryPlanSchema, StationAssignmentSchema } from "../contracts.shared";
import type { ProviderModelRef } from "../ids.shared";
import {
  buildRunReport,
  FactoryRunReportSchema,
  launchPrepArgv,
  pagePreview,
  parseStartCommandFromRunSteps,
  refreshHostEvidence,
  refreshProductLookEvidence,
  withRunnableSteps,
  enrichRunGateOutcomes,
  CHANGED_FILES_LIMIT,
  projectChangedFiles,
  hostTestRun,
  isSkillPath,
} from "./run-report.shared";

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

function completedTask(
  id: string,
  provider: ProviderModelRef,
  independenceClass: string,
  generation = 1,
) {
  return {
    id,
    status: "completed",
    resolvedBinding: {
      provider,
      independenceClass,
      agentId: `agent_${id}`,
      generation,
    },
  };
}

describe("buildRunReport", () => {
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

  test("outcome enrichment retains repair history and recorded upgrade bindings", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_checking", "claude/opus", "anthropic-claude"),
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });
    const prior = report.chains.find((chain) => chain.id === "station_checking")!;
    prior.bounceCount = 3;
    prior.excerpt = "Accepted after three repairs and an upgrade review.";
    prior.checkerProvider = "claude/upgrade-checker";
    const admitted = structuredClone(report);
    const fresh = admitted.chains.find((chain) => chain.id === "station_checking")!;
    fresh.bounceCount = 0;
    fresh.excerpt = "No event history in the new projection";
    fresh.checkerProvider = "claude/opus";
    fresh.acceptedOutcomeIds = ["add_task"];
    const enriched = enrichRunGateOutcomes(report, admitted);
    expect(enriched).toEqual({
      ...report,
      chains: report.chains.map((chain) =>
        chain.id === prior.id ? { ...chain, acceptedOutcomeIds: ["add_task"] } : chain,
      ),
    });
    expect(prior.acceptedOutcomeIds).toBeUndefined();
  });

  test.each([
    "accepted",
    "pending",
    "rejected",
    "single_path",
    "unresolved",
    "other_checker",
  ] as const)(
    "projects source-bound outcome and image evidence only for its independently accepted Checker: %s",
    (condition) => {
      const author = completedTask("station_integration", "codex/gpt-5.4", "openai-codex");
      const checker = completedTask("station_checking", "claude/opus", "anthropic-claude");
      if (condition === "single_path") checker.resolvedBinding.independenceClass = "openai-codex";
      const engineTasks = [
        author,
        condition === "unresolved" ? { id: checker.id, status: checker.status } : checker,
      ];
      const report = buildRunReport({
        plan,
        engineTasks,
        events: [],
        cwd: "/tmp/factory-app",
        reviewVerdicts: {
          station_checking:
            condition === "pending" ? "pending" : condition === "rejected" ? "reject" : "accept",
        },
        hostScenarioEvidence: [
          {
            checkerStationId:
              condition === "other_checker" ? "not_this_checker" : "station_checking",
            acceptedOutcomeIds: ["add_task"],
            visual: [
              {
                id: "host:checking:add",
                title: "Add a task (390×844)",
                status: "verified",
                detail: "Validated scenario",
                path: ".openfactory/artifacts/capture/image.png",
              },
            ],
          },
        ],
      });
      expect(
        report.chains.find((chain) => chain.id === "station_checking")?.acceptedOutcomeIds,
      ).toEqual(condition === "accepted" ? ["add_task"] : undefined);
      expect(report.visual.filter((item) => item.id.startsWith("host:"))).toHaveLength(
        condition === "accepted" ? 1 : 0,
      );
      expect(
        report.chains.find((chain) => chain.id === "station_architecture_review")
          ?.acceptedOutcomeIds,
      ).toBeUndefined();
    },
  );

  test("names maker and checker, counts catches, and verifies captured UI pixels", async () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_architecture_review", "claude/opus", "anthropic-claude"),
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        {
          id: "station_checking",
          status: "started",
          resolvedBinding: {
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            agentId: "agent_checking",
            generation: 1,
          },
        },
      ],
      events: [
        {
          authorRole: "architecture",
          reviewerRole: "architectureReview",
          outcome: "bounce",
          summary: "unowned app.js",
          generation: 1,
        },
      ],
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
        body: '<html><title>Student todos</title><body><h1>Inbox</h1><label>Title</label><input placeholder="Add a todo"><button>Add</button></body></html>',
      },
      digest: "abc123",
    });

    expect(report.chains[0]).toMatchObject({
      label: "Architecture",
      makerName: "CTO Owen",
      makerProvider: "codex/gpt-5.4",
      checkerName: "Reviewer Quinn",
      checkerProvider: "claude/opus",
      independence: "independent",
      verdict: "accept",
      bounceCount: 1,
    });
    expect(report.chains[1]?.verdict).toBe("pending");
    expect(report.catchCount).toBe(1);
    expect(report.catches[0]?.summary).toBe("unowned app.js");
    expect(report.humanCounterfactual).toContain("Observed checker independence: 2/2 gates.");
    expect(report.humanCounterfactual).toContain("1 checker finding: Architecture: unowned app.js");
    expect(report.verified).toEqual(
      expect.arrayContaining(["Architecture", "Host capture of GET /health"]),
    );
    expect(report.pending).toEqual(expect.arrayContaining(["Integrated product"]));
    expect(report.notVerified).toEqual(expect.arrayContaining(["Integrated product"]));
    expect(report.visual.find((item) => item.id === "pixels")).toMatchObject({
      status: "verified",
      path: ".openfactory/artifacts/abc123/visual-review.v1.json",
    });
    expect(report.visual.find((item) => item.id === "look")).toMatchObject({
      id: "look",
      status: "failed",
      path: ".openfactory/artifacts/abc123/product-look.v1.json",
    });
    expect(report.visual.find((item) => item.id === "page")?.path).toBe(
      ".openfactory/artifacts/abc123/primary.html",
    );
    expect(report.visual.find((item) => item.id === "shot")).toMatchObject({
      status: "skipped",
      detail: "shot skipped",
      path: null,
    });
    expect(report.runSteps[0]).toBe("cd /tmp/factory-app");
    expect(report.runSteps[1]).toBe("PORT=3000 node server.mjs");
    expect(report.deploySteps[0]).toBe("Factory does not publish this app to a host.");
  });

  test("a completed checker whose last catch is exhausted is not verified", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_architecture_review", "claude/opus", "anthropic-claude"),
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_checking", "claude/opus", "anthropic-claude"),
      ],
      events: [
        {
          authorRole: "integration",
          reviewerRole: "checking",
          outcome: "exhausted",
          summary:
            "The primary action still has a no-op failure path. Clicking `Say echo` with an empty field returns immediately with no visible error.",
          generation: 3,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    expect(report.chains[1]).toMatchObject({
      label: "Integrated product",
      verdict: "reject",
    });
    expect(report.verified).not.toContain("Integrated product");
    expect(report.notVerified).toEqual(expect.arrayContaining(["Integrated product"]));
  });

  test("uses strict checkpoint review verdicts instead of treating completion as acceptance", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_architecture_review", "claude/opus", "anthropic-claude"),
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_checking", "claude/opus", "anthropic-claude"),
      ],
      reviewVerdicts: {
        station_architecture_review: "pending",
        station_checking: "reject",
      },
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(report.chains[1]).toMatchObject({
      verdict: "reject",
      excerpt: "Checker rejected.",
    });
    expect(report.chains[0]).toMatchObject({
      verdict: "pending",
      excerpt: "Independent verification pending.",
    });
    expect(report.verified).not.toContain("Architecture");
    expect(report.verified).not.toContain("Integrated product");
    expect(report.notVerified).toContain("Integrated product");
  });

  test("keeps the Checker finding in the chain excerpt after accept", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_architecture_review", "claude/opus", "anthropic-claude"),
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_checking", "claude/opus", "anthropic-claude"),
      ],
      reviewVerdicts: {
        station_architecture_review: "accept",
        station_checking: "accept",
      },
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
    expect(report.chains[0]).toMatchObject({
      verdict: "accept",
      excerpt: "GET / is not contracted",
    });
  });

  test("uses final accepted fallback evidence rather than planned providers", () => {
    const report = buildRunReport({
      plan: FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "codex/gpt-5.3"),
          station("checking", "codex/gpt-5.3", "implementation"),
        ],
      }),
      engineTasks: [
        completedTask("station_implementation", "codex/gpt-5.3", "openai-codex", 2),
        completedTask("station_checking", "claude/opus", "anthropic-claude", 3),
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(report.chains[0]).toMatchObject({
      makerProvider: "codex/gpt-5.3",
      checkerProvider: "claude/opus",
      independence: "independent",
      assignedPair: {
        makerProvider: "codex/gpt-5.3",
        checkerProvider: "codex/gpt-5.3",
        differentClasses: false,
      },
    });
  });

  test("never calls same-class completed evidence independent", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_architecture_review", "codex/gpt-5.3", "openai-codex"),
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(report.chains[0]).toMatchObject({
      makerProvider: "codex/gpt-5.4",
      checkerProvider: "codex/gpt-5.3",
      independence: "single_path",
    });
  });

  test("unresolved tasks retain the assigned pair without changing execution proof", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });

    expect(report.chains[0]).toMatchObject({
      makerProvider: "not recorded",
      checkerProvider: "not recorded",
      independence: "single_path",
      assignedPair: {
        makerProvider: "codex/gpt-5.4",
        checkerProvider: "claude/opus",
        differentClasses: true,
      },
    });
    expect(report.chains[0]?.bindingEvidence).toBeUndefined();
  });

  test.each(["repairing", "finished"] as const)(
    "quota-recovered Maker attribution uses only the %s generation's typed result",
    (phase) => {
      const recoveryPlan = FactoryPlanSchema.parse({
        revision: 1,
        resolvedAssurance: "independent",
        stations: [
          station("implementation", "codex/gpt-5.4-mini"),
          station("checking", "codex/gpt-6-luna", "implementation"),
        ],
      });
      const maker = completedTask(
        "station_implementation",
        "claude/claude-haiku-4-5",
        "anthropic-claude",
        4,
      );
      const report = buildRunReport({
        plan: recoveryPlan,
        engineTasks: [
          phase === "repairing" ? { id: maker.id, status: "started" } : maker,
          { id: "station_checking", status: phase === "repairing" ? "queued" : "failed" },
        ],
        events: [
          {
            authorRole: "implementation",
            reviewerRole: "checking",
            outcome: "bounce",
            summary: "Claude missed the approved brief citation.",
            generation: 1,
          },
        ],
        cwd: "/tmp/factory-quota-recovery",
      });
      expect(report.chains[0]).toMatchObject({
        makerProvider: phase === "repairing" ? "not recorded" : "claude/claude-haiku-4-5",
        checkerProvider: "not recorded",
        independence: "single_path",
        verdict: phase === "repairing" ? "pending" : "failed",
        bounceCount: 1,
        assignedPair: {
          makerProvider: "codex/gpt-5.4-mini",
          checkerProvider: "codex/gpt-6-luna",
          differentClasses: false,
        },
      });
      expect(report.chains[0]?.bindingEvidence).toBeUndefined();
      expect(report.chains[0]?.acceptedOutcomeIds).toBeUndefined();
      expect(report.catches[0]?.summary).toBe("Claude missed the approved brief citation.");
    },
  );

  test("run steps use node when the start binary is the runtime path", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["/usr/local/bin/node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: { status: 200, body: "ok" },
      digest: "abc123",
    });
    expect(report.runSteps[1]).toBe("PORT=3000 node server.mjs");
    expect(report.deploySteps[3]).toBe("Start with: PORT=3000 node server.mjs");
  });

  test("reports full, mixed, and single-path observed checker coverage without human speculation", () => {
    const reportFor = (architectureCheckerClass: string, integrationCheckerClass: string) =>
      buildRunReport({
        plan,
        engineTasks: [
          completedTask("station_architecture", "codex/gpt-5.4", "openai-codex"),
          completedTask("station_architecture_review", "claude/opus", architectureCheckerClass),
          completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
          completedTask("station_checking", "claude/opus", integrationCheckerClass),
        ],
        events: [],
        cwd: "/tmp/factory-app",
      });

    expect(reportFor("anthropic-claude", "anthropic-claude").humanCounterfactual).toBe(
      "Observed checker independence: 2/2 gates. No checker findings were recorded.",
    );
    expect(reportFor("anthropic-claude", "openai-codex").humanCounterfactual).toBe(
      "Observed checker independence: 1/2 gates. No checker findings were recorded.",
    );
    expect(reportFor("openai-codex", "openai-codex").humanCounterfactual).toBe(
      "Observed checker independence: 0/2 gates. No checker findings were recorded.",
    );
  });

  test("an inferred start command does not fail GET /health before host prove", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [{ id: "station_implementation", status: "started" }],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["/usr/local/bin/node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: false,
        exitCode: null,
        signal: null,
        httpStatus: null,
        primaryPath: "/health",
      },
      digest: "b43b7aacdce436ac0001842b8baffbbfbdaf1fd6",
    });
    expect(report.visual.find((item) => item.id === "health")).toEqual({
      id: "health",
      title: "Host capture of GET /health",
      status: "pending",
      detail: "Host HTTP prove has not run.",
      path: null,
    });
    expect(report.visual.find((item) => item.id === "shot")).toBeUndefined();
  });

  test("a host prove without primary.png records shot skipped", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [{ id: "station_handoff", status: "completed" }],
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
    expect(report.visual.find((item) => item.id === "shot")).toEqual({
      id: "shot",
      title: "Host screenshot of the running UI",
      status: "skipped",
      detail: "shot skipped",
      path: null,
    });
  });

  test("uses the persisted effective readiness path in host evidence and run steps", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [{ id: "station_handoff", status: "completed" }],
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
        primaryPath: "/",
      },
      pageProof: { status: 200, body: "<title>App</title>" },
      digest: "root-ready",
    });

    expect(report.visual.find((item) => item.id === "health")).toMatchObject({
      title: "Host capture of GET /",
      detail: "GET / → 200",
    });
    expect(report.runSteps).toContain("Open http://127.0.0.1:3000/ for the health check.");
    expect(parseStartCommandFromRunSteps(report.runSteps)).toEqual({
      command: "node",
      args: ["server.mjs"],
      readyPath: "/",
    });
  });

  test("a crashed host prove fails GET /health", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [{ id: "station_handoff", status: "completed" }],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/factory-app",
        crashed: true,
        ready: false,
        exitCode: 1,
        signal: null,
        httpStatus: null,
        primaryPath: "/health",
      },
      digest: "deadbeef",
    });
    expect(report.visual.find((item) => item.id === "health")).toMatchObject({
      status: "failed",
      path: ".openfactory/artifacts/deadbeef/host-health.json",
    });
  });

  test("npm start run steps include npm install", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
      runnable: {
        startCommand: ["npm", "start"],
        cwd: "/tmp/factory-app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
      pageProof: { status: 200, body: "ok" },
      digest: "abc123",
    });
    expect(report.runSteps[1]).toBe("npm install");
    expect(report.runSteps[2]).toBe("PORT=3000 npm start");
  });

  test("parseStartCommandFromRunSteps reads the PORT launch line", () => {
    expect(
      parseStartCommandFromRunSteps([
        "cd /tmp/app",
        "npm install",
        "PORT=3000 npm start",
        "Open http://127.0.0.1:3000/health for the health check.",
      ]),
    ).toEqual({ command: "npm", args: ["start"], readyPath: "/health" });
    expect(parseStartCommandFromRunSteps(["PORT=3000 node server.mjs"])).toEqual({
      command: "node",
      args: ["server.mjs"],
      readyPath: "/health",
    });
    expect(parseStartCommandFromRunSteps(["Start with: PORT=3000 python3 server.py"])).toEqual({
      command: "python3",
      args: ["server.py"],
      readyPath: "/health",
    });
    expect(parseStartCommandFromRunSteps(["Waiting for a crash-free prove"])).toBeNull();
  });

  test("launch prep is npm install when the start command or run steps need it", () => {
    expect(launchPrepArgv(["node", "server.mjs"])).toEqual([]);
    expect(launchPrepArgv(["python3", "server.py"])).toEqual([]);
    expect(launchPrepArgv(["npm", "start"])).toEqual([
      ["npm", "install"],
      ["npm", "rebuild"],
    ]);
    expect(
      launchPrepArgv(["node", "server.mjs"], ["npm install", "PORT=3000 node server.mjs"]),
    ).toEqual([
      ["npm", "install"],
      ["npm", "rebuild"],
    ]);
  });

  test("replaces waiting run steps with the salvaged prove command", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [
        { id: "station_architecture", status: "completed" },
        { id: "station_architecture_review", status: "completed" },
      ],
      events: [],
      cwd: "/tmp/factory-app",
    });
    expect(report.runSteps[0]).toMatch(/^Waiting for a crash-free prove/);
    const refreshed = withRunnableSteps(report, "/tmp/factory-app", {
      startCommand: ["node", "server.mjs"],
      cwd: "/tmp/factory-app",
      crashed: false,
      ready: true,
      exitCode: null,
      signal: null,
      httpStatus: 200,
      primaryPath: "/health",
    });
    expect(refreshed.runSteps).toEqual([
      "cd /tmp/factory-app",
      "PORT=3000 node server.mjs",
      "Open http://127.0.0.1:3000/health for the health check.",
      "Open http://127.0.0.1:3000/ for the app.",
    ]);
  });

  test("pagePreview prefers the HTML title", () => {
    expect(pagePreview("<title>Student todos</title>")).toBe("Student todos");
  });

  test("docs evidence is verified or not verified independently of the knowledge receipt", () => {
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
          id: "readme",
          title: "README",
          status: "verified",
          detail: "present",
          path: "README.md",
        },
        {
          id: "wiki",
          title: "OpenWiki",
          status: "failed",
          detail: "missing",
          path: null,
        },
      ],
    });
    expect(report.verified).toEqual(expect.arrayContaining(["README"]));
    expect(report.notVerified).toEqual(expect.arrayContaining(["OpenWiki"]));
    expect(report.docs?.find((item) => item.id === "wiki")?.status).toBe("failed");
  });

  test("refreshHostEvidence keeps maker-checker catches and updates look lists", () => {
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
          summary: "Codex missed save-titled-note: GET / was not contracted",
          generation: 1,
        },
      ],
      cwd: "/tmp/factory-app",
    });
    const stale = {
      ...report,
      visual: report.visual.map((item) =>
        item.id === "look" ? { ...item, status: "failed" as const, detail: "truncated" } : item,
      ),
      notVerified: [...(report.notVerified ?? []), "Real product look (layout, CSS, and graphics)"],
    };
    const refreshed = refreshHostEvidence(
      stale,
      report.visual.map((item) =>
        item.id === "look"
          ? {
              ...item,
              status: "verified" as const,
              detail:
                "Primary page has designed CSS and graphics a stranger would trust as a real product.",
            }
          : item,
      ),
      report.docs ?? [],
    );
    expect(refreshed.catches).toEqual(report.catches);
    expect(refreshed.visual.find((item) => item.id === "look")?.status).toBe("verified");
    expect(refreshed.notVerified).not.toContain("Real product look (layout, CSS, and graphics)");
    expect(refreshed.verified).toContain("Real product look (layout, CSS, and graphics)");
  });

  test("refresh downgrades legacy planned-provider claims without resolved evidence", () => {
    const legacy = FactoryRunReportSchema.parse({
      ...buildRunReport({
        plan,
        engineTasks: [],
        events: [],
        cwd: "/tmp/factory-app",
      }),
      chains: [
        {
          id: "station_architecture_review",
          label: "Architecture",
          makerName: "CTO Owen",
          makerProvider: "codex/gpt-5.4",
          checkerName: "Reviewer Quinn",
          checkerProvider: "claude/opus",
          independence: "independent",
          verdict: "accept",
          bounceCount: 0,
          excerpt: "Checker accepted.",
        },
      ],
      catches: [
        {
          gate: "Architecture",
          checkerName: "Reviewer Quinn",
          checkerProvider: "claude/opus",
          makerName: "CTO Owen",
          makerProvider: "codex/gpt-5.4",
          summary: "Old report used plan assignments.",
          outcome: "bounce",
        },
      ],
      catchCount: 1,
      humanCounterfactual: "Observed checker independence: 1/1 gates.",
    });

    const refreshed = refreshHostEvidence(legacy, legacy.visual, legacy.docs ?? []);

    expect(refreshed.chains[0]).toMatchObject({
      makerProvider: "not recorded",
      checkerProvider: "not recorded",
      independence: "single_path",
    });
    expect(refreshed.catches[0]).toMatchObject({
      makerProvider: "not recorded",
      checkerProvider: "not recorded",
    });
    expect(refreshed.humanCounterfactual).not.toContain("1/1");
    expect(refreshed.humanCounterfactual).toContain("0/1");
  });

  test("validated app evidence replaces only the current product-look projection", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
      pageProof: {
        status: 200,
        body: "<main><label>Habit <input></label><button>Plant habit</button></main>",
      },
    });
    expect(report.visual.find((item) => item.id === "look")?.status).toBe("failed");

    const refreshed = refreshProductLookEvidence(report, {
      id: "look",
      title: "Real product look (layout, CSS, and graphics)",
      status: "verified",
      detail: "Digest-bound Chrome evidence verified the rendered application.",
      path: ".openfactory/app-maker-checker-verification.v1.json",
    });

    expect(refreshed.visual.find((item) => item.id === "look")).toMatchObject({
      status: "verified",
      path: ".openfactory/app-maker-checker-verification.v1.json",
    });
    expect(refreshed.notVerified).not.toContain("Real product look (layout, CSS, and graphics)");
    expect(refreshed.verified).toContain("Real product look (layout, CSS, and graphics)");
  });
});

describe("changed files in the run report", () => {
  const base = "a".repeat(40);
  const commit = "b".repeat(40);
  const plan = FactoryPlanSchema.parse({
    revision: 1,
    resolvedAssurance: "independent",
    stations: [
      station("integration", "codex/gpt-5.4"),
      station("checking", "claude/opus", "integration"),
    ],
  });

  test("lists product files by path and groups the Factory's contract files apart", () => {
    const changed = projectChangedFiles({
      base,
      commit,
      entries: [
        { path: ".openfactory/station-goal.station_integration.md", status: "added" },
        { path: "src/server.mjs", status: "modified" },
        { path: "README.md", status: "added" },
        { path: "public/old.css", status: "deleted" },
        { path: ".openfactory/plan.json", status: "modified" },
      ],
    });
    expect(changed.files.map((file) => file.path)).toEqual([
      "README.md",
      "public/old.css",
      "src/server.mjs",
    ]);
    expect(changed.files.map((file) => file.status)).toEqual(["added", "deleted", "modified"]);
    expect(changed.fileCount).toBe(3);
    expect(changed.contractFiles).toEqual([
      ".openfactory/plan.json",
      ".openfactory/station-goal.station_integration.md",
    ]);
  });

  test("caps the list and keeps the full count", () => {
    const entries = Array.from({ length: CHANGED_FILES_LIMIT + 5 }, (_, index) => ({
      path: `src/file-${String(index).padStart(4, "0")}.ts`,
      status: "added" as const,
    }));
    const changed = projectChangedFiles({ base, commit, entries });
    expect(changed.files).toHaveLength(CHANGED_FILES_LIMIT);
    expect(changed.fileCount).toBe(CHANGED_FILES_LIMIT + 5);
  });

  test("the report carries the list through host evidence and runnable refreshes", () => {
    const changedFiles = projectChangedFiles({
      base,
      commit,
      entries: [{ path: "index.html", status: "added" }],
    });
    const report = buildRunReport({
      plan,
      engineTasks: [
        completedTask("station_integration", "codex/gpt-5.4", "openai-codex"),
        completedTask("station_checking", "claude/opus", "anthropic-claude"),
      ],
      events: [],
      cwd: "/tmp/factory-app",
      changedFiles,
    });
    expect(FactoryRunReportSchema.parse(JSON.parse(JSON.stringify(report))).changedFiles).toEqual(
      changedFiles,
    );
    const refreshed = refreshHostEvidence(report, report.visual, report.docs ?? []);
    expect(refreshed.changedFiles).toEqual(changedFiles);
    expect(withRunnableSteps(refreshed, "/tmp/factory-app", null).changedFiles).toEqual(
      changedFiles,
    );
  });

  test("a report written before the field existed still parses, with no list", () => {
    const report = buildRunReport({
      plan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
    });
    expect("changedFiles" in report).toBe(false);
    expect(FactoryRunReportSchema.parse(report).changedFiles).toBeUndefined();
  });
});

describe("test run and skill files in the run report", () => {
  const plan = FactoryPlanSchema.parse({
    revision: 1,
    resolvedAssurance: "independent",
    stations: [
      station("integration", "codex/gpt-5.4"),
      station("checking", "claude/opus", "integration"),
    ],
  });
  const baseline = (tests: {
    status: "passed" | "failed";
    command: string[];
    detail: string;
    ran?: boolean;
    exitCode?: number | null;
    ranAt?: string;
  }) => ({
    checkerStationId: "station_checking",
    result: { receipt: { appBaseline: { tests } } },
  });

  test("the host's test run comes from the last host check that carried an app baseline", () => {
    const run = hostTestRun([
      baseline({
        status: "failed",
        command: ["npm", "test"],
        detail: "Host npm test failed: 1 failing",
        ran: true,
        exitCode: 1,
        ranAt: "2026-11-14T10:20:00.000Z",
      }),
      { checkerStationId: "station_other", result: { receipt: {} } },
    ]);
    expect(run).toEqual({
      command: ["npm", "test"],
      ran: true,
      passed: false,
      exitCode: 1,
      at: "2026-11-14T10:20:00.000Z",
      stationId: "station_checking",
      detail: "Host npm test failed: 1 failing",
    });
  });

  test("a receipt without execution metadata keeps whether tests ran unknown", () => {
    const run = hostTestRun([
      baseline({
        status: "passed",
        command: ["npm", "test"],
        detail: "Host npm test passed.",
      }),
    ]);
    expect(run).toBeUndefined();
  });

  test("host checks without an app baseline mean this run's checks run no tests", () => {
    expect(hostTestRun([])).toBeNull();
    expect(
      hostTestRun([{ checkerStationId: "station_checking", result: { receipt: {} } }]),
    ).toBeNull();
  });

  test("skill paths: a SKILL.md anywhere, or a file in an agent's skill folder", () => {
    expect(isSkillPath(".claude/skills/run-tests/SKILL.md")).toBe(true);
    expect(isSkillPath(".claude/skills/run-tests/scripts/run.sh")).toBe(true);
    expect(isSkillPath(".agents/skills/deploy/notes.md")).toBe(true);
    expect(isSkillPath(".opencode/skill/lint/SKILL.md")).toBe(true);
    expect(isSkillPath("tools/lint/SKILL.md")).toBe(true);
    expect(isSkillPath("src/skills/player.ts")).toBe(false);
    expect(isSkillPath(".claude/settings.json")).toBe(false);
    expect(isSkillPath(".openfactory/skills/x/SKILL.md")).toBe(false);
  });

  test("the report carries both, and a report without them still parses", () => {
    const testRun = {
      command: ["npm", "test"],
      ran: true,
      passed: true,
      exitCode: 0,
      at: "2026-11-14T10:20:00.000Z",
    };
    const skillFiles = [
      {
        path: ".claude/skills/run-tests/SKILL.md",
        status: "added" as const,
        stationId: "station_integration",
      },
    ];
    const report = buildRunReport({
      plan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
      testRun,
      skillFiles,
    });
    const parsed = FactoryRunReportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(parsed.testRun).toEqual(testRun);
    expect(parsed.skillFiles).toEqual(skillFiles);
    const refreshed = refreshHostEvidence(report, report.visual, report.docs ?? []);
    expect(refreshed.testRun).toEqual(testRun);
    expect(refreshed.skillFiles).toEqual(skillFiles);

    const none = buildRunReport({
      plan,
      engineTasks: [],
      events: [],
      cwd: "/tmp/factory-app",
      testRun: null,
    });
    expect(FactoryRunReportSchema.parse(none).testRun).toBeNull();

    const old = buildRunReport({ plan, engineTasks: [], events: [], cwd: "/tmp/factory-app" });
    expect("testRun" in old || "skillFiles" in old).toBe(false);
  });
});
