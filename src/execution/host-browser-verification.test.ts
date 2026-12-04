import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import {
  hostBrowserVerificationFromReview,
  hostBrowserCoverableOutcomeIds,
  loadReusableHostBrowserVerification,
  parseHostBrowserVerificationRequest,
  runHostBrowserVerification,
  stampHostBrowserVerificationReview,
  validateApprovedAppHostBrowserVerification,
  validateStampedHostBrowserVerification,
  HostBrowserVerificationUnavailableError,
  type HostBrowserVerificationPorts,
} from "./host-browser-verification.server";
import {
  HOST_BROWSER_PHASE_1_BLOCKER,
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
} from "./host-browser-verification.shared";
import {
  createFileHostBrowserEvidenceStore,
  type HostBrowserEvidenceStore,
} from "./host-browser-evidence-store.server";

const directories: string[] = [];
const CAPTURE = "a".repeat(40);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("host browser verification request contract", () => {
  test("judges a thin intent contract from docs Then lines", async () => {
    const repoRoot = await project(false);
    await mkdir(path.join(repoRoot, ".openfactory"), { recursive: true });
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(
      path.join(repoRoot, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        revision: 1,
        originalGoal: "Keep a small list.",
        outcomes: [{ id: "save-item" }, { id: "empty-state" }],
      }),
    );
    await writeFile(
      path.join(repoRoot, "docs", "test-cases.md"),
      [
        "# Test cases",
        "",
        "## save-item",
        "",
        "- Then The saved item is visible.",
        "",
        "## empty-state",
        "",
        "- Then The empty-state action is visible.",
        "",
      ].join("\n"),
    );

    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(REQUEST),
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  test("accepts only exact outcome IDs from the canonical intent contract", async () => {
    const repoRoot = await project();
    const parsed = await parseHostBrowserVerificationRequest({
      repoRoot,
      rawText: requestEnvelope(REQUEST),
    });

    expect(parsed).toEqual({
      ok: true,
      request: REQUEST,
      requestDigest: hostBrowserRequestDigest(REQUEST),
      blocker: HOST_BROWSER_PHASE_1_BLOCKER,
    });

    const unknown = structuredClone(REQUEST);
    unknown.scenarios[0]!.outcomeId = "invented-outcome";
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(unknown) }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_request" });

    const incomplete = structuredClone(REQUEST);
    incomplete.scenarios[1]!.outcomeId = "save-item";
    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(incomplete),
        approvedIntent: INTENT,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "invalid_request",
      message: expect.stringContaining("Missing: empty-state"),
    });
  });

  test("accepts explicit literal id and visible-text targets and rejects selector or script keys", async () => {
    const repoRoot = await project();
    const request = structuredClone(REQUEST);
    request.scenarios[0]!.steps[0] = {
      action: "expect_text",
      target: { by: "id", value: "counter" },
      contains: "0",
    };
    request.scenarios[1]!.steps[0] = {
      action: "expect_visible",
      target: { by: "text", value: "Click the button" },
    };
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(request) }),
    ).resolves.toMatchObject({ ok: true });
    for (const target of [
      { by: "id", value: "#counter" },
      { by: "text", value: "Click the button", selector: "p" },
      { by: "text", value: "Click the button", script: "alert(1)" },
    ]) {
      const unsafe = JSON.parse(requestEnvelope(request));
      unsafe.hostVerificationRequest.scenarios[0].steps[0].target = target;
      await expect(
        parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(unsafe) }),
      ).resolves.toMatchObject({ ok: false, code: "invalid_request" });
    }
  });
  test("canonicalizes an elaborated exact-ID Phase 1 blocker before strict validation", async () => {
    const repoRoot = await project();
    const envelope = JSON.parse(requestEnvelope(REQUEST)) as {
      blocking: Array<{ id: string; issue: string }>;
    };
    envelope.blocking[0]!.issue = `${HOST_BROWSER_PHASE_1_BLOCKER.issue} ${"x".repeat(233)}`;
    expect(envelope.blocking[0]!.issue).toHaveLength(305);

    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(envelope) }),
    ).resolves.toMatchObject({
      ok: true,
      blocker: HOST_BROWSER_PHASE_1_BLOCKER,
    });
  });

  test.each([
    [
      "changed blocker id",
      {
        verdict: "needs_host_verification",
        blocking: [{ ...HOST_BROWSER_PHASE_1_BLOCKER, id: "browser_unavailable" }],
        findings: [],
        hostVerificationRequest: REQUEST,
      },
      "invalid_request",
    ],
    [
      "multiple blockers",
      {
        verdict: "needs_host_verification",
        blocking: [HOST_BROWSER_PHASE_1_BLOCKER, HOST_BROWSER_PHASE_1_BLOCKER],
        findings: [],
        hostVerificationRequest: REQUEST,
      },
      "invalid_request",
    ],
    [
      "extra blocker key",
      {
        verdict: "needs_host_verification",
        blocking: [{ ...HOST_BROWSER_PHASE_1_BLOCKER, severity: "blocking" }],
        findings: [],
        hostVerificationRequest: REQUEST,
      },
      "invalid_request",
    ],
    [
      "extra envelope key",
      {
        verdict: "needs_host_verification",
        blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
        findings: [],
        hostVerificationRequest: REQUEST,
        explanation: "extra",
      },
      "invalid_request",
    ],
    [
      "non-string issue",
      {
        verdict: "needs_host_verification",
        blocking: [{ id: HOST_BROWSER_PHASE_1_BLOCKER.id, issue: 71 }],
        findings: [],
        hostVerificationRequest: REQUEST,
      },
      "invalid_request",
    ],
    [
      "real rejection",
      { verdict: "reject", blocking: [{ id: "sum", issue: "The sum is wrong." }] },
      "not_requested",
    ],
  ])("does not normalize %s", async (_name, envelope, code) => {
    const repoRoot = await project();
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(envelope) }),
    ).resolves.toMatchObject({ ok: false, code });
  });

  test("keeps live runtime and substantive Markdown requirements out of browser scenarios, without dropping mixed UI promises", () => {
    const runtime = {
      id: "local_run_and_health",
      statement: "A maintainer can run and verify the dependency-free page locally.",
      observableEvidence:
        "package.json provides start and test scripts; server honors PORT, /health returns JSON, and test.mjs checks /health using loopback and stops and awaits its server in finally.",
    };
    const documentation = {
      id: "project_documentation",
      statement:
        "A maintainer can understand, test, and hand off the project from the required documentation.",
      observableEvidence:
        "README.md, docs/design.md, docs/test-cases.md, docs/overview.md, docs/tech.md, docs/plan.md, docs/verification.md, and docs/handoff.md contain concise substantive documentation; docs/test-cases.md includes real Given/When/Then cases for every outcome ID.",
    };
    expect(
      hostBrowserCoverableOutcomeIds({
        ...INTENT,
        outcomes: [...INTENT.outcomes, runtime, documentation],
      }),
    ).toEqual(INTENT.outcomes.map((outcome) => outcome.id));
    expect(
      hostBrowserCoverableOutcomeIds({
        ...INTENT,
        outcomes: [
          {
            ...runtime,
            statement: runtime.statement + " The page displays a usable health status control.",
          },
          {
            ...documentation,
            statement:
              documentation.statement +
              " The app renders the documentation with working navigation.",
          },
        ],
      }),
    ).toEqual([runtime.id, documentation.id]);
  });

  test("rejects the unsupported image-role target from the live Haiku request", async () => {
    const repoRoot = await project();
    const malformed = {
      ...REQUEST,
      scenarios: REQUEST.scenarios.map((scenario) => ({
        ...scenario,
        steps: [{ action: "expect_visible", target: { by: "role", role: "img" } }],
      })),
    };
    const parsed = await parseHostBrowserVerificationRequest({
      repoRoot,
      rawText: JSON.stringify({
        verdict: "needs_host_verification",
        blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
        hostVerificationRequest: malformed,
      }),
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("An unsupported image role must stay rejected");
    expect(parsed.code).toBe("invalid_request");
    expect(parsed.message).toContain("steps.0.target: Invalid input");
  });

  test.each([
    ["title", "title", 160],
    ["id", "id", 80],
  ] as const)(
    "reports the exact bounded error for an overlong scenario %s",
    async (_name, field, max) => {
      const repoRoot = await project();
      const request = structuredClone(REQUEST) as HostBrowserRequestV1 &
        Record<typeof field, string>;
      request.scenarios[0]![field] = "x".repeat(max + 1);

      await expect(
        parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(request) }),
      ).resolves.toEqual({
        ok: false,
        code: "invalid_request",
        message: `Checker host-verification request failed the bounded request contract. hostVerificationRequest.scenarios.0.${field}: Too big: expected string to have <=${max} characters`,
      });
    },
  );

  test("does not require browser scenarios for documentation or checker-process outcomes", async () => {
    const repoRoot = await project();
    const processIntent = {
      ...INTENT,
      outcomes: [
        ...INTENT.outcomes,
        {
          id: "local-only",
          statement:
            "The implementation remains local-preview only with no deployment or external writes.",
          observableEvidence:
            "Project scripts and documentation do not require deployment, credentials, purchases, or external service writes to verify the app.",
        },
        {
          id: "checker-review",
          statement:
            "The Checker reviews the terminal Maker output against the required endpoints and local run path.",
          observableEvidence:
            "Checker verification confirms /, /health, local launch/restart behavior, and documentation accuracy after the Maker finishes.",
        },
      ],
    };
    await writeFile(
      path.join(repoRoot, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify(processIntent),
    );

    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(REQUEST),
        approvedIntent: processIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({ ok: true });

    const emptyName = JSON.parse(requestEnvelope(REQUEST)) as Record<string, unknown> & {
      hostVerificationRequest: { scenarios: Array<{ steps: unknown[] }> };
    };
    emptyName.hostVerificationRequest.scenarios[0]!.steps.push({
      action: "expect_text",
      target: { by: "role", role: "status", name: "" },
      contains: "Health check passed (200).",
    });
    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: JSON.stringify(emptyName),
        approvedIntent: processIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "invalid_request",
      message: expect.stringContaining("failed the bounded request contract"),
    });
  });

  const SOURCE_ONLY_COUNTER_OUTCOMES = [
    {
      id: "original_assets_complete",
      statement:
        "All HTML, CSS, and SVG are original and inline; no package.json dependencies beyond npm scripts",
      observableEvidence:
        "index.html contains all CSS in <style> tag and SVG inline; package.json has no 'dependencies' key; server.mjs imports only Node.js built-ins",
    },
    {
      id: "documentation_complete",
      statement:
        "All 8 required documentation files (README.md, docs/design.md, docs/test-cases.md, docs/overview.md, docs/tech.md, docs/plan.md, docs/verification.md, docs/handoff.md) exist with substantive content",
      observableEvidence:
        "All 8 files exist and contain detailed, relevant documentation addressing design decisions, test approach, architecture, technology choices, and handoff notes",
    },
  ];

  test("the live counter's source-only assets and Markdown use source/baseline evidence", async () => {
    const repoRoot = await project();
    const intent = { ...INTENT, outcomes: [...INTENT.outcomes, ...SOURCE_ONLY_COUNTER_OUTCOMES] };
    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(REQUEST),
        approvedIntent: intent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(hostBrowserCoverableOutcomeIds(intent)).toEqual(
      INTENT.outcomes.map((outcome) => outcome.id),
    );
  });

  test.each(SOURCE_ONLY_COUNTER_OUTCOMES)(
    "mixed $id still requires browser coverage",
    async (outcome) => {
      const repoRoot = await project();
      const intent = {
        ...INTENT,
        outcomes: [
          ...INTENT.outcomes,
          {
            ...outcome,
            observableEvidence:
              outcome.observableEvidence +
              "; the running app visibly renders the result on screen.",
          },
        ],
      };
      await expect(
        parseHostBrowserVerificationRequest({
          repoRoot,
          rawText: requestEnvelope(REQUEST),
          approvedIntent: intent,
          requireAllOutcomes: true,
        }),
      ).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining("Missing: " + outcome.id),
      });
    },
  );

  test("accepts the live counter browser request without demanding CLI and HTTP scenarios", async () => {
    const repoRoot = await project();
    const approvedIntent = {
      revision: 1,
      originalGoal: "Build a tiny dependency-free Mini Counter app.",
      outcomes: [
        {
          id: "health_endpoint",
          statement: "API health endpoint responds with correct status",
          observableEvidence: "GET /health returns HTTP 200 with JSON body {ok:true}",
        },
        {
          id: "counter_interface",
          statement: "Counter UI initializes and responds to user interaction",
          observableEvidence:
            "Page renders with number 0, clicking 'Add one' increments displayed value",
        },
        {
          id: "test_suite",
          statement: "Automated test suite validates service functionality",
          observableEvidence:
            "npm test starts server, hits /health endpoint, verifies response, cleans up and exits with status 0",
        },
      ],
    };
    const request = {
      ...REQUEST,
      scenarios: REQUEST.scenarios.map((scenario) => ({
        ...scenario,
        outcomeId: "counter_interface",
      })),
    };
    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(request),
        approvedIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(hostBrowserCoverableOutcomeIds(approvedIntent)).toEqual(["counter_interface"]);
  });

  test.each([
    "GET /health returns HTTP 200 and its readiness status appears on screen.",
    "npm test exits with status 0 and the app displays its successful result.",
    "An unfamiliar backend result is verified.",
  ])(
    "does not waive browser coverage for mixed or unfamiliar execution evidence: %s",
    async (observableEvidence) => {
      const repoRoot = await project();
      const approvedIntent = {
        ...INTENT,
        outcomes: [
          ...INTENT.outcomes,
          {
            id: "execution-evidence",
            statement: "Verify execution evidence.",
            observableEvidence,
          },
        ],
      };
      await expect(
        parseHostBrowserVerificationRequest({
          repoRoot,
          rawText: requestEnvelope(REQUEST),
          approvedIntent,
          requireAllOutcomes: true,
        }),
      ).resolves.toMatchObject({
        ok: false,
        code: "invalid_request",
        message: expect.stringContaining("Missing: execution-evidence"),
      });
    },
  );

  test("treats the retained docs/design.md outcome as host-baseline documentation", async () => {
    const repoRoot = await project();
    const retainedIntent = {
      ...INTENT,
      outcomes: [
        ...INTENT.outcomes,
        {
          id: "design_system_documented",
          statement:
            "The product's design system is documented in docs/design.md from the staged local evidence.",
          observableEvidence:
            "docs/design.md cites ../teacher-observations.md and ../category-notes.md, separates observations from assumptions and gaps, compares two named directions across at least three of composition, density, typography, color roles, and interaction with each direction's user need and trade-off, states the selected direction and reason, and documents the selected composition, density, typography, semantic color roles, interactions, responsive behavior, and accessibility.",
        },
      ],
    };

    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(REQUEST),
        approvedIntent: retainedIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  test.each([
    "docs/design.md cites the evidence, and the running app visibly renders the selected direction at wide and compact viewports.",
    "docs/design.md records the design, and the readiness status appears on screen.",
    "docs/design.md records the design, and the app applies the selected design across its interface.",
  ])("keeps mixed documentation and UI evidence browser-observable: %s", async (evidence) => {
    const repoRoot = await project();
    const mixedIntent = {
      ...INTENT,
      outcomes: [
        ...INTENT.outcomes,
        {
          id: "documented-and-rendered",
          statement: "The selected direction is documented in docs/design.md.",
          observableEvidence: evidence,
        },
      ],
    };

    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(REQUEST),
        approvedIntent: mixedIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "invalid_request",
      message: expect.stringContaining("Missing: documented-and-rendered"),
    });
  });

  test("fails closed when every approved outcome is documentation-only", async () => {
    const repoRoot = await project();
    const docsOnlyIntent = {
      ...INTENT,
      outcomes: [
        {
          id: "design_system_documented",
          statement: "The product's design system is recorded in docs/design.md.",
          observableEvidence: "docs/design.md cites the approved evidence and records the design.",
        },
      ],
    };
    const docsOnlyRequest = {
      ...REQUEST,
      scenarios: REQUEST.scenarios.map((scenario) => ({
        ...scenario,
        outcomeId: "design_system_documented",
      })),
    };

    await expect(
      parseHostBrowserVerificationRequest({
        repoRoot,
        rawText: requestEnvelope(docsOnlyRequest),
        approvedIntent: docsOnlyIntent,
        requireAllOutcomes: true,
      }),
    ).resolves.toEqual({
      ok: false,
      code: "invalid_request",
      message:
        "Simple app host verification needs at least one browser-observable approved outcome.",
    });
  });

  test("nests flattened role locators and accepts unnamed alerts plus a 14-step persistence journey", async () => {
    const repoRoot = await project();
    const persistence = {
      revision: 1,
      originalGoal: "Keep a focus list.",
      outcomes: [
        {
          id: "working_app",
          statement: "Keep a focus list after reload.",
          observableEvidence: "A completed item stays completed after reload.",
        },
      ],
    };
    await writeFile(
      path.join(repoRoot, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify(persistence),
    );
    const fillJourney = [
      { action: "expect_visible", by: "role", role: "heading", name: "Focus List" },
      {
        action: "expect_enabled",
        by: "role",
        role: "button",
        name: "Add to focus list",
        equals: true,
      },
      {
        action: "fill",
        by: "role",
        role: "textbox",
        name: "What are you focusing on next?",
        value: "Ship the release notes",
      },
      { action: "click", by: "role", role: "button", name: "Add to focus list" },
      {
        action: "expect_visible",
        by: "role",
        role: "checkbox",
        name: "Mark Ship the release notes as done",
      },
      {
        action: "click",
        by: "role",
        role: "checkbox",
        name: "Mark Ship the release notes as done",
      },
      {
        action: "expect_checked",
        by: "role",
        role: "checkbox",
        name: "Mark Ship the release notes as not done",
        equals: true,
      },
      {
        action: "fill",
        by: "role",
        role: "textbox",
        name: "What are you focusing on next?",
        value: "Email the summary",
      },
      { action: "click", by: "role", role: "button", name: "Add to focus list" },
      {
        action: "expect_checked",
        by: "role",
        role: "checkbox",
        name: "Mark Ship the release notes as not done",
        equals: true,
      },
      {
        action: "expect_visible",
        by: "role",
        role: "checkbox",
        name: "Mark Email the summary as done",
      },
      { action: "reload" },
      {
        action: "expect_checked",
        by: "role",
        role: "checkbox",
        name: "Mark Ship the release notes as not done",
        equals: true,
      },
      {
        action: "expect_visible",
        by: "role",
        role: "checkbox",
        name: "Mark Email the summary as done",
      },
    ];
    const parsed = await parseHostBrowserVerificationRequest({
      repoRoot,
      rawText: JSON.stringify({
        verdict: "needs_host_verification",
        blocking: [
          {
            id: "visual_inspection_unavailable",
            issue: "A host-controlled receipt for this captured artifact is still required.",
          },
        ],
        hostVerificationRequest: {
          schemaVersion: 1,
          kind: "host_browser_request",
          scenarios: [
            {
              id: "wide-journey-integrity",
              outcomeId: "working_app",
              title: "Wide: add, complete, add again, and reload keep the completed flag",
              viewport: "wide",
              steps: fillJourney,
            },
            {
              id: "compact-empty-submit-error",
              outcomeId: "working_app",
              title: "Compact: submitting an empty focus item shows the inline alert",
              viewport: "compact",
              steps: [
                { action: "click", by: "role", role: "button", name: "Add to focus list" },
                { action: "expect_visible", by: "role", role: "alert" },
                {
                  action: "expect_text",
                  by: "role",
                  role: "alert",
                  contains: "can't be empty",
                },
              ],
            },
          ],
        },
      }),
      approvedIntent: persistence,
      requireAllOutcomes: true,
    });

    expect(parsed).toMatchObject({ ok: true });
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.request.scenarios[0]?.steps).toHaveLength(14);
    expect(parsed.request.scenarios[0]?.steps[2]).toEqual({
      action: "fill",
      target: { by: "role", role: "textbox", name: "What are you focusing on next?" },
      value: "Ship the release notes",
    });
    expect(parsed.request.scenarios[1]?.steps[1]).toEqual({
      action: "expect_visible",
      target: { by: "role", role: "alert" },
    });
  });

  test("rejects model-supplied commands, URLs, raw selectors, and malformed intent files", async () => {
    const repoRoot = await project();
    const withCommand = JSON.parse(requestEnvelope(REQUEST)) as Record<string, unknown>;
    withCommand.command = ["npm", "start"];
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(withCommand) }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_request" });

    const withSelector = JSON.parse(requestEnvelope(REQUEST)) as {
      hostVerificationRequest: { scenarios: Array<{ steps: unknown[] }> };
    };
    withSelector.hostVerificationRequest.scenarios[0]!.steps = [
      { action: "click", selector: "button:first-child" },
    ];
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(withSelector) }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_request" });

    await writeFile(path.join(repoRoot, ".openfactory", "intent-contract.v1.json"), "{}\n");
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(REQUEST) }),
    ).resolves.toMatchObject({ ok: false, code: "missing_intent" });
  });

  test("parses only bounded value, enabled, and checked assertions", async () => {
    const repoRoot = await project();
    const request = structuredClone(REQUEST);
    request.scenarios[0]!.steps.push(
      {
        action: "expect_value",
        target: { by: "role", role: "textbox", name: "Item" },
        equals: "",
      },
      {
        action: "expect_enabled",
        target: { by: "role", role: "button", name: "Add item" },
        equals: true,
      },
      {
        action: "expect_checked",
        target: { by: "role", role: "checkbox", name: "Remember item" },
        equals: false,
      },
      {
        action: "expect_visible",
        target: { by: "role", role: "alert", name: "Saved" },
      },
    );
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(request) }),
    ).resolves.toMatchObject({ ok: true });

    const arbitrary = JSON.parse(requestEnvelope(request));
    arbitrary.hostVerificationRequest.scenarios[0].steps[2] = {
      action: "expect_checked",
      target: { by: "role", role: "checkbox", name: "Remember item" },
      equals: false,
      selector: "input",
    };
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: JSON.stringify(arbitrary) }),
    ).resolves.toMatchObject({ ok: false, code: "invalid_request" });
  });

  test("parses expect_text against an accessible region", async () => {
    const repoRoot = await project();
    const request = structuredClone(REQUEST);
    request.scenarios[0]!.steps.push({
      action: "expect_text",
      target: { by: "role", role: "region", name: "Focus lines" },
      contains: "Review the intent contract",
    });
    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(request) }),
    ).resolves.toMatchObject({ ok: true });
  });

  test("fails safe when the intent contract crosses a symlink", async () => {
    const repoRoot = await project(false);
    const outside = await mkdtemp(path.join(tmpdir(), "host-browser-intent-outside-"));
    directories.push(outside);
    await writeFile(
      path.join(outside, "intent-contract.v1.json"),
      JSON.stringify({ outcomes: [{ id: "save-item", statement: "Save an item" }] }),
    );
    await symlink(outside, path.join(repoRoot, ".openfactory"));

    await expect(
      parseHostBrowserVerificationRequest({ repoRoot, rawText: requestEnvelope(REQUEST) }),
    ).resolves.toMatchObject({ ok: false, code: "missing_intent" });
  });
});

