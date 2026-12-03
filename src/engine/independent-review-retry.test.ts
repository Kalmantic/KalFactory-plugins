import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import { createGitArtifactStore } from "../execution/git-artifact.server";
import type { NativeCheckpoint } from "./native-engine.server";
import {
  prepareIndependentReviewRetry,
  prepareParallelExpansionRetryCheckpoint,
} from "./independent-review-retry.server";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<{
  cwd: string;
  checkpoint: NativeCheckpoint;
  artifacts: Awaited<ReturnType<typeof createGitArtifactStore>>;
}> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-independent-retry-"));
  roots.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "preserved maker\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
    { cwd },
  );
  const artifacts = await createGitArtifactStore({ repoRoot: cwd });
  await artifacts.capture({ cwd, factoryId: "factory_retry", revision: "station_maker-3" });
  const plan: FactoryPlan = {
    revision: 1,
    resolvedAssurance: "independent",
    stations: [
      {
        stationId: "station_approach",
        role: "approach",
        skillId: "approach",
        provider: "claude/fable",
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
        authority: "read",
        parallelizable: false,
        reviewsOutput: null,
      },
      {
        stationId: "station_approach_review",
        role: "approachReview",
        skillId: "approach-review",
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
        authority: "verify",
        parallelizable: false,
        reviewsOutput: "approach",
      },
      {
        stationId: "station_maker",
        role: "implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        authority: "write",
        parallelizable: false,
        reviewsOutput: null,
      },
      {
        stationId: "station_checker",
        role: "checking",
        skillId: "checking",
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
        authority: "verify",
        parallelizable: false,
        reviewsOutput: "implementation",
      },
    ],
  };
  const assembly = softwarePrPreset({
    packDigest: `sha256:${"ab".repeat(32)}`,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: {
      codex: "openai-codex",
      claude: "anthropic-claude",
    },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  assembly.assurance = { mode: "auto", allowSinglePathFallback: true };
  return {
    cwd,
    artifacts,
    checkpoint: {
      factoryId: "factory_retry",
      epoch: 1,
      revision: 9,
      assembly,
      plan,
      goal: "Preserve the reviewed PR scope",
      cwd,
      commandIds: [],
      engineFacts: ["completed"],
      tasks: [
        {
          id: "station_approach",
          role: "approach",
          skillId: "approach",
          provider: "claude/fable",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "completed",
          generation: 1,
          attempts: 1,
          lastRawText: "{}",
          resolvedBinding: {
            provider: "claude/fable",
            independenceClass: "anthropic-claude",
            agentId: "approach-agent",
            generation: 1,
          },
        },
        {
          id: "station_approach_review",
          role: "approachReview",
          skillId: "approach-review",
          provider: "claude/opus",
          authority: "verify",
          parallelizable: false,
          dependsOn: ["station_approach"],
          status: "completed",
          generation: 1,
          attempts: 1,
          lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
          resolvedBinding: {
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            agentId: "approach-review-agent",
            generation: 1,
          },
        },
        {
          id: "station_maker",
          role: "implementation",
          skillId: "implementation",
          provider: "codex/gpt-5.4",
          authority: "write",
          parallelizable: false,
          dependsOn: [],
          status: "completed",
          generation: 3,
          attempts: 1,
          resolvedBinding: {
            provider: "claude/fable",
            independenceClass: "anthropic-claude",
            agentId: "maker-agent",
            generation: 3,
          },
        },
        {
          id: "station_checker",
          role: "checking",
          skillId: "checking",
          provider: "claude/opus",
          authority: "verify",
          parallelizable: false,
          dependsOn: ["station_maker"],
          status: "completed",
          generation: 2,
          attempts: 1,
          lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
          resolvedBinding: {
            provider: "claude/opus",
            independenceClass: "anthropic-claude",
            agentId: "checker-agent",
            generation: 2,
          },
        },
      ],
    },
  };
}

function parallelExpansionFailure(checkpoint: NativeCheckpoint): NativeCheckpoint {
  const plan: FactoryPlan = {
    revision: 1,
    resolvedAssurance: "independent",
    executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 3 },
    templateOrigin: {
      templateId: "app-maker-checker.v1",
      revision: 1,
      digest: `sha256:${"cd".repeat(32)}`,
    },
    stations: [
      {
        stationId: "station_architecture",
        role: "architecture",
        sourceRole: "architecture",
        skillId: "app-architecture",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        authority: "read",
        parallelizable: false,
        reviewsOutput: null,
      },
      {
        stationId: "station_architecture_check",
        role: "architectureReview",
        sourceRole: "architectureReview",
        skillId: "app-architecture-checker",
        provider: "claude/opus",
        independenceClass: "anthropic-claude",
        providerPin: "preferred",
        authority: "verify",
        parallelizable: false,
        reviewsOutput: "architecture",
      },
      {
        stationId: "station_maker",
        role: "implementation",
        sourceRole: "implementation",
        skillId: "app-maker",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        authority: "write",
        parallelizable: true,
        reviewsOutput: null,
      },
      {
        stationId: "station_integration",
        role: "integration",
        sourceRole: "integration",
        skillId: "app-integration",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        authority: "write",
        parallelizable: false,
        reviewsOutput: null,
      },
    ],
  };
  return {
    ...checkpoint,
    intentDigest: `sha256:${"ef".repeat(32)}`,
    plan,
    tasks: [
      {
        id: "station_architecture",
        role: "architecture",
        sourceRole: "architecture",
        skillId: "app-architecture",
        provider: "codex/gpt-5.4",
        authority: "read",
        parallelizable: false,
        dependsOn: [],
        status: "completed",
        generation: 4,
        attempts: 2,
        lastRawText: JSON.stringify({ intentDigest: "wrong" }),
      },
      {
        id: "station_architecture_check",
        role: "architectureReview",
        sourceRole: "architectureReview",
        skillId: "app-architecture-checker",
        provider: "claude/opus",
        authority: "verify",
        parallelizable: false,
        dependsOn: ["station_architecture"],
        status: "completed",
        generation: 3,
        attempts: 2,
        lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      },
      {
        id: "station_maker",
        role: "implementation",
        sourceRole: "implementation",
        skillId: "app-maker",
        provider: "codex/gpt-5.4",
        authority: "write",
        parallelizable: true,
        dependsOn: ["station_architecture_check"],
        status: "failed",
        generation: 0,
        attempts: 0,
        lastRawText: JSON.stringify({
          ok: false,
          code: "architecture_intent_mismatch",
          message: "The architecture contract does not match the reviewed Factory intent.",
        }),
      },
      {
        id: "station_integration",
        role: "integration",
        sourceRole: "integration",
        skillId: "app-integration",
        provider: "codex/gpt-5.4",
        authority: "write",
        parallelizable: false,
        dependsOn: ["station_maker"],
        status: "canceled",
        generation: 0,
        attempts: 0,
      },
    ],
  };
}

