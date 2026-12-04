import { withFactoryRequestAccess } from "../factory-request-access.server";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import { describe, expect, test, vi } from "vitest";
import type {
  FactoryLaunchInput,
  FactoryLaunchOptions,
  FactoryLaunchResult,
  FactoryLaunchService,
} from "../factory-launch.server";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "../templates/catalog.shared";
import { FactoryServiceError } from "../factory-service.server";
import { PM_WORKING_LENS } from "../harness/station-role.shared";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { templateDigest } from "../templates/store.server";
import type { validateFactoryTemplateForHost } from "../templates/validate-host.server";
import {
  FactoryIntakeStateSchema,
  factoryIntakeGetRpc,
  type FactoryIntakeState,
} from "./contracts.shared";
import { STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK } from "./design-decision.shared";
import type { FactoryIntakePersistence } from "./persistence.server";
import {
  createPlannerAgent,
  createFactoryIntakeService,
  plannerRequirementsSeedPrompt,
  plannerSeedPrompt,
  plannerSystemPrompt,
} from "./service.server";
import { extractBriefExactConstraints } from "./brief-provenance.shared";
import { briefIntentCoverage } from "./team-recommendation-recover.shared";

vi.mock("@openkals/plugin/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openkals/plugin/server")>()),
  defineRpc: <T>(contract: T): T => contract,
}));

const host = {} as openKalsApi;

function input(parentDirectory: string) {
  return {
    requestId: "intake-request-1",
    title: "Little wins",
    goal: "Help one person notice and celebrate daily progress.",
    project: { kind: "new" as const, name: "little-wins", parentDirectory },
    template: APP_MAKER_CHECKER_TEMPLATE,
  };
}

function requirementsInput(parentDirectory: string) {
  return {
    requestId: "intake-requirements-1",
    title: "Little wins",
    project: { kind: "new" as const, name: "little-wins", parentDirectory },
  };
}

const READY_TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "The product needs two focused implementation passes and one product check.",
  makers: [
    { id: "experience", name: "Experience Maker", responsibility: "Build the core user journey." },
    { id: "polish", name: "Polish Maker", responsibility: "Polish responsive and empty states." },
  ],
  checkers: [
    {
      id: "product",
      name: "Product Checker",
      responsibility: "Verify the approved behavior and visual direction.",
    },
  ],
  intent: {
    revision: 1,
    originalGoal: "Local preview only.",
    outcomes: [
      {
        id: "local_preview",
        statement: "Local preview only.",
        observableEvidence: "Local preview only.",
      },
    ],
  },
};

const REVIEWABLE_BRIEF = `# Factory brief

## Outcome

Local preview only.

## Open questions

None.

## Acceptance criteria

Local preview only.`;

const DESIGN_DECISION_TRIGGER = `Build a local lesson-preparation list for independent music teachers.

Product and design requirements:
No visual direction or existing brand is supplied. Research proportionately, compare two grounded directions, and create a product-specific system for the target user and job.`;

const RETAINED_PROSE_DESIGN = `No existing brand or design system was supplied; use the following audience- and job-grounded direction. Compare two plausible approaches: (1) a studio notebook, familiar and calm for jotting lesson thoughts, but at risk of decorative/paper-like clutter; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard. Choose a restrained studio-notebook foundation with cue-sheet clarity: a quiet, warm workspace, strong typographic hierarchy, compact readable note area, and an unmistakable ready/not-ready status. Keep decoration subordinate to the note and the next action. Use a distinctive but restrained ink-and-paper base with one warm, high-contrast readiness accent; verify contrast and do not rely on color alone. Build a small, coherent product-specific system around readable type, consistent spacing, clear focus states, and simple status/control patterns. Treat this comparison as proportionate product reasoning, not external research; do not fetch external references.`;

const STRUCTURED_DESIGN_DECISION = `Direction A: Studio notebook
Direction A fit: Studio notebook composition supports independent teachers jotting lesson preparation notes calmly.
Direction A tradeoff: Risk — Studio notebook texture can add decorative clutter around the next action.
Direction B: Rehearsal cue sheet
Direction B fit: Rehearsal cue sheet density makes lesson readiness direct and scannable.
Direction B tradeoff: Risk - Rehearsal cue sheet structure can feel like a generic task dashboard.
Selected direction: A
Selection reason: Studio notebook best supports the teacher's reflective preparation job while keeping readiness clear.
Product system: Build a product-specific system with compact layout, readable typography, status roles, and accessible interaction.
System axis 1: composition — put the next lesson first in a compact queue
System axis 2: status — keep readiness persistent and clearly differentiated
Generic inheritance: Reject — do not inherit a generic preset, template, theme, or Factory/OpenFactory identity.
Research scope: Proportionate — the independent-teacher audience and lesson-preparation job provide enough grounding; no external references are needed.`;

const NO_SUPPLIED_DESIGN_STATEMENT =
  "No design system, brand, visual direction, or visual reference was supplied.";

function briefWithDesignDecision(decision: string, preface?: string): string {
  return REVIEWABLE_BRIEF.replace(
    "## Open questions",
    `## Experience and visual direction\n\n${preface ? `${preface}\n\n` : ""}${decision}\n\n## Open questions`,
  );
}

function memoryPersistence(): FactoryIntakePersistence {
  const records = new Map<string, FactoryIntakeState>();
  const current = new Map<string, string>();
  return {
    async load(_cwd, intakeId) {
      return records.get(intakeId) ?? null;
    },
    async loadCurrent(cwd) {
      const id = current.get(path.resolve(cwd));
      return id ? (records.get(id) ?? null) : null;
    },
    async save(state) {
      records.set(state.id, structuredClone(state));
      current.set(path.resolve(state.cwd), state.id);
    },
  };
}

async function fixture(
  options: {
    plannerStatus?: string | null;
    catalogTemplate?: FactoryTemplateV1 | null;
    validateTemplate?: typeof validateFactoryTemplateForHost;
    now?: () => Date;
    logDiag?: (line: string) => void;
  } = {},
) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-intake-"));
  const persistence = memoryPersistence();
  const launch = vi.fn(
    async (
      _input: FactoryLaunchInput,
      _host: openKalsApi,
      _options?: FactoryLaunchOptions,
    ): Promise<FactoryLaunchResult> => ({
      ok: true,
      code: null,
      message: null,
      workspaceId: "wks_intake",
      cwd,
      name: "Little wins",
      snapshot: { factoryId: "factory_intake01", revision: 2 } as FactorySnapshot,
    }),
  );
  const launcher = { launch } as unknown as FactoryLaunchService;
  const createPlanner = vi.fn(async () => ({ id: "agent_planner" }));
  const prepareWorkspace = vi.fn(async () => ({
    workspaceId: "wks_intake",
    cwd,
    name: "Little wins",
  }));
  const prepareProject = vi.fn(prepareWorkspace);
  let status: string | null = options.plannerStatus === undefined ? "idle" : options.plannerStatus;
  const dependencies = {
    launcher,
    persistence,
    prepareWorkspace,
    prepareProject,
    createPlanner,
    plannerStatus: async () => status,
    ...(options.catalogTemplate !== undefined
      ? {
          templateStore: { get: async () => options.catalogTemplate ?? null },
          validateTemplate:
            options.validateTemplate ??
            (async ({ template }: { template: FactoryTemplateV1 }) => ({
              valid: true,
              runnable: true,
              resolvedPackId: template.executionProfile,
              issues: [],
            })),
        }
      : {}),
    now: options.now ?? (() => new Date("2026-09-06T12:00:00.000Z")),
    ...(options.logDiag ? { logDiag: options.logDiag } : {}),
  };
  const service = createFactoryIntakeService(dependencies);
  return {
    cwd,
    persistence,
    launch,
    createPlanner,
    prepareWorkspace,
    prepareProject,
    dependencies,
    service,
    setPlannerStatus: (next: string | null) => {
      status = next;
    },
  };
}

