import type { PluginTheme } from "@openkals/plugin";
import React from "react";
import { BriefReadingPane } from "../factory-brief-reading.client";
import { createFloorStyles } from "../factory-floor-kit.client";
import { FactoryDocument } from "../factory-document-preview.client";
import { projectFactoryKnowledge } from "../projections/factory-knowledge.shared";
import {
  FactorySnapshotSchema,
  type FactorySnapshot,
} from "../projections/factory-snapshot.shared";

interface Input {
  mode: "pull_request" | "greenfield_product";
  compact: boolean;
  dark: boolean;
  uiFamily: string;
  codeFamily: string;
  baseSize: number;
  view?: "brief" | "wiki";
  /** `report` is a run with personas, stations, checked outcomes and links. */
  scene?: "markdown" | "report";
  /** The report scene's product brief carries a Delivery plan section. */
  deliveryPlan?: boolean;
}
export const acceptanceMarkdown = [
  "# Proposed acceptance — not executed results",
  "",
  "## Checklist formatting",
  "",
  "- [ ] The filtered CSV matches the current view.",
  "- [x] Authored checked requirement, not an executed test result.",
  "",
  "**Given** an active date filter.",
  "",
  "**When** the user exports the ledger.",
  "",
  "**Then** every matching row appears in `ledger.csv`.",
  "",
  "1. Preserve the selected account.",
  "2. Escape spreadsheet formulas.",
  "",
  "### Detailed boundaries",
  "",
  ...Array.from(
    { length: 12 },
    (_, i) =>
      `Paragraph ${i + 1}: keep the recorded boundary and its complete readable detail without clipping or flattening.`,
  ),
  "",
  "TAIL_AFTER_500_CHARACTERS: preserve this final acceptance requirement.",
  "",
  "```markdown",
  "## This is code, not a new acceptance section",
  "- [ ] Literal checkbox inside a fenced example",
  "```",
  "",
  "## Safe authored markup",
  "",
  "<script>window.briefUnsafeExecuted = true</script>",
  '<a href="javascript:window.briefUnsafeExecuted=true" onclick="window.briefUnsafeExecuted=true">Unsafe authored link</a>',
  '<span onclick="window.briefUnsafeExecuted=true">Authored span</span>',
  "",
  "End of safe authored section.",
].join("\n");

function themeFor(input: Input): PluginTheme {
  return {
    colors: {
      surface0: input.dark ? "#181a18" : "#faf9f6",
      surface1: input.dark ? "#242724" : "#f0f2ea",
      border: input.dark ? "#414641" : "#e3e6db",
      foreground: input.dark ? "#f2f4ef" : "#292e25",
      foregroundMuted: input.dark ? "#bcc3b8" : "#6b7363",
      accent: "#334a37",
      accentForeground: "#fffefa",
      statusDanger: "#a4470f",
      statusSuccess: "#356644",
      statusWarning: "#80612c",
    },
    typography: {
      uiFamily: input.uiFamily,
      dataFamily: input.codeFamily,
      displayFamily: "Georgia",
      baseSize: input.baseSize,
    },
  };
}

