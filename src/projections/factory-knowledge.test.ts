import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { loadFactoryKnowledge } from "./factory-knowledge.server";
import {
  briefGreeting,
  customerGoal,
  FactoryKnowledgeSchema,
  projectFactoryKnowledge,
} from "./factory-knowledge.shared";
import type { ProjectKnowledgeInput } from "./factory-knowledge.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { emptyReceipts } from "./floor-overlay.shared";

const directories: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function emptyDisk() {
  return {
    intent: null,
    experience: null,
    approach: null,
    architecture: null,
    architectureReview: null,
    productFiles: [] as string[],
    evidencePresent: [] as string[],
    wikiDocs: [] as Array<{ path: string; body: string }>,
  };
}

describe("briefGreeting", () => {
  test("uses morning in the forenoon", () => {
    expect(briefGreeting(new Date("2026-08-26T09:00:00"))).toBe("Good morning.");
  });
});

describe("customerGoal", () => {
  test("drops the renamed built-in preamble without rewriting user-authored names", () => {
    expect(
      customerGoal("Build the app, then change it from Agent Factory.\nBuild a dashboard."),
    ).toBe("Build a dashboard.");
    expect(customerGoal("Build an app named Agent Squad for AIDA reviewers.")).toBe(
      "Build an app named Agent Squad for AIDA reviewers.",
    );
  });

  test("drops the Floor start preamble and audience line", () => {
    expect(
      customerGoal(
        "Build the app, then change it from Floor.\nWho it's for: marketers.\n\nBuild a customer-facing SEO workspace.",
      ),
    ).toBe("Build a customer-facing SEO workspace.");
    expect(
      customerGoal(
        "Build the app, then change it from Agent Squad.\nWho it's for: marketers.\n\nBuild a customer-facing SEO workspace.",
      ),
    ).toBe("Build a customer-facing SEO workspace.");
  });
});

