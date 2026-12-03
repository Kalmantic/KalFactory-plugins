import type { PluginRepoInsightsResult, PluginTheme } from "@openkals/plugin";
import React from "react";
import { FactoryAidaPane } from "../factory-aida.client";
import type { FactoryAidaState } from "../factory-aida.shared";
import pr from "../fixtures/pr-run.json";
import {
  FactorySnapshotSchema,
  type FactorySnapshot,
} from "../projections/factory-snapshot.shared";

interface PaneInput {
  scene:
    | "waiting"
    | "pending"
    | "unsupported"
    | "error"
    | "preliminary"
    | "report"
    | "full-report"
    | "harness"
    | "run";
  runEvidence?: "passed" | "failed" | "legacy";
  compact: boolean;
  dark: boolean;
  repository: string;
  repositoryKind?: "git" | "non_git" | "directory" | null;
  uiFamily: string;
  baseSize: number;
  refreshing: boolean;
  sourceSessions?: NonNullable<PluginRepoInsightsResult["analysis"]>["sourceSessions"];
}

interface PresentationProbe {
  render: (input: PaneInput) => void;
  calls: () => number;
}

declare global {
  interface Window {
    factoryAidaPanePresentation: PresentationProbe;
  }
}

const coverage: NonNullable<PluginRepoInsightsResult["coverage"]> = {
  sessions: 3,
  scannedRepo: true,
  sources: ["Claude Code", "Codex", "Cursor"],
  caveat: "No sessions is not a clean bill of health. OpenCode sessions are not included.",
};

const report: PluginRepoInsightsResult = {
  state: "ready",
  generatedAt: 1_760_000_000_000,
  coverage,
  readiness: {
    score: 78,
    checks: [
      { label: "Tests", pass: true, note: "Synthetic repo test check" },
      { label: "Review", pass: false, note: "Synthetic review gap" },
    ],
  },
  findings: [
    {
      ruleId: "synthetic-missing-test",
      lens: "Quality",
      severity: "high",
      title: "Synthetic behavior lacks a test",
      recommendation: "Add a focused test",
      costLabel: "~20 min",
    },
  ],
  error: null,
};

const fullReport = {
  ...report,
  readiness: {
    score: 78,
    checks: Array.from({ length: 8 }, (_, index) => ({
      label: `Synthetic check ${String(index + 1)}`,
      pass: index % 2 === 0,
      note: `Safe check note ${String(index + 1)}`,
    })),
  },
  findings: Array.from({ length: 8 }, (_, index) => ({
    ...report.findings[0]!,
    ruleId: `synthetic-finding-${String(index + 1)}`,
    title: `Synthetic finding ${String(index + 1)}`,
    detail: "Observed repeated synthetic verification failures.",
    impact: "Repeated work delays feedback.",
    disclaimer: "Estimate from recorded events, not measured savings.",
    cost: { occurrences: 4, sessions: 2, wastedMs: 1_200_000 },
    lastSeen: 1_760_000_000_000,
  })),
  analysis: {
    version: 1 as const,
    totalFindings: 9,
    totalReadinessChecks: 10,
    warningCount: 3,
    warnings: [
      { source: "claude" as const, kind: "unavailable" as const, count: 2 },
      { source: null, kind: "analysis" as const, count: 1 },
    ],
    sourceSessions: [
      { source: "claude" as const, sessions: 2 },
      { source: "codex" as const, sessions: 1 },
    ],
  },
};

function theme(input: PaneInput): PluginTheme {
  const colors: PluginTheme["colors"] = input.dark
    ? {
        surface0: "#181a18",
        surface1: "#242724",
        border: "#414641",
        foreground: "#f2f4ef",
        foregroundMuted: "#bcc3b8",
        accent: "#97bea0",
        accentForeground: "#162219",
        statusDanger: "#f49b8c",
        statusSuccess: "#9ec8a4",
        statusWarning: "#eac483",
      }
    : {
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
      };
  return {
    colors,
    typography: {
      uiFamily: input.uiFamily,
      dataFamily: "Courier New",
      displayFamily: "Georgia",
      baseSize: input.baseSize,
    },
  };
}