const productBrief = [
  "# Factory brief",
  "",
  "## Outcome",
  "",
  "A dispatch board for a small courier team. A dispatcher assigns each pickup to a driver, the driver sees the day's route on a phone, and the customer gets a link with a live arrival time. It replaces the shared spreadsheet the team uses today.",
  "",
  "## Audience and jobs",
  "",
  "- **Dispatcher** — assigns pickups and rebalances the day when a driver runs late — sees every open job and driver on one board and reassigns with a drag",
  "- **Driver** — works through the day's stops from a phone — gets one ordered route and marks a stop done with a tap",
  "- **Customer** — wants to know when the parcel arrives — opens a link with a live arrival time, with no account",
  "",
  "## Scope",
  "",
  "- One board, one route view, one tracking page.",
  "- Not included: payments, proof-of-delivery photos, multi-depot routing.",
  "",
  "## Experience and visual direction",
  "",
  "Calm and dense on desktop for the dispatcher; one large action per screen on the phone.",
  "",
  "## Constraints and source material",
  "",
  "- Ticket: https://linear.app/northwind/issue/OPS-142/dispatch-board",
  "- Earlier report: https://github.com/northwind/dispatch-board/issues/17",
  "",
  "## Assumptions and delivery",
  "",
  "### Assumptions",
  "",
  "- A team has at most 12 drivers.",
  "",
  "### Delivery authority",
  "",
  "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
  "",
  "## Initial run checks",
  "",
  "- Assign, reassign and complete a job at wide and compact widths.",
  "",
  "## Open questions",
  "",
  "None.",
  "",
  "## Acceptance criteria",
  "",
  "- **assign_job** — A dispatcher can assign an open pickup to a driver in two actions.",
  "  - *Observable evidence:* The job moves to the driver's column and stays there after a reload.",
  "- **see_route** — A driver sees today's stops in order on a phone.",
  "  - *Observable evidence:* At 390px the route lists every assigned stop without horizontal scrolling.",
  "- **share_eta** — A customer can open a tracking link without an account.",
  "  - *Observable evidence:* The link shows the stop's arrival window and updates when the driver completes a stop.",
  "- **rebalance_day** — A dispatcher can move a job from a late driver to another driver.",
  "  - *Observable evidence:* Both routes update and the customer's arrival time changes.",
].join("\n");

const deliveryPlan = [
  "## Delivery plan",
  "",
  "### Minimum lovable product",
  "",
  "One board where a dispatcher plans the day and a driver follows the route on a phone.",
  "",
  "- Assign an open pickup to a driver in two actions — owner: Kent",
  "- A driver's ordered route for today on a phone — owner: Kent",
  "- A tracking link the customer opens without an account — owner: Martin",
  "- Move a job from a late driver to another driver — owner: Martin",
  "",
  "### Release 2 — Proof of delivery",
  "",
  "- A photo at each completed stop — owner: Jez",
  "- A receipt the customer can open after delivery — owner: Jez",
  "",
  "### How the run works",
  "",
  "Kent and Martin build the board and the route. Jez follows with proof of delivery. Lisa checks each part independently before it counts as done. You review the result in Verification and try it in Output.",
].join("\n");

const pullRequestBrief = [
  "# Pull request brief",
  "",
  "## Outcome",
  "",
  "Review and complete PR #39: export the filtered ledger as CSV. The export must contain every row that matches the active filters, not only the visible page.",
  "",
  "## Audience and jobs",
  "",
  "Derive from the PR and repository.",
  "",
  "## Scope",
  "",
  "The export action and its tests. No change to ledger columns.",
  "",
  "## Experience and visual direction",
  "",
  "Preserve the repository's existing conventions.",
  "",
  "## Constraints and source material",
  "",
  "PR: https://github.com/northwind/ledger/pull/39",
  "Ticket: https://northwind.atlassian.net/browse/LED-212",
  "",
  "## Assumptions and delivery",
  "",
  "### Assumptions",
  "",
  "To clarify only if material.",
  "",
  "### Delivery authority",
  "",
  "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
  "",
  "## Initial run checks",
  "",
  "Derive focused checks from the PR and regression surface.",
  "",
  "## Open questions",
  "",
  "None.",
  "",
  "## Acceptance criteria",
  "",
  "- **export_all_rows** — The CSV contains every row matching the active filters.",
  "- **escape_formulas** — Cells that start with =, +, - or @ are escaped.",
].join("\n");

const reportOutcomes = {
  greenfield_product: [
    ["assign_job", "A dispatcher can assign an open pickup to a driver in two actions."],
    ["see_route", "A driver sees today's stops in order on a phone."],
    ["share_eta", "A customer can open a tracking link without an account."],
    ["rebalance_day", "A dispatcher can move a job from a late driver to another driver."],
  ],
  pull_request: [
    ["export_all_rows", "The CSV contains every row matching the active filters."],
    ["escape_formulas", "Cells that start with =, +, - or @ are escaped."],
  ],
} as const;

