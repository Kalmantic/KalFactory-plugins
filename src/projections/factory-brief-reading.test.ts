import { describe, expect, test } from "vitest";
import {
  briefAudience,
  briefBlockMarkdown,
  briefDeliveryPlan,
  briefReading,
  briefSupportingLabel,
  flattenNestedLists,
  modelName,
} from "./factory-brief-reading.shared";
import type { FactoryKnowledge, WikiSection } from "./factory-knowledge.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { FactoryRunReport } from "./run-report.shared";

const BRIEF = `# Factory brief

## Outcome

A dispatch board for a small courier team. A dispatcher assigns each pickup to a driver. The driver sees the route on a phone. The customer gets a live arrival time. It replaces a spreadsheet.

## Audience and jobs

- **Dispatcher** — assigns pickups — sees every open job on one board
- **Driver** — works through the day's stops — gets one ordered route

## Scope

One board.

## Experience and visual direction

To clarify.

## Constraints and source material

Ticket: https://linear.app/northwind/issue/OPS-142/dispatch-board

## Acceptance criteria

- **assign_job** — A dispatcher can assign a pickup in two actions.
  - *Observable evidence:* The job moves to the driver's column.
- **see_route** — A driver sees today's stops in order.
`;

function snapshot(overrides: Partial<FactorySnapshot> = {}): FactorySnapshot {
  return {
    factoryId: "factory_brief_reading",
    revision: 1,
    status: "running",
    plane: "brief",
    goal: "Export all filtered ledger records safely.",
    mode: "pull_request",
    deliveryLabel: null,
    watch: { tasks: [], spans: [], routing: { decidedTeam: [], ran: [], why: "Recorded plan" } },
    ...overrides,
  };
}

function knowledge(overrides: Partial<FactoryKnowledge> = {}): FactoryKnowledge {
  return {
    requirementTitle: "Filtered ledger export",
    requirementBody: "A short stored summary",
    proofLabel: "Review pending",
    proofDetail: "No test results recorded",
    nextDecisionTitle: "Review the Game Plan",
    nextDecisionDetail: "Check the scope before starting workers",
    nextDecisionTarget: "wiki",
    insights: [],
    designVsShipped: null,
    wiki: [],
    ...overrides,
  };
}

function section(id: WikiSection["id"], overrides: Partial<WikiSection> = {}): WikiSection {
  return {
    id,
    title: id,
    status: "ready",
    summary: "Recorded source",
    blocks: [{ heading: "Recorded heading", body: "Recorded body", path: `wiki/${id}.md` }],
    ...overrides,
  };
}

function task(id: string, status: FactorySnapshot["watch"]["tasks"][number]["status"]) {
  return {
    id,
    role: id === "pm" ? "governor" : "build",
    label: `Station ${id}`,
    status,
    dependsOn: [],
  };
}

function report(overrides: Partial<FactoryRunReport> = {}): FactoryRunReport {
  return {
    chains: [],
    catches: [],
    catchCount: 0,
    verified: [],
    pending: [],
    humanCounterfactual: "A reviewer would have tried the journey.",
    visual: [],
    runSteps: [],
    deploySteps: [],
    ...overrides,
  };
}

