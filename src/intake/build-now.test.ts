import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import { describe, expect, test, vi } from "vitest";
import type { FactoryLaunchOptions, FactoryLaunchService } from "../factory-launch.server";
import type { FactorySnapshot } from "../projections/factory-snapshot.shared";
import type { FactoryTemplateValidation } from "../templates/template.shared";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import type { FactoryIntakeState } from "./contracts.shared";
import type { FactoryIntakePersistence } from "./persistence.server";
import { createFactoryIntakeService } from "./service.server";

vi.mock("@openkals/plugin/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openkals/plugin/server")>()),
  defineRpc: <T>(contract: T): T => contract,
}));

const TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "One Maker and an independent Checker fit this focused requirement.",
  makers: [{ id: "maker", name: "Maker", responsibility: "Build the requested journey." }],
  checkers: [{ id: "checker", name: "Checker", responsibility: "Independently verify it." }],
  executionStrategy: { kind: "serial" as const, requestedWriterConcurrency: 1 as const },
  intent: {
    revision: 1,
    originalGoal: "Build a local task list.",
    outcomes: [
      {
        id: "task_list",
        statement: "A user can add a local task.",
        observableEvidence: "Adding a task shows it in the list.",
      },
    ],
  },
};

const BRIEF = `# Factory brief

## Outcome

Build a local task list.

## Audience and jobs

Assumption: one local user records small tasks.

## Scope

Assumption: add and display tasks locally.

## Experience and visual direction

Assumption: a clear compact layout with accessible contrast.

## Constraints and source material

Preserve attached notes.

## Assumptions and delivery

### Assumptions

Assumption: delivery remains local and uses no external authority.

### Delivery authority

Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.

## Initial run checks

Add a task, inspect an empty state, and check wide and compact layouts.

## Open questions

None.

## Acceptance criteria

A user can add a local task.

Adding a task shows it in the list.`;

const DESIGN_DECISION_TRIGGER = `Build a local lesson-preparation list for independent music teachers.

Product and design requirements:
No visual direction or existing brand is supplied. Research proportionately, compare two grounded directions, and create a product-specific system for the target user and job.`;

const RETAINED_UNSTRUCTURED_DESIGN = BRIEF.replace(
  "Assumption: a clear compact layout with accessible contrast.",
  "No existing brand or design system was supplied; use the following audience- and job-grounded direction. Compare two plausible approaches: (1) a studio notebook, familiar and calm for jotting lesson thoughts, but at risk of decorative/paper-like clutter; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard. Choose a restrained studio-notebook foundation with cue-sheet clarity: a quiet, warm workspace, strong typographic hierarchy, compact readable note area, and an unmistakable ready/not-ready status. Keep decoration subordinate to the note and the next action. Use a distinctive but restrained ink-and-paper base with one warm, high-contrast readiness accent; verify contrast and do not rely on color alone. Build a small, coherent product-specific system around readable type, consistent spacing, clear focus states, and simple status/control patterns. Treat this comparison as proportionate product reasoning, not external research; do not fetch external references.",
);

const STRUCTURED_DESIGN_BRIEF = BRIEF.replace(
  "Assumption: a clear compact layout with accessible contrast.",
  `No design system, brand, visual direction, or visual reference was supplied.

Direction A: Studio notebook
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
Research scope: Proportionate — the independent-teacher audience and lesson-preparation job provide enough grounding; no external references are needed.`,
);

function memoryPersistence(): FactoryIntakePersistence {
  const records = new Map<string, FactoryIntakeState>();
  let current: string | null = null;
  return {
    async load(_cwd, id) {
      return records.get(id) ?? null;
    },
    async loadCurrent() {
      return current ? (records.get(current) ?? null) : null;
    },
    async save(state) {
      records.set(state.id, structuredClone(state));
      current = state.id;
    },
  };
}

async function writeFinalization(
  cwd: string,
  state: Extract<FactoryIntakeState, { schemaVersion: 2 }>,
  nonce = state.buildNow!.nonce,
  brief = BRIEF,
) {
  const team = JSON.stringify(TEAM);
  await writeFile(path.join(cwd, state.briefPath), brief);
  await writeFile(path.join(cwd, state.recommendationPath), team);
  await writeFile(
    path.join(cwd, ".openfactory", "intake", state.id, "finalization.json"),
    JSON.stringify({
      schemaVersion: 1,
      requestId: state.buildNow!.requestId,
      nonce,
      briefDigest: createHash("sha256").update(brief.trim()).digest("hex"),
      recommendationDigest: createHash("sha256").update(team).digest("hex"),
    }),
  );
}

