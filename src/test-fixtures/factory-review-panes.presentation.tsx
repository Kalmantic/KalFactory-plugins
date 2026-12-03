import type { PluginTheme } from "@openkals/plugin";
import React from "react";
import { BriefReadingPane } from "../factory-brief-reading.client";
import { createFloorStyles } from "../factory-floor-kit.client";
import { FactoryReviewActionBar, OutputPane, VerificationPane } from "../factory-panes.client";
import { MISSING_RUNNABLE_RECEIPT } from "../factory-host-check-eligibility.shared";
import type { BriefContinueTarget } from "../projections/factory-brief.shared";
import {
  FactorySnapshotSchema,
  type FactorySnapshot,
} from "../projections/factory-snapshot.shared";
import { FactoryRunReportSchema, type FactoryRunReport } from "../projections/run-report.shared";

interface ReviewPresentationInput {
  mode: FactorySnapshot["mode"];
  compact: boolean;
  dark: boolean;
  uiFamily: string;
  baseSize: number;
  missing: boolean;
  busy: boolean;
  target: BriefContinueTarget;
  pane?: "brief" | "verification" | "output";
  /** `progress` and `passed` are a task-list run read as requirements; the rest are edge cases. */
  scene?: "mixed" | "missing" | "pending" | "rejected" | "unbound" | "passed" | "progress";
  actionState?: "repair" | "retry" | "blocked" | "stale" | "host-only" | "forming" | "delivered";
  runnableState?: "missing" | "crashed" | "ready";
  previewUrl?: string | null;
  runErrorOperation?: "start" | "stop" | null;
  runPending?: boolean;
  runError?: string | null;
  operationError?: string | null;
  hostDuplicate?: boolean;
  /** Records the run's changed files on the report, as a delivered run does. */
  changedFiles?: boolean;
}

interface ProbeRoot {
  render: (children: React.ReactNode) => void;
}

interface ProbeRenderer {
  createRoot: (element: HTMLElement) => ProbeRoot;
  flushSync: (action: () => void) => void;
}

declare global {
  interface Window {
    factoryReviewPanesPresentation: {
      render: (input: ReviewPresentationInput) => void;
      calls: () => string[];
      original: () => string;
    };
  }
}

function presentationTheme(input: ReviewPresentationInput): PluginTheme {
  return {
    colors: input.dark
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
          surface0: "#faf9f6",
          surface1: "#f0f2ea",
          border: "#e3e6db",
          foreground: "#292e25",
          foregroundMuted: "#6b7363",
          accent: "#334a37",
          accentForeground: "#fffefa",
          statusDanger: "#a4470f",
          statusSuccess: "#356644",
          statusWarning: "#80612c",
        },
    typography: {
      uiFamily: input.uiFamily,
      dataFamily: "Courier New",
      displayFamily: "Georgia",
      baseSize: input.baseSize,
    },
  };
}

const originalRequest = [
  "Build the app, then change it from Floor.",
  "Export the current ledger view completely and safely.",
  "Preserve the active date range and account filters.",
  ...Array.from(
    { length: 12 },
    (_, index) =>
      `Synthetic recorded requirement ${index + 1}: retain the complete source detail without clipping.`,
  ),
  "FINAL ORIGINAL REQUIREMENT: preserve every user-provided boundary.",
].join("\n");