function state(scene: PaneInput["scene"]): FactoryAidaState {
  if (scene === "waiting") return { kind: "waiting", message: "First source checkpoint pending." };
  if (scene === "pending") return { kind: "analyzing" };
  if (scene === "unsupported") return { kind: "unsupported" };
  if (scene === "error") return { kind: "error", message: "Synthetic analyzer unavailable" };
  if (scene === "full-report") return { kind: "report", report: fullReport };
  if (scene === "preliminary")
    return {
      kind: "report",
      report: {
        ...report,
        coverage: { ...coverage, sessions: 0, scannedRepo: false },
        findings: [],
      },
    };
  return { kind: "report", report };
}

function blockedSnapshot(): FactorySnapshot {
  const snapshot = FactorySnapshotSchema.parse(pr);
  return {
    ...snapshot,
    error: "Synthetic provider unavailable",
    watch: {
      ...snapshot.watch,
      tasks: snapshot.watch.tasks.map((task) => ({ ...task, status: "failed" })),
    },
    recoveryEvidence: [
      {
        id: "switch_1",
        title: "Provider switched",
        detail: "Station later completed",
        kind: "provider_switch",
        state: "resolved",
      },
    ],
  };
}

/** A recorded run with loops, a stale handoff and a single-path review; synthetic values. */
function recordedRun(evidence: PaneInput["runEvidence"]): FactorySnapshot {
  const tasks = [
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
  ];
  const snapshot = FactorySnapshotSchema.parse({
    factoryId: "factory_fixture",
    revision: 9,
    status: "running",
    plane: "watch",
    goal: "Build a tiny todo app",
    mode: "greenfield_product",
    deliveryLabel: null,
    runnable: {
      startCommand: ["npm", "start"],
      cwd: "/tmp/todo",
      crashed: false,
      ready: true,
      exitCode: null,
      signal: null,
      httpStatus: 200,
      primaryPath: "/health",
    },
    watch: {
      routing: { decidedTeam: [], why: "fixture", ran: [] },
      tasks,
      spans: [
        {
          id: "s1",
          stationId: "station_discovery",
          label: "Ada",
          startedAt: "2026-11-14T10:00:00.000Z",
          endedAt: "2026-11-14T10:09:00.000Z",
        },
        {
          id: "s2",
          stationId: "station_implementation",
          label: "Kent",
          startedAt: "2026-11-14T10:10:00.000Z",
          endedAt: "2026-11-14T10:52:00.000Z",
        },
      ],
      handoffs: [
        {
          sourceStationId: "station_discovery",
          targetStationId: "station_implementation",
          sourceGeneration: 1,
          targetGeneration: 1,
          sourceKind: "contract",
          sourcePath: ".openfactory/intent-contract.v1.json",
          sourceDigest: "a".repeat(64),
          targetAgentId: "agent_kent",
          targetProvider: "opencode/minimax/MiniMax-M2.7",
          targetAgentGeneration: 1,
          targetMessageId: "m1",
          acceptedAt: "2026-11-14T10:10:00.000Z",
          summary: "Intent contract",
        },
      ],
    },
    runReport: {
      chains: [
        {
          id: "station_checking",
          label: "Implementation",
          makerName: "Kent",
          makerProvider: "opencode/minimax/MiniMax-M2.7",
          checkerName: "Rosa",
          checkerProvider: "codex/gpt-5.4",
          independence: "single_path",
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
          summary: "The list does not persist after a reload.",
          outcome: "bounce",
        },
      ],
      catchCount: 1,
      verified: [],
      pending: [],
      notVerified: ["Implementation"],
      humanCounterfactual: "Synthetic.",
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
    },
  });
  if (!evidence || evidence === "legacy") return snapshot;
  const report = snapshot.runReport;
  if (!report || !snapshot.watch) throw new Error("Recorded run fixture is incomplete");
  const passed = evidence === "passed";
  snapshot.status = passed ? "verified" : "needs_attention";
  snapshot.watch.tasks = snapshot.watch.tasks.map((task) => ({
    ...task,
    status: passed ? "completed" : "failed",
  }));
  snapshot.runReport = {
    ...report,
    chains: report.chains.map((chain) => ({ ...chain, verdict: passed ? "accept" : "reject" })),
    testRun: {
      command: ["npm", "test"],
      ran: true,
      passed,
      exitCode: passed ? 0 : 1,
      at: "2026-11-15T10:00:00.000Z",
      stationId: "station_checking",
    },
    skillFiles: [
      {
        path: ".claude/skills/check-ui/SKILL.md",
        status: "added",
        stationId: "station_implementation",
      },
    ],
  };
  return snapshot;
}