describe("projectFactoryKnowledge", () => {
  test("projects wiki sections and a design-vs-shipped bridge from contracts", () => {
    const docsBody = `# Product Overview\nOne HTML page.\n\n\`\`\`mermaid\ngraph TD\n  ${"A".repeat(520)} --> Save\n\`\`\`\n`;
    const knowledge = projectFactoryKnowledge({
      goal: "Prototype first.\nA fan app for Star wars fans",
      status: "verified_with_gaps",
      deliveryLabel: "verified_with_gaps",
      error: null,
      pendingQuestion: null,
      pendingDecisionId: null,
      lastBuilt: "Writer Eden",
      stationsDone: 8,
      stationsTotal: 10,
      unfinishedLabels: [],
      humanTabTitles: ["Wiki"],
      verifiedCount: 4,
      humanCount: 2,
      catchCount: 3,
      intent: {
        user_intent: { product_idea: "A fan app for Star wars fans", audience: "customers." },
        outcomes: [
          { name: "design-defined", statement: "The app has a defined design direction." },
        ],
      },
      experience: {
        experience_direction: {
          concept_name: "Galactic fan companion",
          product_promise: "A cinematic fan hub.",
        },
        primary_user_journey: {
          name: "Discover to deepen to save",
          user_goal: "Find lore and save it.",
          success_criteria: ["Save is visible."],
        },
        greenfield_visual_evidence: [
          { path: ".openfactory/evidence/board.png", status: "present" },
        ],
      },
      approach: {
        implementation_sequence: [{ name: "Build the shell", result: "Navigation exists." }],
        verification_strategy: { required_checks: ["Open Discover and save."] },
      },
      architecture: {
        productFrame: { experienceShape: "Responsive web-first fan hub" },
        architectureRules: ["No writer may claim a path outside its writeScopes."],
        modules: [
          {
            id: "primary-journey",
            responsibility: "Implement Discover to Collections.",
            writeScopes: ["src/features/discover"],
            acceptanceChecks: ["A reviewer can click the primary journey."],
          },
        ],
      },
      architectureReview: {
        blocking_findings: [
          { title: "Circular foundation", required_amendment: "Split the shell." },
        ],
      },
      productFiles: ["index.html", "server.js"],
      evidencePresent: [],
      wikiDocs: [
        {
          path: "openwiki/overview.md",
          body: docsBody,
        },
      ],
    });
    expect(knowledge.requirementTitle).toContain("fan app");
    expect(knowledge.wiki.map((section) => section.id)).toEqual([
      "gamePlan",
      "design",
      "requirements",
      "tech",
      "tests",
      "todo",
      "plan",
      "docs",
    ]);
    expect(knowledge.wiki.map((section) => section.title)).toEqual([
      "Game Plan",
      "Recipe",
      "Business requirements",
      "Technical design",
      "Test cases",
      "Todo",
      "Project plan",
      "Docs",
    ]);
    expect(knowledge.designVsShipped).toMatchObject({
      shipped: "One HTML page served by a local Node server.",
    });
    expect(knowledge.designVsShipped?.gap).toMatch(/feature modules|Design board missing/i);
    expect(knowledge.wiki.find((section) => section.id === "design")?.status).toBe("gap");
    expect(knowledge.wiki.find((section) => section.id === "plan")?.blocks[0]?.heading).toBe(
      "Build the shell",
    );
    expect(knowledge.wiki.find((section) => section.id === "docs")?.blocks[0]).toEqual({
      heading: "Product Overview",
      body: docsBody,
      path: "openwiki/overview.md",
    });
  });

  test("owned wiki pages fill Design, Requirements, and Test cases and stay out of Docs", () => {
    const requirements = "# Requirements\n## Audience\nFans who save clips.\n";
    const tests = "# Test cases\n## save-clip\n- Then the clip is in their list\n";
    const design = "# Design\n## Screens\nHome lists saved clips.\n";
    const tech = "# Technical design\n## Modules\nbackend owns GET /health.\n";
    const plan = "# Project plan\n## Sequence\nDiscovery, then design, then write.\n";
    const knowledge = projectFactoryKnowledge({
      goal: "A fan clip saver",
      status: "running",
      deliveryLabel: null,
      error: null,
      pendingQuestion: null,
      pendingDecisionId: null,
      lastBuilt: null,
      stationsDone: 1,
      stationsTotal: 3,
      unfinishedLabels: [],
      humanTabTitles: [],
      verifiedCount: 0,
      humanCount: 0,
      catchCount: 0,
      intent: { outcomes: [{ id: "generic", statement: "A clickable prototype exists." }] },
      experience: { primaryJourney: "Click a button" },
      approach: null,
      architecture: null,
      architectureReview: null,
      productFiles: [],
      evidencePresent: [],
      wikiDocs: [
        { path: "openwiki/requirements.md", body: requirements },
        { path: "openwiki/test-cases.md", body: tests },
        { path: "openwiki/design.md", body: design },
        { path: "openwiki/tech.md", body: tech },
        { path: "openwiki/plan.md", body: plan },
        { path: "openwiki/overview.md", body: "# Overview\nExtra.\n" },
      ],
    });
    expect(knowledge.wiki.find((section) => section.id === "requirements")?.blocks[0]).toEqual({
      heading: "Requirements",
      body: requirements,
      path: "openwiki/requirements.md",
    });
    expect(knowledge.wiki.find((section) => section.id === "tests")?.blocks).toEqual([
      {
        heading: "save-clip",
        body: "- Then the clip is in their list\n",
        path: "openwiki/test-cases.md",
      },
    ]);
    expect(knowledge.wiki.find((section) => section.id === "design")?.blocks[0]?.path).toBe(
      "openwiki/design.md",
    );
    expect(knowledge.wiki.find((section) => section.id === "tech")?.blocks[0]?.path).toBe(
      "openwiki/tech.md",
    );
    expect(knowledge.wiki.find((section) => section.id === "plan")?.blocks[0]?.path).toBe(
      "openwiki/plan.md",
    );
    expect(
      knowledge.wiki.find((section) => section.id === "docs")?.blocks.map((block) => block.path),
    ).toEqual(["openwiki/overview.md"]);
  });

  test("prefers docs/ pages over the same OpenWiki filenames", () => {
    const knowledge = projectFactoryKnowledge({
      goal: "Save a clip",
      status: "running",
      deliveryLabel: null,
      error: null,
      pendingQuestion: null,
      pendingDecisionId: null,
      lastBuilt: null,
      stationsDone: 1,
      stationsTotal: 3,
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
      wikiDocs: [
        { path: "docs/design.md", body: "# Design\n\nPaper ledger.\n" },
        { path: "openwiki/design.md", body: "# Design\n\nOld wiki.\n" },
        { path: "openwiki/overview.md", body: "# Overview\nExtra.\n" },
      ],
    });
    expect(knowledge.wiki.find((section) => section.id === "design")?.blocks[0]).toEqual({
      heading: "Design",
      body: "# Design\n\nPaper ledger.\n",
      path: "docs/design.md",
    });
    expect(
      knowledge.wiki.find((section) => section.id === "docs")?.blocks.map((block) => block.path),
    ).toEqual(["openwiki/overview.md"]);
  });

  test("keeps a missing wiki when no contracts exist", () => {
    const knowledge = projectFactoryKnowledge({
      goal: "",
      status: "",
      deliveryLabel: null,
      error: null,
      pendingQuestion: null,
      pendingDecisionId: null,
      lastBuilt: null,
      stationsDone: 0,
      stationsTotal: 0,
      unfinishedLabels: [],
      humanTabTitles: ["Wiki"],
      verifiedCount: 0,
      humanCount: 1,
      catchCount: 0,
      ...emptyDisk(),
    });
    expect(knowledge.requirementTitle).toBe("What should we build?");
    expect(knowledge.designVsShipped).toBeNull();
    expect(knowledge.wiki.find((section) => section.id === "todo")?.status).toBe("ready");
    expect(
      knowledge.wiki
        .filter((section) => section.id !== "docs" && section.id !== "todo")
        .every((section) => section.status === "missing"),
    ).toBe(true);
  });
});

