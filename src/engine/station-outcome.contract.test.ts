import { describe, expect, test } from "vitest";
import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";
import { greenfieldLimits } from "../modes/greenfield-product.shared";
import type { StationExecutor, StationOutcome, StationRunResult } from "../ports.shared";
import { createEngineContext, createNativeWorkflowEngine } from "./native-engine.server";
import { NativeCheckpointSchema } from "./native-checkpoint.shared";

function assembly(maxGenerationsPerRole = 1): FactoryAssemblyV1 {
  return {
    schemaVersion: 1,
    executionPolicyVersion: 1,
    id: "software-application.v1",
    mode: "greenfield_product",
    pack: "software-application.v1",
    packDigest: `sha256:${"ab".repeat(32)}`,
    workflow: "adaptive-software.v1",
    engine: "native.v1",
    governor: "adaptive-governor.v1",
    governorProvider: "auto",
    verification: "verified-delivery.v1",
    knowledge: "openwiki.v1",
    dependencyPolicy: "mit-first-reuse.v1",
    providerPool: ["codex/gpt-5.4"],
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    resolvedProviderClasses: { codex: "openai-codex" },
    formation: { mode: "system", pinnedStations: [] },
    assurance: { mode: "auto", allowSinglePathFallback: true },
    failover: {
      automaticWithinProviderPool: true,
      maxProviderAttemptsPerStation: 3,
      providerCooldownSeconds: 300,
    },
    recoveryStore: "local-fs.v1",
    authority: { governorModeId: "read", makerModeId: "write", checkerModeId: "verify" },
    limits: { ...greenfieldLimits(), maxGenerationsPerRole },
  };
}

function plan(): FactoryPlan {
  return {
    revision: 1,
    stations: [
      {
        stationId: "station_analysis",
        role: "analysis",
        skillId: "analysis-skill",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        authority: "read",
        parallelizable: false,
        reviewsOutput: null,
      },
    ],
    resolvedAssurance: "single_path",
  };
}

class OutcomeExecutor implements StationExecutor {
  attempts = 0;

  constructor(
    private readonly outcome: StationOutcome,
    private readonly code?: string,
  ) {}

  async run(request: Parameters<StationExecutor["run"]>[0]): Promise<StationRunResult> {
    this.attempts += 1;
    return {
      stationId: request.stationId,
      rawText: JSON.stringify({
        ok: this.outcome === "completed",
        outcome: this.outcome,
        ...(this.code ? { code: this.code, message: "Recovery admission withheld" } : {}),
      }),
      exitStatus: this.outcome === "completed" ? "completed" : "failed",
      outcome: this.outcome,
    };
  }

  async steer() {
    return { commandId: "unused", accepted: false };
  }
}

async function runOutcome(
  outcome: StationOutcome,
  maxGenerationsPerRole = 1,
  code?: string,
): Promise<{ checkpoint: ReturnType<typeof NativeCheckpointSchema.parse>; attempts: number }> {
  const checkpoints = new Map<string, ReturnType<typeof NativeCheckpointSchema.parse>>();
  const executor = new OutcomeExecutor(outcome, code);
  const engine = createNativeWorkflowEngine({
    persistCheckpoint(checkpoint) {
      checkpoints.set(checkpoint.factoryId, structuredClone(checkpoint));
    },
  });
  const handle = await engine.start(
    {
      factoryId: `factory_outcome${outcome}`,
      assembly: assembly(maxGenerationsPerRole),
      plan: plan(),
    },
    createEngineContext(executor),
  );
  await handle.done;
  const checkpoint = checkpoints.get(`factory_outcome${outcome}`);
  if (!checkpoint) throw new Error(`Missing checkpoint for ${outcome}`);
  await handle.dispose();
  return { checkpoint, attempts: executor.attempts };
}

describe("typed station outcomes", () => {
  test.each([
    "station_task_limit_reached",
    "station_recovery_budget_exhausted",
    "station_recovery_budget_not_recorded",
    "station_recovery_goal_inactive",
    "station_recovery_pin_required",
    "station_recovery_limits_not_checked",
  ])("%s retains its reason without retrying the same blocked admission", async (code) => {
    const { checkpoint, attempts } = await runOutcome("failed", 3, code);
    expect(attempts).toBe(1);
    expect(checkpoint.tasks[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(JSON.parse(checkpoint.tasks[0]!.lastRawText!)).toMatchObject({
      code,
      message: "Recovery admission withheld",
    });
  });

  test.each([
    ["completed", "completed", 1],
    ["blocked", "failed", 1],
    ["quota", "failed", 1],
    ["failed", "failed", 1],
  ] as const)("%s reaches the expected terminal task state", async (outcome, status, attempts) => {
    const { checkpoint, attempts: actualAttempts } = await runOutcome(outcome);
    expect(checkpoint.tasks[0]).toMatchObject({ status, lastOutcome: outcome });
    expect(actualAttempts).toBe(attempts);
  });

  test("incomplete continues with preserved work and stops at the generation limit", async () => {
    const { checkpoint, attempts } = await runOutcome("incomplete", 2);
    expect(attempts).toBe(2);
    expect(checkpoint.tasks[0]).toMatchObject({
      status: "failed",
      lastOutcome: "incomplete",
      attempts: 2,
    });
  });

  test("checkpoint schema preserves the semantic outcome", () => {
    const parsed = NativeCheckpointSchema.parse({
      factoryId: "factory_outcomecheckpoint",
      epoch: 1,
      revision: 2,
      assembly: assembly(),
      plan: plan(),
      goal: "Record a typed station outcome.",
      cwd: "/tmp/factory-outcome",
      tasks: [
        {
          id: "station_analysis",
          role: "analysis",
          skillId: "analysis-skill",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "failed",
          generation: 1,
          attempts: 1,
          lastOutcome: "quota",
        },
      ],
      commandIds: [],
      engineFacts: ["failed"],
    });
    expect(parsed.tasks[0]?.lastOutcome).toBe("quota");
  });
});
