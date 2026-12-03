import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import { describe, expect, test, vi } from "vitest";
import { providerPreflightApi } from "../test-fixtures/provider-preflight-api";
import type {
  FactoryLaunchInput,
  FactoryLaunchOptions,
  FactoryLaunchResult,
} from "../factory-launch.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import type { FactoryTemplateStore } from "../templates/store.server";
import type { FactoryTemplateV1, FactoryTemplateValidation } from "../templates/template.shared";
import {
  FactoryIntakeStateSchema,
  factoryIntakeExecutionStrategySelectRpc,
  factoryIntakeTemplateSelectRpc,
  type FactoryIntakeState,
} from "./contracts.shared";
import type { FactoryIntakePersistence } from "./persistence.server";
import { createFactoryIntakeService } from "./service.server";
import type { FactoryReadyTeamRecommendationV1 } from "./team-recommendation.shared";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

let providerEntries = [
  { provider: "codex", status: "ready" as const, models: [{ id: "gpt-5.4", isDefault: true }] },
  { provider: "claude", status: "ready" as const, models: [{ id: "opus", isDefault: true }] },
];
const host = providerPreflightApi({
  providers: {
    snapshot: async () => ({ entries: providerEntries }),
    listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
  },
}) as openKalsApi;

const READY_TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "A small team covers the core journey and its independent check.",
  makers: [
    { id: "journey", name: "Journey Maker", responsibility: "Build the approved user journey." },
  ],
  checkers: [
    {
      id: "checker",
      name: "Journey Checker",
      responsibility: "Run the approved checks independently.",
    },
  ],
  intent: {
    revision: 1,
    originalGoal: "Build a reading-log experience.",
    outcomes: [
      {
        id: "reading-log",
        statement: "A reader can record a finished book.",
        observableEvidence: "The saved book appears in the reading log.",
      },
    ],
  },
};

function customTemplate(overrides: Partial<FactoryTemplateV1> = {}): FactoryTemplateV1 {
  return {
    ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
    id: "qa-reading-log.v1",
    revision: 3,
    name: "QA Reading Log",
    origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
    ...overrides,
  };
}

function validTemplate(): FactoryTemplateValidation {
  return { valid: true, runnable: true, resolvedPackId: "app-maker-checker.v1", issues: [] };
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
    plannerStatus?: string;
    templates?: FactoryTemplateV1[];
    validation?: FactoryTemplateValidation;
    validationError?: Error;
  } = {},
) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-template-selection-"));
  const persistence = memoryPersistence();
  const templates = options.templates ?? [customTemplate()];
  let plannerStatus = options.plannerStatus ?? "idle";
  const templateStore: Pick<FactoryTemplateStore, "get"> = {
    get: vi.fn(async (id) => templates.find((template) => template.id === id) ?? null),
  };
  const validateTemplate = vi.fn(async () => {
    if (options.validationError) throw options.validationError;
    return options.validation ?? validTemplate();
  });
  const launch = vi.fn(
    async (
      _input: FactoryLaunchInput,
      _openkals: openKalsApi,
      _options?: FactoryLaunchOptions,
    ): Promise<FactoryLaunchResult> => ({
      ok: true,
      code: null,
      message: null,
      workspaceId: "wks_template_selection",
      cwd,
      name: "Template selection QA",
      snapshot: { factoryId: "factory_templateselection", revision: 1 } as never,
    }),
  );
  const createPlanner = vi.fn(async () => ({ id: "agent_template_planner" }));
  const service = createFactoryIntakeService({
    launcher: { launch } as never,
    persistence,
    prepareProject: vi.fn(async () => ({
      workspaceId: "wks_template_selection",
      cwd,
      name: "Template selection QA",
    })),
    createPlanner,
    plannerStatus: async () => plannerStatus,
    templateStore,
    validateTemplate,
    now: () => new Date("2026-09-06T12:00:00.000Z"),
  });
  return {
    cwd,
    persistence,
    launch,
    service,
    templates,
    templateStore,
    validateTemplate,
    setPlannerStatus: (next: string) => {
      plannerStatus = next;
    },
  };
}