describe("host browser verification service", () => {
  test("passes the app baseline when docs/design.md cites every attached requirement exactly", async () => {
    const repoRoot = await project(true, true);
    const evidenceStore = await testEvidenceStore();
    const requiredDesignCitations = [
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/category-notes.md",
    ];
    const provenanceDigest = "d".repeat(64);
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      `# Design\n\nUse \`${requiredDesignCitations[0]}\` for workflow evidence and [category constraints](${requiredDesignCitations[1]}).\n`,
    );

    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        approvedIntent: INTENT,
        profile: "app-maker-checker.v1",
        requiredDesignCitations,
        provenanceDigest,
      },
      simulatedPorts(undefined, evidenceStore),
    );

    expect(result.receipt).toMatchObject({
      status: "passed",
      appBaseline: {
        status: "passed",
        // The receipt keeps the host's own test run: that it ran, its exit code and when.
        tests: { status: "passed", ran: true, exitCode: 0, ranAt: expect.any(String) },
        docs: { status: "passed", provenanceDigest },
      },
    });
    const stamped = stampHostBrowserVerificationReview(
      JSON.stringify({ verdict: "accept", blocking: [], findings: [] }),
      result,
    );
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: stamped,
        approvedIntent: INTENT,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        expectedProvenanceDigest: provenanceDigest,
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: stamped,
        approvedIntent: INTENT,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        expectedProvenanceDigest: "e".repeat(64),
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: false });
  });

  test("fails the app baseline when one attached requirement citation is missing", async () => {
    const repoRoot = await project(true, true);
    const evidenceStore = await testEvidenceStore();
    const requiredDesignCitations = [
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/category-notes.md",
    ];
    const provenanceDigest = "d".repeat(64);
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      `# Design\n\nUse \`${requiredDesignCitations[0]}\` for workflow evidence.\n`,
    );

    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        approvedIntent: INTENT,
        profile: "app-maker-checker.v1",
        requiredDesignCitations,
        provenanceDigest,
      },
      simulatedPorts(undefined, evidenceStore),
    );

    expect(result.receipt).toMatchObject({
      status: "failed",
      appBaseline: { status: "failed", docs: { status: "failed" } },
    });
    expect(result.receipt.findings).toContainEqual(
      expect.stringContaining(requiredDesignCitations[1]!),
    );
  });

  test("does not reuse a passed receipt after its required design citation disappears", async () => {
    const repoRoot = await project(true, true);
    const evidenceStore = await testEvidenceStore();
    const requiredDesignCitations = [
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
    ];
    const provenanceDigest = "d".repeat(64);
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      `# Design\n\nWorkflow evidence: \`${requiredDesignCitations[0]}\`.\n`,
    );
    const run = {
      ...runInput(repoRoot, new AbortController().signal, async () => true),
      approvedIntent: INTENT,
      profile: "app-maker-checker.v1" as const,
      requiredDesignCitations,
      provenanceDigest,
    };
    const result = await runHostBrowserVerification(run, simulatedPorts(undefined, evidenceStore));
    expect(result.receipt.status).toBe("passed");
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      "# Design\n\nThe attached requirement citation was removed after the receipt.\n",
    );

    await expect(
      loadReusableHostBrowserVerification(
        {
          factoryId: run.factoryId,
          stationId: run.stationId,
          repoRoot,
          cwd: repoRoot,
          captureDigest: run.captureDigest,
          requestDigest: run.requestDigest,
          profile: run.profile,
          requiredDesignCitations,
          provenanceDigest,
        },
        evidenceStore,
      ),
    ).resolves.toBeNull();
  });

  test("persists and reuses a passed simulated receipt only while all bytes match", async () => {
    const repoRoot = await project();
    const requestDigest = hostBrowserRequestDigest(REQUEST);
    const evidenceStore = await testEvidenceStore();
    const ports = simulatedPorts(undefined, evidenceStore);
    const result = await runHostBrowserVerification(
      {
        factoryId: "factory_test",
        stationId: "station_checker",
        repoRoot,
        cwd: repoRoot,
        captureDigest: CAPTURE,
        request: REQUEST,
        requestDigest,
        signal: new AbortController().signal,
        async verifyUnchanged() {
          return true;
        },
      },
      ports,
    );

    expect(result.receipt).toMatchObject({
      status: "passed",
      artifactUnchanged: true,
      start: { command: ["simulated-preview"], httpStatus: 200 },
    });
    expect(result.receipt.scenarios).toHaveLength(2);
    await expect(
      loadReusableHostBrowserVerification(
        {
          factoryId: "factory_test",
          stationId: "station_checker",
          repoRoot,
          captureDigest: CAPTURE,
          requestDigest,
        },
        evidenceStore,
      ),
    ).resolves.toMatchObject({ receipt: { status: "passed" } });

    const screenshot = result.receipt.scenarios[0]!.screenshot!;
    await writeFile(screenshot.path, Buffer.from("changed"));
    await expect(
      loadReusableHostBrowserVerification(
        {
          factoryId: "factory_test",
          stationId: "station_checker",
          repoRoot,
          captureDigest: CAPTURE,
          requestDigest,
        },
        evidenceStore,
      ),
    ).resolves.toBeNull();
  });

  test("records changed artifacts as failed without opening a simulated browser", async () => {
    const repoRoot = await project();
    const evidenceStore = await testEvidenceStore();
    let opened = 0;
    const ports = simulatedPorts(() => {
      opened += 1;
    }, evidenceStore);
    const result = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => false),
      ports,
    );

    expect(opened).toBe(0);
    expect(result.receipt).toMatchObject({
      status: "failed",
      artifactUnchanged: false,
      scenarios: [],
    });
    await expect(
      loadReusableHostBrowserVerification(
        {
          factoryId: "factory_test",
          stationId: "station_checker",
          repoRoot,
          captureDigest: CAPTURE,
          requestDigest: hostBrowserRequestDigest(REQUEST),
        },
        evidenceStore,
      ),
    ).resolves.toBeNull();
  });

  test("fails a simulated receipt when the captured artifact changes during host execution", async () => {
    const repoRoot = await project();
    const evidenceStore = await testEvidenceStore();
    const checks = [true, false];
    const result = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => checks.shift() ?? false),
      simulatedPorts(undefined, evidenceStore),
    );

    expect(result.receipt).toMatchObject({ status: "failed", artifactUnchanged: false });
    expect(result.receipt.findings).toContainEqual(expect.stringContaining("changed or lost"));
  });

  test("rejects a symlinked host evidence state root", async () => {
    const repoRoot = await project();
    const outside = await mkdtemp(path.join(tmpdir(), "host-browser-evidence-outside-"));
    const link = `${outside}-link`;
    directories.push(outside);
    directories.push(link);
    await symlink(outside, link);

    await expect(
      runHostBrowserVerification(
        runInput(repoRoot, new AbortController().signal, async () => true),
        simulatedPorts(undefined, createFileHostBrowserEvidenceStore({ root: link })),
      ),
    ).rejects.toThrow("symlink");
  });

  test("aborts a simulated run, closes its session, and leaves no reusable receipt", async () => {
    const repoRoot = await project();
    const evidenceStore = await testEvidenceStore();
    const controller = new AbortController();
    let closed = false;
    const ports: HostBrowserVerificationPorts = {
      async open() {
        return {
          start: { command: ["simulated-preview"], readyPath: "/", httpStatus: 200 },
          async runScenario() {
            controller.abort();
            throw Object.assign(new Error("canceled"), { name: "AbortError" });
          },
          async close() {
            closed = true;
          },
        };
      },
      evidenceStore,
    };

    await expect(
      runHostBrowserVerification(
        runInput(repoRoot, controller.signal, async () => true),
        ports,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(closed).toBe(true);
    await expect(
      loadReusableHostBrowserVerification(
        {
          factoryId: "factory_test",
          stationId: "station_checker",
          repoRoot,
          captureDigest: CAPTURE,
          requestDigest: hostBrowserRequestDigest(REQUEST),
        },
        evidenceStore,
      ),
    ).resolves.toBeNull();
  });

  test("distinguishes a simulated product start failure from host browser unavailability", async () => {
    const repoRoot = await project();
    const evidenceStore = await testEvidenceStore();
    const failed = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => true),
      {
        evidenceStore,
        async open() {
          throw new Error("Captured app exited before readiness");
        },
      },
    );
    expect(failed.receipt).toMatchObject({ status: "failed" });

    const unavailable = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => true),
      {
        evidenceStore,
        async open() {
          throw new HostBrowserVerificationUnavailableError("Chrome unavailable in simulated host");
        },
      },
    );
    expect(unavailable.receipt).toMatchObject({ status: "unavailable" });
  });

  test("a session close failure does not overwrite a product passed or failed receipt", async () => {
    const repoRoot = await project();
    const evidenceStore = await testEvidenceStore();
    const passed = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => true),
      {
        evidenceStore,
        async open() {
          const session = await simulatedPorts().open({
            cwd: repoRoot,
            signal: new AbortController().signal,
          });
          return {
            ...session,
            async close() {
              throw new Error("Chrome DevTools close failed");
            },
          };
        },
      },
    );
    expect(passed.receipt).toMatchObject({ status: "passed" });
    expect(passed.receipt.findings).toEqual(
      expect.arrayContaining([expect.stringContaining("Chrome DevTools close failed")]),
    );

    const failed = await runHostBrowserVerification(
      runInput(repoRoot, new AbortController().signal, async () => true),
      {
        evidenceStore,
        async open() {
          return {
            start: { command: ["simulated-preview"], readyPath: "/", httpStatus: 200 },
            async runScenario(scenario) {
              return {
                observations: scenario.steps.map((_, step) => ({
                  step,
                  passed: false,
                  detail: "Expected URL path /nonexistent, observed /.",
                })),
                capture: {
                  png: simulatedPng(1280, 800),
                  width: 1280,
                  height: 800,
                  renderedHtml: "<main><h1>Hello</h1></main>",
                },
                policyViolations: [],
              };
            },
            async close() {
              throw new Error("Chrome DevTools close failed");
            },
          };
        },
      },
    );
    expect(failed.receipt).toMatchObject({ status: "failed" });
    expect(failed.receipt.findings).toEqual(
      expect.arrayContaining([expect.stringContaining("Chrome DevTools close failed")]),
    );
  });

  test("an app baseline preserves unavailable browser evidence without claiming a product defect", async () => {
    const repoRoot = await project(true, true);
    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        profile: "app-maker-checker.v1",
      },
      {
        evidenceStore: await testEvidenceStore(),
        async open() {
          throw new HostBrowserVerificationUnavailableError(
            "Chrome DevTools Page.enable timed out",
          );
        },
      },
    );
    expect(result.receipt).toMatchObject({
      status: "unavailable",
      appBaseline: { tests: { status: "passed" }, docs: { status: "passed" } },
    });
    expect(result.receipt.scenarios).toEqual([]);
    expect(result.receipt.findings).toContain("Chrome DevTools Page.enable timed out");
  });

  test("real failed app tests remain failed when the browser is also unavailable", async () => {
    const repoRoot = await project(true, true);
    await writeFile(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { test: "node -e 'process.exit(2)'" } }),
    );
    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        profile: "app-maker-checker.v1",
      },
      {
        evidenceStore: await testEvidenceStore(),
        async open() {
          throw new HostBrowserVerificationUnavailableError(
            "Chrome DevTools Page.enable timed out",
          );
        },
      },
    );
    expect(result.receipt).toMatchObject({
      status: "failed",
      appBaseline: { tests: { status: "failed", ran: true, exitCode: 2 } },
    });
  });

  test("binds a passed app baseline and every approved outcome into the final Checker receipt", async () => {
    const repoRoot = await project(true, true);
    const evidenceStore = await testEvidenceStore();
    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        approvedIntent: INTENT,
        profile: "app-maker-checker.v1",
      },
      simulatedPorts(undefined, evidenceStore),
    );
    const stamped = stampHostBrowserVerificationReview(
      JSON.stringify({ verdict: "accept", blocking: [], findings: [] }),
      result,
    );

    expect(result.receipt.appBaseline).toMatchObject({
      status: "passed",
      tests: { status: "passed" },
      docs: { status: "passed" },
      productLook: { status: "passed" },
    });
    expect(hostBrowserVerificationFromReview(stamped)).toEqual(result);
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: stamped,
        approvedIntent: INTENT,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: stamped,
        approvedIntent: INTENT,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        expectedProvenanceDigest: "d".repeat(64),
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: false });

    const forged = structuredClone(result);
    forged.receipt.appBaseline!.docs.provenanceDigest = "d".repeat(64);
    const forgedStamp = stampHostBrowserVerificationReview(
      JSON.stringify({ verdict: "accept", blocking: [], findings: [] }),
      forged,
    );
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: forgedStamp,
        approvedIntent: INTENT,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        expectedProvenanceDigest: "d".repeat(64),
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: false });

    const processIntent = {
      ...INTENT,
      outcomes: [
        ...INTENT.outcomes,
        {
          id: "local-only",
          statement:
            "The implementation remains local-preview only with no deployment or external writes.",
          observableEvidence:
            "Project scripts and documentation do not require deployment, credentials, purchases, or external service writes to verify the app.",
        },
      ],
    };
    await expect(
      validateApprovedAppHostBrowserVerification({
        rawText: stamped,
        approvedIntent: processIntent,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        evidenceStore,
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  test("binds a stamped receipt path to the validated evidence envelope", async () => {
    const repoRoot = await project(true, true);
    const evidenceStore = await testEvidenceStore();
    const result = await runHostBrowserVerification(
      {
        ...runInput(repoRoot, new AbortController().signal, async () => true),
        approvedIntent: INTENT,
        profile: "app-maker-checker.v1",
      },
      simulatedPorts(undefined, evidenceStore),
    );
    const rawText = JSON.stringify({
      verdict: "accept",
      blocking: [],
      hostVerificationEvidence: result,
    });

    await expect(
      validateStampedHostBrowserVerification({
        rawText,
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        evidenceStore,
      }),
    ).resolves.toMatchObject({ kind: "valid", result: { receiptPath: result.receiptPath } });
    await expect(
      validateStampedHostBrowserVerification({
        rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        evidenceStore,
      }),
    ).resolves.toEqual({ kind: "absent" });

    const divergent = structuredClone(result);
    divergent.receiptPath = path.join(path.dirname(result.receiptPath), "other-receipt.v1.json");
    await expect(
      validateStampedHostBrowserVerification({
        rawText: JSON.stringify({
          verdict: "accept",
          blocking: [],
          hostVerificationEvidence: divergent,
        }),
        factoryId: "factory_test",
        stationId: "station_checker",
        captureDigest: CAPTURE,
        evidenceStore,
      }),
    ).resolves.toMatchObject({ kind: "invalid" });
  });

  test.each(["unobserved outcome", "missing outcome"] as const)(
    "rejects a trusted receipt with an %s",
    async (kind) => {
      const repoRoot = await project(true, true);
      const evidenceStore = await testEvidenceStore();
      const result = await runHostBrowserVerification(
        {
          ...runInput(repoRoot, new AbortController().signal, async () => true),
          approvedIntent: INTENT,
          profile: "app-maker-checker.v1",
        },
        simulatedPorts(undefined, evidenceStore),
      );
      if (kind === "unobserved outcome") {
        result.receipt.scenarios[0]!.observations[0]!.passed = false;
      } else {
        result.receipt.scenarios.pop();
      }
      const stamped = stampHostBrowserVerificationReview(
        JSON.stringify({ verdict: "accept", blocking: [], findings: [] }),
        result,
      );

      await expect(
        validateApprovedAppHostBrowserVerification({
          rawText: stamped,
          approvedIntent: INTENT,
          factoryId: "factory_test",
          stationId: "station_checker",
          captureDigest: CAPTURE,
          evidenceStore,
        }),
      ).resolves.toMatchObject({ ok: false });
    },
  );
});

const INTENT = {
  revision: 1,
  originalGoal: "Keep a small list.",
  outcomes: [
    {
      id: "save-item",
      statement: "Save an item.",
      observableEvidence: "The saved item is visible.",
    },
    {
      id: "empty-state",
      statement: "See an empty state.",
      observableEvidence: "The empty-state action is visible.",
    },
  ],
};

const REQUEST: HostBrowserRequestV1 = {
  schemaVersion: 1,
  kind: "host_browser_request",
  scenarios: [
    {
      id: "save-wide",
      outcomeId: "save-item",
      title: "Save an item on desktop",
      viewport: "wide",
      steps: [
        { action: "fill", target: { by: "role", role: "textbox", name: "Item" }, value: "Tea" },
        { action: "click", target: { by: "test_id", value: "save-item" } },
      ],
    },
    {
      id: "empty-compact",
      outcomeId: "empty-state",
      title: "Show the empty state on compact",
      viewport: "compact",
      steps: [
        { action: "expect_visible", target: { by: "role", role: "button", name: "Add item" } },
      ],
    },
  ],
};

function requestEnvelope(request: HostBrowserRequestV1): string {
  return JSON.stringify({
    verdict: "needs_host_verification",
    blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
    findings: [],
    hostVerificationRequest: request,
  });
}

async function project(withIntent = true, appFixture = false): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "host-browser-verification-"));
  directories.push(directory);
  if (withIntent) {
    await mkdir(path.join(directory, ".openfactory"));
    await writeFile(
      path.join(directory, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify(INTENT),
    );
  }
  if (appFixture) {
    await mkdir(path.join(directory, "openwiki"), { recursive: true });
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({ private: true, scripts: { test: 'node -e "process.exit(0)"' } }),
    );
    await writeFile(
      path.join(directory, "README.md"),
      "# Small list\n\nRun and test the small-list application locally.\n",
    );
    for (const name of ["overview", "design", "test-cases", "tech"]) {
      await writeFile(
        path.join(directory, "openwiki", `${name}.md`),
        `# ${name}\n\nThis page documents the shipped small-list application.\n`,
      );
    }
  }
  return directory;
}