describe("Brief report: what is being built", () => {
  test("a missing snapshot has a title, no invented sections, and nothing to disclose", () => {
    const reading = briefReading(null);
    expect(reading.hasRequirement).toBe(false);
    expect(reading.title).toBe("What should we build?");
    expect(reading.summary).toBeNull();
    expect(reading.statusLine).toBeNull();
    expect(reading.personas).toEqual([]);
    expect(reading.actors).toEqual([]);
    expect(reading.plan).toBeNull();
    expect(reading.done).toBeNull();
    expect(reading.links).toEqual([]);
    expect(reading.detail).toBeNull();
  });

  test("summarizes the Outcome section in at most three sentences, without Markdown headings", () => {
    const reading = briefReading(
      snapshot({ mode: "greenfield_product", goal: BRIEF }),
      "Dispatch board",
    );
    expect(reading.builtHeading).toBe("What is being built");
    expect(reading.title).toBe("Dispatch board");
    expect(reading.summary).toBe(
      "A dispatch board for a small courier team. A dispatcher assigns each pickup to a driver. The driver sees the route on a phone.",
    );
    expect(reading.statusLine).toBe("Running");
  });

  test("a title taken from the opening sentence is not repeated as the summary", () => {
    const reading = briefReading(snapshot({ mode: "greenfield_product", goal: BRIEF }));
    expect(reading.title).toBe("A dispatch board for a small courier team");
    expect(reading.summary).toBe(
      "A dispatcher assigns each pickup to a driver. The driver sees the route on a phone. The customer gets a live arrival time.",
    );
    const single = briefReading(snapshot({ goal: "Keep a running tally." }));
    expect(single.title).toBe("Keep a running tally");
    expect(single.summary).toBeNull();
  });

  test("an opening sentence too long for a headline is said once, under a plain title", () => {
    const goal =
      "Export every filtered ledger record into one CSV download that finance can open safely in a spreadsheet today.";
    expect(briefReading(snapshot({ goal }))).toMatchObject({
      title: "Pull request brief",
      summary: goal,
    });
    expect(briefReading(snapshot({ goal, mode: "greenfield_product" })).title).toBe(
      "Project brief",
    );
    const named = briefReading(snapshot({ goal }), `${"Ledger ".repeat(12)}export`);
    expect(named.title.endsWith("…")).toBe(true);
    expect(named.title.length).toBeLessThanOrEqual(64);
  });

  test("a pull-request run says what changes and drops the Floor start preamble", () => {
    const reading = briefReading(
      snapshot({
        goal: "Build the app, then change it from Floor.\nWho it's for: finance leads.\nExport the ledger. Keep the filters.",
      }),
      "Ledger CSV",
    );
    expect(reading.builtHeading).toBe("What changes");
    expect(reading.summary).toBe("Export the ledger. Keep the filters.");
    expect(reading.audienceNote).toBe("finance leads.");
  });

  test("an address in the Outcome is never cut at its dots, and a bare reference line is left to Links", () => {
    const withLink = briefReading(
      snapshot({
        goal: "# Pull request brief\n\n## Outcome\n\nAdd a version route. See https://github.com/acme/echo/pull/1 for the diff. Keep /health as it is.\n",
      }),
      "Echo",
    );
    expect(withLink.summary).toBe(
      "Add a version route. See https://github.com/acme/echo/pull/1 for the diff. Keep /health as it is.",
    );
    const reference = briefReading(
      snapshot({
        goal: "# Pull request brief\n\n## Outcome\n\nReview and complete PR #1: Add GET /version.\n\nPR: https://github.com/acme/echo/pull/1 Base: main (bef831f) · Head: add-version (c115e51)\n",
      }),
      "Echo",
    );
    expect(reference.summary).toBe("Review and complete PR #1: Add GET /version.");
    expect(reference.summary).not.toContain("com/acme");
  });

  test("a planner's labels, quote marks and reference fields are not the summary", () => {
    const reading = briefReading(
      snapshot({
        goal: [
          "# Pull request brief",
          "",
          "## Outcome",
          "",
          "Original goal (verbatim):",
          "> https://github.com/acme/echo/pull/1 verify GET /version returns the app version; keep the hardcoded literal.",
          "PR title: Complete PR #1: Add GET /version",
          "PR URL: https://github.com/acme/echo/pull/1",
          "Base: main (bef831f) · Head: add-version (c115e51)",
          "",
        ].join("\n"),
      }),
      "Echo",
    );
    expect(reading.summary).toBe(
      "Verify GET /version returns the app version; keep the hardcoded literal.",
    );
    const oneLine = briefReading(
      snapshot({
        goal: "# Pull request brief\n\n## Outcome\n\nOriginal goal (verbatim): > https://github.com/acme/echo/pull/1 verify GET /version returns the app version; use best judgment PR title: Complete PR #1: Add GET /version PR URL: https://github.com/acme/echo/pull/1 Base: main (bef831f) · Head: add-version (c115e51)\n",
      }),
      "Echo",
    );
    expect(oneLine.summary).toBe("Verify GET /version returns the app version; use best judgment");
  });

  test("a workspace named after its branch is not the report's title", () => {
    const goal =
      "# Factory brief\n\n## Outcome\n\nA one-page task tracker. Add, complete and delete tasks.\n";
    expect(briefReading(snapshot({ mode: undefined, goal }), "main").title).toBe(
      "A one-page task tracker",
    );
    expect(briefReading(snapshot({ mode: undefined, goal }), "Tracker").title).toBe("Tracker");
  });

  test("a recorded body that is the whole brief on one line is never shown as the summary", () => {
    const goal =
      "# Factory brief\n\n## Outcome\n\nTo clarify.\n\n## Audience and jobs\n\nTo clarify.\n";
    const reading = briefReading(
      snapshot({
        goal,
        knowledge: knowledge({
          requirementTitle: "# Factory brief",
          requirementBody: "# Factory brief ## Outcome To clarify.",
        }),
      }),
    );
    expect(reading.title).toBe("Pull request brief");
    expect(reading.summary).toBeNull();
    expect(reading.audienceNote).toBeNull();
  });

  test("a pending decision is the one thing the status adds", () => {
    const reading = briefReading(
      snapshot({
        status: "needs_attention",
        pendingDecision: {
          id: "accept_gap",
          question: "Accept the missing screenshot?",
          options: [],
        } as unknown as FactorySnapshot["pendingDecision"],
      }),
    );
    expect(reading.statusLine).toBe("Needs attention");
    expect(reading.waitingOn).toBe("Accept the missing screenshot?");
  });

  test.each([
    ["floor", "Open Agent Squad"],
    ["verification", "Open Verification"],
    ["wiki", "Open Wiki"],
    ["output", "Open Output"],
    ["prototype", "Open Output"],
  ] as const)("top %s action names the existing navigation target", (target, label) => {
    const reading = briefReading(
      snapshot({ knowledge: knowledge({ nextDecisionTarget: target }) }),
    );
    expect(reading.actionLabel).toBe(label);
    expect(reading.brief.nextDecisionTarget).toBe(target);
  });
});