async function prepareReviewed(
  testFixture: Awaited<ReturnType<typeof fixture>>,
  team: FactoryReadyTeamRecommendationV1 = READY_TEAM,
) {
  const prepared = await testFixture.service.prepare(
    {
      requestId: "template-selection-prepare",
      title: "Template selection QA",
      project: { kind: "new", name: "template-selection-qa", parentDirectory: testFixture.cwd },
    },
    host,
  );
  expect(prepared.ok).toBe(true);
  const intake = prepared.intake!;
  if (intake.schemaVersion !== 2) throw new Error("Expected requirements intake");
  await writeFile(
    path.join(testFixture.cwd, intake.briefPath),
    "# Factory brief\n\n## Outcome\n\nBuild a reading-log experience.\n\n## Acceptance criteria\n\nA reader can record a finished book. The saved book appears in the reading log.\n",
  );
  await writeFile(
    path.join(testFixture.cwd, intake.recommendationPath),
    `${JSON.stringify(team)}\n`,
  );
  const reviewed = await testFixture.service.review(intake.cwd, intake.id, host);
  expect(reviewed.ok, reviewed.message ?? "review failed").toBe(true);
  expect(reviewed.intake?.schemaVersion).toBe(2);
  return reviewed.intake as Extract<FactoryIntakeState, { schemaVersion: 2 }>;
}

function executionStrategyInput(
  state: Extract<FactoryIntakeState, { schemaVersion: 2 }>,
  requestId: string,
  requestedWriterConcurrency: 2 | 3,
) {
  return {
    requestId,
    cwd: state.cwd,
    intakeId: state.id,
    expectedRevision: state.revision,
    strategy: { kind: "parallel_modules" as const, requestedWriterConcurrency },
  };
}

function selectInput(
  state: Extract<FactoryIntakeState, { schemaVersion: 2 }>,
  requestId: string,
  selection: { kind: "recommended" } | { kind: "catalog"; template: FactoryTemplateV1 },
  expectedRevision = state.revision,
) {
  return { requestId, cwd: state.cwd, intakeId: state.id, expectedRevision, selection };
}

function requirementsState(value: FactoryIntakeState | null | undefined) {
  if (!value || value.schemaVersion !== 2) throw new Error("Expected requirements intake state");
  return value;
}

function approvalInput(state: Extract<FactoryIntakeState, { schemaVersion: 2 }>) {
  const review = state.review!;
  return {
    schemaVersion: 2 as const,
    cwd: state.cwd,
    intakeId: state.id,
    expectedRevision: state.revision,
    briefDigest: review.briefDigest,
    recommendationDigest: review.recommendationDigest,
    templateDigest: review.templateDigest,
  };
}

async function persisted(
  testFixture: Awaited<ReturnType<typeof fixture>>,
  state: FactoryIntakeState,
) {
  return (await testFixture.persistence.load(state.cwd, state.id))!;
}