function presentationSnapshot(input: ReviewPresentationInput): FactorySnapshot {
  return {
    factoryId: "factory_reviewfixture",
    revision: 1,
    status: "running",
    plane: "brief",
    goal: originalRequest,
    mode: input.mode,
    deliveryLabel: null,
    watch: {
      tasks: [
        {
          id: "station_scope",
          role: "discovery",
          label: "Scope",
          status: "completed",
          dependsOn: [],
        },
        {
          id: "station_plan",
          role: "approach",
          label: "Approach",
          status: "started",
          dependsOn: ["station_scope"],
        },
        {
          id: "station_build",
          role: "implementation",
          label: "Implementation",
          status: "queued",
          dependsOn: ["station_plan"],
        },
      ],
      spans: [],
      routing: { decidedTeam: [], ran: [], why: "Synthetic controlled presentation fixture" },
    },
    ...(input.missing
      ? {}
      : {
          knowledge: {
            requirementTitle: "Every filtered record. A CSV you can trust.",
            requirementBody: "Export the matching ledger rows safely.",
            proofLabel: "Pending verification",
            proofDetail: "No recorded test execution in this synthetic fixture",
            nextDecisionTitle: "Review the recorded Game Plan",
            nextDecisionDetail: "Confirm the scope and proposed checks before continuing",
            nextDecisionTarget: input.target,
            insights: [],
            designVsShipped: {
              designed: "Preserve all active filters",
              shipped: "Implementation has not completed",
              gap: "No shipped result recorded yet",
            },
            wiki: [
              {
                id: "gamePlan" as const,
                title: "Game Plan",
                status: "ready" as const,
                summary: "Recorded scope and assumptions",
                blocks: [
                  {
                    heading: "Scope and assumptions",
                    body: "Scope: the current filtered view only.\nAssumption: confirm whether export requires a row limit. This is not user approval.",
                    path: "wiki/game-plan.md",
                  },
                ],
              },
              {
                id: "requirements" as const,
                title: "Requirements",
                status: "ready" as const,
                summary: "Recorded export requirements",
                blocks: [
                  {
                    heading: "Keep the current view",
                    body: "Use current account and date-range filters without changing ledger columns.",
                    path: "wiki/requirements.md",
                  },
                ],
              },
              {
                id: "tests" as const,
                title: "Test cases",
                status: "ready" as const,
                summary: "Recorded proposed acceptance",
                blocks: [
                  {
                    heading: "Preserve active filters",
                    body: "The download contains only rows matching the active view.",
                    path: "wiki/test-cases.md",
                  },
                  {
                    heading: "Export every matching row",
                    body: "The result is not limited to the visible page.",
                    path: "wiki/test-cases.md",
                  },
                  {
                    heading: "Escape formula-like cells",
                    body: "Spreadsheet applications do not interpret formula-like values as formulas.",
                    path: "wiki/test-cases.md",
                  },
                ],
              },
            ],
          },
        }),
  };
}

function reviewReport(
  scene: ReviewPresentationInput["scene"],
  hostDuplicate = false,
): FactoryRunReport {
  const accepted = {
    id: "accepted",
    label: "Integrated product",
    makerName: "Synthetic Maker",
    makerProvider: "claude/opus",
    checkerName: "Synthetic Checker",
    checkerProvider: "codex/gpt-5.5",
    bindingEvidence: "resolved" as const,
    independence: "independent" as const,
    verdict: "accept" as const,
    bounceCount: 1,
    excerpt: "Recorded independent acceptance after the filter repair.",
  };
  const rejected = {
    ...accepted,
    id: "rejected",
    label: "Approach",
    verdict: "reject" as const,
    excerpt: "Synthetic Checker rejected: preserve the active account filter.",
  };
  const pending = {
    ...accepted,
    id: "pending",
    label: "Architecture",
    verdict: "pending" as const,
    excerpt: "The assigned independent review has not completed.",
  };
  const { bindingEvidence: _binding, ...unbound } = {
    ...accepted,
    id: "unbound",
    label: "Unbound accepted gate",
    excerpt: "Synthetic acceptance without execution binding evidence.",
  };
  const single = {
    ...accepted,
    id: "single",
    label: "Same-family accepted gate",
    independence: "single_path" as const,
    checkerProvider: "claude/sonnet",
    excerpt: "Recorded same-family review is not independent acceptance.",
  };
  const chains =
    scene === "passed"
      ? [accepted]
      : scene === "pending"
        ? [pending]
        : scene === "rejected"
          ? [rejected]
          : scene === "unbound"
            ? [unbound]
            : [accepted, rejected, pending, unbound, single];
  return FactoryRunReportSchema.parse({
    chains,
    catches:
      scene === "mixed"
        ? [
            {
              gate: "Integrated product",
              makerName: "Synthetic Maker",
              makerProvider: "claude/opus",
              checkerName: "Synthetic Checker",
              checkerProvider: "codex/gpt-5.5",
              bindingEvidence: "resolved",
              summary: "Synthetic historical finding: account filter was omitted before repair.",
              outcome: "bounce",
            },
          ]
        : [],
    catchCount: scene === "mixed" ? 1 : 0,
    verified: [],
    pending: [],
    humanCounterfactual: "Not measured",
    visual:
      scene === "mixed"
        ? [
            {
              id: "desktop",
              title: "Desktop screenshot",
              status: "verified",
              detail: "Synthetic recorded wide viewport evidence.",
              path: "artifacts/wide.png",
            },
            {
              id: "compact",
              title: "Compact screenshot",
              status: "skipped",
              detail: "No compact screenshot was captured.",
              path: null,
            },
            {
              id: "health",
              title: "App readiness",
              status: "failed",
              detail: "Synthetic recorded health path returned 404.",
              path: null,
            },
          ]
        : [],
    docs:
      scene === "mixed"
        ? [
            {
              id: "wiki",
              title: "Wiki",
              status: "verified",
              detail: "Synthetic retained Wiki receipt",
              path: "wiki/index.md",
            },
            ...(hostDuplicate
              ? [
                  {
                    id: "desktop",
                    title: "Desktop receipt conflict",
                    status: "failed",
                    detail:
                      "Synthetic conflicting duplicate: the same receipt is a failed host check.",
                    path: "artifacts/wide.png",
                  },
                ]
              : []),
          ]
        : [],
    runSteps: ["node server.mjs", "Open the recorded local address after startup"],
    deploySteps: ["Review the documented deployment procedure; this fixture never publishes"],
  });
}