describe("explicit independent review retry", () => {
  test("explicit Retry renews only the failed parallel Architecture chain", async () => {
    const { cwd, checkpoint: base, artifacts } = await fixture();
    const checkpoint = parallelExpansionFailure(base);
    const result = await prepareIndependentReviewRetry({
      checkpoint,
      request: { commandId: "retry-architecture", expectedActivityRevision: checkpoint.revision },
      artifacts,
      repoRoot: cwd,
    });
    const prepared = result.checkpoint;

    expect(result).toMatchObject({ prepared: true, capture: null });
    expect(prepared.commandIds).toContain("retry-architecture");
    expect(prepared.tasks.find((task) => task.id === "station_architecture")).toMatchObject({
      status: "queued",
      generation: 4,
      attempts: 2,
      freshSession: true,
      lastRawText: undefined,
      resolvedBinding: undefined,
    });
    expect(prepared.tasks.find((task) => task.id === "station_architecture_check")).toMatchObject({
      status: "queued",
      generation: 3,
      attempts: 2,
      freshSession: true,
      lastRawText: undefined,
      resolvedBinding: undefined,
    });
    expect(prepared.tasks.find((task) => task.id === "station_maker")).toEqual(
      checkpoint.tasks.find((task) => task.id === "station_maker"),
    );

    const duplicate = await prepareIndependentReviewRetry({
      checkpoint: prepared,
      request: { commandId: "retry-architecture", expectedActivityRevision: checkpoint.revision },
      artifacts,
      repoRoot: cwd,
    });
    expect(duplicate).toMatchObject({ prepared: false, capture: null });
    expect(duplicate.checkpoint).toBe(prepared);
  });

  test("parallel expansion Retry fails closed without intent or while work is active", async () => {
    const { checkpoint: base } = await fixture();
    const missingIntent = parallelExpansionFailure(base);
    delete missingIntent.intentDigest;
    expect(() =>
      prepareParallelExpansionRetryCheckpoint({
        checkpoint: missingIntent,
        request: { commandId: "retry-no-intent", expectedActivityRevision: missingIntent.revision },
      }),
    ).toThrow(/approved intent digest is missing/i);
    expect(missingIntent.commandIds).toEqual([]);

    const active = parallelExpansionFailure(base);
    active.tasks.find((task) => task.id === "station_integration")!.status = "started";
    expect(() =>
      prepareParallelExpansionRetryCheckpoint({
        checkpoint: active,
        request: { commandId: "retry-active", expectedActivityRevision: active.revision },
      }),
    ).toThrow(/station is still active/i);
    expect(active.tasks.find((task) => task.id === "station_architecture")?.status).toBe(
      "completed",
    );
  });

  test("parallel expansion Retry requires the exact Architecture review edge", async () => {
    const { checkpoint: base } = await fixture();
    const checkpoint = parallelExpansionFailure(base);
    checkpoint.tasks.find((task) => task.id === "station_architecture_check")!.dependsOn = [];

    expect(() =>
      prepareParallelExpansionRetryCheckpoint({
        checkpoint,
        request: { commandId: "retry-bad-edge", expectedActivityRevision: checkpoint.revision },
      }),
    ).toThrow(/accepted Architecture review chain/i);
    expect(checkpoint.commandIds).toEqual([]);
  });

  test("parallel expansion Retry requires the placeholder behind Architecture review", async () => {
    const { checkpoint: base } = await fixture();
    const checkpoint = parallelExpansionFailure(base);
    checkpoint.tasks.find((task) => task.id === "station_maker")!.dependsOn = [];

    expect(() =>
      prepareParallelExpansionRetryCheckpoint({
        checkpoint,
        request: {
          commandId: "retry-placeholder-bypass",
          expectedActivityRevision: checkpoint.revision,
        },
      }),
    ).toThrow(/accepted Architecture review chain/i);
    expect(checkpoint.commandIds).toEqual([]);
  });

  test("parallel expansion Retry preserves generation limits", async () => {
    const { checkpoint: base } = await fixture();
    const checkpoint = parallelExpansionFailure(base);
    const architecture = checkpoint.tasks.find((task) => task.id === "station_architecture")!;
    architecture.attempts = checkpoint.assembly.limits.maxGenerationsPerRole;

    expect(() =>
      prepareParallelExpansionRetryCheckpoint({
        checkpoint,
        request: { commandId: "retry-exhausted", expectedActivityRevision: checkpoint.revision },
      }),
    ).toThrow(/retry limit/i);
    expect(architecture).toMatchObject({ status: "completed", generation: 4 });
    expect(checkpoint.commandIds).toEqual([]);
  });

  test("requeues only the accepted same-class reviewer and binds the exact Maker capture", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const prepared = await prepareIndependentReviewRetry({
      checkpoint,
      request: { commandId: "retry-1", expectedActivityRevision: 9 },
      artifacts,
      repoRoot: cwd,
    });
    expect(prepared.prepared).toBe(true);
    expect(prepared.capture).toMatchObject({
      commit: expect.any(String),
      digest: expect.any(String),
    });
    expect(prepared.checkpoint.tasks.find((task) => task.id === "station_approach_review")).toEqual(
      checkpoint.tasks.find((task) => task.id === "station_approach_review"),
    );
    expect(prepared.checkpoint.tasks.find((task) => task.id === "station_maker")).toEqual(
      checkpoint.tasks.find((task) => task.id === "station_maker"),
    );
    expect(prepared.checkpoint.tasks.find((task) => task.id === "station_checker")).toMatchObject({
      id: "station_checker",
      status: "queued",
      freshSession: true,
      resolvedBinding: undefined,
      lastRawText: undefined,
    });
    expect(prepared.checkpoint.commandIds).toContain("retry-1");

    const duplicate = await prepareIndependentReviewRetry({
      checkpoint: prepared.checkpoint,
      request: { commandId: "retry-1", expectedActivityRevision: 9 },
      artifacts,
      repoRoot: cwd,
    });
    expect(duplicate.prepared).toBe(false);
    expect(duplicate.checkpoint).toBe(prepared.checkpoint);

    const laterCommand = await prepareIndependentReviewRetry({
      checkpoint: prepared.checkpoint,
      request: {
        commandId: "retry-2",
        expectedActivityRevision: prepared.checkpoint.revision,
      },
      artifacts,
      repoRoot: cwd,
    });
    expect(laterCommand.prepared).toBe(false);
    expect(laterCommand.capture).toEqual(prepared.capture);
  });

  test("rejects a stale activity revision before changing the checkpoint", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    await expect(
      prepareIndependentReviewRetry({
        checkpoint,
        request: { commandId: "retry-stale", expectedActivityRevision: 8 },
        artifacts,
        repoRoot: cwd,
      }),
    ).rejects.toMatchObject({ code: "stale_activity" });
    expect(checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "completed",
    );
  });

  test("does not requeue same-class acceptance from an approved single-path plan", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    checkpoint.plan = { ...checkpoint.plan, resolvedAssurance: "single_path" };
    const prepared = await prepareIndependentReviewRetry({
      checkpoint,
      request: { commandId: "retry-single", expectedActivityRevision: 9 },
      artifacts,
      repoRoot: cwd,
    });
    expect(prepared.prepared).toBe(false);
    expect(prepared.checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "completed",
    );
  });

  test("strict independent review requeues the same final Checker", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    checkpoint.assembly.assurance = {
      mode: "independent_required",
      allowSinglePathFallback: false,
    };
    const prepared = await prepareIndependentReviewRetry({
      checkpoint,
      request: { commandId: "retry-strict", expectedActivityRevision: 9 },
      artifacts,
      repoRoot: cwd,
    });
    expect(prepared.prepared).toBe(true);
    expect(prepared.checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "queued",
    );
  });

  test("refuses final-only Retry when an earlier review is not independently accepted", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const approachReview = checkpoint.tasks.find((task) => task.id === "station_approach_review")!;
    approachReview.resolvedBinding = {
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "approach-review-agent",
      generation: 1,
    };

    await expect(
      prepareIndependentReviewRetry({
        checkpoint,
        request: { commandId: "retry-earlier", expectedActivityRevision: 9 },
        artifacts,
        repoRoot: cwd,
      }),
    ).rejects.toMatchObject({
      code: "earlier_review_unproven",
      message:
        "approachReview does not have an accepted independent result. Start a new Factory from this project to re-run the required reviews; the existing output is preserved.",
    });
    expect(checkpoint.commandIds).toEqual([]);
    expect(approachReview.status).toBe("completed");
    expect(checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "completed",
    );
  });

  test("fails closed when an earlier review has no direct author dependency", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const approachReview = checkpoint.tasks.find((task) => task.id === "station_approach_review")!;
    approachReview.dependsOn = [];

    await expect(
      prepareIndependentReviewRetry({
        checkpoint,
        request: { commandId: "retry-malformed-earlier", expectedActivityRevision: 9 },
        artifacts,
        repoRoot: cwd,
      }),
    ).rejects.toMatchObject({
      code: "earlier_review_unproven",
    });
    expect(checkpoint.commandIds).toEqual([]);
    expect(approachReview.status).toBe("completed");
    expect(checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "completed",
    );
  });

  test("does not infer a final review author from a role without a direct dependency", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const checker = checkpoint.tasks.find((task) => task.id === "station_checker")!;
    checker.dependsOn = [];

    const prepared = await prepareIndependentReviewRetry({
      checkpoint,
      request: { commandId: "retry-malformed-final", expectedActivityRevision: 9 },
      artifacts,
      repoRoot: cwd,
    });

    expect(prepared.prepared).toBe(false);
    expect(prepared.capture).toBeNull();
    expect(prepared.checkpoint).toBe(checkpoint);
    expect(checkpoint.commandIds).toEqual([]);
    expect(checker.status).toBe("completed");
  });

  test("refuses an exhausted final reviewer before reading the sealed capture", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const checker = checkpoint.tasks.find((task) => task.id === "station_checker")!;
    checker.attempts = checkpoint.assembly.limits.maxGenerationsPerRole;
    const captureAccess = vi.fn(async () => {
      throw new Error("capture access must not occur");
    });

    await expect(
      prepareIndependentReviewRetry({
        checkpoint,
        request: { commandId: "retry-exhausted-review", expectedActivityRevision: 9 },
        artifacts: { ...artifacts, listCaptures: captureAccess },
        repoRoot: cwd,
      }),
    ).rejects.toMatchObject({ code: "review_retry_exhausted" });
    expect(captureAccess).not.toHaveBeenCalled();
    expect(checkpoint.commandIds).toEqual([]);
    expect(checker.status).toBe("completed");
  });

  test("missing sealed Maker capture fails before checkpoint mutation", async () => {
    const { cwd, checkpoint, artifacts } = await fixture();
    const missing = { ...artifacts, listCaptures: async () => [] };
    await expect(
      prepareIndependentReviewRetry({
        checkpoint,
        request: { commandId: "retry-missing", expectedActivityRevision: 9 },
        artifacts: missing,
        repoRoot: cwd,
      }),
    ).rejects.toMatchObject({ code: "capture_missing" });
    expect(checkpoint.commandIds).toEqual([]);
    expect(checkpoint.tasks.find((task) => task.id === "station_checker")?.status).toBe(
      "completed",
    );
  });
});