describe("Factory intake template selection", () => {
  test("a complete provider-default change invalidates the reviewed launch", async () => {
    const testFixture = await fixture();
    const reviewed = await prepareReviewed(testFixture);
    expect(reviewed.review?.providerSelection?.automaticDefaults).toContain("codex/gpt-5.4");
    providerEntries = [
      { provider: "codex", status: "ready", models: [{ id: "gpt-5.5", isDefault: true }] },
      { provider: "claude", status: "ready", models: [{ id: "opus", isDefault: true }] },
    ];
    try {
      const result = await testFixture.service.approve(approvalInput(reviewed), host);
      expect(result).toMatchObject({ ok: false, code: "intake_provider_defaults_changed" });
      expect(testFixture.launch).not.toHaveBeenCalled();
    } finally {
      providerEntries = [
        {
          provider: "codex",
          status: "ready",
          models: [{ id: "gpt-5.4", isDefault: true }],
        },
        { provider: "claude", status: "ready", models: [{ id: "opus", isDefault: true }] },
      ];
    }
  });
  test("binds a reviewed parallel request into the recommendation digest without changing the app template", async () => {
    const testFixture = await fixture();
    const reviewed = await prepareReviewed(testFixture);
    const selected = await testFixture.service.selectExecutionStrategy(
      executionStrategyInput(reviewed, "parallel-three", 3),
      host,
    );

    expect(selected.ok).toBe(true);
    const next = requirementsState(selected.intake);
    expect(next.executionStrategySelection).toMatchObject({
      strategy: { kind: "parallel_modules", requestedWriterConcurrency: 3 },
      appliedRevision: reviewed.revision + 1,
    });
    expect(next.review?.recommendation.executionStrategy).toEqual({
      kind: "parallel_modules",
      requestedWriterConcurrency: 3,
    });
    expect(next.review?.recommendationDigest).not.toBe(reviewed.review?.recommendationDigest);
    expect(next.review?.template.executionProfile).toBe("app-maker-checker.v1");
    expect(selected.executionStrategyCapability).toMatchObject({
      supported: true,
      code: "supported",
      maxWriterConcurrency: 3,
    });
    expect(() => factoryIntakeExecutionStrategySelectRpc.output.parse(selected)).not.toThrow();

    const started = await testFixture.service.approve(approvalInput(next), host);
    expect(started.ok).toBe(true);
    expect(testFixture.launch.mock.calls[0]![2]).toMatchObject({
      executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 3 },
    });
  });

  test("uses the recommended template by default", async () => {
    const testFixture = await fixture();
    const reviewed = await prepareReviewed(testFixture);
    expect(reviewed.templateSelection).toBeUndefined();
    expect(reviewed.review?.templateSource).toEqual({ kind: "recommended" });
    expect(() => FactoryIntakeStateSchema.parse(reviewed)).not.toThrow();
  });

  test.each([
    ["builtin", APP_MAKER_CHECKER_TEMPLATE],
    ["saved", customTemplate()],
  ])(
    "selects an exact compatible %s template without changing intake identity",
    async (_kind, template) => {
      const testFixture = await fixture({ templates: [APP_MAKER_CHECKER_TEMPLATE, template] });
      const reviewed = await prepareReviewed(testFixture);
      const selected = await testFixture.service.selectTemplate(
        selectInput(reviewed, `select-${_kind}`, { kind: "catalog", template }),
        host,
      );
      expect(selected.ok).toBe(true);
      const selectedState = requirementsState(selected.intake);
      expect(selectedState.workspaceId).toBe(reviewed.workspaceId);
      expect(selectedState.plannerAgentId).toBe(reviewed.plannerAgentId);
      expect(selectedState.briefPath).toBe(reviewed.briefPath);
      expect(selectedState.templateSelection).toMatchObject({
        kind: "catalog",
        template: { id: template.id, revision: template.revision },
        appliedRevision: reviewed.revision + 1,
      });
      expect(selectedState.templateSelection?.kind).toBe("catalog");
      if (selectedState.templateSelection?.kind !== "catalog") throw new Error("catalog expected");
      expect(selectedState.review?.template).toEqual(selectedState.templateSelection.template);
      expect(selectedState.review?.templateSource).toEqual({
        kind: "catalog",
        templateId: template.id,
        revision: template.revision,
      });
      expect(factoryIntakeTemplateSelectRpc.output.parse(selected)).toBeTruthy();
    },
  );

  test("starts with the selected template, not the recommended one", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const selected = await testFixture.service.selectTemplate(
      selectInput(reviewed, "select-for-start", { kind: "catalog", template }),
      host,
    );
    const started = await testFixture.service.approve(
      approvalInput(selected.intake as Extract<FactoryIntakeState, { schemaVersion: 2 }>),
      host,
    );
    expect(started.ok).toBe(true);
    expect(testFixture.launch).toHaveBeenCalledTimes(1);
    expect(testFixture.launch.mock.calls[0]![0].template).toEqual(
      requirementsState(selected.intake).review?.template,
    );
    expect(testFixture.launch.mock.calls[0]![2]?.executionStrategy).toBeUndefined();
  });

  test("makes an old approval stale after template selection", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const oldApproval = approvalInput(reviewed);
    const selected = await testFixture.service.selectTemplate(
      selectInput(reviewed, "select-after-review", { kind: "catalog", template }),
      host,
    );
    expect(selected.ok).toBe(true);
    const stale = await testFixture.service.approve(oldApproval, host);
    expect(stale.ok).toBe(false);
    expect(testFixture.launch).not.toHaveBeenCalled();
  });

  test("preserves the selected choice through capture and re-review", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const selected = await testFixture.service.selectTemplate(
      selectInput(reviewed, "select-before-capture", { kind: "catalog", template }),
      host,
    );
    const beforeCapture = selected.intake as Extract<FactoryIntakeState, { schemaVersion: 2 }>;
    const captured = await testFixture.service.capture(
      { cwd: beforeCapture.cwd, intakeId: beforeCapture.id, documents: [] },
      host,
    );
    expect(captured.ok).toBe(true);
    const reReviewed = await testFixture.service.review(beforeCapture.cwd, beforeCapture.id, host);
    const reReviewedState = requirementsState(reReviewed.intake);
    expect(reReviewedState.templateSelection).toMatchObject({
      kind: "catalog",
      template: { id: template.id, revision: template.revision },
    });
    expect(reReviewedState.templateSelection?.kind).toBe("catalog");
    if (reReviewedState.templateSelection?.kind !== "catalog") throw new Error("catalog expected");
    expect(reReviewedState.review?.template).toEqual(reReviewedState.templateSelection.template);
    expect(reReviewedState.workspaceId).toBe(beforeCapture.workspaceId);
    expect(reReviewedState.plannerAgentId).toBe(beforeCapture.plannerAgentId);
  });

  test("restores the recommended template explicitly", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const selected = await testFixture.service.selectTemplate(
      selectInput(reviewed, "select-then-restore", { kind: "catalog", template }),
      host,
    );
    const selectedState = requirementsState(selected.intake);
    const restored = await testFixture.service.selectTemplate(
      selectInput(selectedState, "restore-recommended", { kind: "recommended" }),
      host,
    );
    expect(restored.ok).toBe(true);
    const restoredState = requirementsState(restored.intake);
    expect(restoredState.templateSelection?.kind).toBe("recommended");
    expect(restoredState.review?.templateSource).toEqual({ kind: "recommended" });
  });

  test("replays the same selection request idempotently and rejects conflicting reuse", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const input = selectInput(reviewed, "same-selection-request", { kind: "catalog", template });
    const first = await testFixture.service.selectTemplate(input, host);
    const replay = await testFixture.service.selectTemplate(input, host);
    expect(replay.ok).toBe(true);
    expect(replay.intake?.revision).toBe(first.intake?.revision);
    const conflicting = await testFixture.service.selectTemplate(
      { ...input, selection: { kind: "recommended" } },
      host,
    );
    expect(conflicting.ok).toBe(false);
    expect(conflicting.code).toBe("intake_template_request_conflict");
    expect((await persisted(testFixture, first.intake!)).revision).toBe(first.intake?.revision);
  });

  test("rejects replay after later chat changed the reviewed revision", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    const input = selectInput(reviewed, "replay-after-chat", { kind: "catalog", template });
    const selected = await testFixture.service.selectTemplate(input, host);
    const state = selected.intake as Extract<FactoryIntakeState, { schemaVersion: 2 }>;
    await testFixture.service.capture({ cwd: state.cwd, intakeId: state.id, documents: [] }, host);
    const replay = await testFixture.service.selectTemplate(input, host);
    expect(replay.ok).toBe(false);
    expect(replay.code).toBe("intake_not_reviewed");
  });

  test.each([
    [
      "stale catalog",
      customTemplate({ revision: 4 }),
      [customTemplate({ revision: 3 })],
      undefined,
      undefined,
    ],
    ["missing catalog", customTemplate(), [], undefined, undefined],
    [
      "wrong target",
      customTemplate({ target: "pull_request" }),
      [customTemplate({ target: "pull_request" })],
      undefined,
      undefined,
    ],
    [
      "invalid template",
      customTemplate(),
      [customTemplate()],
      {
        valid: false,
        runnable: false,
        resolvedPackId: null,
        issues: [
          { severity: "error", code: "invalid_template", message: "Template is not runnable." },
        ],
      },
      undefined,
    ],
    [
      "host validation error",
      customTemplate(),
      [customTemplate()],
      undefined,
      new Error("host provider catalog unavailable"),
    ],
  ] as const)(
    "leaves state unchanged on %s",
    async (_label, requested, templates, validation, validationError) => {
      const testFixture = await fixture({
        templates: [...templates],
        validation: validation as FactoryTemplateValidation | undefined,
        validationError,
      });
      const reviewed = await prepareReviewed(testFixture);
      const before = await persisted(testFixture, reviewed);
      const result = await testFixture.service.selectTemplate(
        selectInput(reviewed, `reject-${_label}`, { kind: "catalog", template: requested }),
        host,
      );
      expect(result.ok).toBe(false);
      const after = await persisted(testFixture, reviewed);
      expect(after).toEqual(before);
      expect(testFixture.launch).not.toHaveBeenCalled();
    },
  );

  test("blocks template selection while the planner is busy and never launches", async () => {
    const template = customTemplate();
    const testFixture = await fixture({ templates: [template] });
    const reviewed = await prepareReviewed(testFixture);
    testFixture.setPlannerStatus("running");
    const result = await testFixture.service.selectTemplate(
      selectInput(reviewed, "busy-selection", { kind: "catalog", template }),
      host,
    );
    expect(result.ok).toBe(false);
    expect(testFixture.launch).not.toHaveBeenCalled();
  });

  test("starts from the frozen selected snapshot after the catalog changes", async () => {
    const selectedTemplate = customTemplate({ revision: 3 });
    const laterCatalogTemplate = customTemplate({ revision: 4, description: "Later catalog edit" });
    const testFixture = await fixture({ templates: [selectedTemplate] });
    const reviewed = await prepareReviewed(testFixture);
    const selected = await testFixture.service.selectTemplate(
      selectInput(reviewed, "freeze-template", { kind: "catalog", template: selectedTemplate }),
      host,
    );
    testFixture.templates.splice(0, 1, laterCatalogTemplate);
    const state = selected.intake as Extract<FactoryIntakeState, { schemaVersion: 2 }>;
    const started = await testFixture.service.approve(approvalInput(state), host);
    expect(started.ok).toBe(true);
    expect(testFixture.launch.mock.calls[0]![0].template).toEqual(state.review?.template);
  });
});