describe("authored acceptance specifications", () => {
  function project(overrides: Partial<ProjectKnowledgeInput>) {
    return projectFactoryKnowledge({
      goal: "A ledger export",
      status: "running",
      deliveryLabel: null,
      error: null,
      pendingQuestion: null,
      pendingDecisionId: null,
      lastBuilt: null,
      stationsDone: 0,
      stationsTotal: 2,
      unfinishedLabels: [],
      humanTabTitles: [],
      verifiedCount: 0,
      humanCount: 0,
      catchCount: 0,
      ...emptyDisk(),
      ...overrides,
    });
  }

  test.each(["docs/test-cases.md", "openwiki/test-cases.md"])(
    "preserves full authored headings, task lists and Given/When/Then Markdown from %s",
    (sourcePath) => {
      const heading = `Export ledger safely ${"with active filters ".repeat(8)}`.trim();
      const body = [
        "",
        "**Given** a ledger filtered to the current customer,",
        "**When** I choose **Export CSV**,",
        "**Then** every matching record is included.",
        "",
        "- [ ] Keep the active filter.",
        "- [x] Record this specification; it is not executed proof.",
        `  - ${"Check spreadsheet formula escaping and large result sets. ".repeat(12)}`,
        "",
        "```gherkin",
        "## This is code, not another test case",
        "Given a row with a formula value",
        "```",
        "",
      ].join("\n");
      const knowledge = project({
        wikiDocs: [
          {
            path: sourcePath,
            body: `# Test cases\n## ${heading}\n${body}## Retry\nUnexecuted retry specification.\n`,
          },
        ],
      });
      expect(knowledge.wiki.find((section) => section.id === "tests")?.blocks).toEqual([
        { heading, body, path: sourcePath },
        { heading: "Retry", body: "Unexecuted retry specification.\n", path: sourcePath },
      ]);
      expect(knowledge.proofDetail).toBe(
        "Proof appears after maker/checker chains and a crash-free prove.",
      );
      expect(knowledge.proofLabel).toBe("In progress");
    },
  );

  test("keeps CRLF and Markdown fence boundaries without enlarging generated summaries", () => {
    const body = "\r\n~~~~markdown\r\n## Literal heading\r\n~~~\r\n## Still fenced\r\n~~~~\r\n\r\n";
    const knowledge = project({
      wikiDocs: [
        {
          path: "docs/test-cases.md",
          body: `# Test cases\r\n## Authored\r\n${body}## Final\r\n- [ ] Check\r\n`,
        },
      ],
      approach: {
        verification_strategy: { required_checks: ["Long generated check. ".repeat(50)] },
      },
    });
    expect(knowledge.wiki.find((section) => section.id === "tests")?.blocks).toEqual([
      { heading: "Authored", body, path: "docs/test-cases.md" },
      { heading: "Final", body: "- [ ] Check\r\n", path: "docs/test-cases.md" },
    ]);
    const generated = project({
      approach: {
        verification_strategy: { required_checks: ["Long generated check. ".repeat(50)] },
      },
    });
    expect(generated.wiki.find((section) => section.id === "tests")?.blocks[0]?.body.length).toBe(
      502,
    );
    expect(generated.wiki.find((section) => section.id === "tests")?.blocks[0]?.body).toMatch(
      /\.\.\.$/,
    );
  });

  test("retains every authored case and ignores fenced examples before the first case", () => {
    const cases = Array.from({ length: 12 }, (_, index) => ({
      heading: `Case ${index + 1}`,
      body: `- [ ] Unexecuted specification ${index + 1}.\n\n`,
      path: "docs/test-cases.md",
    }));
    const knowledge = project({
      wikiDocs: [
        {
          path: "docs/test-cases.md",
          body:
            "# Test cases\n```markdown\n## Example only\n```\n" +
            cases.map((block) => `## ${block.heading}\n${block.body}`).join(""),
        },
      ],
    });
    expect(knowledge.wiki.find((section) => section.id === "tests")?.blocks).toEqual(cases);
  });
});