async function harness(
  options: {
    wait?: (
      state: Extract<FactoryIntakeState, { schemaVersion: 2 }>,
      call: number,
    ) => Promise<void>;
    wrongWorkspace?: boolean;
    validation?: FactoryTemplateValidation;
    catalogTemplate?: import("../templates/template.shared").FactoryTemplateV1;
    enforceActualIndependence?: boolean;
    projectKind?: "new" | "existing";
    plannerStatus?: (agentId: string) => Promise<string>;
    createPlanner?: () => Promise<{ id: string }>;
    logDiag?: (line: string) => void;
    shortGoal?: string;
  } = {},
) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-build-now-contract-"));
  const persistence = memoryPersistence();
  let waits = 0;
  const send = vi.fn(async (_text: string) => undefined);
  const waitForFinish = vi.fn(async () => {
    waits += 1;
    const state = await persistence.loadCurrent(cwd);
    if (!state || state.schemaVersion !== 2) throw new Error("missing intake");
    await (options.wait ?? (async (current) => writeFinalization(cwd, current)))(state, waits);
    return { status: "idle" as const, final: null, error: null, lastMessage: "Ready" };
  });
  const planner = {
    send,
    waitForFinish,
    refresh: async () => ({ agent: { status: "idle" } }),
  };
  const host = {
    agents: {
      ref: () => planner,
      list: async () => {
        const state = await persistence.loadCurrent(cwd);
        const currentId =
          state && "plannerAgentId" in state && typeof state.plannerAgentId === "string"
            ? state.plannerAgentId
            : "agent_planner";
        const ids = [...new Set(["agent_planner", "agent_planner_retry", currentId])];
        return {
          entries: await Promise.all(
            ids.map(async (id) => ({
              agent: {
                id,
                workspaceId: options.wrongWorkspace ? "wks_wrong" : "wks_intake",
                status: options.plannerStatus ? await options.plannerStatus(id) : "idle",
                labels: { "openkals.factory.intake-id": state?.id },
              },
            })),
          ),
        };
      },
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
          {
            provider: "claude",
            status: "ready",
            enabled: true,
            models: [{ id: "opus", isSelectable: true }],
          },
        ],
      }),
    },
  } as unknown as openKalsApi;
  const launch = vi.fn(async () => ({
    ok: true,
    code: null,
    message: null,
    workspaceId: "wks_intake",
    cwd,
    name: "Tasks",
    snapshot: { factoryId: "factory_buildnow", revision: 1 } as FactorySnapshot,
  }));
  const valid: FactoryTemplateValidation = {
    valid: true,
    runnable: true,
    resolvedPackId: "app-maker-checker.v1",
    issues: [],
  };
  const dependencies = {
    launcher: { launch } as unknown as FactoryLaunchService,
    persistence,
    prepareProject: async () => ({ workspaceId: "wks_intake", cwd, name: "Tasks" }),
    createPlanner: options.createPlanner ?? (async () => ({ id: "agent_planner" })),
    plannerStatus: options.plannerStatus ?? (async () => "idle"),
    validateTemplate: async () => options.validation ?? valid,
    ...(options.logDiag ? { logDiag: options.logDiag } : {}),
    ...(options.enforceActualIndependence ? {} : { independentReviewAvailable: async () => true }),
    ...(options.catalogTemplate
      ? { templateStore: { get: async () => options.catalogTemplate! } }
      : {}),
  };
  const service = createFactoryIntakeService(dependencies);
  const prepared = await service.prepare(
    {
      requestId: "prepare-tasks",
      title: "Tasks",
      shortGoal: options.shortGoal ?? "Build a local task list",
      project:
        options.projectKind === "existing"
          ? { kind: "existing" as const, cwd }
          : { kind: "new" as const, name: "tasks", parentDirectory: cwd },
      ...(options.catalogTemplate
        ? {
            workflow: {
              kind: "catalog" as const,
              templateId: options.catalogTemplate.id,
              revision: options.catalogTemplate.revision,
            },
          }
        : {}),
    },
    host,
  );
  if (prepared.intake?.schemaVersion !== 2) throw new Error("expected v2 intake");
  return {
    cwd,
    persistence,
    service,
    dependencies,
    host,
    prepared: prepared.intake,
    send,
    launch,
  };
}

async function waitForPhase(
  testHarness: Awaited<ReturnType<typeof harness>>,
  phase: "failed" | "started",
) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await testHarness.service.get(testHarness.cwd, testHarness.host);
    if (result.intake?.schemaVersion === 2 && result.intake.buildNow?.phase === phase)
      return result;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`build now did not reach ${phase}`);
}