/** Stations as a recommended team names them: id, person, role, status, model. */
const reportStations = {
  greenfield_product: [
    ["kent", "Kent", "maker", "completed", "pi/minimax/MiniMax-M3"],
    ["martin", "Martin", "maker", "started", "codex/gpt-5.5"],
    ["jez", "Jez", "maker", "queued", "pi/minimax/MiniMax-M3"],
    ["lisa", "Lisa", "checker", "started", "claude/claude-haiku-4-5"],
  ],
  pull_request: [
    ["ada", "Ada", "maker", "completed", "codex/gpt-5.5"],
    ["grace", "Grace", "checker", "started", "claude/claude-haiku-4-5"],
  ],
} as const;

/** A run part-way through: some stations done, some outcomes checked, one needing a person. */
function reportSnapshot(input: Input): FactorySnapshot {
  const product = input.mode === "greenfield_product";
  const goal = product
    ? input.deliveryPlan
      ? productBrief.replace(
          "## Experience and visual direction",
          `${deliveryPlan}\n\n## Experience and visual direction`,
        )
      : productBrief
    : pullRequestBrief;
  const outcomes = reportOutcomes[input.mode];
  const stations = reportStations[input.mode];
  const knowledge = projectFactoryKnowledge({
    goal,
    status: "running",
    deliveryLabel: null,
    error: null,
    pendingQuestion: null,
    pendingDecisionId: null,
    lastBuilt: null,
    stationsDone: stations.filter(([, , , status]) => status === "completed").length,
    stationsTotal: stations.length,
    unfinishedLabels: [],
    humanTabTitles: [],
    verifiedCount: 0,
    humanCount: 0,
    catchCount: 0,
    intent: {
      revision: 1,
      originalGoal: goal,
      outcomes: outcomes.map(([id, statement]) => ({
        id,
        statement,
        observableEvidence: "Recorded in the test cases.",
      })),
    },
    experience: null,
    approach: null,
    architecture: null,
    architectureReview: null,
    productFiles: [],
    evidencePresent: [],
    repositoryUrl: product
      ? "git@github.com:northwind/dispatch-board.git"
      : "https://github.com/northwind/ledger.git",
    gamePlan: { path: "docs/brief.md", body: goal },
    wikiDocs: [
      {
        path: "docs/test-cases.md",
        body: `# Test cases\n\n${outcomes
          .map(([id, statement]) => `## ${id}\n\n- Then ${statement}\n`)
          .join("\n")}`,
      },
      {
        path: "docs/plan.md",
        body: `# Project plan\n\n${stations
          .map(([, label], index) => `${String(index + 1)}. ${label}`)
          .join("\n")}\n`,
      },
    ],
  });
  return FactorySnapshotSchema.parse({
    factoryId: "factory_reportfixture",
    revision: 1,
    status: "running",
    plane: "brief",
    goal,
    mode: input.mode,
    deliveryLabel: null,
    knowledge,
    ...(product
      ? {
          workEstimate: {
            overallMinutes: 18,
            stations: [],
            basis: "heuristic",
            calculatedAt: "2026-11-11T09:00:00.000Z",
          },
        }
      : {}),
    runReport: product
      ? {
          chains: [
            {
              id: "checker",
              label: "Integrated product",
              makerName: "Martin",
              makerProvider: "codex/gpt-5.5",
              checkerName: "Lisa",
              checkerProvider: "claude/claude-haiku-4-5",
              bindingEvidence: "resolved",
              acceptedOutcomeIds: ["assign_job", "see_route"],
              independence: "independent",
              verdict: "accept",
              bounceCount: 1,
              excerpt: "Assign and route pass on wide and compact widths.",
            },
          ],
          catches: [
            {
              gate: "Integrated product",
              checkerName: "Lisa",
              checkerProvider: "claude/claude-haiku-4-5",
              makerName: "Martin",
              makerProvider: "codex/gpt-5.5",
              summary: "share_eta: the tracking link opens a blank page.",
              outcome: "exhausted",
            },
          ],
          catchCount: 1,
          verified: [],
          pending: [],
          humanCounterfactual: "A reviewer would have opened the tracking link.",
          visual: [
            {
              id: "look",
              title: "Product look",
              status: "verified",
              detail: "Captured from the running app.",
              path: ".openfactory/evidence/primary.png",
            },
          ],
          runSteps: [],
          deploySteps: [],
        }
      : undefined,
    watch: {
      tasks: stations.map(([id, label, role, status, provider], index) => ({
        id: `station_${id}`,
        role,
        label,
        status,
        provider,
        dependsOn: index === 0 ? [] : [`station_${stations[index - 1]![0]}`],
      })),
      spans: [],
      routing: { decidedTeam: [], ran: [], why: "Controlled report presentation only" },
    },
  });
}

function snapshotFor(input: Input): FactorySnapshot {
  if (input.scene === "report") return reportSnapshot(input);
  const goal =
    "Render the complete recorded acceptance criteria without confusing requirements with verification results.";
  const knowledge = projectFactoryKnowledge({
    goal,
    status: "running",
    deliveryLabel: null,
    error: null,
    pendingQuestion: null,
    pendingDecisionId: null,
    lastBuilt: null,
    stationsDone: 0,
    stationsTotal: 0,
    unfinishedLabels: [],
    humanTabTitles: [],
    verifiedCount: 0,
    humanCount: 0,
    catchCount: 0,
    intent: null,
    experience: null,
    approach: null,
    architecture: null,
    architectureReview: null,
    productFiles: [],
    evidencePresent: [],
    wikiDocs: [{ path: "docs/requirements.md", body: acceptanceMarkdown }],
  });
  return FactorySnapshotSchema.parse({
    factoryId: "factory_markdownfixture",
    revision: 1,
    status: "running",
    plane: "brief",
    goal,
    mode: input.mode,
    deliveryLabel: null,
    knowledge,
    watch: {
      tasks: [],
      spans: [],
      routing: { decidedTeam: [], ran: [], why: "Controlled Markdown presentation only" },
    },
  });
}

declare global {
  interface Window {
    briefMarkdownPresentation: {
      render: (input: Input) => void;
      calls: () => string[];
      opened: () => string[];
      projected: () => FactorySnapshot["knowledge"];
    };
    briefUnsafeExecuted?: boolean;
  }
}

export function mountBriefMarkdown({
  createRoot,
  flushSync,
}: {
  createRoot: (element: HTMLElement) => { render: (children: React.ReactNode) => void };
  flushSync: (action: () => void) => void;
}): void {
  const element = document.getElementById("root");
  if (!element) throw new Error("Missing isolated fixture root");
  const root = createRoot(element);
  const calls: string[] = [];
  const opened: string[] = [];
  // A link press is recorded, never followed: the fixture makes no requests.
  window.open = (url) => {
    opened.push(String(url));
    return null;
  };
  let current: FactorySnapshot;
  window.briefMarkdownPresentation = {
    calls: () => [...calls],
    opened: () => [...opened],
    projected: () => current.knowledge,
    render(input) {
      current = snapshotFor(input);
      const theme = themeFor(input);
      const styles = createFloorStyles(theme, input.compact);
      flushSync(() =>
        root.render(
          <section
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100vh",
              background: theme.colors.surface0,
            }}
          >
            <p
              style={{
                margin: 0,
                padding: "3px 8px",
                font: `10px ${input.uiFamily}`,
                color: theme.colors.foregroundMuted,
              }}
            >
              CONTROLLED DATA · BROWSER FIXTURE
            </p>
            {input.view === "wiki" ? (
              <section data-testid="readonly-wiki" style={{ overflow: "auto", minWidth: 0 }}>
                <FactoryDocument
                  theme={theme}
                  styles={styles}
                  compact={input.compact}
                  platform="web"
                  value={acceptanceMarkdown}
                  editable={false}
                  viewMode="preview"
                />
              </section>
            ) : (
              <BriefReadingPane
                theme={theme}
                styles={styles}
                compact={input.compact}
                platform="web"
                snapshot={current}
                busy={false}
                key={`${input.mode}:${input.scene ?? "markdown"}:${input.deliveryPlan ? "plan" : ""}`}
                onContinue={(target, section) =>
                  calls.push(section ? `${target}:${section}` : target)
                }
              />
            )}
          </section>,
        ),
      );
    },
  };
}