describe("Brief report: who it is for", () => {
  test("one bullet per persona becomes a row of the actor table", () => {
    const reading = briefReading(snapshot({ mode: "greenfield_product", goal: BRIEF }));
    expect(reading.personas).toEqual(["Dispatcher", "Driver"]);
    expect(reading.actors).toEqual([
      { name: "Dispatcher", job: "Assigns pickups", help: "Sees every open job on one board" },
      { name: "Driver", job: "Works through the day's stops", help: "Gets one ordered route" },
    ]);
    expect(reading.audienceNote).toBeNull();
  });

  test("accepts a colon, a hyphen, nested bullets and an unbolded persona", () => {
    expect(
      briefAudience(
        [
          "Three people use it.",
          "",
          "- **Dispatcher:** assigns pickups - sees one board",
          "- **Driver**",
          "  - Their job: works through stops",
          "  - How it helps: gets one route",
          "- Customer — wants an arrival time",
        ].join("\n"),
      ),
    ).toEqual({
      actors: [
        { name: "Dispatcher", job: "Assigns pickups", help: "Sees one board" },
        { name: "Driver", job: "Works through stops", help: "Gets one route" },
        { name: "Customer", job: "Wants an arrival time", help: null },
      ],
      note: "Three people use it.",
    });
  });

  test.each([
    "The user wants to count reps during a workout using a phone.",
    "- **Audience:** Single user needing a stopwatch.\n- **Jobs:** Measure elapsed time.",
    "- Sole user: the project owner, for personal use.\n- Job: keep a running tally on a phone.",
    "- Audience (supplied): the project owner, using their own phone mid-workout — hands busy.\n  - nested detail",
  ])("free prose stays formatted text with no table: %s", (markdown) => {
    const audience = briefAudience(markdown);
    expect(audience.actors).toEqual([]);
    expect(audience.note).toBe(flattenNestedLists(markdown).trim());
    expect(audience.note).not.toMatch(/^\s+-/m);
  });

  test("bounds the rows and every cell", () => {
    const many = Array.from(
      { length: 12 },
      (_, index) => `- **Persona ${index}** — ${"job ".repeat(120)} — ${"help ".repeat(120)}`,
    ).join("\n");
    const audience = briefAudience(many);
    expect(audience.actors).toHaveLength(8);
    expect(audience.actors.every((actor) => actor.job.length <= 240)).toBe(true);
    expect(audience.actors.every((actor) => (actor.help ?? "").length <= 240)).toBe(true);
    expect(briefAudience(`${"Long prose. ".repeat(400)}`).note!.length).toBeLessThanOrEqual(1501);
  });

  test("skeleton placeholders are no data", () => {
    for (const body of ["To clarify.", "Derive from the PR and repository."]) {
      const reading = briefReading(
        snapshot({
          goal: `# Brief\n\n## Outcome\n\nShip it.\n\n## Audience and jobs\n\n${body}\n`,
        }),
      );
      expect(reading.personas).toEqual([]);
      expect(reading.audienceNote).toBeNull();
    }
  });
});