const TASK_OUTCOMES = [
  ["tasks.add", "Add a task with a title and see it at the top of the list", "Add a task"],
  ["tasks.complete", "Mark a task done and see it move to the Done list", "Complete a task"],
  ["tasks.delete", "Delete a task and it stays gone after a reload", "Delete a task"],
  ["tasks.persist", "Tasks are still there after closing and reopening the browser", "Keep tasks"],
  ["app.single_file_offline", "The app is one HTML file that works offline", "One offline file"],
  ["app.keyboard_access", "Every action works from the keyboard alone", "Keyboard access"],
  ["app.empty_state", "An empty list says how to add the first task", "Empty list"],
] as const;

function taskListKnowledge(target: BriefContinueTarget): NonNullable<FactorySnapshot["knowledge"]> {
  return {
    requirementTitle: "A task list that works offline",
    requirementBody: "A one-file task list for one person, usable offline and from the keyboard.",
    proofLabel: "Verification",
    proofDetail: "Synthetic task-list fixture",
    nextDecisionTitle: "Review what was verified",
    nextDecisionDetail: "Open a requirement to see how it was checked",
    nextDecisionTarget: target,
    insights: [],
    designVsShipped: null,
    outcomes: TASK_OUTCOMES.map(([id, statement]) => ({ id, statement })),
    wiki: [
      {
        id: "tests" as const,
        title: "Test cases",
        status: "ready" as const,
        summary: "One test case per outcome",
        blocks: TASK_OUTCOMES.map(([id, statement, short]) => ({
          heading: `${id} — ${short}`,
          body: `Given the app is open, when you try it: ${statement.charAt(0).toLowerCase()}${statement.slice(1)}.`,
          path: "wiki/test-cases.md",
        })),
      },
    ],
  };
}

function taskListReport(scene: "progress" | "passed"): FactoryRunReport {
  const gate = {
    makerName: "Kent",
    makerProvider: "claude/claude-opus-4-1",
    checkerName: "Lisa",
    checkerProvider: "codex/gpt-5.5",
    bindingEvidence: "resolved" as const,
    independence: "independent" as const,
  };
  const all = TASK_OUTCOMES.map(([id]) => id);
  const accepted =
    scene === "passed"
      ? all
      : all.filter((id) => id !== "tasks.delete" && id !== "app.keyboard_access");
  const look = (id: string, title: string, detail: string, path: string | null) => ({
    id,
    title,
    status: "verified" as const,
    detail,
    path,
  });
  return FactoryRunReportSchema.parse({
    chains: [
      {
        ...gate,
        id: "station_check_build",
        label: "Implementation",
        verdict: "accept",
        bounceCount: 1,
        acceptedOutcomeIds: accepted,
        excerpt: "Checker accepted.",
      },
      {
        ...gate,
        id: "station_check_product",
        label: "Integrated product",
        checkerName: "Ravi",
        verdict: scene === "passed" ? "accept" : "pending",
        bounceCount: 0,
        ...(scene === "passed" ? { acceptedOutcomeIds: all } : {}),
        excerpt: scene === "passed" ? "Checker accepted." : "Independent verification pending.",
      },
    ],
    catches: [
      {
        gate: "Implementation",
        makerName: "Kent",
        makerProvider: "claude/claude-opus-4-1",
        checkerName: "Lisa",
        checkerProvider: "codex/gpt-5.5",
        bindingEvidence: "resolved",
        summary:
          scene === "passed"
            ? "tasks.add — Add a task: an empty title was saved as a blank task."
            : "tasks.delete — Delete a task: the deleted task comes back after a reload.",
        outcome: scene === "passed" ? "bounce" : "exhausted",
      },
    ],
    catchCount: 1,
    verified: [],
    pending: [],
    humanCounterfactual: "Not measured",
    visual: [
      look(
        "health",
        "Host capture of GET /health",
        "GET /health → 200",
        "artifacts/host-health.json",
      ),
      look(
        "page",
        "Host capture of the exact submitted build",
        "GET / → 200 · Tasks",
        "artifacts/primary.html",
      ),
      look(
        "shot",
        "Host screenshot of the running UI",
        "PNG captured from the running app during host prove.",
        "artifacts/primary.png",
      ),
      look(
        "pixels",
        "Independent visual review of the running UI",
        "The captured page shows a styled list, not a bare form.",
        "artifacts/visual-review.v1.json",
      ),
      look(
        "look",
        "Real product look (layout, CSS, and graphics)",
        "Layout, type and spacing read as a finished product.",
        "artifacts/product-look.v1.json",
      ),
    ],
    docs: [
      look("readme", "README", "Start/quickstart is in the workspace.", "README.md"),
      scene === "passed"
        ? look("wiki", "OpenWiki", "OpenWiki tree is present.", "openwiki")
        : {
            id: "wiki",
            title: "OpenWiki",
            status: "failed" as const,
            detail: "OpenWiki CLI did not write a wiki tree.",
            path: null,
          },
      look("docs", "docs/", "Markdown docs are present.", "docs"),
    ],
    runSteps: [
      "cd /controlled/synthetic-factory",
      "PORT=3000 node server.mjs",
      "Open http://127.0.0.1:3000/health for the health check.",
      "Open http://127.0.0.1:3000/ for the app.",
    ],
    deploySteps: [
      "Factory does not publish this app to a host.",
      "Copy this directory to the machine that should run it.",
      "Start with: PORT=3000 node server.mjs",
    ],
  });
}