const recordedControls = [
  { stationId: "station_discovery", generation: 3, provider: "claude/sonnet" },
  { stationId: "station_implementation", generation: 4, provider: "opencode/minimax/MiniMax-M2.7" },
  { stationId: "station_checking", generation: 1, provider: "codex/gpt-5.4" },
];

function controlsForEvidence(evidence: PaneInput["runEvidence"]) {
  if (!evidence || evidence === "legacy") return recordedControls;
  return recordedControls.map((control) => ({
    ...control,
    stalls: control.stationId === "station_implementation" ? 2 : 0,
    failures:
      control.stationId === "station_implementation"
        ? [
            {
              code: "incomplete_handoff",
              at: "2026-11-15T09:00:00.000Z",
              generation: 1,
            },
          ]
        : [],
  }));
}

interface ProbeRoot {
  render: (children: React.ReactNode) => void;
}

interface ProbeRenderer {
  createRoot: (element: HTMLElement) => ProbeRoot;
  flushSync: (action: () => void) => void;
}

/** Real ReactDOM and RN-Web are supplied by the standalone browser harness. */
export function mountPanePresentation({ createRoot, flushSync }: ProbeRenderer): void {
  const element = document.getElementById("root");
  if (!element) throw new Error("The controlled pane fixture requires its own root.");
  const root = createRoot(element);
  let calls = 0;
  window.factoryAidaPanePresentation = {
    render(input) {
      const snapshot =
        input.scene === "harness"
          ? blockedSnapshot()
          : input.scene === "run"
            ? recordedRun(input.runEvidence)
            : null;
      flushSync(() =>
        root.render(
          <section style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
            <p style={{ margin: 0, padding: 4, fontSize: 11 }}>
              CONTROLLED UI FIXTURE · SYNTHETIC REPORT · NO BACKEND SCAN
            </p>
            <FactoryAidaPane
              theme={theme(input)}
              compact={input.compact}
              repository={input.repository}
              repositoryKind={input.repositoryKind}
              state={(() => {
                const current = state(input.scene);
                if (current.kind !== "report" || !current.report.analysis || !input.sourceSessions)
                  return current;
                return {
                  ...current,
                  report: {
                    ...current.report,
                    analysis: { ...current.report.analysis, sourceSessions: input.sourceSessions },
                  },
                };
              })()}
              refreshing={input.refreshing}
              onRefresh={() => {
                calls += 1;
              }}
              scanReason={input.scene === "harness" ? "Station failure" : "Manual inspection"}
              snapshot={snapshot}
              controls={input.scene === "run" ? controlsForEvidence(input.runEvidence) : undefined}
              skills={
                input.scene === "run"
                  ? [{ name: "Playwright", description: "Drive a browser." }]
                  : null
              }
            />
          </section>,
        ),
      );
    },
    calls: () => calls,
  };
}