describe("Brief report: project plan", () => {
  const PLAN = [
    "### Minimum lovable product",
    "",
    "One board where a dispatcher plans the day.",
    "",
    "- Assign an open pickup to a driver in two actions — owner: Kent",
    "- A driver's ordered route for today on a phone — owner: **Kent**",
    "- A tracking link the customer opens without an account (owner: Martin)",
    "",
    "### Release 2 — Proof of delivery",
    "",
    "- A photo at each completed stop — owner: Jez",
    "- A receipt the customer can open",
    "",
    "### How the run works",
    "",
    "Kent and Martin build it. Lisa checks it independently. You review it in Verification.",
  ].join("\n");
  const outcomes = [
    {
      id: "assign_job",
      statement: "A dispatcher can assign an open pickup to a driver in two actions.",
    },
    { id: "see_route", statement: "A driver sees today's stops in order on a phone." },
    { id: "share_eta", statement: "A customer can open a tracking link without an account." },
  ];
  const team = [
    { ...task("pm", "started"), role: "governor" },
    {
      ...task("kent", "completed"),
      role: "maker",
      label: "Kent",
      provider: "pi/minimax/MiniMax-M3",
    },
    { ...task("martin", "started"), role: "maker", label: "Martin", provider: "codex/gpt-5.5" },
    { ...task("jez", "queued"), role: "maker", label: "Jez", provider: "pi/minimax/MiniMax-M3" },
    {
      ...task("lisa", "queued"),
      role: "checker",
      label: "Lisa",
      provider: "claude/claude-haiku-4-5",
    },
  ];
  const watch = { tasks: team, spans: [], routing: { decidedTeam: [], ran: [], why: "Plan" } };
  const accepted = report({
    chains: [
      {
        id: "checker",
        label: "Integrated product",
        makerName: "Martin",
        makerProvider: "codex/gpt-5.5",
        checkerName: "Lisa",
        checkerProvider: "claude/claude-haiku-4-5",
        bindingEvidence: "resolved",
        acceptedOutcomeIds: ["assign_job"],
        independence: "independent",
        verdict: "accept",
        bounceCount: 0,
        excerpt: "Assign passes.",
      },
    ],
    visual: [{ id: "look", title: "Look", status: "verified", detail: "Captured", path: "a.png" }],
  });
  const tests = section("tests", {
    blocks: outcomes.map((outcome) => ({
      heading: outcome.id,
      body: `- Then ${outcome.statement}`,
      path: "docs/test-cases.md",
    })),
  });

  test("reads the minimum lovable product, each release, owners and how the run works", () => {
    expect(briefDeliveryPlan(PLAN)).toEqual({
      mlp: {
        summary: "One board where a dispatcher plans the day.",
        deliverables: [
          { label: "Assign an open pickup to a driver in two actions", owner: "Kent" },
          { label: "A driver's ordered route for today on a phone", owner: "Kent" },
          { label: "A tracking link the customer opens without an account", owner: "Martin" },
        ],
      },
      releases: [
        {
          name: "Release 2 — Proof of delivery",
          summary: null,
          deliverables: [
            { label: "A photo at each completed stop", owner: "Jez" },
            { label: "A receipt the customer can open", owner: null },
          ],
        },
      ],
      howItRuns:
        "Kent and Martin build it. Lisa checks it independently. You review it in Verification.",
      note: null,
    });
  });

  test("prose stays formatted text, and the skeleton placeholder is no plan", () => {
    const prose = "We ship the board first and tracking after.\n\n- Board\n- Tracking";
    expect(briefDeliveryPlan(prose)).toEqual({
      mlp: null,
      releases: [],
      howItRuns: null,
      note: prose,
    });
    const goal = `# Brief\n\n## Delivery plan\n\nTo clarify.\n\n## Acceptance criteria\n\n- Ship it.\n`;
    expect(briefReading(snapshot({ goal, mode: "greenfield_product" })).plan).toMatchObject({
      fromBrief: false,
      phases: [{ name: "Minimum lovable product", items: [{ label: "Ship it." }] }],
    });
  });

  test("bounds phases, deliverables and every string", () => {
    const many = [
      "### Minimum lovable product",
      ...Array.from(
        { length: 40 },
        (_, index) => `- Deliverable ${index} ${"word ".repeat(80)}— owner: ${"N".repeat(90)}`,
      ),
      ...Array.from({ length: 6 }, (_, index) => `### Release ${index + 2} — Phase\n\n- Item`),
    ].join("\n");
    const read = briefDeliveryPlan(many)!;
    expect(read.mlp?.deliverables).toHaveLength(24);
    expect(read.mlp?.deliverables.every((item) => item.label.length <= 160)).toBe(true);
    expect(read.mlp?.deliverables.every((item) => (item.owner ?? "").length <= 40)).toBe(true);
    expect(read.releases).toHaveLength(3);
    const plan = briefReading(
      snapshot({ goal: `# Brief\n\n## Delivery plan\n\n${many}\n`, mode: "greenfield_product" }),
    ).plan!;
    expect(plan.phases[0]?.items).toHaveLength(8);
    expect(plan.phases[0]?.more).toBe(16);
    expect(plan.total).toBe(27);
  });

  test("a written plan shows each deliverable's state from its checked outcome, then its owner", () => {
    const reading = briefReading(
      snapshot({
        mode: "greenfield_product",
        goal: `# Brief\n\n## Delivery plan\n\n${PLAN}\n`,
        watch,
        knowledge: knowledge({ wiki: [tests], outcomes }),
        runReport: accepted,
        workEstimate: {
          overallMinutes: 75,
          stations: [],
          basis: "heuristic",
          calculatedAt: "2026-11-11T09:00:00.000Z",
        },
      }),
    );
    const plan = reading.plan!;
    expect(plan.fromBrief).toBe(true);
    expect(plan.phases.map((phase) => phase.name)).toEqual([
      "Minimum lovable product",
      "Release 2 — Proof of delivery",
    ]);
    expect(plan.phases[0]?.items.map((item) => [item.owner, item.state])).toEqual([
      ["Kent", "verified"],
      // Kent's station is done but no check accepted the route yet.
      ["Kent", "working"],
      ["Martin", "working"],
    ]);
    expect(plan.phases[1]?.items.map((item) => [item.owner, item.state])).toEqual([
      ["Jez", "open"],
      [null, "working"],
    ]);
    expect(plan).toMatchObject({
      verified: 1,
      total: 5,
      progressLabel: "1 of 5 deliverables verified",
      estimateLabel: "About 1 h 15 min left",
      howItRuns:
        "Kent and Martin build it. Lisa checks it independently. You review it in Verification.",
    });
    // The governor is not part of the team the customer reads about.
    expect(plan.team).toEqual([
      { id: "kent", name: "Kent", role: "builds", model: "MiniMax-M3", state: "done" },
      { id: "martin", name: "Martin", role: "builds", model: "GPT-5.5", state: "working" },
      { id: "jez", name: "Jez", role: "builds", model: "MiniMax-M3", state: "queued" },
      { id: "lisa", name: "Lisa", role: "checks", model: "Claude Haiku 4.5", state: "queued" },
    ]);
  });

  test("one owner for a whole phase is said once, under the phase", () => {
    const goal = `# Brief\n\n## Delivery plan\n\n### Minimum lovable product\n\n- Board — owner: Kent\n- Route — owner: Kent\n`;
    const phase = briefReading(snapshot({ goal, watch })).plan!.phases[0]!;
    expect(phase.owner).toBe("Kent");
    expect(phase.items.every((item) => item.owner === null)).toBe(true);
  });

  test("without a Delivery plan the outcomes are the minimum lovable product, owned by the Makers", () => {
    const reading = briefReading(
      snapshot({
        mode: "greenfield_product",
        goal: BRIEF,
        watch,
        knowledge: knowledge({ wiki: [tests], outcomes }),
        runReport: accepted,
      }),
    );
    const plan = reading.plan!;
    expect(plan.fromBrief).toBe(false);
    expect(plan.phases).toHaveLength(1);
    expect(plan.phases[0]).toMatchObject({
      name: "Minimum lovable product",
      owner: "Kent, Martin and Jez",
      checkedBy: "Lisa",
    });
    expect(plan.phases[0]?.items.map((item) => [item.label, item.owner, item.state])).toEqual([
      ["A dispatcher can assign an open pickup to a driver in two actions.", null, "verified"],
      ["A driver sees today's stops in order on a phone.", null, "working"],
      ["A customer can open a tracking link without an account.", null, "working"],
    ]);
    expect(plan.progressLabel).toBe("1 of 3 deliverables verified");
    expect(plan.howItRuns).toBe(
      "Each deliverable is built, then checked independently on a different model before it counts as verified. You review the result in Verification.",
    );
  });

  test("a pull request's plan is the change, and a run with no work started has not started", () => {
    const reading = briefReading(
      snapshot({
        goal: "# Pull request brief\n\n## Acceptance criteria\n\n- Export every row.\n",
        watch: {
          tasks: [
            { ...task("ada", "queued"), role: "maker", label: "Ada", provider: "codex/gpt-5.5" },
            {
              ...task("grace", "queued"),
              role: "checker",
              label: "Grace",
              provider: "codex/gpt-5.5",
            },
          ],
          spans: [],
          routing: { decidedTeam: [], ran: [], why: "Plan" },
        },
      }),
    );
    expect(reading.plan?.phases[0]).toMatchObject({
      name: "This pull request",
      owner: "Ada",
      checkedBy: "Grace",
      items: [{ label: "Export every row.", state: "open" }],
    });
    // One model builds and checks, so the sentence does not claim a different one.
    expect(reading.plan?.howItRuns).toBe(
      "Each deliverable is built, then checked independently before it counts as verified. You review the result in Verification.",
    );
  });

  test("a verified run's deliverables are verified, and a finished run has no estimate", () => {
    const done = team.map((item) => ({ ...item, status: "completed" as const }));
    const reading = briefReading(
      snapshot({
        status: "verified",
        goal: `# Brief\n\n## Delivery plan\n\n${PLAN}\n`,
        watch: { ...watch, tasks: done },
        workEstimate: {
          overallMinutes: 4,
          stations: [],
          basis: "observed",
          calculatedAt: "2026-11-11T09:00:00.000Z",
        },
      }),
    );
    expect(reading.plan?.verified).toBe(5);
    expect(reading.plan?.estimateLabel).toBeNull();
  });

  test("a long team is bounded, and no outcomes and no stations is no plan", () => {
    const tasks = Array.from({ length: 30 }, (_, index) => task(`s${index}`, "completed"));
    const plan = briefReading(
      snapshot({ watch: { tasks, spans: [], routing: { decidedTeam: [], ran: [], why: "Plan" } } }),
    ).plan;
    expect(plan?.team).toHaveLength(12);
    expect(plan?.teamMore).toBe(18);
    expect(plan?.phases).toEqual([]);
    expect(briefReading(snapshot()).plan).toBeNull();
    expect(briefReading(snapshot()).hasPlanPage).toBe(false);
    expect(
      briefReading(snapshot({ knowledge: knowledge({ wiki: [section("plan")] }) })).hasPlanPage,
    ).toBe(true);
  });

  test.each([
    ["pi/minimax/MiniMax-M3", "MiniMax-M3"],
    ["claude/claude-haiku-4-5", "Claude Haiku 4.5"],
    ["claude/claude-sonnet-4-5-20250929", "Claude Sonnet 4.5"],
    ["codex/gpt-5.5", "GPT-5.5"],
    ["opencode/qwen-coder", "Qwen Coder"],
    [undefined, null],
  ])("names the model %s as %s", (provider, name) => {
    expect(modelName(provider)).toBe(name);
  });
});