describe("Factory intake build now", () => {
  test("keeps voice-transcribed conversation in the planner charge and local-only authority", async () => {
    const spoken = BRIEF.replace(
      "Assumption: one local user records small tasks.",
      "Spoken answer: parents checking a daily panchang.",
    );
    const testHarness = await harness({
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, spoken),
    });
    await testHarness.service.buildNow(
      {
        requestId: "keep-voice",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    const prompt = String(testHarness.send.mock.calls[0]![0]);
    expect(prompt).toContain("voice-transcribed messages");
    expect(prompt).toContain(
      "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
    );
    expect(
      await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8"),
    ).toContain("Spoken answer: parents checking a daily panchang.");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("reconciles a strict ready intent after validating the original planner proof", async () => {
    const plannerBrief = BRIEF.replace(
      `A user can add a local task.

Adding a task shows it in the list.`,
      `A local user records a task without leaving the product.

The newly recorded item remains visible in the task list.`,
    );
    const plannerRecommendationBytes = JSON.stringify(TEAM);
    const plannerRecommendationDigest = createHash("sha256")
      .update(plannerRecommendationBytes)
      .digest("hex");
    const testHarness = await harness({
      wait: async (state) => {
        await writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, plannerBrief);
      },
    });

    await testHarness.service.buildNow(
      {
        requestId: "strict-ready-paraphrased-acceptance",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    const started = await waitForPhase(testHarness, "started");
    if (started.intake?.schemaVersion !== 2 || !started.intake.review) {
      throw new Error("Expected a started reviewed intake");
    }

    const finalBrief = await readFile(
      path.join(testHarness.cwd, testHarness.prepared.briefPath),
      "utf8",
    );
    expect(finalBrief).toBe(started.intake.review.briefText);
    expect(finalBrief).toContain(TEAM.intent.outcomes[0]!.statement);
    expect(finalBrief).toContain(TEAM.intent.outcomes[0]!.observableEvidence);
    expect(
      await readFile(path.join(testHarness.cwd, testHarness.prepared.recommendationPath), "utf8"),
    ).toBe(plannerRecommendationBytes);
    expect(started.intake.review.recommendationDigest).toBe(plannerRecommendationDigest);

    const proof = JSON.parse(
      await readFile(
        path.join(
          testHarness.cwd,
          ".openfactory",
          "intake",
          started.intake.id,
          "finalization.json",
        ),
        "utf8",
      ),
    ) as { briefDigest: string; recommendationDigest: string };
    expect(proof).toEqual({
      schemaVersion: 1,
      requestId: "strict-ready-paraphrased-acceptance",
      nonce: started.intake.buildNow!.nonce,
      briefDigest: createHash("sha256").update(finalBrief).digest("hex"),
      recommendationDigest: plannerRecommendationDigest,
    });
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
    const launchInput = (testHarness.launch.mock.calls[0] as unknown as [{ goal: string }])[0];
    expect(launchInput.goal).toBe(finalBrief);
  });

  test("deduplicates an active request, blocks mutations, and carries staged documents", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const testHarness = await harness({
      wait: async (state) => {
        await waiting;
        await writeFinalization(testHarness.cwd, state);
      },
    });
    const source = path.join(testHarness.cwd, "notes.md");
    await writeFile(source, "Keep the user's exact task wording.");
    const captured = await testHarness.service.capture(
      {
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        documents: [{ fileName: "notes.md", sourcePath: source }],
      },
      testHarness.host,
    );
    const revision = captured.intake!.revision;
    const request = {
      requestId: "build-existing",
      cwd: testHarness.cwd,
      intakeId: testHarness.prepared.id,
      expectedRevision: revision,
    };
    const first = await testHarness.service.buildNow(request, testHarness.host);
    const duplicate = await testHarness.service.buildNow(request, testHarness.host);
    expect(first.buildNowActive).toBe(true);
    expect(duplicate.buildNowActive).toBe(true);
    await expect(
      testHarness.service.capture(
        { cwd: testHarness.cwd, intakeId: testHarness.prepared.id, documents: [] },
        testHarness.host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_build_now_active" });
    await expect(
      testHarness.service.review(testHarness.cwd, testHarness.prepared.id, testHarness.host),
    ).resolves.toMatchObject({ ok: false, code: "intake_build_now_active" });
    expect(testHarness.send).toHaveBeenCalledTimes(1);
    release();
    const started = await waitForPhase(testHarness, "started");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
    if (started.intake?.schemaVersion !== 2 || !started.intake.review) {
      throw new Error("Expected a started reviewed intake");
    }
    const document = captured.intake!.stagedDocuments[0]!;
    const finalBrief = await readFile(
      path.join(testHarness.cwd, testHarness.prepared.briefPath),
      "utf8",
    );
    expect(finalBrief).toBe(started.intake.review.briefText);
    expect(finalBrief).toContain(`\`${document.relativePath}\``);
    expect(finalBrief).toContain(`SHA-256 \`${document.sha256}\``);
    expect(finalBrief.match(/factory:attached-requirement-files:start/g)).toHaveLength(1);
    const proof = JSON.parse(
      await readFile(
        path.join(
          testHarness.cwd,
          ".openfactory",
          "intake",
          started.intake.id,
          "finalization.json",
        ),
        "utf8",
      ),
    ) as { briefDigest: string };
    expect(proof.briefDigest).toBe(createHash("sha256").update(finalBrief).digest("hex"));
    const launchInput = (testHarness.launch.mock.calls[0] as unknown as [{ goal: string }])[0];
    expect(launchInput).toMatchObject({ goal: finalBrief });
    const launchOptions = (
      testHarness.launch.mock.calls[0] as unknown as [unknown, unknown, FactoryLaunchOptions]
    )[2];
    expect(launchOptions).toMatchObject({
      attachments: [{ fileName: "notes.md", sourcePath: expect.stringContaining("/uploads/") }],
    });
  });

  test("does not augment or rewrite a bad planner proof", async () => {
    let plannerBriefBytes = "";
    let plannerProofBytes = "";
    const testHarness = await harness({
      wait: async (state) => {
        await writeFinalization(testHarness.cwd, state, "stale-before-provenance");
        plannerBriefBytes = await readFile(path.join(testHarness.cwd, state.briefPath), "utf8");
        plannerProofBytes = await readFile(
          path.join(testHarness.cwd, ".openfactory", "intake", state.id, "finalization.json"),
          "utf8",
        );
      },
    });
    const source = path.join(testHarness.cwd, "notes.md");
    await writeFile(source, "Captured requirements.");
    const captured = await testHarness.service.capture(
      {
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        documents: [{ fileName: "notes.md", sourcePath: source }],
      },
      testHarness.host,
    );

    await testHarness.service.buildNow(
      {
        requestId: "bad-proof-before-provenance",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: captured.intake!.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "failed");

    expect(await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8")).toBe(
      plannerBriefBytes,
    );
    const proofPath = path.join(
      testHarness.cwd,
      ".openfactory",
      "intake",
      testHarness.prepared.id,
      "finalization.json",
    );
    const proofBytes = await readFile(proofPath, "utf8");
    expect(proofBytes).toBe(plannerProofBytes);
    expect(JSON.parse(proofBytes)).toMatchObject({ nonce: "stale-before-provenance" });
    expect(proofBytes).not.toContain("factory:attached-requirement-files");
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("validates planner proof before sealing exact constraints into the final handoff", async () => {
    const exact = "Preserve Cadence. Redesign is out of scope. Persist after reload.";
    const testHarness = await harness({
      shortGoal: `Add a task note. Include these exact constraints: ${exact}`,
    });

    await testHarness.service.buildNow(
      {
        requestId: "exact-constraints-proof-order",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    const started = await waitForPhase(testHarness, "started");
    if (started.intake?.schemaVersion !== 2 || !started.intake.review) {
      throw new Error("Expected started reviewed intake");
    }
    const finalBrief = started.intake.review.briefText;
    expect(finalBrief).toContain("### Exact constraints (verbatim)");
    expect(finalBrief).toContain(exact);
    const proof = JSON.parse(
      await readFile(
        path.join(
          testHarness.cwd,
          ".openfactory",
          "intake",
          started.intake.id,
          "finalization.json",
        ),
        "utf8",
      ),
    ) as { briefDigest: string };
    expect(proof.briefDigest).toBe(createHash("sha256").update(finalBrief).digest("hex"));
    expect((testHarness.launch.mock.calls[0] as unknown as [{ goal: string }])[0].goal).toBe(
      finalBrief,
    );
  });

  test("does not seal exact constraints when the original planner proof is stale", async () => {
    let plannerBriefBytes = "";
    const testHarness = await harness({
      shortGoal:
        "Add a task note. Include these exact constraints: Preserve Cadence. Redesign is out of scope.",
      wait: async (state) => {
        await writeFinalization(testHarness.cwd, state, "stale-exact-constraints-proof");
        plannerBriefBytes = await readFile(path.join(testHarness.cwd, state.briefPath), "utf8");
      },
    });

    await testHarness.service.buildNow(
      {
        requestId: "stale-exact-constraints-proof-order",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "failed");

    const finalBytes = await readFile(
      path.join(testHarness.cwd, testHarness.prepared.briefPath),
      "utf8",
    );
    expect(finalBytes).toBe(plannerBriefBytes);
    expect(finalBytes).not.toContain("factory:exact-constraints:start");
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("does not augment a planner brief when its proof is missing", async () => {
    const testHarness = await harness({
      wait: async (state) => {
        await writeFile(path.join(testHarness.cwd, state.briefPath), BRIEF);
        await writeFile(path.join(testHarness.cwd, state.recommendationPath), JSON.stringify(TEAM));
      },
    });
    const source = path.join(testHarness.cwd, "missing-proof-notes.md");
    await writeFile(source, "Captured requirements.");
    const captured = await testHarness.service.capture(
      {
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        documents: [{ fileName: "missing-proof-notes.md", sourcePath: source }],
      },
      testHarness.host,
    );

    await testHarness.service.buildNow(
      {
        requestId: "missing-proof-before-provenance",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: captured.intake!.revision,
      },
      testHarness.host,
    );
    const failed = await waitForPhase(testHarness, "failed");

    expect(failed).toMatchObject({
      intake: { buildNow: { code: "intake_build_now_proof_missing" } },
    });
    expect(await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8")).toBe(
      BRIEF,
    );
    await expect(
      readFile(
        path.join(
          testHarness.cwd,
          ".openfactory",
          "intake",
          testHarness.prepared.id,
          "finalization.json",
        ),
        "utf8",
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("adds intent and provenance before writing a repaired handoff proof", async () => {
    const testHarness = await harness({
      wait: async (state) => {
        await writeFile(path.join(testHarness.cwd, state.briefPath), BRIEF);
        await writeFile(path.join(testHarness.cwd, state.recommendationPath), "not valid JSON");
      },
    });
    const source = path.join(testHarness.cwd, "category-notes.md");
    await writeFile(source, "Category research.");
    const captured = await testHarness.service.capture(
      {
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        documents: [{ fileName: "category-notes.md", sourcePath: source }],
      },
      testHarness.host,
    );

    await testHarness.service.buildNow(
      {
        requestId: "repaired-proof-with-provenance",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: captured.intake!.revision,
      },
      testHarness.host,
    );
    const started = await waitForPhase(testHarness, "started");
    if (started.intake?.schemaVersion !== 2 || !started.intake.review) {
      throw new Error("Expected repaired reviewed intake");
    }
    const finalBrief = started.intake.review.briefText;
    expect(finalBrief).toContain(captured.intake!.stagedDocuments[0]!.relativePath);
    expect(finalBrief).toContain(TEAM.intent.originalGoal);
    const proof = JSON.parse(
      await readFile(
        path.join(
          testHarness.cwd,
          ".openfactory",
          "intake",
          started.intake.id,
          "finalization.json",
        ),
        "utf8",
      ),
    ) as { briefDigest: string };
    expect(proof.briefDigest).toBe(createHash("sha256").update(finalBrief).digest("hex"));
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("fails a stale proof, reports an inactive restart state, then retries with a fresh nonce", async () => {
    let firstNonce = "";
    const testHarness = await harness({
      wait: async (state, call) => {
        if (call === 1) {
          firstNonce = state.buildNow!.nonce;
          await writeFinalization(testHarness.cwd, state, "stale-nonce");
        } else {
          expect(state.buildNow!.nonce).not.toBe(firstNonce);
          await writeFinalization(testHarness.cwd, state);
        }
      },
    });
    const request = {
      requestId: "retry-build",
      cwd: testHarness.cwd,
      intakeId: testHarness.prepared.id,
      expectedRevision: testHarness.prepared.revision,
    };
    await testHarness.service.buildNow(request, testHarness.host);
    const failed = await waitForPhase(testHarness, "failed");
    expect(failed).toMatchObject({ buildNowActive: false, intake: { status: "planning" } });
    await testHarness.service.buildNow(request, testHarness.host);
    await waitForPhase(testHarness, "started");
    expect(testHarness.send).toHaveBeenCalledTimes(2);
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("retries a failed Just build after the planner is closed", async () => {
    const diag: string[] = [];
    let created = 0;
    const testHarness = await harness({
      logDiag: (line) => diag.push(line),
      plannerStatus: async (id) => (id === "agent_planner" ? "closed" : "idle"),
      createPlanner: async () => {
        created += 1;
        return { id: created === 1 ? "agent_planner" : "agent_planner_retry" };
      },
      wait: async (state, call) => {
        if (call === 1) {
          await writeFinalization(testHarness.cwd, state, "stale-nonce");
        } else {
          await writeFinalization(testHarness.cwd, state);
        }
      },
    });
    const request = {
      requestId: "retry-closed-planner",
      cwd: testHarness.cwd,
      intakeId: testHarness.prepared.id,
      expectedRevision: testHarness.prepared.revision,
    };
    await testHarness.service.buildNow(request, testHarness.host);
    await waitForPhase(testHarness, "failed");
    await testHarness.service.buildNow(request, testHarness.host);
    await waitForPhase(testHarness, "started");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
    expect(diag.some((line) => line.includes("factory.diag") && line.includes("build_now"))).toBe(
      true,
    );
  });

  test("rejects a cross-workspace planner before sending the finalizer", async () => {
    const testHarness = await harness({ wrongWorkspace: true });
    await testHarness.service.buildNow(
      {
        requestId: "wrong-workspace",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "intake_planner_target_ambiguous" } },
    });
    expect(testHarness.send).not.toHaveBeenCalled();
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("fails closed when the required Checker cannot be formed", async () => {
    const testHarness = await harness({
      validation: {
        valid: false,
        runnable: false,
        resolvedPackId: "app-maker-checker.v1",
        issues: [
          {
            severity: "error",
            code: "required_checker_unavailable",
            message: "The required Checker is unavailable.",
          },
        ],
      },
    });
    await testHarness.service.buildNow(
      {
        requestId: "checker-unavailable",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "required_checker_unavailable" } },
    });
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("a recreated service resumes a durable starting receipt through the same launch checkpoint", async () => {
    const stalledLaunch = new Promise<never>(() => undefined);
    const testHarness = await harness();
    testHarness.launch.mockImplementationOnce(async () => await stalledLaunch);
    const request = {
      requestId: "restart-starting",
      cwd: testHarness.cwd,
      intakeId: testHarness.prepared.id,
      expectedRevision: testHarness.prepared.revision,
    };
    await testHarness.service.buildNow(request, testHarness.host);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await testHarness.persistence.loadCurrent(testHarness.cwd);
      if (current?.schemaVersion === 2 && current.buildNow?.phase === "starting") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const starting = await testHarness.persistence.loadCurrent(testHarness.cwd);
    expect(starting).toMatchObject({ buildNow: { phase: "starting" }, status: "starting" });

    const restarted = createFactoryIntakeService(testHarness.dependencies);
    await restarted.buildNow(request, testHarness.host);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await restarted.get(testHarness.cwd, testHarness.host);
      if (current.intake?.status === "started") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await expect(restarted.get(testHarness.cwd, testHarness.host)).resolves.toMatchObject({
      intake: { status: "started", factoryId: "factory_buildnow" },
      buildNowActive: false,
    });
    expect(testHarness.launch).toHaveBeenCalledTimes(2);
    const resumedInput = (
      testHarness.launch.mock.calls[1] as unknown as [{ requestId: string }]
    )[0];
    expect(resumedInput).toMatchObject({
      requestId: expect.stringContaining("intake-build-now-"),
    });
  });

  test("converts leftover planner questions into labeled assumptions and starts", async () => {
    const testHarness = await harness({
      wait: async (state, call) => {
        if (call === 1) {
          await writeFile(
            path.join(testHarness.cwd, state.recommendationPath),
            JSON.stringify({
              schemaVersion: 1,
              status: "needs_input",
              openQuestions: ["Who will use this?", "Where does the data come from?"],
            }),
          );
          return;
        }
        await writeFinalization(testHarness.cwd, state);
      },
    });
    await testHarness.service.buildNow(
      {
        requestId: "convert-questions",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    expect(testHarness.send).toHaveBeenCalledTimes(2);
    const first = testHarness.send.mock.calls[0] as unknown as [string, { messageId: string }];
    const second = testHarness.send.mock.calls[1] as unknown as [string, { messageId: string }];
    expect(second[1].messageId).not.toBe(first[1].messageId);
    expect(second[0]).toContain("Who will use this?");
    expect(second[0]).toContain("labeled assumption");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("fails Just build when leftover questions remain after the assumption turn", async () => {
    const testHarness = await harness({
      wait: async (state) => {
        await writeFile(
          path.join(testHarness.cwd, state.recommendationPath),
          JSON.stringify({
            schemaVersion: 1,
            status: "needs_input",
            openQuestions: ["Who will use this?"],
          }),
        );
      },
    });
    await testHarness.service.buildNow(
      {
        requestId: "unresolved-questions",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "intake_build_now_incomplete" } },
    });
    expect(testHarness.send).toHaveBeenCalledTimes(2);
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("does not start from a ready team while the brief still has an open question", async () => {
    const incompleteBrief = `# Factory brief

## Outcome

Build a local task list.

## Open questions

Which visual direction should the product use?

## Acceptance criteria

To finalize after remaining requirements are resolved.`;
    const team = JSON.stringify(TEAM);
    const testHarness = await harness({
      wait: async (state) => {
        await writeFile(path.join(testHarness.cwd, state.briefPath), incompleteBrief);
        await writeFile(path.join(testHarness.cwd, state.recommendationPath), team);
      },
    });

    await testHarness.service.buildNow(
      {
        requestId: "ready-team-incomplete-brief",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );

    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "intake_build_now_incomplete" } },
    });
    expect(await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8")).toBe(
      incompleteBrief,
    );
    expect(
      await readFile(path.join(testHarness.cwd, testHarness.prepared.recommendationPath), "utf8"),
    ).toBe(team);
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("does not start a triggered new product from an unstructured design decision", async () => {
    const team = JSON.stringify(TEAM);
    const testHarness = await harness({
      shortGoal: DESIGN_DECISION_TRIGGER,
      wait: async (state) =>
        writeFinalization(
          testHarness.cwd,
          state,
          state.buildNow!.nonce,
          RETAINED_UNSTRUCTURED_DESIGN,
        ),
    });

    await testHarness.service.buildNow(
      {
        requestId: "unstructured-design-decision",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );

    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: {
        status: "planning",
        review: null,
        buildNow: {
          phase: "failed",
          code: "intake_build_now_incomplete",
          message: expect.stringContaining("Direction A:"),
        },
      },
    });
    expect(await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8")).toBe(
      RETAINED_UNSTRUCTURED_DESIGN,
    );
    expect(
      await readFile(path.join(testHarness.cwd, testHarness.prepared.recommendationPath), "utf8"),
    ).toBe(team);
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("starts a triggered new product from a complete structured design decision", async () => {
    const testHarness = await harness({
      shortGoal: DESIGN_DECISION_TRIGGER,
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, STRUCTURED_DESIGN_BRIEF),
    });

    await testHarness.service.buildNow(
      {
        requestId: "structured-design-decision",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );

    await expect(waitForPhase(testHarness, "started")).resolves.toMatchObject({
      intake: { status: "started" },
    });
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("does not build or rewrite an old structured decision without fixed axes", async () => {
    const team = JSON.stringify(TEAM);
    const oldStructuredBrief = STRUCTURED_DESIGN_BRIEF.replace(/^System axis [12]:.*\n?/gm, "");
    const testHarness = await harness({
      shortGoal: DESIGN_DECISION_TRIGGER,
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, oldStructuredBrief),
    });

    await testHarness.service.buildNow(
      {
        requestId: "structured-design-without-fixed-axes",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );

    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: {
        status: "planning",
        review: null,
        buildNow: {
          phase: "failed",
          code: "intake_build_now_incomplete",
          message: expect.stringContaining("System axis 1:"),
        },
      },
    });
    expect(await readFile(path.join(testHarness.cwd, testHarness.prepared.briefPath), "utf8")).toBe(
      oldStructuredBrief,
    );
    expect(
      await readFile(path.join(testHarness.cwd, testHarness.prepared.recommendationPath), "utf8"),
    ).toBe(team);
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("Just build accepts markdown-wrapped copies of the intent contract", async () => {
    const wrapped = BRIEF.replace(
      "A user can add a local task.",
      "`A user` can add a local task.",
    ).replace("Adding a task shows it in the list.", "Adding a task shows it in the `list`.");
    const testHarness = await harness({
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, wrapped),
    });
    await testHarness.service.buildNow(
      {
        requestId: "markdown-intent",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("Just build accepts an OpenCode-style brief that uses h1 section headings", async () => {
    const openCodeBrief = BRIEF.replace(/^## /gm, "# ");
    const testHarness = await harness({
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, openCodeBrief),
    });
    await testHarness.service.buildNow(
      {
        requestId: "opencode-h1-brief",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("rejects extra authority hidden beside the exact local-only delivery sentence", async () => {
    const unsafe = BRIEF.replace(
      "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.",
      "Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.\n\nUpload telemetry to a hosted service.",
    );
    const testHarness = await harness({
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, unsafe),
    });
    await testHarness.service.buildNow(
      {
        requestId: "unsafe-authority",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "intake_build_now_authority_unsafe" } },
    });
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("rejects a fake existing-project design-system path", async () => {
    const fakeDesign = BRIEF.replace(
      "Assumption: a clear compact layout with accessible contrast.",
      "Preserve fake/design/system.md.",
    );
    const testHarness = await harness({
      projectKind: "existing",
      wait: async (state) =>
        writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, fakeDesign),
    });
    // An existing product: a folder with source in it, where a design system could live.
    await writeFile(path.join(testHarness.cwd, "index.html"), "<main></main>");
    await testHarness.service.buildNow(
      {
        requestId: "fake-design-path",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "intake_design_target_ambiguous" } },
    });
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("accepts a backtick-quoted root design file on an existing project", async () => {
    const withRootDesign = BRIEF.replace(
      "Assumption: a clear compact layout with accessible contrast.",
      "Established design system found in `./tokens.css`.",
    );
    const testHarness = await harness({
      projectKind: "existing",
      wait: async (state) => {
        await writeFile(path.join(testHarness.cwd, "tokens.css"), ":root { --ink: #2a1208; }\n");
        await writeFinalization(testHarness.cwd, state, state.buildNow!.nonce, withRootDesign);
      },
    });
    await testHarness.service.buildNow(
      {
        requestId: "root-design-path",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
  });

  test("rejects a catalog workflow that pins Maker and Checker to the same class", async () => {
    const catalogTemplate = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "same-provider.v1",
      revision: 3,
      target: "new_workspace" as const,
      defaultModelChoice: { mode: "require" as const, binding: "codex/gpt-5.4" as const },
    };
    const testHarness = await harness({ catalogTemplate, enforceActualIndependence: true });
    await testHarness.service.buildNow(
      {
        requestId: "same-class-review",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await expect(waitForPhase(testHarness, "failed")).resolves.toMatchObject({
      intake: { buildNow: { code: "required_checker_unavailable" } },
    });
    expect(testHarness.launch).not.toHaveBeenCalled();
  });

  test("builds the frozen catalog snapshot without replacing it with the recommendation", async () => {
    const catalogTemplate = {
      ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
      id: "catalog-selected.v1",
      revision: 4,
      name: "Selected catalog workflow",
      target: "new_workspace" as const,
    };
    const testHarness = await harness({ catalogTemplate });
    catalogTemplate.name = "Changed after prepare";
    await testHarness.service.buildNow(
      {
        requestId: "catalog-build",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    const launchedInput = (
      testHarness.launch.mock.calls[0] as unknown as [
        { template: { id: string; revision: number; name: string } },
      ]
    )[0];
    expect(launchedInput.template).toMatchObject({
      id: "catalog-selected.v1",
      revision: 4,
      name: "Selected catalog workflow",
    });
    const launchOptions = (
      testHarness.launch.mock.calls[0] as unknown as [unknown, unknown, FactoryLaunchOptions]
    )[2];
    expect(launchOptions.executionStrategy).toBeUndefined();
  });

  test("Just build recovers a 34-character Checker id instead of looping planners", async () => {
    const team = {
      ...TEAM,
      checkers: [
        {
          id: "spec_content_accessibility_checker",
          name: "Spec, Content & Accessibility Checker",
          responsibility: TEAM.checkers[0]!.responsibility,
        },
      ],
    };
    const testHarness = await harness({
      wait: async (state) => {
        const teamText = JSON.stringify(team);
        await writeFile(path.join(testHarness.cwd, state.briefPath), BRIEF);
        await writeFile(path.join(testHarness.cwd, state.recommendationPath), teamText);
        await writeFile(
          path.join(testHarness.cwd, ".openfactory", "intake", state.id, "finalization.json"),
          JSON.stringify({
            schemaVersion: 1,
            requestId: state.buildNow!.requestId,
            nonce: state.buildNow!.nonce,
            briefDigest: createHash("sha256").update(BRIEF.trim()).digest("hex"),
            recommendationDigest: createHash("sha256").update(teamText).digest("hex"),
          }),
        );
      },
    });
    await testHarness.service.buildNow(
      {
        requestId: "recover-checker-id",
        cwd: testHarness.cwd,
        intakeId: testHarness.prepared.id,
        expectedRevision: testHarness.prepared.revision,
      },
      testHarness.host,
    );
    await waitForPhase(testHarness, "started");
    expect(testHarness.send).toHaveBeenCalledTimes(1);
    expect(testHarness.launch).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(
        await readFile(path.join(testHarness.cwd, testHarness.prepared.recommendationPath), "utf8"),
      ),
    ).toMatchObject({
      checkers: [{ id: "spec_content_accessibility_checker" }],
    });
  });
});
