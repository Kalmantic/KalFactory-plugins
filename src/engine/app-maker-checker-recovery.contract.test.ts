import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { appMakerCheckerPreset, softwarePrPreset } from "../assemblies/presets.shared";
import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";
import type { HealthyBinding } from "../formation/form-team.shared";
import type { ProviderModelRef } from "../ids.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type {
  StationExecutor,
  StationRunRequest,
  StationRunResult,
  SteerReceipt,
} from "../ports.shared";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
} from "../templates/catalog.shared";
import { compileFactoryTemplate } from "../templates/compiler.server";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { duplicateTemplateStation } from "../factory-template-editor.shared";
import { APP_MAKER_CHECKER_VERIFICATION_RELATIVE } from "../execution/app-maker-checker-verification.server";
import {
  prepareAppMakerCheckerRetryCheckpoint,
  prepareOptionalHostBrowserRetryCheckpoint,
} from "../execution/app-maker-checker-retry.server";
import { intentContractDigest } from "../execution/approved-intent.server";
import type { HostBrowserEvidenceStore } from "../execution/host-browser-evidence-store.server";
import { stampHostBrowserVerificationReview } from "../execution/host-browser-verification.server";
import { ensureBriefHasStagedDocumentProvenance } from "../intake/brief-provenance.shared";
import { stagedDocumentProvenanceExpectation } from "../intake/brief-provenance.server";
import { validateOptionalCheckpointHostBrowserEvidence } from "../factory-dispatch.server";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  nativeReviewEvents,
  type NativeCheckpoint,
} from "./native-engine.server";