describe("loadFactoryKnowledge", () => {
  test("reads contracts, product files, and OpenWiki from disk", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-knowledge-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        user_intent: { product_idea: "A fan app for Star wars fans" },
        outcomes: [{ statement: "A clickable prototype exists." }],
      }),
    );
    await writeFile(
      path.join(cwd, ".openfactory", "experience-receipt.v1.json"),
      JSON.stringify({
        experience_direction: { concept_name: "Galactic fan companion", product_promise: "A hub." },
        greenfield_visual_evidence: [
          { path: ".openfactory/evidence/board.png", status: "present" },
        ],
      }),
    );
    await writeFile(path.join(cwd, "index.html"), "<html><title>App</title></html>\n");
    await writeFile(path.join(cwd, "server.js"), "console.log('ok')\n");
    await writeFile(path.join(cwd, "openwiki", "overview.md"), "# Overview\nCompact page.\n");
    const snapshot: FactorySnapshot = {
      factoryId: "factory_knowledge01",
      revision: 1,
      status: "running",
      plane: "watch",
      goal: "A fan app for Star wars fans",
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
        tasks: [],
        spans: [],
      },
    };
    const knowledge = await loadFactoryKnowledge(cwd, snapshot);
    expect(knowledge.requirementTitle).toContain("fan app");
    expect(knowledge.designVsShipped?.shipped).toContain("HTML page");
    expect(knowledge.wiki.some((section) => section.id === "docs")).toBe(true);
  });

  test("records the origin remote as a link without its credentials, and nothing when there is none", async () => {
    const snapshot = {
      factoryId: "factory_knowledge02",
      revision: 1,
      status: "running",
      plane: "brief",
      goal: "Fix the export. Ticket: https://linear.app/acme/issue/ENG-7/export",
      mode: "pull_request",
      deliveryLabel: null,
      watch: { routing: { decidedTeam: [], why: "test", ran: [] }, tasks: [], spans: [] },
    } satisfies FactorySnapshot;
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-knowledge-origin-"));
    const bare = await mkdtemp(path.join(tmpdir(), "factory-knowledge-plain-"));
    directories.push(cwd, bare);
    await execFileAsync("git", ["init", "--quiet"], { cwd });
    await execFileAsync(
      "git",
      ["remote", "add", "origin", "https://kashi:ghp_secret@github.com/acme/ledger.git"],
      { cwd },
    );
    const knowledge = await loadFactoryKnowledge(cwd, snapshot);
    expect(knowledge.links).toEqual([
      { id: "repository", label: "Project repository", url: "https://github.com/acme/ledger" },
      { id: "linear:ENG-7", label: "Linear ENG-7", url: "https://linear.app/acme/issue/ENG-7" },
    ]);
    expect(JSON.stringify(knowledge)).not.toContain("ghp_secret");
    expect(FactoryKnowledgeSchema.safeParse(knowledge).success).toBe(true);
    const plain = await loadFactoryKnowledge(bare, { ...snapshot, goal: "Fix the export." });
    expect(plain.links).toBeUndefined();
    expect(plain.outcomes).toBeUndefined();
  });
});

describe("projectFactoryKnowledge acceptance outcomes", () => {
  function project(intent: unknown) {
    return projectFactoryKnowledge({
      goal: "A fan clip saver",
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
      ...emptyDisk(),
      intent,
    });
  }

  test("carries the reviewed outcomes by id, once each, inside the schema's bounds", () => {
    const knowledge = project({
      revision: 1,
      originalGoal: "A fan clip saver",
      outcomes: [
        { id: "save_clip", statement: "A fan can save a clip.", observableEvidence: "Listed." },
        { id: "save_clip", statement: "Duplicate id.", observableEvidence: "Ignored." },
        { id: "long", statement: "word ".repeat(200), observableEvidence: "Clipped." },
        { statement: "No id." },
        ...Array.from({ length: 20 }, (_, index) => ({
          id: `job_${index}`,
          statement: `Job ${index}`,
        })),
      ],
    });
    expect(knowledge.outcomes).toHaveLength(12);
    expect(knowledge.outcomes?.[0]).toEqual({
      id: "save_clip",
      statement: "A fan can save a clip.",
    });
    expect(knowledge.outcomes?.[1]?.id).toBe("long");
    expect(knowledge.outcomes?.[1]?.statement.length).toBeLessThanOrEqual(240);
    expect(FactoryKnowledgeSchema.safeParse(knowledge).success).toBe(true);
  });

  test("no contract leaves the field out, so older snapshots and newer ones compare equal", () => {
    expect("outcomes" in project(null)).toBe(false);
    expect("links" in project(null)).toBe(false);
  });
});