function runInput(repoRoot: string, signal: AbortSignal, verifyUnchanged: () => Promise<boolean>) {
  return {
    factoryId: "factory_test",
    stationId: "station_checker",
    repoRoot,
    cwd: repoRoot,
    captureDigest: CAPTURE,
    request: REQUEST,
    requestDigest: hostBrowserRequestDigest(REQUEST),
    signal,
    verifyUnchanged,
  };
}

function simulatedPorts(
  onOpen?: () => void,
  evidenceStore?: HostBrowserEvidenceStore,
): HostBrowserVerificationPorts {
  return {
    evidenceStore,
    async open() {
      onOpen?.();
      return {
        start: { command: ["simulated-preview"], readyPath: "/", httpStatus: 200 },
        async runScenario(scenario) {
          const dimensions = scenario.viewport === "wide" ? [1280, 800] : [390, 844];
          return {
            observations: scenario.steps.map((_, step) => ({
              step,
              passed: true,
              detail: "Simulated contract observation passed.",
            })),
            capture: {
              png: simulatedPng(dimensions[0]!, dimensions[1]!),
              width: dimensions[0]!,
              height: dimensions[1]!,
              renderedHtml:
                '<style>body { margin: 0; padding: 24px; font-family: sans-serif; background: #fff; color: #111; } main { display: grid; gap: 16px; max-width: 720px; margin: auto; } input, button { padding: 12px; border-radius: 8px; border: 1px solid #445; } button { background: #264f78; color: white; }</style><main><label>Item<input aria-label="Item"></label><button>Add item</button></main>',
            },
            policyViolations: [],
          };
        },
        async close() {},
      };
    },
  };
}

async function testEvidenceStore(): Promise<HostBrowserEvidenceStore> {
  const root = await mkdtemp(path.join(tmpdir(), "host-browser-evidence-store-"));
  directories.push(root);
  return createFileHostBrowserEvidenceStore({ root });
}

function simulatedPng(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      rows[offset] = (x * 17 + y * 3) % 256;
      rows[offset + 1] = (x * 5 + y * 13) % 256;
      rows[offset + 2] = (x * 11 + y * 7) % 256;
      rows[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