describe("Brief report: owners named by role", () => {
  test("an owner written as a role is the one station in that role, with its progress", () => {
    const goal = [
      "# Factory brief",
      "",
      "## Outcome",
      "",
      "A one-page task tracker.",
      "",
      "## Delivery plan",
      "",
      "### Minimum lovable product",
      "",
      "Add and complete tasks.",
      "",
      "- Add a task — owner: Maker",
      "",
      "### Release 2 — Proven",
      "",
      "- A browser pass over the page — owner: Checker",
      "",
    ].join("\n");
    const reading = briefReading(
      snapshot({
        mode: undefined,
        goal,
        watch: {
          tasks: [
            { ...task("station_maker", "started"), role: "implementation", label: "Kent" },
            { ...task("station_checker", "queued"), role: "checking", label: "Lisa" },
          ],
          spans: [],
          routing: { decidedTeam: [], ran: [], why: "Recorded plan" },
        },
      }),
    );
    const [mlp, release] = reading.plan!.phases;
    expect(mlp?.owner).toBe("Kent");
    expect(mlp?.items[0]?.state).toBe("working");
    expect(release?.owner).toBe("Lisa");
    expect(release?.items[0]?.state).toBe("open");
  });
});

describe("Brief report: what defines done", () => {
  const tests = section("tests", {
    blocks: [
      { heading: "assign_job", body: "- Then the job moves", path: "docs/test-cases.md" },
      { heading: "see_route", body: "- Then the route lists stops", path: "docs/test-cases.md" },
      { heading: "share_eta", body: "- Then the link opens", path: "docs/test-cases.md" },
    ],
  });
  const outcomes = [
    { id: "assign_job", statement: "A dispatcher can assign a pickup." },
    { id: "see_route", statement: "A driver sees today's stops." },
    { id: "share_eta", statement: "A customer can open a tracking link." },
  ];

  test("an outcome is verified only by an accepted, independent, outcome-scoped check", () => {
    const reading = briefReading(
      snapshot({
        knowledge: knowledge({ wiki: [tests], outcomes }),
        runReport: report({
          chains: [
            {
              id: "checker",
              label: "Integrated product",
              makerName: "Maker",
              makerProvider: "codex/gpt-5.5",
              checkerName: "Checker",
              checkerProvider: "opencode/qwen-coder",
              bindingEvidence: "resolved",
              acceptedOutcomeIds: ["assign_job"],
              independence: "independent",
              verdict: "accept",
              bounceCount: 0,
              excerpt: "Assign passes.",
            },
          ],
          catches: [
            {
              gate: "Integrated product",
              checkerName: "Checker",
              checkerProvider: "opencode/qwen-coder",
              makerName: "Maker",
              makerProvider: "codex/gpt-5.5",
              summary: "share_eta opens a blank page.",
              outcome: "exhausted",
            },
          ],
          catchCount: 1,
          visual: [
            { id: "look", title: "Look", status: "verified", detail: "Captured", path: "a.png" },
          ],
        }),
      }),
    );
    expect(reading.done?.items).toEqual([
      { id: "assign_job", label: "A dispatcher can assign a pickup.", state: "verified" },
      { id: "see_route", label: "A driver sees today's stops.", state: "open" },
      { id: "share_eta", label: "A customer can open a tracking link.", state: "human" },
    ]);
    expect(reading.done).toMatchObject({ verified: 1, human: 1, open: 1, total: 3, more: 0 });
    expect(reading.hasDonePage).toBe(true);
  });

  test("recorded outcomes are open, never verified, when no run report exists", () => {
    const reading = briefReading(snapshot({ knowledge: knowledge({ wiki: [tests], outcomes }) }));
    expect(reading.done?.items.every((item) => item.state === "open")).toBe(true);
    expect(reading.done?.verified).toBe(0);
  });

  test("a verified run with no per-outcome record shows its outcomes as verified, not open", () => {
    const verified = briefReading(
      snapshot({
        status: "verified",
        deliveryLabel: "verified",
        knowledge: knowledge({ wiki: [tests], outcomes }),
      }),
    );
    expect(verified.done?.items.every((item) => item.state === "verified")).toBe(true);
    expect(verified.done?.open).toBe(0);
    // A run that is still going, or delivered with gaps, claims nothing it has not recorded.
    const withGaps = briefReading(
      snapshot({
        status: "verified_with_gaps",
        knowledge: knowledge({ wiki: [tests], outcomes }),
      }),
    );
    expect(withGaps.done?.verified).toBe(0);
  });

  test("without contract outcomes the recorded test cases are the checklist, with readable names", () => {
    const reading = briefReading(snapshot({ knowledge: knowledge({ wiki: [tests] }) }));
    expect(reading.done?.items.map((item) => item.label)).toEqual([
      "Assign job",
      "See route",
      "Share eta",
    ]);
  });

  test("without knowledge the brief's own acceptance list is shown as open", () => {
    const reading = briefReading(snapshot({ mode: "greenfield_product", goal: BRIEF }));
    expect(reading.done?.items).toEqual([
      {
        id: "criterion:0",
        label: "assign_job — A dispatcher can assign a pickup in two actions.",
        state: "open",
      },
      {
        id: "criterion:1",
        label: "see_route — A driver sees today's stops in order.",
        state: "open",
      },
    ]);
    expect(reading.hasDonePage).toBe(false);
  });

  test("acceptance written as prose stays prose; a placeholder is no data", () => {
    const prose = briefReading(
      snapshot({ goal: "# Brief\n\n## Acceptance criteria\n\nTo be finalized after intake.\n" }),
    );
    expect(prose.done).toMatchObject({
      items: [],
      total: 0,
      note: "To be finalized after intake.",
    });
    expect(
      briefReading(snapshot({ goal: "# Brief\n\n## Acceptance criteria\n\nTo clarify.\n" })).done,
    ).toBeNull();
  });

  test("a long checklist shows the first outcomes and counts all of them", () => {
    const reading = briefReading(
      snapshot({
        knowledge: knowledge({
          outcomes: Array.from({ length: 12 }, (_, index) => ({
            id: `job_${index}`,
            statement: `Job ${index}`,
          })),
        }),
      }),
    );
    expect(reading.done?.items).toHaveLength(8);
    expect(reading.done).toMatchObject({ more: 4, total: 12, open: 12 });
  });

  test("a design gap is one line under done", () => {
    const bridge = { designed: "Modules", shipped: "One page", gap: "Shipped tree is one page." };
    const reading = briefReading(snapshot({ knowledge: knowledge({ designVsShipped: bridge }) }));
    expect(reading.done).toMatchObject({ items: [], gap: "Shipped tree is one page." });
    expect(reading.detail?.designVsShipped).toEqual(bridge);
  });
});