const TASK_LIST_CHANGED_FILES: NonNullable<FactoryRunReport["changedFiles"]> = {
  base: "1f0c2a9e4b7d3c5a8e6f1b2c3d4e5f6a7b8c9d0e",
  commit: "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d",
  files: [
    { path: "index.html", status: "added" },
    { path: "public/app.css", status: "added" },
    { path: "public/app.js", status: "added" },
    { path: "public/legacy-list.js", status: "deleted" },
    { path: "README.md", status: "modified" },
    { path: "server.mjs", status: "added" },
    { path: "src/storage/local-tasks.js", status: "added" },
    { path: "src/views/empty-state-and-keyboard-shortcuts.js", status: "added" },
    { path: "src/views/task-list.js", status: "added" },
    { path: "tests/keyboard.test.mjs", status: "added" },
    { path: "tests/persist.test.mjs", status: "added" },
    { path: "tests/task-list.test.mjs", status: "added" },
  ],
  fileCount: 12,
  contractFiles: [
    ".openfactory/station-goal.station_check.md",
    ".openfactory/station-goal.station_make.md",
  ],
};

function reviewSnapshot(input: ReviewPresentationInput): FactorySnapshot {
  const scene = input.scene ?? "mixed";
  const base = presentationSnapshot(input);
  return FactorySnapshotSchema.parse({
    ...base,
    status:
      input.actionState === "forming"
        ? "forming"
        : input.actionState === "delivered" || scene === "passed"
          ? "verified"
          : input.actionState || (scene !== "missing" && scene !== "pending")
            ? "needs_attention"
            : "running",
    plane: input.pane === "output" ? "output" : "verification",
    activityRevision: input.actionState === "stale" ? 6 : 7,
    retryActivityRevision: 7,
    runnable:
      input.runnableState === "missing" || (scene === "missing" && !input.runnableState)
        ? null
        : {
            ready: input.runnableState !== "crashed",
            crashed: input.runnableState === "crashed",
            startCommand: ["node", "server.mjs"],
            cwd: "/controlled/synthetic-factory",
            exitCode: null,
            signal: null,
            httpStatus: 200,
            primaryPath: "/",
          },
    previewUrl: input.previewUrl ?? null,
    ...(input.actionState === "host-only"
      ? {
          error: MISSING_RUNNABLE_RECEIPT,
          receipts: {
            approach: false,
            intent: false,
            experience: false,
            technical: false,
            runnable: false,
            dependency: false,
            knowledge: false,
            integrity: false,
          },
        }
      : {}),
    pendingDecision:
      input.actionState === "blocked" ||
      input.actionState === "host-only" ||
      input.actionState === "forming" ||
      input.actionState === "delivered" ||
      scene === "passed" ||
      (!input.actionState && (scene === "missing" || scene === "pending"))
        ? null
        : {
            id: input.actionState === "retry" ? "station_failed" : "review_exhausted",
            question: "Review the synthetic repair option",
            whyNow: "Controlled Checker finding requires repair",
            options: [
              {
                id: input.actionState === "retry" ? "retry" : "new_run",
                label: "Start repair",
                tradeoff: "Review the linked repair run before agents start",
              },
            ],
            recommendation: input.actionState === "retry" ? "retry" : "new_run",
            allowsFreeText: true,
          },
    ...(scene === "missing" ? {} : { runReport: reviewReport(scene, input.hostDuplicate) }),
    ...(scene === "progress" || scene === "passed"
      ? {
          goal: "## Outcome\n\nA one-file task list for one person, usable offline and from the keyboard.",
          knowledge: taskListKnowledge(input.target),
          runReport: input.changedFiles
            ? { ...taskListReport(scene), changedFiles: TASK_LIST_CHANGED_FILES }
            : taskListReport(scene),
          watch: { ...base.watch, tasks: [] },
          ...(scene === "passed"
            ? { deliveryLabel: "verified", reviewBranch: "factory/factory_reviewfixture" }
            : {}),
        }
      : {}),
  });
}