const bindings: HealthyBinding[] = [
  { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
  { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
];

class ManualExecutor implements StationExecutor {
  readonly started: string[] = [];
  readonly requests = new Map<string, StationRunRequest>();
  private readonly waiters = new Map<string, Array<(result: StationRunResult) => void>>();
  private readonly listeners: Array<(stationId: string) => void> = [];

  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    return await new Promise<StationRunResult>((resolve) => {
      const finish = (result: StationRunResult) => {
        signal.removeEventListener("abort", onAbort);
        const pending = this.waiters.get(request.stationId) ?? [];
        this.waiters.set(
          request.stationId,
          pending.filter((candidate) => candidate !== finish),
        );
        resolve(result);
      };
      const onAbort = () => {
        finish({
          stationId: request.stationId,
          rawText: "",
          exitStatus: "canceled",
          outcome: "blocked",
        });
      };
      signal.addEventListener("abort", onAbort);
      this.waiters.set(request.stationId, [...(this.waiters.get(request.stationId) ?? []), finish]);
      this.requests.set(request.stationId, request);
      this.started.push(request.stationId);
      for (const listener of this.listeners) listener(request.stationId);
    });
  }

  async steer(): Promise<SteerReceipt> {
    return { commandId: "unused", accepted: false };
  }

  async waitUntilStarted(stationId: string, count = 1): Promise<void> {
    if (this.started.filter((id) => id === stationId).length >= count) return;
    await new Promise<void>((resolve) => {
      const listener = (started: string) => {
        if (
          started === stationId &&
          this.started.filter((candidate) => candidate === stationId).length >= count
        ) {
          resolve();
        }
      };
      this.listeners.push(listener);
      if (this.started.filter((id) => id === stationId).length >= count) resolve();
    });
  }

  complete(stationId: string, rawText: string): void {
    const finish = this.waiters.get(stationId)?.[0];
    if (!finish) throw new Error(`No pending run for ${stationId}`);
    const request = this.requests.get(stationId);
    finish({
      stationId,
      rawText,
      exitStatus: "completed",
      outcome: "completed",
      ...(request
        ? {
            resolvedBinding: {
              provider: request.provider as ProviderModelRef,
              independenceClass: request.independenceClass ?? "unknown",
              agentId: `manual-${stationId}`,
              generation: this.started.filter((id) => id === stationId).length,
            },
          }
        : {}),
    });
  }
}

async function compiledFactory(template: FactoryTemplateV1 = APP_MAKER_CHECKER_TEMPLATE): Promise<{
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
}> {
  const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
  const assembly = appMakerCheckerPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: bindings.map((binding) => binding.provider),
    resolvedProviderClasses: {
      codex: "openai-codex",
      claude: "anthropic-claude",
    },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  return {
    assembly,
    plan: compileFactoryTemplate({
      template,
      pack: pack.pack,
      assembly,
      bindings,
    }).plan,
  };
}

async function compiledReviewFactory(template: FactoryTemplateV1): Promise<{
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
}> {
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: bindings.map((binding) => binding.provider),
    resolvedProviderClasses: {
      codex: "openai-codex",
      claude: "anthropic-claude",
    },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  return {
    assembly,
    plan: compileFactoryTemplate({ template, pack: pack.pack, assembly, bindings }).plan,
  };
}

function stations(plan: FactoryPlan) {
  const maker = plan.stations.find((station) => station.sourceRole === "implementation");
  const checker = plan.stations.find((station) => station.sourceRole === "checking");
  if (!maker || !checker) throw new Error("Minimal app plan is missing its Maker or Checker");
  return { maker, checker };
}

describe("app-maker-checker.v1 recovery contract", () => {
  test("a Checker rejection resumes the Maker and independently checks the repair", async () => {
    const { assembly, plan } = await compiledFactory();
    const { maker, checker } = stations(plan);
    const executor = new ManualExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_app_bounce",
        assembly,
        plan,
        goal: "Build a tested app",
      },
      createEngineContext(executor),
    );

    await executor.waitUntilStarted(maker.stationId);
    executor.complete(maker.stationId, JSON.stringify({ ok: true }));
    await executor.waitUntilStarted(checker.stationId);
    expect(executor.requests.get(checker.stationId)).toMatchObject({
      authorProvider: maker.provider,
      authorIndependenceClass: maker.independenceClass,
    });
    executor.complete(
      checker.stationId,
      JSON.stringify({
        verdict: "reject",
        blocking: ["Missing compact browser screenshot"],
      }),
    );

    await executor.waitUntilStarted(maker.stationId, 2);
    expect(executor.requests.get(maker.stationId)).toMatchObject({
      freshSession: true,
    });
    expect(executor.requests.get(maker.stationId)?.resumeNote).toContain(
      "Missing compact browser screenshot",
    );
    executor.complete(maker.stationId, JSON.stringify({ ok: true, repaired: true }));
    await executor.waitUntilStarted(checker.stationId, 2);
    expect(executor.requests.get(checker.stationId)?.freshSession).toBe(true);
    executor.complete(checker.stationId, JSON.stringify({ verdict: "accept", blocking: [] }));

    await handle.done;
    expect(handle.snapshot().tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    expect(nativeReviewEvents(engine, "factory_app_bounce")).toEqual([
      expect.objectContaining({
        authorRole: maker.role,
        reviewerRole: checker.role,
        outcome: "bounce",
        summary: expect.stringContaining("Missing compact browser screenshot"),
      }),
    ]);
    await handle.dispose();
  });

  test("a Checker rejection requeues only the terminal Maker in a copied Maker chain", async () => {
    const duplicated = duplicateTemplateStation(APP_MAKER_CHECKER_TEMPLATE, "maker");
    expect(duplicated.error).toBeNull();
    const { assembly, plan } = await compiledFactory(duplicated.template);
    const makers = plan.stations.filter((station) => station.sourceRole === "implementation");
    const checker = plan.stations.find((station) => station.sourceRole === "checking");
    const originalMaker = makers.find((station) => station.role === "implementation");
    const terminalMaker = makers.find((station) => station.role !== "implementation");
    if (!originalMaker || !terminalMaker || !checker) {
      throw new Error("Copied app plan is missing its Maker chain or Checker");
    }
    expect(checker.reviewsOutput).toBe(terminalMaker.role);

    const executor = new ManualExecutor();
    const engine = createNativeWorkflowEngine();
    const handle = await engine.start(
      {
        factoryId: "factory_app_terminal_maker_bounce",
        assembly,
        plan,
        goal: "Build and repair a tested app",
      },
      createEngineContext(executor),
    );

    await executor.waitUntilStarted(originalMaker.stationId);
    executor.complete(originalMaker.stationId, JSON.stringify({ ok: true }));
    await executor.waitUntilStarted(terminalMaker.stationId);
    executor.complete(terminalMaker.stationId, JSON.stringify({ ok: true }));
    await executor.waitUntilStarted(checker.stationId);
    executor.complete(
      checker.stationId,
      JSON.stringify({ verdict: "reject", blocking: ["Compact layout overflows"] }),
    );

    await executor.waitUntilStarted(terminalMaker.stationId, 2);
    expect(executor.started.filter((id) => id === originalMaker.stationId)).toHaveLength(1);
    expect(executor.requests.get(terminalMaker.stationId)).toMatchObject({ freshSession: true });
    executor.complete(terminalMaker.stationId, JSON.stringify({ ok: true, repaired: true }));
    await executor.waitUntilStarted(checker.stationId, 2);
    executor.complete(checker.stationId, JSON.stringify({ verdict: "accept", blocking: [] }));

    await handle.done;
    expect(executor.started).toEqual([
      originalMaker.stationId,
      terminalMaker.stationId,
      checker.stationId,
      terminalMaker.stationId,
      checker.stationId,
    ]);
    expect(nativeReviewEvents(engine, "factory_app_terminal_maker_bounce")).toEqual([
      expect.objectContaining({
        authorRole: terminalMaker.role,
        reviewerRole: checker.role,
        outcome: "bounce",
      }),
    ]);
    await handle.dispose();
  });

  test("checkpoint resume retries the interrupted Checker without duplicating completed Maker work", async () => {
    const { assembly, plan } = await compiledFactory();
    const { maker, checker } = stations(plan);
    const checkpoints = new Map<string, NativeCheckpoint>();
    const beforeStop = new ManualExecutor();
    const engine = createNativeWorkflowEngine({
      persistCheckpoint(checkpoint) {
        checkpoints.set(checkpoint.factoryId, structuredClone(checkpoint));
      },
    });
    const handle = await engine.start(
      {
        factoryId: "factory_app_resume",
        assembly,
        plan,
        goal: "Build a tested app",
      },
      createEngineContext(beforeStop),
    );

    await beforeStop.waitUntilStarted(maker.stationId);
    beforeStop.complete(maker.stationId, JSON.stringify({ ok: true }));
    await beforeStop.waitUntilStarted(checker.stationId);
    await handle.dispose();
    expect(
      checkpoints
        .get("factory_app_resume")
        ?.tasks.map((task) => ({ id: task.id, status: task.status })),
    ).toEqual([
      { id: maker.stationId, status: "completed" },
      { id: checker.stationId, status: "canceled" },
    ]);

    const afterResume = new ManualExecutor();
    const resumedEngine = createNativeWorkflowEngine({ checkpoints });
    const resumed = await resumedEngine.restore(
      { factoryId: "factory_app_resume", epoch: 2 },
      createEngineContext(afterResume),
    );
    await afterResume.waitUntilStarted(checker.stationId);
    expect(afterResume.started).toEqual([checker.stationId]);
    expect(afterResume.started).not.toContain(maker.stationId);
    afterResume.complete(checker.stationId, JSON.stringify({ verdict: "accept", blocking: [] }));
    await resumed.done;
    expect(resumed.snapshot().tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    await resumed.dispose();
  });

  test("Retry reopens only the completed Checker when persisted host verification failed", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-app-checker-retry-"));
    try {
      await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
      await writeFile(
        path.join(cwd, APP_MAKER_CHECKER_VERIFICATION_RELATIVE),
        `${JSON.stringify({
          schemaVersion: 1,
          profile: "app-maker-checker.v1",
          captureDigest: "a".repeat(40),
          status: "failed",
          tests: {
            status: "failed",
            command: ["npm", "test"],
            detail: "Host tests failed on the previous attempt.",
          },
          browser: {
            status: "failed",
            driver: "chrome-cdp",
            wide: null,
            compact: null,
            primaryInteraction: { observed: false, detail: "Primary action was not observed." },
            emptyOrErrorState: { observed: false, detail: "Empty state was not observed." },
            productLook: "failed",
          },
          docs: { status: "failed", paths: [] },
          findings: ["Host verification failed on the previous attempt."],
        })}\n`,
      );
      const { assembly, plan } = await compiledFactory();
      const { maker, checker } = stations(plan);
      const checkpoint: NativeCheckpoint = {
        factoryId: "factory_app_host_gate_retry",
        epoch: 1,
        revision: 12,
        assembly,
        plan,
        goal: "Build a tested app",
        cwd,
        tasks: plan.stations.map((station) => ({
          id: station.stationId,
          role: station.role,
          sourceRole: station.sourceRole,
          name: station.name,
          instructions: station.instructions,
          skillId: station.skillId,
          provider: station.provider,
          providerPin: station.providerPin,
          authority: station.authority,
          parallelizable: station.parallelizable,
          dependsOn: station.dependsOn ?? [],
          status: "completed" as const,
          generation: station.stationId === maker.stationId ? 7 : 5,
          attempts: assembly.limits.maxGenerationsPerRole,
          lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
        })),
        commandIds: [],
        engineFacts: ["accepted", "queued", "started", "completed"],
        stallCycles: 0,
      };
      const originalMaker = structuredClone(
        checkpoint.tasks.find((task) => task.id === maker.stationId),
      );

      const retryCheckpoint = await prepareAppMakerCheckerRetryCheckpoint({
        checkpoint,
        repoRoot: cwd,
        captureDigest: "a".repeat(40),
      });

      expect(checkpoint.tasks.find((task) => task.id === maker.stationId)).toEqual(originalMaker);
      expect(retryCheckpoint.tasks.find((task) => task.id === maker.stationId)).toEqual(
        originalMaker,
      );
      expect(retryCheckpoint.tasks.find((task) => task.id === checker.stationId)).toMatchObject({
        status: "queued",
        generation: 5,
        attempts: 0,
        freshSession: true,
        resumeNote: expect.stringContaining("host verification"),
      });

      const persisted: NativeCheckpoint[] = [];
      const executor = new ManualExecutor();
      const engine = createNativeWorkflowEngine({
        checkpoints: new Map([[checkpoint.factoryId, retryCheckpoint]]),
        persistCheckpoint(saved) {
          persisted.push(structuredClone(saved));
        },
      });
      const restored = await engine.restore(
        { factoryId: checkpoint.factoryId, epoch: 2 },
        createEngineContext(executor),
      );

      await executor.waitUntilStarted(checker.stationId);
      expect(executor.started).toEqual([checker.stationId]);
      expect(executor.requests.get(checker.stationId)).toMatchObject({ freshSession: true });
      expect(persisted.at(-1)?.tasks.find((task) => task.id === maker.stationId)).toEqual(
        originalMaker,
      );
      expect(persisted.at(-1)?.tasks.find((task) => task.id === checker.stationId)).toMatchObject({
        status: "started",
        attempts: 1,
        generation: 6,
      });

      executor.complete(checker.stationId, JSON.stringify({ verdict: "accept", blocking: [] }));
      await restored.done;
      expect(
        restored.snapshot().tasks.map(({ id, status, dependsOn }) => ({ id, status, dependsOn })),
      ).toEqual([
        { id: maker.stationId, status: "completed", dependsOn: [] },
        { id: checker.stationId, status: "completed", dependsOn: [maker.stationId] },
      ]);
      expect(persisted.at(-1)?.tasks.find((task) => task.id === maker.stationId)).toEqual(
        originalMaker,
      );
      await restored.dispose();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("Retry requeues a pre-gate receipt and preserves an exactly provenance-bound receipt", async () => {
    const { assembly, plan } = await compiledFactory();
    const { checker } = stations(plan);
    const goal = provenanceGoal();
    const provenance = stagedDocumentProvenanceExpectation(goal)!;
    const approvedIntent = approvedIntentRecord("factory_provenance_retry");
    const legacy = completedCheckpoint({
      factoryId: approvedIntent.factoryId,
      assembly,
      plan,
      goal,
      checkerRawText: stampedPassedReceipt(approvedIntent.factoryId, checker.stationId),
    });

    const retry = await prepareAppMakerCheckerRetryCheckpoint({
      checkpoint: legacy,
      repoRoot: "/tmp",
      captureDigest: "a".repeat(40),
      approvedIntent,
      evidenceStore: ACCEPTING_EVIDENCE_STORE,
    });
    expect(retry.tasks.find((task) => task.id === checker.stationId)).toMatchObject({
      status: "queued",
      freshSession: true,
    });

    const matching = completedCheckpoint({
      factoryId: approvedIntent.factoryId,
      assembly,
      plan,
      goal,
      checkerRawText: stampedPassedReceipt(
        approvedIntent.factoryId,
        checker.stationId,
        provenance.digest,
      ),
    });
    await expect(
      prepareAppMakerCheckerRetryCheckpoint({
        checkpoint: matching,
        repoRoot: "/tmp",
        captureDigest: "a".repeat(40),
        approvedIntent,
        evidenceStore: ACCEPTING_EVIDENCE_STORE,
      }),
    ).resolves.toBe(matching);
  });

  test("Retry requeues the Checker when managed checkpoint provenance is malformed", async () => {
    const { assembly, plan } = await compiledFactory();
    const { checker } = stations(plan);
    const approvedIntent = approvedIntentRecord("factory_malformed_provenance_retry");
    const checkpoint = completedCheckpoint({
      factoryId: approvedIntent.factoryId,
      assembly,
      plan,
      goal: `${provenanceGoal()}\n<!-- factory:attached-requirement-files:start -->`,
      checkerRawText: stampedPassedReceipt(approvedIntent.factoryId, checker.stationId),
    });

    const retry = await prepareAppMakerCheckerRetryCheckpoint({
      checkpoint,
      repoRoot: "/tmp",
      captureDigest: "a".repeat(40),
      approvedIntent,
      evidenceStore: ACCEPTING_EVIDENCE_STORE,
    });

    expect(retry.tasks.find((task) => task.id === checker.stationId)).toMatchObject({
      status: "queued",
      freshSession: true,
    });
  });

  test.each([
    ["pull-request.v1", PULL_REQUEST_TEMPLATE],
    ["maintenance.v1", MAINTENANCE_TEMPLATE],
  ] as const)(
    "%s retry preserves exact generic Host evidence, rejects divergence, and keeps legacy acceptance",
    async (_packId, template) => {
      const { assembly, plan } = await compiledReviewFactory(template);
      const checker = plan.stations.filter((station) => station.reviewsOutput).at(-1);
      if (!checker) throw new Error("Review plan is missing its final Checker");
      const exact = stampedPassedReceipt("factory_optional_host_retry", checker.stationId);
      const checkpoint = completedCheckpoint({
        factoryId: "factory_optional_host_retry",
        assembly,
        plan,
        goal: "Review a prepared change",
        checkerRawText: exact,
      });
      const earlierReviewer = plan.stations.find(
        (station) => station.reviewsOutput && station.sourceRole !== "checking",
      );
      if (!earlierReviewer) throw new Error("Review plan is missing its earlier reviewer");
      const earlierTask = checkpoint.tasks.find((task) => task.id === earlierReviewer.stationId);
      if (!earlierTask) throw new Error("Review checkpoint is missing its earlier reviewer");
      earlierTask.lastRawText = JSON.stringify({
        verdict: "accept",
        blocking: [],
        hostVerificationEvidence: { receiptPath: "relative/receipt.v1.json" },
      });

      await expect(
        prepareOptionalHostBrowserRetryCheckpoint({
          checkpoint,
          captureDigest: "a".repeat(40),
          evidenceStore: ACCEPTING_EVIDENCE_STORE,
        }),
      ).resolves.toBe(checkpoint);

      const legacy = completedCheckpoint({
        factoryId: "factory_optional_host_legacy",
        assembly,
        plan,
        goal: "Review a prepared change",
        checkerRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      });
      await expect(
        prepareOptionalHostBrowserRetryCheckpoint({
          checkpoint: legacy,
          captureDigest: "a".repeat(40),
          evidenceStore: ACCEPTING_EVIDENCE_STORE,
        }),
      ).resolves.toBe(legacy);

      const divergentRaw = JSON.parse(exact) as {
        hostVerificationEvidence: { receiptPath: string };
      };
      divergentRaw.hostVerificationEvidence.receiptPath = "/tmp/other/receipt.v1.json";
      const divergent = completedCheckpoint({
        factoryId: "factory_optional_host_retry",
        assembly,
        plan,
        goal: "Review a prepared change",
        checkerRawText: JSON.stringify(divergentRaw),
      });
      const retried = await prepareOptionalHostBrowserRetryCheckpoint({
        checkpoint: divergent,
        captureDigest: "a".repeat(40),
        evidenceStore: ACCEPTING_EVIDENCE_STORE,
      });
      expect(retried.tasks.find((task) => task.id === checker.stationId)).toMatchObject({
        status: "queued",
        freshSession: true,
      });
      expect(retried.tasks.find((task) => task.id === earlierReviewer.stationId)).toMatchObject({
        status: "completed",
      });
    },
  );

  test("generic Host evidence belongs only to the final checking station", async () => {
    const duplicated = duplicateTemplateStation(MAINTENANCE_TEMPLATE, "product_check");
    expect(duplicated.error).toBeNull();
    const { assembly, plan } = await compiledReviewFactory(duplicated.template);
    const checkers = plan.stations.filter(
      (station) => station.reviewsOutput && station.sourceRole === "checking",
    );
    expect(checkers).toHaveLength(2);
    const earlierChecker = checkers[0]!;
    const finalChecker = checkers[1]!;
    const checkpoint = completedCheckpoint({
      factoryId: "factory_final_host_checker",
      assembly,
      plan,
      goal: "Review a prepared change",
      checkerRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });
    const earlierTask = checkpoint.tasks.find((task) => task.id === earlierChecker.stationId)!;
    const finalTask = checkpoint.tasks.find((task) => task.id === finalChecker.stationId)!;
    earlierTask.lastRawText = stampedPassedReceipt(
      "factory_final_host_checker",
      earlierChecker.stationId,
    );

    await expect(
      validateOptionalCheckpointHostBrowserEvidence({
        checkpoint,
        plan,
        factoryId: "factory_final_host_checker",
        captureDigest: "a".repeat(40),
        evidenceStore: ACCEPTING_EVIDENCE_STORE,
      }),
    ).resolves.toEqual({ ok: true, checks: [] });
    await expect(
      prepareOptionalHostBrowserRetryCheckpoint({
        checkpoint,
        captureDigest: "a".repeat(40),
        evidenceStore: ACCEPTING_EVIDENCE_STORE,
      }),
    ).resolves.toBe(checkpoint);

    finalTask.lastRawText = stampedPassedReceipt(
      "factory_final_host_checker",
      finalChecker.stationId,
    );
    await expect(
      validateOptionalCheckpointHostBrowserEvidence({
        checkpoint,
        plan,
        factoryId: "factory_final_host_checker",
        captureDigest: "a".repeat(40),
        evidenceStore: ACCEPTING_EVIDENCE_STORE,
      }),
    ).resolves.toMatchObject({
      ok: true,
      checks: [{ checkerStationId: finalChecker.stationId }],
    });
  });
});

const ACCEPTING_EVIDENCE_STORE: HostBrowserEvidenceStore = {
  async persist() {
    throw new Error("unused");
  },
  async load() {
    throw new Error("unused");
  },
  async validate() {
    return true;
  },
};

function provenanceGoal(): string {
  return ensureBriefHasStagedDocumentProvenance(
    "# Brief\n\n## Constraints and source material\n\nUse the supplied requirement.\n",
    [
      {
        fileName: "requirement.md",
        relativePath: ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/requirement.md",
        sha256: "1".repeat(64),
        size: 42,
      },
    ],
  );
}

function approvedIntentRecord(factoryId: `factory_${string}`) {
  const intent = {
    revision: 1 as const,
    originalGoal: "Build a tested app",
    outcomes: [
      {
        id: "working_app",
        statement: "The app works.",
        observableEvidence: "The app is visible.",
      },
    ],
  };
  return {
    schemaVersion: 1 as const,
    factoryId,
    digest: intentContractDigest(intent),
    intent,
  };
}

function completedCheckpoint(input: {
  factoryId: string;
  assembly: ReturnType<typeof appMakerCheckerPreset>;
  plan: FactoryPlan;
  goal: string;
  checkerRawText: string;
}): NativeCheckpoint {
  return {
    factoryId: input.factoryId as `factory_${string}`,
    epoch: 1,
    revision: 1,
    assembly: input.assembly,
    plan: input.plan,
    goal: input.goal,
    cwd: "/tmp",
    tasks: input.plan.stations.map((station) => ({
      id: station.stationId,
      role: station.role,
      sourceRole: station.sourceRole,
      name: station.name,
      instructions: station.instructions,
      skillId: station.skillId,
      provider: station.provider,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: station.dependsOn ?? [],
      status: "completed" as const,
      generation: 1,
      attempts: 1,
      lastRawText:
        station.sourceRole === "checking" ? input.checkerRawText : JSON.stringify({ ok: true }),
    })),
    commandIds: [],
    engineFacts: ["accepted", "queued", "started", "completed"],
    stallCycles: 0,
  };
}

function stampedPassedReceipt(
  factoryId: string,
  stationId: string,
  provenanceDigest?: string,
): string {
  return stampHostBrowserVerificationReview(JSON.stringify({ verdict: "accept", blocking: [] }), {
    receipt: {
      schemaVersion: 1,
      kind: "host_browser_receipt",
      factoryId,
      stationId,
      captureDigest: "a".repeat(40),
      requestDigest: "b".repeat(64),
      runner: "chrome-cdp",
      status: "passed",
      start: { command: ["npm", "start"], readyPath: "/", httpStatus: 200 },
      scenarios: [
        {
          id: "working-wide",
          outcomeId: "working_app",
          viewport: { width: 1280, height: 800 },
          status: "passed",
          observations: [{ step: 0, passed: true, detail: "The app is visible." }],
          screenshot: {
            path: "/tmp/working-wide.png",
            width: 1280,
            height: 800,
            bytes: 1,
            sha256: "c".repeat(64),
          },
        },
      ],
      artifactUnchanged: true,
      findings: [],
      appBaseline: {
        profile: "app-maker-checker.v1",
        status: "passed",
        tests: { status: "passed", command: ["npm", "test"], detail: "Tests passed." },
        docs: {
          status: "passed",
          paths: ["docs/design.md"],
          findings: [],
          ...(provenanceDigest ? { provenanceDigest } : {}),
        },
        productLook: { status: "passed", detail: "Product look passed." },
      },
    },
    receiptPath: "/tmp/receipt.v1.json",
    evidence: {
      schemaVersion: 1,
      storeKey: "d".repeat(64),
      request: { path: "/tmp/request.v1.json", bytes: 1, sha256: "e".repeat(64) },
      receipt: { path: "/tmp/receipt.v1.json", bytes: 1, sha256: "f".repeat(64) },
      screenshots: [
        {
          scenarioId: "working-wide",
          path: "/tmp/working-wide.png",
          width: 1280,
          height: 800,
          bytes: 1,
          sha256: "c".repeat(64),
        },
      ],
    },
  });
}