describe("Brief report: links and the full brief", () => {
  test("shows recorded links, and reads the brief's own when the snapshot predates them", () => {
    const recorded = briefReading(
      snapshot({
        knowledge: knowledge({
          links: [
            { id: "repository", label: "Project repository", url: "https://github.com/acme/app" },
          ],
        }),
      }),
    );
    expect(recorded.links).toEqual([
      {
        id: "repository",
        label: "Project repository",
        url: "https://github.com/acme/app",
        display: "github.com/acme/app",
      },
    ]);
    const derived = briefReading(snapshot({ goal: BRIEF, knowledge: knowledge() }));
    expect(derived.links.map((link) => link.label)).toEqual(["Linear OPS-142"]);
  });

  test("the disclosure holds the full request and the documents behind it, each once", () => {
    const authored = {
      heading: "Export",
      body: "Authored requirement",
      path: "docs/requirements.md",
    };
    const reading = briefReading(
      snapshot({
        goal: BRIEF,
        knowledge: knowledge({
          documentNotice: "Some repository documents are not shown.",
          outcomes: [{ id: "assign_job", statement: "A dispatcher can assign a pickup." }],
          wiki: [
            section("gamePlan", {
              blocks: [{ heading: "Game Plan", body: BRIEF, path: "docs/brief.md" }],
            }),
            section("design", { status: "gap" }),
            section("requirements", {
              blocks: [
                { heading: "Goal", body: "anything", path: "goal" },
                {
                  heading: "assign_job",
                  body: "A dispatcher can assign a pickup.",
                  path: ".openfactory/intent-contract.v1.json",
                },
                authored,
              ],
            }),
            section("tests"),
            section("todo"),
            section("plan"),
            section("docs"),
          ],
        }),
      }),
    );
    expect(reading.detail?.original).toBe(BRIEF.trim());
    expect(reading.detail?.sections.map((item) => item.id)).toEqual(["design", "requirements"]);
    expect(reading.detail?.sections[1]?.blocks).toEqual([authored]);
    expect(reading.detail?.notice).toBe("Some repository documents are not shown.");
    expect(briefSupportingLabel(reading.detail!.sections[0]!)).toBe("design · needs attention");
  });

  test("a supporting block does not repeat its section title or its page title", () => {
    const plan = section("design", { title: "Recipe" });
    expect(
      briefBlockMarkdown(plan, {
        heading: "Recipe",
        body: "# Recipe\n\nCalm.",
        path: "docs/design.md",
      }),
    ).toBe("Calm.");
    expect(
      briefBlockMarkdown(plan, { heading: "Screens\nand flows", body: "Home.", path: "x.md" }),
    ).toBe("### Screens and flows\n\nHome.");
  });
});
