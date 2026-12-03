import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { createFactoryRuntime } from "../factory-runtime.server";
import { startDispatch } from "../factory-dispatch.server";
import { createFactoryService } from "../factory-service.server";
import type { AgentHost } from "../execution/agent-host.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { factoryRoot } from "./git-common-dir.server";
import { writeFloorOverlay } from "../projections/floor-overlay-io.server";
import { stationFailedDecision } from "../governor/decisions.shared";
import { persistNativeCheckpointDurablySync } from "../engine/native-checkpoint-io.server";
import {
  reserveManagedPiAttempt,
  acknowledgeManagedPiCreation,
  prepareManagedPiDispatch,
  acknowledgeManagedPiDispatch,
  settleManagedPiTurn,
  acceptManagedPiReceipt,
  acknowledgeManagedPiCompletion,
} from "../engine/managed-pi-attempt.shared";

test("a completed Pi review remains visible after restart and a refused dispatch", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-completed-pi-view-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "reviewed content\n");
    execFileSync("git", ["add", "README.md"], { cwd });
    execFileSync(
      "git",
      ["-c", "user.email=factory@test", "-c", "user.name=Factory", "commit", "-qm", "review"],
      { cwd },
    );
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const gitCommonDir = path.join(cwd, ".git");
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const pool = ["codex/gpt-5.4", "claude/opus"] as const;
    const assembly = softwarePrPreset({
      packDigest: pack.digest,
      defaultMakerProvider: pool[0],
      documentationProvider: pool[0],
      providerPool: [...pool],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const bindings = [
      { provider: pool[0], independenceClass: "openai-codex", healthy: true },
      { provider: pool[1], independenceClass: "anthropic-claude", healthy: true },
    ];
    const initial = createFactoryService({ cwd, gitCommonDir, holderId: "pi-view-initial" });
    const started = await initial.start({
      cwd,
      goal: "Review issue 42",
      packId: pack.pack.id,
      assembly,
      bindings,
      reviewSource: { kind: "user_provided_issue", identifier: "42" },
    });
    const branch = `issue-42-${started.factoryId}`;
    execFileSync("git", ["update-ref", `refs/heads/${branch}`, commit], { cwd });
    await initial.updateStatus(started.factoryId, "verified", "qa_delivered");
    await initial.recordReviewPromotion(started.factoryId, branch, commit);
    const ledger = await initial.ledger(started.factoryId);
    if (!ledger.plan) throw new Error("Missing fixture plan");
    const goal = {
      version: 1 as const,
      goalId: "goal-1",
      generation: 1,
      objectiveDigest: "a".repeat(64),
      sessionId: "session-1",
      status: "active" as const,
      revision: 0,
      visibility: "branch-visible" as const,
    };
    let attempt = reserveManagedPiAttempt({
      version: 1,
      factoryId: started.factoryId,
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 1,
      provider: "pi/model",
      authority: "read",
      attemptId: "attempt-1",
      goalId: goal.goalId,
      objectiveDigest: goal.objectiveDigest,
    });
    attempt = acknowledgeManagedPiCreation(attempt, "agent-1", goal);
    attempt = prepareManagedPiDispatch(attempt, "dispatch-1", "b".repeat(64));
    attempt = acknowledgeManagedPiDispatch(attempt, "dispatch-1", "turn-1");
    attempt = settleManagedPiTurn(attempt, "dispatch-1", "turn-1");
    attempt = acceptManagedPiReceipt(attempt, {
      receiptDigest: "c".repeat(64),
      completionCommandId: "complete-1",
    });
    attempt = acknowledgeManagedPiCompletion(attempt, {
      ...goal,
      status: "completed",
      revision: 1,
    });
    persistNativeCheckpointDurablySync(factoryRoot(gitCommonDir, started.factoryId), {
      factoryId: started.factoryId,
      epoch: ledger.epoch,
      revision: 1,
      assembly,
      plan: ledger.plan,
      goal: ledger.goal,
      cwd,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "pi/model",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "completed",
          generation: 1,
          attempts: 1,
        },
      ],
      managedPiAttempts: [attempt],
      commandIds: [],
      engineFacts: ["completed"],
    });
    await initial.shutdown();
    const view = async () => {
      const runtime = createFactoryRuntime();
      try {
        return await runtime.snapshot({ cwd, factoryId: started.factoryId });
      } finally {
        await runtime.shutdown();
      }
    };
    const before = await view();
    expect(before.deliveryLabel).toBe("verified");
    expect(before.reviewBranch).toBe(branch);
    const host: AgentHost = {
      async create() {
        throw new Error("Unexpected agent spawn");
      },
      async list() {
        return [];
      },
      ref() {
        throw new Error("Unexpected agent access");
      },
    };
    const retry = createFactoryService({ cwd, gitCommonDir, holderId: "pi-view-retry" });
    const guarded = await startDispatch({
      service: retry,
      factoryId: started.factoryId,
      cwd,
      host,
      pack,
      restore: true,
    });
    expect("overlay" in guarded && guarded.overlay.error).toMatch(/cannot be proven stopped/i);
    if (!("overlay" in guarded)) throw new Error("Expected refused dispatch");
    expect(guarded.overlay.pendingDecision?.id).toBe("managed_pi_recovery_required");
    expect(guarded.overlay.pendingDecision?.options.map((option) => option.id)).toEqual([
      "diagnostics",
    ]);
    await retry.shutdown();
    const after = await view();
    expect(after.deliveryLabel).toBe("verified");
    expect(after.reviewBranch).toBe(branch);
    await writeFile(
      path.join(factoryRoot(gitCommonDir, started.factoryId), "engine-checkpoint.json"),
      "{broken",
    );
    const damagedRetry = createFactoryService({ cwd, gitCommonDir, holderId: "pi-view-damaged" });
    const damaged = await startDispatch({
      service: damagedRetry,
      factoryId: started.factoryId,
      cwd,
      host,
      pack,
      restore: true,
    });
    expect("overlay" in damaged && damaged.overlay.error).toMatch(
      /checkpoint cannot be safely read/i,
    );
    await damagedRetry.shutdown();
    const afterDamage = await view();
    expect(afterDamage.deliveryLabel).toBe("verified");
    expect(afterDamage.reviewBranch).toBe(branch);
    expect(
      execFileSync("git", ["rev-parse", `refs/heads/${branch}`], { cwd, encoding: "utf8" }).trim(),
    ).toBe(commit);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("restart replaces an old retry decision when a Pi attempt needs manual recovery", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-pi-recovery-view-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "test\n");
    execFileSync("git", ["add", "README.md"], { cwd });
    execFileSync(
      "git",
      ["-c", "user.email=factory@test", "-c", "user.name=Factory", "commit", "-qm", "init"],
      { cwd },
    );
    const gitCommonDir = path.join(cwd, ".git");
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const service = createFactoryService({ cwd, gitCommonDir, holderId: "pi-reload-test" });
    const started = await service.start({
      cwd,
      goal: "Review issue 43",
      packId: pack.pack.id,
      assembly,
      bindings: [
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      ],
    });
    await service.updateStatus(
      started.factoryId,
      "needs_attention",
      "managed_pi_checkpoint_uncertain",
    );
    const ledger = await service.ledger(started.factoryId);
    if (!ledger.plan) throw new Error("Missing fixture plan");
    const attempt = reserveManagedPiAttempt({
      version: 1,
      factoryId: started.factoryId,
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 1,
      provider: "pi/model",
      authority: "read",
      attemptId: "attempt-1",
      goalId: "goal-1",
      objectiveDigest: "a".repeat(64),
    });
    persistNativeCheckpointDurablySync(factoryRoot(gitCommonDir, started.factoryId), {
      factoryId: started.factoryId,
      epoch: ledger.epoch,
      revision: 1,
      assembly,
      plan: ledger.plan,
      goal: ledger.goal,
      cwd,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "pi/model",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      managedPiAttempts: [attempt],
      commandIds: [],
      engineFacts: [],
    });
    await writeFloorOverlay(cwd, {
      factoryId: started.factoryId,
      error: "Previous Pi attempt is uncertain",
      pendingDecision: stationFailedDecision("Previous Pi attempt is uncertain"),
    });
    await service.shutdown();
    const runtime = createFactoryRuntime();
    try {
      const snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(snapshot.status).toBe("needs_attention");
      expect(snapshot.pendingDecision?.id).toBe("managed_pi_recovery_required");
      expect(snapshot.pendingDecision?.question).toMatch(/manual recovery/i);
      expect(snapshot.pendingDecision?.options.map((option) => option.id)).toEqual(["diagnostics"]);
    } finally {
      await runtime.shutdown();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