/** Deliberately synthetic inputs. The actual component, kit, ReactDOM, and RN-Web render unchanged. */
export function mountReviewPanesPresentation({ createRoot, flushSync }: ProbeRenderer): void {
  const element = document.getElementById("root");
  if (!element) throw new Error("Controlled review presentation requires an isolated root");
  const root = createRoot(element);
  const calls: string[] = [];
  window.factoryReviewPanesPresentation = {
    render(input) {
      const theme = presentationTheme(input);
      const styles = createFloorStyles(theme, input.compact);
      const snapshot =
        input.pane && input.pane !== "brief" ? reviewSnapshot(input) : presentationSnapshot(input);
      const actions = (
        <FactoryReviewActionBar
          styles={styles}
          snapshot={snapshot}
          busy={input.busy}
          runPending={input.runPending ?? false}
          runError={input.runError ?? null}
          runErrorOperation={input.runErrorOperation ?? null}
          onRun={() => calls.push("run")}
          onStopPreview={() => calls.push("stop")}
          onFixIssues={() => calls.push("fix")}
          onOpenFactory={() => calls.push("floor")}
          operationError={input.operationError ?? null}
        />
      );
      flushSync(() =>
        root.render(
          <section
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
              background: theme.colors.surface0,
              color: theme.colors.foreground,
            }}
          >
            <p
              style={{
                margin: 0,
                padding: "5px 12px",
                font: `11px ${input.uiFamily}`,
                color: theme.colors.foregroundMuted,
              }}
            >
              CONTROLLED UI FIXTURE · SYNTHETIC DATA · NO BACKEND ACTIONS
            </p>
            {input.pane === "verification" ? (
              <VerificationPane
                key={`${input.mode}-${input.scene}`}
                theme={theme}
                styles={styles}
                compact={input.compact}
                snapshot={snapshot}
                busy={input.busy}
                cwd="/controlled/synthetic-factory"
                onOpenWiki={() => calls.push("wiki")}
                actions={actions}
              />
            ) : input.pane === "output" ? (
              <OutputPane
                key={`${input.mode}-${input.scene}`}
                theme={theme}
                styles={styles}
                compact={input.compact}
                snapshot={snapshot}
                busy={input.busy}
                cwd="/controlled/synthetic-factory"
                runPending={input.runPending ?? false}
                runError={input.runError ?? null}
                onRun={() => calls.push("run")}
                onStopPreview={() => calls.push("stop")}
                onContinueImproving={() => calls.push("continue")}
                onContinueFactory={() => calls.push("restart-factory")}
                onStartNewRun={() => calls.push("new-run")}
                onUpgradeVerification={() => calls.push("upgrade")}
                onOpenVerification={() => calls.push("verification")}
                actions={actions}
              />
            ) : (
              <BriefReadingPane
                platform="web"
                key={`${input.mode}-${input.missing}`}
                theme={theme}
                styles={styles}
                compact={input.compact}
                snapshot={snapshot}
                busy={input.busy}
                factoryName={
                  input.mode === "pull_request" ? "Ledger CSV · PR #39" : "Ledger CSV · New Build"
                }
                onContinue={(target) => calls.push(target)}
              />
            )}
          </section>,
        ),
      );
    },
    calls: () => [...calls],
    original: () => originalRequest,
  };
}