describe("Factory intake service", () => {
  test("plans and reviews a PR before launching its exact worktree, then blocks a moved PR", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-pr-intake-"));
    const persistence = memoryPersistence();
    const launch = vi.fn(
      async (
        _input: FactoryLaunchInput,
        _host: openKalsApi,
        _options?: FactoryLaunchOptions,
      ): Promise<FactoryLaunchResult> => ({
        ok: true,
        code: null,
        message: null,
        workspaceId: "wks_pr_39",
        cwd,
        name: "PR #39",
        snapshot: { factoryId: "factory_pr39", revision: 2 } as FactorySnapshot,
      }),
    );
    const readPrSource = vi.fn(async () => ({
      title: "Add ledger CSV export",
      headOid: "a".repeat(40),
      baseOid: "b".repeat(40),
      remoteDigest: "c".repeat(64),
      text: "# PR #39\n\nAuthor description: export the ledger as CSV.\n",
    }));
    let moved = false;
    const assertPrSourceCurrent = vi.fn(async () => {
      if (moved) {
        throw new FactoryServiceError(
          "intake_pr_changed",
          "This PR changed. Refresh and plan the new revision.",
        );
      }
    });
    const prepareProject = vi.fn(async () => ({
      workspaceId: "wks_pr_39",
      cwd,
      name: "PR #39",
      ownership: {
        version: 1 as const,
        kind: "factory_owned_review_worktree" as const,
        sourceCwd: "/projects/ledger",
        sourceRepoRoot: "/projects/ledger",
        worktreeCwd: cwd,
        worktreeRoot: cwd,
        gitCommonDir: "/projects/ledger/.git",
        baseCommit: "a".repeat(40),
        requestId: "fixture",
      },
    }));
    const service = createFactoryIntakeService({
      launcher: { launch } as unknown as FactoryLaunchService,
      persistence,
      readPrSource,
      assertPrSourceCurrent,
      assertPrHead: async () => undefined,
      verifyReviewWorkspace: async () => undefined,
      prepareProject,
      createPlanner: async () => ({ id: "agent_pr_pm" }),
      plannerStatus: async () => "idle",
      templateStore: { get: async () => PULL_REQUEST_TEMPLATE },
      validateTemplate: async () => ({
        valid: true,
        runnable: true,
        resolvedPackId: "pull-request.v1",
        issues: [],
      }),
    });
    const project = {
      kind: "pull_request" as const,
      cwd: "/projects/ledger",
      projectId: "project_ledger",
      pullRequest: {
        number: 39,
        url: "https://github.com/example/ledger/pull/39",
        title: "Add ledger CSV export",
      },
    };
    await expect(
      service.buildNow(
        {
          requestId: "pr-39-bypass",
          title: "PR #39",
          shortGoal: "Keep existing CSV column names",
          project,
          workflow: {
            kind: "catalog",
            templateId: PULL_REQUEST_TEMPLATE.id,
            revision: PULL_REQUEST_TEMPLATE.revision,
          },
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_pr_review_required" });
    expect(prepareProject).not.toHaveBeenCalled();
    const prepared = await service.prepare(
      {
        requestId: "pr-39-plan",
        title: "PR #39",
        shortGoal: "Keep existing CSV column names",
        project,
        workflow: {
          kind: "catalog",
          templateId: PULL_REQUEST_TEMPLATE.id,
          revision: PULL_REQUEST_TEMPLATE.revision,
        },
      },
      host,
    );
    expect(prepared).toMatchObject({
      ok: true,
      workspaceId: "wks_pr_39",
      intake: {
        schemaVersion: 2,
        status: "planning",
        project,
        prGuidance: "Keep existing CSV column names",
        prSource: { headOid: "a".repeat(40), baseOid: "b".repeat(40) },
      },
    });
    const state = prepared.intake;
    if (!state || state.schemaVersion !== 2) throw new Error("expected PR intake");
    const brief = await readFile(path.join(cwd, state.briefPath), "utf8");
    expect(brief).toContain("Review and complete PR #39");
    expect(brief).toContain("Additional guidance from the user:");
    expect(brief).toContain("Keep existing CSV column names");
    expect(brief).not.toContain("What should this product help its users accomplish?");
    await expect(readFile(path.join(cwd, state.recommendationPath), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(launch).not.toHaveBeenCalled();

    const withoutNotes = await service.prepare(
      {
        requestId: "pr-39-no-notes",
        title: "PR #39",
        project,
        workflow: {
          kind: "catalog",
          templateId: PULL_REQUEST_TEMPLATE.id,
          revision: PULL_REQUEST_TEMPLATE.revision,
        },
      },
      host,
    );
    expect(withoutNotes).toMatchObject({ ok: true, intake: { schemaVersion: 2 } });
    if (withoutNotes.intake?.schemaVersion !== 2) throw new Error("expected PR intake");
    expect(withoutNotes.intake.prGuidance).toBeUndefined();
    expect(await readFile(path.join(cwd, withoutNotes.intake.briefPath), "utf8")).not.toContain(
      "Additional guidance from the user:",
    );

    await expect(
      service.buildNow(
        { requestId: "pr-skip", cwd, intakeId: state.id, expectedRevision: state.revision },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_pr_review_required" });

    const intent = {
      revision: 1 as const,
      originalGoal: "Complete PR #39: Add ledger CSV export",
      outcomes: [
        {
          id: "ledger_csv",
          statement: "A user can export the ledger as CSV.",
          observableEvidence: "The downloaded CSV contains the current ledger rows.",
        },
      ],
    };
    await writeFile(
      path.join(cwd, state.briefPath),
      `# Pull request brief\n\n## Outcome\n\n${intent.originalGoal}\n\n## Constraints and source material\n\nKeep existing CSV column names.\n\n## Open questions\n\nNone.\n\n## Acceptance criteria\n\n${intent.outcomes[0]!.statement}\n\n${intent.outcomes[0]!.observableEvidence}\n`,
    );
    await writeFile(
      path.join(cwd, state.recommendationPath),
      `${JSON.stringify({ ...READY_TEAM, intent })}\n`,
    );
    const reviewed = await service.review(cwd, state.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error(`Expected reviewed PR intake: ${JSON.stringify(reviewed)}`);
    }
    expect(reviewed.intake.review.template.id).toBe(PULL_REQUEST_TEMPLATE.id);
    expect(reviewed.intake.review.briefText).toContain("Keep existing CSV column names");
    const { ownership: _ownership, ...unowned } = reviewed.intake;
    await persistence.save(unowned);
    await expect(
      service.approve(
        {
          schemaVersion: 2,
          cwd,
          intakeId: state.id,
          expectedRevision: reviewed.intake.revision,
          briefDigest: reviewed.intake.review.briefDigest,
          recommendationDigest: reviewed.intake.review.recommendationDigest,
          templateDigest: reviewed.intake.review.templateDigest,
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "review_workspace_unverified" });
    expect(launch).not.toHaveBeenCalled();
    await expect(readFile(path.join(cwd, "docs/brief.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await persistence.save(reviewed.intake);
    const started = await service.approve(
      {
        schemaVersion: 2,
        cwd,
        intakeId: state.id,
        expectedRevision: reviewed.intake.revision,
        briefDigest: reviewed.intake.review.briefDigest,
        recommendationDigest: reviewed.intake.review.recommendationDigest,
        templateDigest: reviewed.intake.review.templateDigest,
      },
      host,
    );
    expect(started).toMatchObject({ ok: true, snapshot: { factoryId: "factory_pr39" } });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0]?.[0]).toMatchObject({
      project,
      template: reviewed.intake.review.template,
    });
    expect(launch.mock.calls[0]?.[2]).toMatchObject({
      prepared: { workspaceId: "wks_pr_39", cwd, name: "PR #39" },
      verifiedPullRequest: {
        kind: "pull_request",
        number: 39,
        headOid: state.prSource!.headOid,
        remoteDigest: state.prSource!.remoteDigest,
        sourceDigest: state.prSource!.sourceDigest,
      },
      gamePlanSource: {
        documentPath: "docs/brief.md",
        approvedBriefDigest: reviewed.intake.review.briefDigest,
      },
    });
    expect(await readFile(path.join(cwd, "docs/brief.md"), "utf8")).toBe(
      reviewed.intake.review.briefText,
    );

    moved = true;
    await expect(service.review(cwd, state.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_pr_changed",
    });
    await expect(
      service.approve(
        {
          schemaVersion: 2,
          cwd,
          intakeId: state.id,
          expectedRevision: state.revision,
          briefDigest: "0".repeat(64),
          recommendationDigest: "0".repeat(64),
          templateDigest: `sha256:${"0".repeat(64)}`,
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_pr_changed" });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  test("finalizes a fresh build-now handoff and starts from its exact nonce-bound artifacts", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-build-now-"));
    const persistence = memoryPersistence();
    const launch = vi.fn(
      async (): Promise<FactoryLaunchResult> => ({
        ok: true,
        code: null,
        message: null,
        workspaceId: "wks_intake",
        cwd,
        name: "Little wins",
        snapshot: { factoryId: "factory_buildnow", revision: 2 } as FactorySnapshot,
      }),
    );
    const createPlanner = vi.fn(async () => ({ id: "agent_planner" }));
    const prepareProject = vi.fn(async () => ({
      workspaceId: "wks_intake",
      cwd,
      name: "Little wins",
    }));
    let waitCalls = 0;
    const planner = {
      refresh: async () => ({ agent: { status: "idle" } }),
      send: vi.fn(async () => undefined),
      waitForFinish: vi.fn(async () => {
        waitCalls += 1;
        const state = await persistence.loadCurrent(cwd);
        if (!state || state.schemaVersion !== 2 || !state.buildNow)
          throw new Error("missing state");
        const brief = `# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Audience and jobs\n\nAssumption: one local user.\n\n## Scope\n\nAssumption: the core journey only.\n\n## Experience and visual direction\n\nAssumption: calm and accessible.\n\n## Constraints and source material\n\nUse saved documents.\n\n## Assumptions and delivery\n\n### Assumptions\n\nAssumption: delivery remains local.\n\n### Delivery authority\n\nLocal preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.\n\n## Initial run checks\n\nRun the core journey and error state.\n\n## Open questions\n\nNone.\n\n## Acceptance criteria\n\nLocal preview only.`;
        const team = JSON.stringify(READY_TEAM);
        await writeFile(path.join(cwd, state.briefPath), brief);
        await writeFile(path.join(cwd, state.recommendationPath), team);
        await writeFile(
          path.join(cwd, ".openfactory", "intake", state.id, "finalization.json"),
          JSON.stringify({
            schemaVersion: 1,
            requestId: state.buildNow.requestId,
            nonce: state.buildNow.nonce,
            briefDigest: createHash("sha256").update(brief).digest("hex"),
            recommendationDigest: createHash("sha256").update(team.trim()).digest("hex"),
          }),
        );
        return { status: "idle", final: null, error: null, lastMessage: "Ready" };
      }),
    };
    const openkals = {
      agents: {
        ref: () => planner,
        list: async () => {
          const state = await persistence.loadCurrent(cwd);
          return {
            entries: [
              {
                agent: {
                  id: "agent_planner",
                  workspaceId: "wks_intake",
                  labels: { "openkals.factory.intake-id": state?.id },
                },
              },
            ],
          };
        },
      },
    } as unknown as openKalsApi;
    const service = createFactoryIntakeService({
      launcher: { launch } as unknown as FactoryLaunchService,
      persistence,
      prepareProject,
      createPlanner,
      plannerStatus: async () => "idle",
      validateTemplate: async ({ template }) => ({
        valid: true,
        runnable: true,
        resolvedPackId: template.executionProfile,
        issues: [],
      }),
      independentReviewAvailable: async () => true,
      now: () => new Date("2026-09-06T12:00:00.000Z"),
    });

    const buildInput = {
      requestId: "build-now-1",
      title: "Little wins",
      shortGoal: "Celebrate daily progress",
      project: { kind: "new" as const, name: "little-wins", parentDirectory: cwd },
      hostBrowserEvidence: "required" as const,
    };
    const accepted = await service.buildNow(buildInput, openkals);
    expect(accepted).toMatchObject({
      ok: true,
      buildNowActive: true,
      intake: { buildNow: { phase: "finalizing" } },
    });
    await expect(service.buildNow(buildInput, openkals)).resolves.toMatchObject({ ok: true });
    await expect(
      service.buildNow(
        {
          requestId: buildInput.requestId,
          title: buildInput.title,
          shortGoal: buildInput.shortGoal,
          project: buildInput.project,
        },
        openkals,
      ),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
    await expect(
      service.buildNow({ ...buildInput, shortGoal: "A different product" }, openkals),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const current = await service.get(cwd, openkals);
      if (current.intake?.status === "started") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const started = await service.get(cwd, openkals);
    if (started.intake?.schemaVersion === 2 && started.intake.buildNow?.phase === "failed") {
      throw new Error(`${started.intake.buildNow.code}: ${started.intake.buildNow.message}`);
    }
    expect(started).toMatchObject({
      buildNowActive: false,
      intake: {
        status: "started",
        factoryId: "factory_buildnow",
        hostBrowserEvidence: "required",
        review: { hostBrowserEvidence: "required" },
        approval: { hostBrowserEvidence: "required" },
        buildNow: { phase: "started" },
      },
    });
    expect(waitCalls).toBe(1);
    expect(planner.send).toHaveBeenCalledTimes(1);
    expect(planner.send).toHaveBeenCalledWith(
      expect.stringContaining("Stop asking questions"),
      expect.objectContaining({ messageId: expect.stringContaining(":build-now:") }),
    );
    expect(launch).toHaveBeenCalledTimes(1);
    const launchOptions = (
      launch.mock.calls[0] as unknown as [unknown, unknown, FactoryLaunchOptions]
    )[2];
    expect(launchOptions).toMatchObject({ hostBrowserEvidence: "required" });
  });

  test("creates the planner through the exact prepared workspace handle", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const send = vi.fn(async () => undefined);
    const create = vi.fn(async () => ({ id: "agent_workspace_planner", send }));
    const ref = vi.fn(() => ({ agents: { create } }));
    const globalCreate = vi.fn();
    const openkals = {
      workspaces: { ref },
      agents: {
        create: globalCreate,
        list: async () => ({ entries: [] }),
        ref: vi.fn(),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "codex",
              status: "ready",
              enabled: true,
              models: [{ id: "gpt-5.4", isSelectable: true }],
            },
          ],
        }),
        listUsage: async () => ({
          providers: [
            {
              providerId: "codex",
              status: "available",
              windows: [{ id: "session", remainingPct: 50, usedPct: 50 }],
            },
          ],
        }),
        listModes: async () => ({ modes: [{ id: "full-access", name: "Write" }] }),
      },
    } as unknown as openKalsApi;

    await expect(createPlannerAgent(prepared.intake!, openkals)).resolves.toMatchObject({
      id: "agent_workspace_planner",
    });
    expect(ref).toHaveBeenCalledWith("wks_intake");
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ cwd: expect.anything() }));
    expect(globalCreate).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining("I want to build:"),
      expect.objectContaining({ messageId: expect.stringMatching(/^factory-intake:/) }),
    );
  });

  test("loads the host-wide planner catalog instead of waiting on a cwd snapshot", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const send = vi.fn(async () => undefined);
    const create = vi.fn(async () => ({ id: "agent_host_wide_planner", send }));
    const snapshot = vi.fn(async (options?: { cwd?: string }) => {
      if (options?.cwd) {
        throw new Error("planner catalog must not load a cwd snapshot");
      }
      return {
        entries: [
          {
            provider: "codex",
            status: "ready",
            enabled: true,
            models: [{ id: "gpt-5.4", isSelectable: true }],
          },
        ],
      };
    });
    const openkals = {
      workspaces: { ref: vi.fn(() => ({ agents: { create } })) },
      agents: {
        create: vi.fn(),
        list: async () => ({ entries: [] }),
        ref: vi.fn(),
      },
      providers: {
        snapshot,
        listUsage: async () => ({
          providers: [
            {
              providerId: "codex",
              status: "available",
              windows: [{ id: "session", remainingPct: 50, usedPct: 50 }],
            },
          ],
        }),
        listModes: async () => ({ modes: [{ id: "full-access", name: "Write" }] }),
      },
    } as unknown as openKalsApi;

    await expect(createPlannerAgent(prepared.intake!, openkals)).resolves.toMatchObject({
      id: "agent_host_wide_planner",
    });
    expect(snapshot).toHaveBeenCalledWith({});
    expect(snapshot).not.toHaveBeenCalledWith({ cwd: prepared.intake!.cwd });
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining("I want to build:"),
      expect.objectContaining({ messageId: expect.stringMatching(/^factory-intake:/) }),
    );
  });

  test("configures each attempted planner binding while walking past quota", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const send = vi.fn(async () => undefined);
    const create = vi.fn(
      async (request: {
        config: { provider: string; featureValues?: Record<string, unknown> };
      }) => {
        if (request.config.provider.startsWith("claude/")) {
          throw new Error("quota exceeded 429");
        }
        return { id: "agent_opencode_planner", send };
      },
    );
    const ref = vi.fn(() => ({ agents: { create } }));
    const openkals = {
      workspaces: { ref },
      agents: {
        create: vi.fn(),
        list: async () => ({ entries: [] }),
        ref: vi.fn(),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "claude",
              status: "ready",
              enabled: true,
              models: [{ id: "claude-opus-5", isSelectable: true }],
            },
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/glm-5", isSelectable: true }],
            },
          ],
        }),
        listUsage: async () => ({
          providers: [
            {
              providerId: "claude",
              status: "available",
              windows: [{ id: "session", remainingPct: 10, usedPct: 90 }],
            },
            {
              providerId: "opencode",
              status: "available",
              windows: [{ id: "session", remainingPct: 50, usedPct: 50 }],
            },
          ],
        }),
        listModes: async () => ({ modes: [{ id: "full-access", name: "Write" }] }),
      },
    } as unknown as openKalsApi;

    await expect(createPlannerAgent(prepared.intake!, openkals)).resolves.toMatchObject({
      id: "agent_opencode_planner",
    });
    expect(create.mock.calls.map((call) => call[0].config)).toEqual([
      expect.objectContaining({
        provider: "claude/claude-opus-5",
        featureValues: { fast_mode: true },
      }),
      expect.objectContaining({
        provider: "opencode/opencode/glm-5",
        featureValues: { auto_accept: true },
      }),
    ]);
    for (const [request] of create.mock.calls) {
      expect(request).not.toHaveProperty("cwd");
    }
  });

  test("rejects a labeled planner from a different workspace", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const workspaceRef = vi.fn();
    const openkals = {
      workspaces: { ref: workspaceRef },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "agent_wrong_workspace",
                workspaceId: "wks_other",
                labels: { "openkals.factory.intake-id": prepared.intake!.id },
              },
            },
          ],
        }),
        ref: vi.fn(),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "codex",
              status: "ready",
              enabled: true,
              models: [{ id: "gpt-5.4", isSelectable: true }],
            },
          ],
        }),
        listUsage: async () => ({
          providers: [
            {
              providerId: "codex",
              status: "available",
              windows: [{ id: "session", remainingPct: 50, usedPct: 50 }],
            },
          ],
        }),
        listModes: async () => ({ modes: [{ id: "full-access", name: "Write" }] }),
      },
    } as unknown as openKalsApi;

    await expect(createPlannerAgent(prepared.intake!, openkals)).rejects.toMatchObject({
      code: "intake_planner_workspace_mismatch",
    });
    expect(workspaceRef).not.toHaveBeenCalled();
  });

  test("keeps operational instructions out of the visible planner seed", () => {
    const system = plannerSystemPrompt(
      ".openfactory/intake/intake_abc/brief.md",
      ".openfactory/intake/intake_abc/team.json",
      "new",
    );
    const existingSystem = plannerSystemPrompt(
      ".openfactory/intake/intake_abc/brief.md",
      ".openfactory/intake/intake_abc/team.json",
      "existing",
    );
    const prSystem = plannerSystemPrompt(
      ".openfactory/intake/intake_abc/brief.md",
      ".openfactory/intake/intake_abc/team.json",
      "pull_request",
      ".openfactory/intake/pr/pull-request-source.md",
    );
    const seed = plannerSeedPrompt("A calm daily progress app");
    const requirementsSeed = plannerRequirementsSeedPrompt("Little wins", "new");
    const existingRequirementsSeed = plannerRequirementsSeedPrompt("Existing shop", "existing");
    const prRequirementsSeed = plannerRequirementsSeedPrompt(
      "Ledger",
      "pull_request",
      "Complete PR #39: Add ledger CSV export",
      ".openfactory/intake/pr/pull-request-source.md",
      "Keep existing CSV column names",
    );

    expect(seed).toBe(
      "I want to build: A calm daily progress app\n\nHelp me shape this into a clear Factory brief.",
    );
    expect(seed).not.toContain("overwrite");
    expect(prRequirementsSeed).toContain("Keep existing CSV column names");
    expect(prRequirementsSeed).toContain("the initial brief");
    expect(system).toContain("Before finishing every turn, overwrite");
    for (const prompt of [system, existingSystem, prSystem]) {
      expect(prompt).toContain(PM_WORKING_LENS);
      expect(prompt).not.toContain("You are Boris Cherny");
      expect(prompt).toContain(
        "Only the separate Start Factory action or the host Build now action can do that",
      );
      expect(prompt).toContain(".openfactory/intake/intake_abc/finalization.json");
      expect(prompt).toContain("It acknowledges artifact completion, never approval or permission");
    }
    expect(prSystem).toContain("Ask only questions about material missing acceptance criteria");
    expect(prSystem).toContain("If the source is sufficient, write None.");
    expect(system).toContain("Review brief and then Start Factory");
    expect(system).toContain("Never claim that saying approved");
    expect(system).toContain("Prefer short ids such as maker and checker");
    expect(system).toContain("at most 64 characters");
    expect(system).toContain(
      "two to 25 sequential worker agents total: one to 20 Makers and one to 5 Checkers",
    );
    expect(system).toContain("When the user asks for a number of stations within that range");
    expect(system).toContain("never add workers");
    expect(system).toContain("ordinary chat messages");
    expect(system).toContain("always finish the turn with a nonempty visible chat reply");
    expect(system).toContain("Never finish a turn with only tool or file operations");
    expect(system).toContain("never call AskUserQuestion");
    expect(system).toContain("Skip or Use best judgment");
    expect(system).toContain(
      "write exactly None. as the entire body under ## Open questions; do not add explanatory prose",
    );
    expect(system).toContain("A visual reference or mood is optional");
    expect(system).toContain("no design system is assumed");
    expect(system).toContain("Do you have a design system or brand to follow?");
    expect(system).toContain("if the topic has not already been answered or skipped, ask once");
    expect(system).toContain("Choose for me");
    expect(system).toContain("do not impose a palette preset");
    expect(system).toContain(
      "Only when the Goal explicitly says that no design system, brand, visual direction, or visual reference was supplied, first record that fact as a public sentence",
    );
    expect(system).toContain(
      "Whenever that no-supplied condition applies or the Goal explicitly asks to compare two directions, then write this exact top-level block once",
    );
    expect(system).not.toContain(
      "or explicitly asks to compare two directions, first record a public sentence",
    );
    expect(system).toContain(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK);
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain(
      "Direction A fit: <substantive fit that includes at least one exact distinctive word copied from Direction A's concrete name>",
    );
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain(
      "Direction B tradeoff: Risk — <substantive non-negated consequence that includes at least one exact distinctive word copied from Direction B's concrete name>",
    );
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).not.toMatch(/name or motif/i);
    const productSystemGuidance =
      'Product system: <affirmatively begin Build, Create, or Develop, then choose exactly one of these three mutually exclusive literal shapes: "product-specific system", "product-specific visual system", or "product-specific <full exact selected direction name> system"; never combine "visual" with the selected direction name or add another modifier; audience and job prose follows>';
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain(productSystemGuidance);
    expect(system.split(productSystemGuidance)).toHaveLength(2);
    expect(existingSystem).not.toContain(productSystemGuidance);
    expect(productSystemGuidance).not.toMatch(/\b(?:composition|typography|status)\//);
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain(
      "System axis 1: <canonical axis> — <concrete decision>",
    );
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain(
      "System axis 2: <canonical axis> — <different concrete decision>",
    );
    expect(system).toContain(
      "choose two different exact canonical names from composition, density, typography, color, status, components, interaction, responsive, and accessibility",
    );
    expect(system).toContain("Composition includes layout and information hierarchy.");
    expect(system).toContain("Choose any two axes that fit the product");
    expect(existingSystem).not.toContain("System axis 1:");
    expect(system).toContain("After Choose for me or Skip, do not re-ask");
    expect(system).toContain("Local preview only");
    expect(system).toContain("wide and compact visual review");
    expect(system).toContain(
      "Copy originalGoal verbatim into the Markdown brief's Outcome section",
    );
    expect(system).toContain("user-observable product job");
    expect(system).toContain("Do not add checker-process");
    expect(existingSystem).toContain("first inspect its scoped repository read-only");
    expect(existingSystem).toContain("cite actual relative paths");
    expect(existingSystem).toContain("Show a short source-backed summary in chat");
    expect(existingSystem).toContain("no separate confirmation is needed");
    expect(existingSystem).toContain("Distinguish no established system found from inaccessible");
    expect(existingSystem).toContain(
      "do not re-ask when a reference or direction is already supplied",
    );
    expect(existingSystem).toContain("A Skip never authorizes redesigning the existing brand");
    expect(requirementsSeed).toContain("Little wins");
    expect(requirementsSeed).toContain("Skip or Use best judgment");
    expect(requirementsSeed).toContain("attach a reference");
    expect(existingRequirementsSeed).toContain(
      "First inspect this project's existing design-system",
    );
    expect(requirementsSeed).not.toContain("strict JSON");
  });

  test("prepares one workspace and planning agent without starting Factory runtime", async () => {
    const test = await fixture();
    const first = await test.service.prepare(input(test.cwd), host);
    const second = await test.service.prepare(input(test.cwd), host);

    expect(first).toMatchObject({
      ok: true,
      workspaceId: "wks_intake",
      intake: { status: "planning", plannerAgentId: "agent_planner" },
    });
    expect(second.intake?.id).toBe(first.intake?.id);
    expect(() => FactoryIntakeStateSchema.parse(first.intake)).not.toThrow();
    expect(test.createPlanner).toHaveBeenCalledTimes(1);
    expect(test.launch).not.toHaveBeenCalled();
  });

  test("prepares a v2 project and planning agent without a goal, template, or Factory start", async () => {
    const test = await fixture();
    const first = await test.service.prepare(requirementsInput(test.cwd), host);
    const second = await test.service.prepare(requirementsInput(test.cwd), host);

    expect(first).toMatchObject({
      ok: true,
      workspaceId: "wks_intake",
      intake: { schemaVersion: 2, status: "planning", plannerAgentId: "agent_planner" },
    });
    expect(second.intake?.id).toBe(first.intake?.id);
    expect(() => FactoryIntakeStateSchema.parse(first.intake)).not.toThrow();
    expect(test.prepareProject).toHaveBeenCalledTimes(2);
    expect(test.createPlanner).toHaveBeenCalledTimes(1);
    expect(test.launch).not.toHaveBeenCalled();
    if (first.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    expect(
      JSON.parse(await readFile(path.join(test.cwd, first.intake.recommendationPath), "utf8")),
    ).toMatchObject({ status: "needs_input" });
    const initialBrief = await readFile(path.join(test.cwd, first.intake.briefPath), "utf8");
    expect(initialBrief).toContain("## Assumptions and delivery");
    expect(initialBrief).toContain(
      "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
    );
    expect(initialBrief).toContain("## Initial run checks");
    await expect(test.service.review(test.cwd, first.intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_requirements_incomplete",
      readiness: {
        phase: "needs_input",
        question: "What should this product help its users accomplish?",
        message: null,
      },
    });
  });

  test("freezes the exact server-resolved catalog workflow during v2 prepare", async () => {
    const catalogTemplate: FactoryTemplateV1 = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-focused.v1",
      revision: 7,
      name: "Focused catalog workflow",
    };
    const test = await fixture({ catalogTemplate });
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        workflow: { kind: "catalog", templateId: catalogTemplate.id, revision: 7 },
      },
      host,
    );
    expect(prepared).toMatchObject({
      ok: true,
      intake: {
        schemaVersion: 2,
        templateSelection: {
          kind: "catalog",
          template: { id: "catalog-focused.v1", revision: 7 },
        },
      },
    });
    catalogTemplate.name = "Changed after selection";
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected v2 intake");
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );
    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    expect(reviewed).toMatchObject({
      ok: true,
      intake: {
        review: {
          template: { id: "catalog-focused.v1", revision: 7, name: "Focused catalog workflow" },
          templateSource: { kind: "catalog", templateId: "catalog-focused.v1", revision: 7 },
        },
      },
    });
  });

  test("keeps a frozen catalog review available after its required binding goes unavailable", async () => {
    const catalogTemplate: FactoryTemplateV1 = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-required-binding.v1",
      revision: 9,
      defaultModelChoice: { mode: "require", binding: "claude/sonnet" },
    };
    let bindingAvailable = true;
    const validateTemplate = vi.fn(async ({ template }: { template: FactoryTemplateV1 }) =>
      bindingAvailable
        ? {
            valid: true,
            runnable: true,
            resolvedPackId: template.executionProfile,
            issues: [],
          }
        : {
            valid: false,
            runnable: false,
            resolvedPackId: template.executionProfile,
            issues: [
              {
                severity: "error" as const,
                code: "required_binding_unavailable",
                message: "claude/sonnet is required but is not available on this host.",
              },
            ],
          },
    );
    const test = await fixture({ catalogTemplate, validateTemplate });
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        workflow: {
          kind: "catalog",
          templateId: catalogTemplate.id,
          revision: catalogTemplate.revision,
        },
      },
      host,
    );
    if (
      prepared.intake?.schemaVersion !== 2 ||
      prepared.intake.templateSelection?.kind !== "catalog"
    ) {
      throw new Error("Expected catalog-selected requirements intake");
    }
    const selected = structuredClone(prepared.intake.templateSelection.template);
    const selectedDigest = prepared.intake.templateSelection.templateDigest;
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );

    bindingAvailable = false;
    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected frozen catalog review despite host outage");
    }
    expect(reviewed).toMatchObject({ ok: true, code: null });
    expect(reviewed.intake.review.template).toEqual(selected);
    expect(reviewed.intake.review.templateDigest).toBe(selectedDigest);
    expect(validateTemplate).toHaveBeenCalledTimes(1);

    await expect(
      test.service.approve(
        {
          schemaVersion: 2,
          cwd: test.cwd,
          intakeId: reviewed.intake.id,
          expectedRevision: reviewed.intake.review.sourceRevision,
          briefDigest: reviewed.intake.review.briefDigest,
          recommendationDigest: reviewed.intake.review.recommendationDigest,
          templateDigest: reviewed.intake.review.templateDigest,
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "required_binding_unavailable" });
    expect(validateTemplate).toHaveBeenCalledTimes(2);
    expect(test.launch).not.toHaveBeenCalled();
  });

  test("keeps structural launch-shape validation at catalog Review", async () => {
    const catalogTemplate: FactoryTemplateV1 = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-structure.v1",
      revision: 3,
    };
    const test = await fixture({ catalogTemplate });
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        workflow: {
          kind: "catalog",
          templateId: catalogTemplate.id,
          revision: catalogTemplate.revision,
        },
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2)
      throw new Error("Expected catalog requirements intake");
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );
    const state = await test.persistence.load(test.cwd, prepared.intake.id);
    if (state?.schemaVersion !== 2 || state.templateSelection?.kind !== "catalog") {
      throw new Error("Expected mutable catalog state");
    }
    state.templateSelection.template.target = "existing_workspace";
    state.templateSelection.templateDigest = `sha256:${templateDigest(state.templateSelection.template)}`;
    await test.persistence.save(state);

    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "template_target_mismatch",
    });
    expect(test.launch).not.toHaveBeenCalled();
  });

  test("rejects a stale catalog revision before creating the planner", async () => {
    const catalogTemplate: FactoryTemplateV1 = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-focused.v1",
      revision: 8,
    };
    const test = await fixture({ catalogTemplate });
    await expect(
      test.service.prepare(
        {
          ...requirementsInput(test.cwd),
          workflow: { kind: "catalog", templateId: catalogTemplate.id, revision: 7 },
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_template_catalog_changed" });
    expect(test.createPlanner).not.toHaveBeenCalled();

    const build = await fixture({ catalogTemplate });
    await expect(
      build.service.buildNow(
        {
          requestId: "build-stale-catalog",
          title: "Little wins",
          shortGoal: "Celebrate daily progress",
          project: { kind: "new", name: "little-wins", parentDirectory: build.cwd },
          workflow: { kind: "catalog", templateId: catalogTemplate.id, revision: 7 },
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_template_catalog_changed" });
    expect(build.createPlanner).not.toHaveBeenCalled();
  });

  test("rejects changing the initial workflow when reusing a prepared request id", async () => {
    const catalogTemplate: FactoryTemplateV1 = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-focused.v1",
      revision: 7,
    };
    const test = await fixture({ catalogTemplate });
    const preparedInput = {
      requestId: "shared-prepare-build",
      title: "Little wins",
      shortGoal: "Celebrate daily progress",
      project: { kind: "new" as const, name: "little-wins", parentDirectory: test.cwd },
    };
    await expect(test.service.prepare(preparedInput, host)).resolves.toMatchObject({ ok: true });
    await expect(
      test.service.prepare({ ...preparedInput, workflow: { kind: "recommended" } }, host),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      test.service.buildNow(
        {
          ...preparedInput,
          workflow: { kind: "catalog", templateId: catalogTemplate.id, revision: 7 },
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("derives truthful planning readiness without persisting it", async () => {
    const incomplete = await fixture();
    await incomplete.service.prepare(requirementsInput(incomplete.cwd), host);
    const needsInput = await incomplete.service.get(incomplete.cwd, host);
    expect(needsInput.readiness).toEqual({
      phase: "needs_input",
      question: "What should this product help its users accomplish?",
      message: null,
    });
    expect(() => factoryIntakeGetRpc.output.parse(needsInput)).not.toThrow();

    const ready = await fixture();
    const readyPrepared = await ready.service.prepare(requirementsInput(ready.cwd), host);
    if (readyPrepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(path.join(ready.cwd, readyPrepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(ready.cwd, readyPrepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );
    await expect(ready.service.get(ready.cwd, host)).resolves.toMatchObject({
      ok: true,
      readiness: { phase: "ready_for_review", question: null, message: null },
    });

    const busy = await fixture({ plannerStatus: "running" });
    const busyPrepared = await busy.service.prepare(requirementsInput(busy.cwd), host);
    if (busyPrepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(
      path.join(busy.cwd, busyPrepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );
    await expect(busy.service.get(busy.cwd, host)).resolves.toMatchObject({
      ok: true,
      readiness: { phase: "working", question: null, message: null },
    });

    const unavailable = await fixture({ plannerStatus: "error" });
    await unavailable.service.prepare(requirementsInput(unavailable.cwd), host);
    await expect(unavailable.service.get(unavailable.cwd, host)).resolves.toMatchObject({
      ok: true,
      readiness: {
        phase: "unavailable",
        question: null,
        message: expect.stringContaining("unavailable"),
      },
    });
  });

  test.each([
    ["strict", `${JSON.stringify(READY_TEAM)}\n`],
    ["coerced", JSON.stringify({ ...READY_TEAM, plannerNote: "remove before handoff" })],
    ["recovered", '{"schemaVersion":1,"status":"ready","makers":['],
  ])("%s ready recommendations cannot bypass missing fixed design axes", async (_kind, team) => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      { ...requirementsInput(test.cwd), shortGoal: DESIGN_DECISION_TRIGGER },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const decisionWithoutAxes = STRUCTURED_DESIGN_DECISION.replace(/^System axis [12]:.*\n?/gm, "");
    const brief = briefWithDesignDecision(decisionWithoutAxes, NO_SUPPLIED_DESIGN_STATEMENT);
    const briefFile = path.join(test.cwd, prepared.intake.briefPath);
    const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
    await writeFile(briefFile, brief);
    await writeFile(teamFile, team);

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      ok: true,
      intake: { status: "planning", review: null },
      readiness: {
        phase: "unavailable",
        question: null,
        message: expect.stringContaining("System axis 1:"),
      },
    });
    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_requirements_incomplete",
      intake: { status: "planning", review: null },
    });
    expect(await readFile(briefFile, "utf8")).toBe(brief);
    expect(await readFile(teamFile, "utf8")).toBe(team);
  });

  test("a complete structured new-product design decision becomes reviewable", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      { ...requirementsInput(test.cwd), shortGoal: DESIGN_DECISION_TRIGGER },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief = briefWithDesignDecision(STRUCTURED_DESIGN_DECISION, NO_SUPPLIED_DESIGN_STATEMENT);
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      ok: true,
      readiness: { phase: "ready_for_review", question: null, message: null },
    });
    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: true,
      intake: { status: "reviewed", review: { briefText: brief } },
    });
  });

  test.each([
    ["omitted", undefined],
    ["hidden in a comment", `<!-- ${NO_SUPPLIED_DESIGN_STATEMENT} -->`],
  ])(
    "keeps a no-supplied design decision unavailable when its public statement is %s",
    async (_name, preface) => {
      const test = await fixture();
      const prepared = await test.service.prepare(
        { ...requirementsInput(test.cwd), shortGoal: DESIGN_DECISION_TRIGGER },
        host,
      );
      if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
      const brief = briefWithDesignDecision(STRUCTURED_DESIGN_DECISION, preface);
      const team = `${JSON.stringify(READY_TEAM)}\n`;
      const briefFile = path.join(test.cwd, prepared.intake.briefPath);
      const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
      await writeFile(briefFile, brief);
      await writeFile(teamFile, team);

      await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
        readiness: {
          phase: "unavailable",
          question: null,
          message: expect.stringContaining("visibly state"),
        },
      });
      await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
        ok: false,
        code: "intake_requirements_incomplete",
        intake: { status: "planning", review: null },
      });
      expect(await readFile(briefFile, "utf8")).toBe(brief);
      expect(await readFile(teamFile, "utf8")).toBe(team);
    },
  );

  test("a supplied reference with explicit comparison does not require a false no-supplied statement", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        shortGoal:
          "Use the supplied editorial reference, but compare two visual directions for the final choice.",
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief = briefWithDesignDecision(STRUCTURED_DESIGN_DECISION);
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      readiness: { phase: "ready_for_review", question: null, message: null },
    });
    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: true,
      intake: { status: "reviewed" },
    });
  });

  test("an unresolved open question takes precedence over the design-decision gate", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      { ...requirementsInput(test.cwd), shortGoal: DESIGN_DECISION_TRIGGER },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief = briefWithDesignDecision(RETAINED_PROSE_DESIGN).replace(
      "None.",
      "Which lesson-preparation status should teachers see first?",
    );
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      readiness: {
        phase: "needs_input",
        question: "Which lesson-preparation status should teachers see first?",
        message: null,
      },
    });
  });

  test.each([
    [
      "a supplied new-product direction",
      { kind: "new" as const, name: "little-wins", parentDirectory: "" },
      "Use the supplied warm editorial direction with cue-sheet typography.",
    ],
    ["an existing project", { kind: "existing" as const, cwd: "" }, DESIGN_DECISION_TRIGGER],
  ])("keeps %s compatible with prose design decisions", async (_name, project, shortGoal) => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        shortGoal,
        project:
          project.kind === "new"
            ? { ...project, parentDirectory: test.cwd }
            : { ...project, cwd: test.cwd },
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(
      path.join(test.cwd, prepared.intake.briefPath),
      briefWithDesignDecision(RETAINED_PROSE_DESIGN),
    );
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      readiness: { phase: "ready_for_review" },
    });
  });

  test("keeps legacy V1 intake outside the structured design-decision gate", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      {
        ...input(test.cwd),
        goal: DESIGN_DECISION_TRIGGER,
      },
      host,
    );
    expect(prepared.intake?.schemaVersion).toBe(1);
    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      readiness: { phase: "ready_for_review" },
    });
  });

  test("a public get leaves a partially written planner recommendation byte-for-byte unchanged", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const recommendationFile = path.join(test.cwd, prepared.intake.recommendationPath);
    const partialRecommendation = '{"schemaVersion":1,"status":"ready","makers":[';
    await writeFile(recommendationFile, partialRecommendation);

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({ ok: true });

    expect(await readFile(recommendationFile, "utf8")).toBe(partialRecommendation);
  });

  test.each([
    ["strict", `${JSON.stringify(READY_TEAM)}\n`],
    ["coerced", JSON.stringify({ ...READY_TEAM, plannerNote: "remove before handoff" })],
    ["synthesized", '{"schemaVersion":1,"status":"ready","makers":['],
  ])(
    "%s ready teams stay in planning while the brief has an open question",
    async (_kind, team) => {
      const test = await fixture();
      const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
      if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
      const brief = `# Factory brief

## Outcome

Build a local lesson-preparation list.

## Open questions

Do you have a design system or brand to follow?

## Acceptance criteria

To finalize after remaining requirements are resolved.`;
      const briefFile = path.join(test.cwd, prepared.intake.briefPath);
      const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
      await writeFile(briefFile, brief);
      await writeFile(teamFile, team);

      await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
        ok: true,
        intake: { status: "planning", review: null },
        readiness: {
          phase: "needs_input",
          question: "Do you have a design system or brand to follow?",
          message: null,
        },
      });
      await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
        ok: false,
        code: "intake_requirements_incomplete",
        intake: { status: "planning", review: null },
        readiness: {
          phase: "needs_input",
          question: "Do you have a design system or brand to follow?",
          message: null,
        },
      });
      expect(await readFile(briefFile, "utf8")).toBe(brief);
      expect(await readFile(teamFile, "utf8")).toBe(team);
    },
  );

  test.each([
    [
      "strict labeled",
      `${JSON.stringify(READY_TEAM)}\n`,
      "Observable evidence: To finalize after remaining requirements are resolved.",
    ],
    [
      "coerced labeled",
      JSON.stringify({ ...READY_TEAM, plannerNote: "remove before handoff" }),
      "Observable evidence: TBD",
    ],
    ["synthesized comment-only", '{"schemaVersion":1,"status":"ready","makers":[', "<!-- TODO -->"],
    [
      "strict passive placeholder",
      `${JSON.stringify(READY_TEAM)}\n`,
      "Acceptance criteria to be determined.",
    ],
    [
      "coerced passive placeholder",
      JSON.stringify({ ...READY_TEAM, plannerNote: "remove before handoff" }),
      "To be finalized after remaining requirements are resolved.",
    ],
    [
      "synthesized absent criteria",
      '{"schemaVersion":1,"status":"ready","makers":[',
      "No acceptance criteria have been defined yet.",
    ],
    [
      "strict deferred criteria",
      `${JSON.stringify(READY_TEAM)}\n`,
      "Acceptance criteria will be finalized after remaining requirements are resolved.",
    ],
    [
      "coerced deferred criteria",
      JSON.stringify({ ...READY_TEAM, plannerNote: "remove before handoff" }),
      "Acceptance criteria will be added later.",
    ],
  ])(
    "a %s ready team cannot make placeholder Acceptance reviewable",
    async (_kind, team, acceptance) => {
      const test = await fixture();
      const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
      if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
      const brief = `# Factory brief

## Outcome

Local preview only.

## Open questions

None.

## Acceptance criteria

${acceptance}`;
      const briefFile = path.join(test.cwd, prepared.intake.briefPath);
      const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
      await writeFile(briefFile, brief);
      await writeFile(teamFile, team);

      await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
        ok: true,
        intake: { status: "planning", review: null },
        readiness: {
          phase: "unavailable",
          question: null,
          message: expect.stringContaining("Acceptance criteria"),
        },
      });
      await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
        ok: false,
        code: "intake_requirements_incomplete",
        intake: { status: "planning", review: null },
      });
      expect(await readFile(briefFile, "utf8")).toBe(brief);
      expect(await readFile(teamFile, "utf8")).toBe(team);
    },
  );

  test.each([
    ["zero", JSON.stringify({ schemaVersion: 1, status: "needs_input", openQuestions: [] })],
    ["blank", JSON.stringify({ schemaVersion: 1, status: "needs_input", openQuestions: ["  "] })],
  ])("an explicit %s-question needs_input cannot become ready", async (_kind, team) => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const briefFile = path.join(test.cwd, prepared.intake.briefPath);
    const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
    await writeFile(briefFile, REVIEWABLE_BRIEF);
    await writeFile(teamFile, team);

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      ok: true,
      intake: { status: "planning", review: null },
      readiness: {
        phase: "unavailable",
        question: null,
        message: expect.stringContaining("did not provide an open question"),
      },
    });
    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_requirements_incomplete",
      intake: { status: "planning", review: null },
    });
    expect(await readFile(briefFile, "utf8")).toBe(REVIEWABLE_BRIEF);
    expect(await readFile(teamFile, "utf8")).toBe(team);
  });

  test("a valid needs_input with extra keys remains needs_input without rewriting planner bytes", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const team = JSON.stringify({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: ["Which visual direction should we use?"],
      plannerNote: "remove before handoff",
    });
    const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
    await writeFile(teamFile, team);

    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      readiness: {
        phase: "needs_input",
        question: "Which visual direction should we use?",
      },
    });
    expect(await readFile(teamFile, "utf8")).toBe(team);
  });

  test("keeps legacy planning sessions reviewable only when their planner is idle", async () => {
    const ready = await fixture();
    await ready.service.prepare(input(ready.cwd), host);
    await expect(ready.service.get(ready.cwd, host)).resolves.toMatchObject({
      ok: true,
      intake: { schemaVersion: 1, status: "planning" },
      readiness: { phase: "ready_for_review", question: null, message: null },
    });

    const busy = await fixture({ plannerStatus: "running" });
    await busy.service.prepare(input(busy.cwd), host);
    await expect(busy.service.get(busy.cwd, host)).resolves.toMatchObject({
      ok: true,
      intake: { schemaVersion: 1, status: "planning" },
      readiness: { phase: "working", question: null, message: null },
    });
  });

  test("reviews and launches the exact requirement-driven team snapshot", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief =
      "# Factory brief\n\n## Outcome\n\nHelp one person celebrate daily progress.\n\n## Assumptions and delivery\n\nLocal preview only. Deployment is not requested.\n\n## Initial run checks\n\nOpen the core journey, an empty state, compact and wide layouts, keyboard navigation, restart, and docs.\n\n## Acceptance criteria\n\nThe primary journey is runnable and visually checked.";
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    expect(reviewed.intake.review.template.stations).toHaveLength(3);
    expect(reviewed.intake.review.recommendation.rationale).toContain("focused");
    expect(reviewed.intake.review.intentDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(reviewed.intake.review.briefText).toContain(
      "Local preview only. Deployment is not requested.",
    );
    const approval = {
      schemaVersion: 2 as const,
      cwd: test.cwd,
      intakeId: reviewed.intake.id,
      expectedRevision: reviewed.intake.revision,
      briefDigest: reviewed.intake.review.briefDigest,
      recommendationDigest: reviewed.intake.review.recommendationDigest,
      templateDigest: reviewed.intake.review.templateDigest,
      modelEffort: "high" as const,
    };

    const started = await test.service.approve(approval, host);

    expect(started).toMatchObject({ ok: true, snapshot: { factoryId: "factory_intake01" } });
    expect(test.launch).toHaveBeenCalledTimes(1);
    expect(test.launch.mock.calls[0]?.[0]).toMatchObject({
      requestId: expect.stringMatching(/^intake-approve-/),
      goal: reviewed.intake.review.briefText,
      template: {
        id: "intake-recommended.v1",
        stations: [
          { name: "Experience Maker" },
          { name: "Polish Maker" },
          { name: "Product Checker" },
        ],
      },
    });
    expect(test.launch.mock.calls[0]?.[2]).toMatchObject({
      modelEffort: "high",
      gamePlanSource: {
        documentPath: "docs/brief.md",
        approvedBriefDigest: reviewed.intake.review.briefDigest,
      },
      approvedIntent: {
        intent: READY_TEAM.intent,
        digest: reviewed.intake.review.intentDigest,
      },
    });
    expect(await readFile(path.join(test.cwd, "docs/brief.md"), "utf8")).toBe(
      reviewed.intake.review.briefText,
    );
    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      intake: { approval: { modelEffort: "high" } },
    });
  });

  test.each([
    ["strict", false],
    ["coerced", true],
  ])(
    "%s reviewed intent is materialized in real sections instead of fenced examples",
    async (_kind, coerced) => {
      const test = await fixture();
      const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
      if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
      const intent = {
        revision: 1 as const,
        originalGoal: "Build the approved lesson-preparation app.",
        outcomes: [
          {
            id: "lesson_flow",
            statement: "A teacher can prepare a lesson locally.",
            observableEvidence: "The saved lesson remains visible after reload.",
          },
        ],
      };
      const team = {
        ...READY_TEAM,
        intent,
        ...(coerced ? { plannerNote: "remove before handoff" } : {}),
      };
      const fencedExample = `\`\`\`md
## Outcome

Build the approved lesson-preparation app.

## Acceptance criteria

A teacher can prepare a lesson locally.

The saved lesson remains visible after reload.
\`\`\``;
      const brief = `# Factory brief

${fencedExample}

## Outcome

Build an unrelated example.

## Open questions

None.

## Acceptance criteria

An unrelated example is visible.
`;
      const briefFile = path.join(test.cwd, prepared.intake.briefPath);
      const teamFile = path.join(test.cwd, prepared.intake.recommendationPath);
      const teamBytes = `${JSON.stringify(team)}\n`;
      await writeFile(briefFile, brief);
      await writeFile(teamFile, teamBytes);

      await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
        ok: true,
        readiness: { phase: "ready_for_review", question: null, message: null },
      });
      expect(await readFile(briefFile, "utf8")).toBe(brief);
      expect(await readFile(teamFile, "utf8")).toBe(teamBytes);

      const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
      if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
        throw new Error(`Expected reviewed requirements intake: ${JSON.stringify(reviewed)}`);
      }
      expect(reviewed.intake.review.briefText).toContain(fencedExample);
      expect(briefIntentCoverage(reviewed.intake.review.briefText, intent)).toEqual({
        originalGoal: true,
        outcomes: [
          {
            id: "lesson_flow",
            statement: true,
            observableEvidence: true,
          },
        ],
      });
    },
  );

  test("persists required host evidence through review, restart, approval, and generic launch", async () => {
    const template: FactoryTemplateV1 = structuredClone(SOFTWARE_APPLICATION_TEMPLATE);
    const test = await fixture({ catalogTemplate: template });
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        hostBrowserEvidence: "required",
        workflow: { kind: "catalog", templateId: template.id, revision: template.revision },
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    if (!prepared.ok) throw new Error(`Expected prepared intake: ${JSON.stringify(prepared)}`);
    expect(prepared.intake.hostBrowserEvidence).toBe("required");

    const brief =
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Constraints and source material\n\nPreserve the current product.\n\n## Acceptance criteria\n\nLocal preview only.";
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    const restarted = createFactoryIntakeService(test.dependencies);
    const reviewed = await restarted.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error(`Expected reviewed requirements intake: ${JSON.stringify(reviewed)}`);
    }
    expect(reviewed.intake.review.hostBrowserEvidence).toBe("required");
    expect(() => FactoryIntakeStateSchema.parse(reviewed.intake)).not.toThrow();

    const started = await restarted.approve(
      {
        schemaVersion: 2,
        cwd: test.cwd,
        intakeId: reviewed.intake.id,
        expectedRevision: reviewed.intake.revision,
        briefDigest: reviewed.intake.review.briefDigest,
        recommendationDigest: reviewed.intake.review.recommendationDigest,
        templateDigest: reviewed.intake.review.templateDigest,
      },
      host,
    );

    expect(started).toMatchObject({ ok: true });
    const persisted = await restarted.get(test.cwd, host);
    expect(persisted.intake).toMatchObject({
      hostBrowserEvidence: "required",
      review: { hostBrowserEvidence: "required" },
      approval: { hostBrowserEvidence: "required" },
    });
    expect(test.launch.mock.calls[0]?.[2]).toMatchObject({
      hostBrowserEvidence: "required",
      approvedIntent: {
        intent: READY_TEAM.intent,
        digest: reviewed.intake.review.intentDigest,
      },
    });
  });

  test("freezes immutable exact constraints into the reviewed brief and launch goal", async () => {
    const test = await fixture();
    const exact =
      "Preserve the existing Cadence identity. Redesign is out of scope. Persist the session note after reload.";
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        shortGoal: `Add a session note. Include these exact constraints: ${exact}`,
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief =
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Constraints and source material\n\nKeep the current product.\n\n## Acceptance criteria\n\nLocal preview only.";
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    expect(extractBriefExactConstraints(reviewed.intake.review.briefText)).toBe(exact);
    expect(reviewed.intake.review.briefDigest).toBe(
      createHash("sha256").update(reviewed.intake.review.briefText).digest("hex"),
    );

    await test.service.approve(
      {
        schemaVersion: 2,
        cwd: test.cwd,
        intakeId: reviewed.intake.id,
        expectedRevision: reviewed.intake.revision,
        briefDigest: reviewed.intake.review.briefDigest,
        recommendationDigest: reviewed.intake.review.recommendationDigest,
        templateDigest: reviewed.intake.review.templateDigest,
      },
      host,
    );
    expect(test.launch.mock.calls.at(-1)?.[0]).toMatchObject({
      goal: reviewed.intake.review.briefText,
    });
  });

  test("fails review when an exact-constraints managed block is moved outside Constraints", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(
      {
        ...requirementsInput(test.cwd),
        shortGoal: "Add a note. Include these exact constraints: Preserve Cadence.",
      },
      host,
    );
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(
      path.join(test.cwd, prepared.intake.briefPath),
      "# Factory brief\n\n## Outcome\n\n<!-- factory:exact-constraints:start -->\n### Exact constraints (verbatim)\n\nAltered.\n<!-- factory:exact-constraints:end -->\n\n## Constraints and source material\n\nKeep the current product.\n\n## Acceptance criteria\n\nLocal preview only.",
    );
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );

    await expect(test.service.review(test.cwd, prepared.intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_brief_invalid",
    });
  });

  test("freezes staged-document provenance into a v2 reviewed brief", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const source = path.join(test.cwd, "teacher-observations.md");
    await writeFile(source, "Observed teachers preparing tomorrow's lessons.\n");
    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake.id,
        documents: [{ fileName: "teacher-observations.md", sourcePath: source }],
      },
      host,
    );
    if (captured.intake?.schemaVersion !== 2) throw new Error("Expected captured requirements");
    const brief =
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Constraints and source material\n\nUse the supplied research.\n\n## Acceptance criteria\n\nLocal preview only.";
    await writeFile(path.join(test.cwd, captured.intake.briefPath), brief);
    await writeFile(
      path.join(test.cwd, captured.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );

    const reviewed = await test.service.review(test.cwd, captured.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    const document = captured.intake.stagedDocuments[0]!;
    expect(reviewed.intake.review.briefText).toContain(`\`${document.relativePath}\``);
    expect(reviewed.intake.review.briefText).toContain(`SHA-256 \`${document.sha256}\``);
    expect(reviewed.intake.review.briefText).toContain(`${document.size} bytes`);
    expect(await readFile(path.join(test.cwd, captured.intake.briefPath), "utf8")).toBe(
      reviewed.intake.review.briefText,
    );
    expect(reviewed.intake.review.briefDigest).toBe(
      createHash("sha256").update(reviewed.intake.review.briefText).digest("hex"),
    );
  });

  test("freezes staged-document provenance into a legacy reviewed brief", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const source = path.join(test.cwd, "notes.v1.md");
    await writeFile(source, "Legacy planning notes.\n");
    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "notes.v1.md", sourcePath: source }],
      },
      host,
    );
    if (captured.intake?.schemaVersion !== 1) throw new Error("Expected legacy intake");

    const reviewed = await test.service.review(test.cwd, captured.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 1) throw new Error("Expected legacy review");
    const document = captured.intake.stagedDocuments[0]!;
    expect(reviewed.intake.briefText).toContain(`\`${document.relativePath}\``);
    expect(reviewed.intake.briefText).toContain(`SHA-256 \`${document.sha256}\``);
    expect(reviewed.intake.briefDigest).toBe(
      createHash("sha256").update(reviewed.intake.briefText!).digest("hex"),
    );
  });

  test("review rejects changed staged bytes before writing provenance", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const source = path.join(test.cwd, "requirements-source.md");
    await writeFile(source, "original requirements");
    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "requirements.md", sourcePath: source }],
      },
      host,
    );
    const intake = captured.intake!;
    const originalBrief = await readFile(path.join(test.cwd, intake.briefPath), "utf8");
    await writeFile(
      path.join(test.cwd, intake.stagedDocuments[0]!.relativePath),
      "changed requirements",
    );

    await expect(test.service.review(test.cwd, intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_document_changed",
    });
    expect(await readFile(path.join(test.cwd, intake.briefPath), "utf8")).toBe(originalBrief);
  });

  test("review rejects provenance that would push the final brief beyond 512 KiB", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const source = path.join(test.cwd, "requirements-source.md");
    await writeFile(source, "requirements");
    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "requirements.md", sourcePath: source }],
      },
      host,
    );
    const intake = captured.intake!;
    const oversizedAfterProvenance = `# Factory brief\n\n${"x".repeat(512 * 1024 - 24)}`;
    await writeFile(path.join(test.cwd, intake.briefPath), oversizedAfterProvenance);

    await expect(test.service.review(test.cwd, intake.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_brief_invalid",
    });
    expect(await readFile(path.join(test.cwd, intake.briefPath), "utf8")).toBe(
      oversizedAfterProvenance,
    );
  });

  test("Review brief recovers a 34-character Checker id instead of looping", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief =
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Assumptions and delivery\n\nLocal preview only. Deployment is not requested.\n\n## Initial run checks\n\nOpen the core journey.\n\n## Acceptance criteria\n\nLocal preview only.";
    const team = {
      ...READY_TEAM,
      checkers: [
        {
          id: "spec_content_accessibility_checker",
          name: "Spec, Content & Accessibility Checker",
          responsibility: READY_TEAM.checkers[0]!.responsibility,
        },
      ],
    };
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), brief);
    await writeFile(path.join(test.cwd, prepared.intake.recommendationPath), JSON.stringify(team));

    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    expect(reviewed).toMatchObject({ ok: true, code: null });
    expect(reviewed.intake.review.recommendation.checkers[0]?.id).toBe(
      "spec_content_accessibility_checker",
    );
    expect(
      JSON.parse(await readFile(path.join(test.cwd, prepared.intake.recommendationPath), "utf8")),
    ).toMatchObject({
      checkers: [{ id: "spec_content_accessibility_checker" }],
    });
  });

  test("rejects a changed team file after v2 review", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );
    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    const approval = {
      schemaVersion: 2 as const,
      cwd: test.cwd,
      intakeId: reviewed.intake.id,
      expectedRevision: reviewed.intake.revision,
      briefDigest: reviewed.intake.review.briefDigest,
      recommendationDigest: reviewed.intake.review.recommendationDigest,
      templateDigest: reviewed.intake.review.templateDigest,
    };
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify({ ...READY_TEAM, rationale: "Changed after review." }),
    );

    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_review_stale",
    });
    expect(test.launch).not.toHaveBeenCalled();
  });

  test("rejects a changed v2 brief before retrying an interrupted start", async () => {
    const test = await fixture();
    test.launch.mockResolvedValueOnce({
      ok: false,
      code: "start_interrupted",
      message: "Start was interrupted",
      workspaceId: "wks_intake",
      cwd: test.cwd,
      name: "Little wins",
      snapshot: null,
    });
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected requirements intake");
    await writeFile(path.join(test.cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
    await writeFile(
      path.join(test.cwd, prepared.intake.recommendationPath),
      JSON.stringify(READY_TEAM),
    );
    const reviewed = await test.service.review(test.cwd, prepared.intake.id, host);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
      throw new Error("Expected reviewed requirements intake");
    }
    const approval = {
      schemaVersion: 2 as const,
      cwd: test.cwd,
      intakeId: reviewed.intake.id,
      expectedRevision: reviewed.intake.review.sourceRevision,
      briefDigest: reviewed.intake.review.briefDigest,
      recommendationDigest: reviewed.intake.review.recommendationDigest,
      templateDigest: reviewed.intake.review.templateDigest,
    };

    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "start_interrupted",
    });
    await writeFile(
      path.join(test.cwd, prepared.intake.briefPath),
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Open questions\n\nNone.\n\n## Acceptance criteria\n\nPending.",
    );
    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_requirements_incomplete",
    });
    await writeFile(
      path.join(test.cwd, prepared.intake.briefPath),
      `${REVIEWABLE_BRIEF}\n\nChanged after approval.`,
    );

    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_review_stale",
    });
    expect(test.launch).toHaveBeenCalledTimes(1);
  });

  test("captures document bytes immediately, hashes duplicates, and prefixes name collisions", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const first = path.join(test.cwd, "first.md");
    const duplicate = path.join(test.cwd, "duplicate.md");
    const second = path.join(test.cwd, "second.md");
    await writeFile(first, "alpha");
    await writeFile(duplicate, "alpha");
    await writeFile(second, "beta");

    const result = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [
          { fileName: "requirements.md", sourcePath: first },
          { fileName: "requirements.md", sourcePath: duplicate },
          { fileName: "requirements.md", sourcePath: second },
        ],
      },
      host,
    );

    expect(result.intake?.stagedDocuments.map((document) => document.fileName)).toEqual([
      "requirements.md",
      "2-requirements.md",
    ]);
    const staged = result.intake!.stagedDocuments[0]!;
    expect(await readFile(path.join(test.cwd, staged.relativePath), "utf8")).toBe("alpha");
  });

  test("captures an inline attachment body as a staged document", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);

    const result = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "issue.md", body: "# Selected issue" }],
      },
      host,
    );

    const staged = result.intake!.stagedDocuments[0]!;
    expect(staged.fileName).toBe("issue.md");
    expect(await readFile(path.join(test.cwd, staged.relativePath), "utf8")).toBe(
      "# Selected issue",
    );
  });

  test("resolves root and nested workspace attachments from the saved workspace", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    await writeFile(path.join(test.cwd, "README.md"), "root notes");
    await mkdir(path.join(test.cwd, "docs"));
    await writeFile(path.join(test.cwd, "docs", "jobs.md"), "nested notes");

    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [
          { fileName: "README.md", sourcePath: "README.md" },
          { fileName: "jobs.md", sourcePath: "docs/jobs.md" },
        ],
      },
      host,
    );

    expect(captured).toMatchObject({
      ok: true,
      intake: {
        stagedDocuments: [{ fileName: "README.md" }, { fileName: "jobs.md" }],
      },
    });
  });

  test("rejects relative workspace attachment traversal", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const outsideName = `${path.basename(test.cwd)}-outside.md`;
    await writeFile(path.join(path.dirname(test.cwd), outsideName), "outside");

    await expect(
      test.service.capture(
        {
          cwd: test.cwd,
          intakeId: prepared.intake!.id,
          documents: [{ fileName: outsideName, sourcePath: `../${outsideName}` }],
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_document_invalid" });
  });

  test("rejects a relative workspace attachment through a symlinked ancestor", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const outside = await mkdtemp(path.join(os.tmpdir(), "factory-intake-source-outside-"));
    await writeFile(path.join(outside, "jobs.md"), "outside");
    await symlink(outside, path.join(test.cwd, "docs"));

    await expect(
      test.service.capture(
        {
          cwd: test.cwd,
          intakeId: prepared.intake!.id,
          documents: [{ fileName: "jobs.md", sourcePath: "docs/jobs.md" }],
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_document_invalid" });
  });

  test("reviews an idle planner brief and approves the exact revision once", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const source = path.join(test.cwd, "product-notes.md");
    await writeFile(source, "Keep the warm visual direction.");
    await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "product-notes.md", sourcePath: source }],
      },
      host,
    );
    const reviewed = await test.service.review(test.cwd, prepared.intake!.id, host);
    expect(reviewed).toMatchObject({ ok: true, intake: { status: "reviewed" } });
    if (reviewed.intake?.schemaVersion !== 1) throw new Error("Expected legacy intake");

    const approval = {
      cwd: test.cwd,
      intakeId: reviewed.intake!.id,
      expectedRevision: reviewed.intake!.revision,
      briefDigest: reviewed.intake!.briefDigest!,
      approvedGoal: reviewed.intake!.briefText!,
    };
    const first = await test.service.approve(approval, host);
    const second = await test.service.approve(approval, host);

    expect(first).toMatchObject({ ok: true, snapshot: { factoryId: "factory_intake01" } });
    expect(second).toMatchObject({ ok: true, snapshot: { factoryId: "factory_intake01" } });
    expect(test.launch.mock.calls[0]?.[0]).toMatchObject({
      requestId: expect.stringMatching(/^intake-approve-/),
      goal: approval.approvedGoal,
    });
    expect(test.launch.mock.calls[0]?.[2]).toMatchObject({
      prepared: { workspaceId: "wks_intake", cwd: test.cwd },
      attachments: [
        {
          fileName: "product-notes.md",
          sourcePath: expect.stringContaining(".openfactory/intake/"),
        },
      ],
    });
    expect(test.launch.mock.calls[1]?.[0].requestId).toBe(test.launch.mock.calls[0]?.[0].requestId);
  });

  test("blocks review while the planning agent is still running", async () => {
    const test = await fixture({ plannerStatus: "running" });
    const prepared = await test.service.prepare(input(test.cwd), host);
    await expect(test.service.review(test.cwd, prepared.intake!.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_planner_busy",
    });
  });

  test("replaces an errored planner before review instead of asking the user to reopen it", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    expect(test.createPlanner).toHaveBeenCalledTimes(1);
    test.setPlannerStatus("error");
    test.createPlanner.mockImplementation(async () => {
      test.setPlannerStatus("idle");
      return { id: "agent_planner_replacement" };
    });
    await writeFile(
      path.join(test.cwd, prepared.intake!.briefPath),
      "# Factory brief\n\n## Outcome\n\nHelp one person celebrate daily progress.\n\n## Assumptions and delivery\n\nLocal preview only. Deployment is not requested.\n\n## Initial run checks\n\nOpen the core journey, an empty state, compact and wide layouts, keyboard navigation, restart, and docs.\n\n## Acceptance criteria\n\nThe primary journey is runnable and visually checked.",
    );
    await writeFile(
      path.join(test.cwd, (prepared.intake as { recommendationPath: string }).recommendationPath),
      `${JSON.stringify(READY_TEAM)}\n`,
    );
    await expect(test.service.review(test.cwd, prepared.intake!.id, host)).resolves.toMatchObject({
      ok: true,
      intake: { status: "reviewed" },
    });
    expect(test.createPlanner).toHaveBeenCalledTimes(2);
  });

  test("moves a planner whose model failed to another model without being asked", async () => {
    const diag: string[] = [];
    const test = await fixture({ logDiag: (line) => diag.push(line) });
    const prepared = await test.service.prepare(requirementsInput(test.cwd), host);
    expect(test.createPlanner).toHaveBeenCalledTimes(1);
    test.setPlannerStatus("error");
    test.createPlanner.mockImplementation(async () => {
      test.setPlannerStatus("idle");
      return { id: "agent_planner_replacement" };
    });

    const observed = await withFactoryRequestAccess(
      {
        caller: {
          sessionId: "observer",
          clientId: "observer",
          identity: null,
          isOwner: false,
          canSteer: false,
        },
      },
      () => test.service.get(test.cwd, host),
    );
    expect(observed.intake?.plannerAgentId).toBe(prepared.intake?.plannerAgentId);
    expect(test.createPlanner).toHaveBeenCalledTimes(1);
    const healed = await test.service.get(test.cwd, host);

    expect(test.createPlanner).toHaveBeenCalledTimes(2);
    expect(healed).toMatchObject({
      ok: true,
      intake: { id: prepared.intake!.id, plannerAgentId: "agent_planner_replacement" },
    });
    expect((healed.intake as { plannerSwitches?: unknown[] }).plannerSwitches).toHaveLength(1);
    expect(diag.some((line) => line.includes('"event":"planner_switched"'))).toBe(true);
    await test.service.get(test.cwd, host);
    expect(test.createPlanner).toHaveBeenCalledTimes(2);
  });

  test("stops switching the planner after a bounded number of failed models", async () => {
    let clock = Date.parse("2026-09-06T12:00:00.000Z");
    const test = await fixture({ now: () => new Date(clock) });
    await test.service.prepare(requirementsInput(test.cwd), host);
    test.setPlannerStatus("error");
    let next = 0;
    test.createPlanner.mockImplementation(async () => ({ id: `agent_planner_${(next += 1)}` }));

    // polls a second apart do not retry; polls 31 s apart do, until the limit
    await test.service.get(test.cwd, host);
    clock += 1_000;
    await test.service.get(test.cwd, host);
    expect(test.createPlanner).toHaveBeenCalledTimes(2);
    for (let poll = 0; poll < 8; poll += 1) {
      clock += 31_000;
      await test.service.get(test.cwd, host);
    }

    expect(test.createPlanner).toHaveBeenCalledTimes(1 + 4);
  });

  test("blocks review while the planning agent is not yet readable", async () => {
    const test = await fixture({ plannerStatus: null });
    const prepared = await test.service.prepare(input(test.cwd), host);
    await expect(test.service.review(test.cwd, prepared.intake!.id, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_planner_busy",
      message: expect.stringContaining("finish before reviewing"),
    });
    await expect(test.service.get(test.cwd, host)).resolves.toMatchObject({
      ok: true,
      readiness: { phase: "working", question: null, message: null },
    });
  });

  test("a text-only turn invalidates the reviewed revision before it is sent", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const reviewed = await test.service.review(test.cwd, prepared.intake!.id, host);

    const captured = await test.service.capture(
      { cwd: test.cwd, intakeId: prepared.intake!.id, documents: [] },
      host,
    );

    expect(captured).toMatchObject({
      ok: true,
      intake: {
        status: "planning",
        revision: reviewed.intake!.revision + 1,
        briefDigest: null,
      },
    });
  });

  test("rejects changed staged bytes before retrying an interrupted start", async () => {
    const test = await fixture();
    test.launch.mockResolvedValueOnce({
      ok: false,
      code: "start_interrupted",
      message: "Start was interrupted",
      workspaceId: "wks_intake",
      cwd: test.cwd,
      name: "Little wins",
      snapshot: null,
    });
    const prepared = await test.service.prepare(input(test.cwd), host);
    const source = path.join(test.cwd, "requirements-source.md");
    await writeFile(source, "original requirements");
    const captured = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "requirements.md", sourcePath: source }],
      },
      host,
    );
    const reviewed = await test.service.review(test.cwd, prepared.intake!.id, host);
    if (reviewed.intake?.schemaVersion !== 1) throw new Error("Expected legacy intake");
    const approval = {
      cwd: test.cwd,
      intakeId: reviewed.intake!.id,
      expectedRevision: reviewed.intake!.revision,
      briefDigest: reviewed.intake!.briefDigest!,
      approvedGoal: reviewed.intake!.briefText!,
    };

    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "start_interrupted",
    });
    await writeFile(
      path.join(test.cwd, captured.intake!.stagedDocuments[0]!.relativePath),
      "changed after the first launch attempt",
    );

    await expect(test.service.approve(approval, host)).resolves.toMatchObject({
      ok: false,
      code: "intake_document_changed",
    });
    expect(test.launch).toHaveBeenCalledTimes(1);
  });

  test("rejects a stale reviewed digest and a missing attachment source", async () => {
    const test = await fixture();
    const prepared = await test.service.prepare(input(test.cwd), host);
    const missing = await test.service.capture(
      {
        cwd: test.cwd,
        intakeId: prepared.intake!.id,
        documents: [{ fileName: "missing.pdf", sourcePath: path.join(test.cwd, "missing.pdf") }],
      },
      host,
    );
    expect(missing).toMatchObject({ ok: false, code: "intake_document_invalid" });

    const reviewed = await test.service.review(test.cwd, prepared.intake!.id, host);
    if (reviewed.intake?.schemaVersion !== 1) throw new Error("Expected legacy intake");
    await writeFile(path.join(test.cwd, reviewed.intake!.briefPath), "changed after review");
    await expect(
      test.service.approve(
        {
          cwd: test.cwd,
          intakeId: reviewed.intake!.id,
          expectedRevision: reviewed.intake!.revision,
          briefDigest: reviewed.intake!.briefDigest!,
          approvedGoal: "Approved goal",
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_review_stale" });
    expect(test.launch).not.toHaveBeenCalled();
  });

  test("rejects an intake ancestor symlink before writing outside the project", async () => {
    const test = await fixture();
    const outside = await mkdtemp(path.join(os.tmpdir(), "factory-intake-outside-"));
    await symlink(outside, path.join(test.cwd, ".openfactory"));

    await expect(test.service.prepare(input(test.cwd), host)).resolves.toMatchObject({
      ok: false,
      code: "intake_path_unsafe",
    });
    await expect(lstat(path.join(outside, "intake"))).rejects.toThrow();
    expect(test.createPlanner).not.toHaveBeenCalled();
  });
});

test("requirements seed preserves supplied decisions instead of unconditionally reopening design", () => {
  const goal = "Build a tiny counter. Use best judgment for all remaining product details.";
  const seed = plannerRequirementsSeedPrompt("Mini Counter", "new", goal);
  expect(seed).toContain(goal);
  expect(seed).not.toContain("Ask whether I have a design system or brand to follow.");
  expect(seed).toContain("already answered or delegated");
  expect(seed).toContain("Before replying, update the intake brief and team recommendation");
  expect(seed).toContain("Skip or Use best judgment");
});
