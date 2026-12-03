import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { createFactoryRuntime } from "./factory-runtime.server";
import { MISMATCHED_CHECKPOINT_MESSAGE } from "./factory-checkpoint-progress.shared";
import { createFactoryService } from "./factory-service.server";
import { softwarePrPreset } from "./assemblies/presets.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { factoryRoot } from "./recovery/git-common-dir.server";
import { verifyOwnedReviewWorkspace } from "./recovery/owned-review-workspace.server";
import { ownedReviewFixture } from "./test-fixtures/owned-review-runtime";

const execFileAsync = promisify(execFile);

test("Recover creates a separate owned review workspace when the saved checkpoint belongs to another Factory", async () => {
  const owned = await ownedReviewFixture();
  const { cwd, ownership, workspaceId, openkals } = owned;
  let runtime: ReturnType<typeof createFactoryRuntime> | undefined;
  try {
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
      resolvedProviderClasses: { codex: "openai-codex" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const service = createFactoryService({
      cwd,
      gitCommonDir: ownership.gitCommonDir,
      holderId: "owned-review-recovery-fixture",
    });
    const started = await service.start({
      cwd,
      workspaceId,
      goal: "Keep the original project safe while recovering the review",
      packId: "pull-request.v1",
      assembly,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
      reviewSource: { kind: "user_provided_issue", identifier: "123" },
      reviewWorkspaceOwnership: ownership,
    });
    const branch = `issue-123-${started.factoryId}`;
    await execFileAsync("git", ["update-ref", `refs/heads/${branch}`, ownership.baseCommit], {
      cwd: ownership.sourceCwd,
    });
    await service.recordReviewPromotion(started.factoryId, branch, ownership.baseCommit);
    await service.updateStatus(started.factoryId, "needs_attention", "fixture_blocked");
    const ledger = await service.ledger(started.factoryId);
    const graph = compileStationGraph(ledger.plan!.stations);
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_foreign01",
      epoch: ledger.epoch,
      revision: 17,
      assembly: ledger.assembly,
      plan: ledger.plan!,
      goal: ledger.goal,
      cwd,
      commandIds: [],
      engineFacts: ["completed"],
      tasks: ledger.plan!.stations.map((station) => ({
        id: station.stationId,
        name: station.name,
        instructions: station.instructions,
        role: station.role,
        sourceRole: station.sourceRole,
        skillId: station.skillId,
        provider: station.provider,
        authority: station.authority,
        parallelizable: station.parallelizable,
        dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
        status: "completed",
        generation: 1,
        attempts: 1,
      })),
    };
    persistNativeCheckpointSync(factoryRoot(ownership.gitCommonDir, started.factoryId), checkpoint);
    const checkpointPath = path.join(
      factoryRoot(ownership.gitCommonDir, started.factoryId),
      "engine-checkpoint.json",
    );
    const checkpointBefore = await readFile(checkpointPath);
    await service.shutdown();

    runtime = createFactoryRuntime({ openkals, skipLiveModes: true });
    const blocked = await runtime.snapshot({ cwd, workspaceId, factoryId: started.factoryId });
    expect(blocked).toMatchObject({
      status: "needs_attention",
      error: MISMATCHED_CHECKPOINT_MESSAGE,
    });
    const recovered = await runtime.command({
      cwd,
      workspaceId,
      factoryId: started.factoryId,
      command: { id: "recover-owned-review", expectedRevision: ledger.revision, kind: "recover" },
    });
    expect(recovered.factoryId).not.toBe(started.factoryId);
    expect(recovered.linkedFromFactoryId).toBe(started.factoryId);
    expect(recovered.status).toBe("forming");
    expect(await readFile(checkpointPath)).toEqual(checkpointBefore);
    expect(recovered.executionWorkspaceId).not.toBe(workspaceId);
    const child = owned.entries.find((entry) => entry.id === recovered.executionWorkspaceId);
    expect(child).toBeDefined();
    expect(child!.workspaceDirectory).not.toBe(cwd);
    const childHead = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: child!.workspaceDirectory,
    });
    expect(childHead.stdout.trim()).toBe(ownership.baseCommit);
    await verifyOwnedReviewWorkspace({ cwd, ownership });
    await runtime.shutdown();
    runtime = undefined;
    const inspection = createFactoryService({
      cwd,
      gitCommonDir: ownership.gitCommonDir,
      holderId: "inspect-owned-review-recovery",
    });
    try {
      const childLedger = await inspection.ledger(recovered.factoryId);
      expect(childLedger.executionWorkspaceId).toBe(child!.id);
      expect(childLedger.reviewWorkspaceOwnership).toBeDefined();
      await verifyOwnedReviewWorkspace({
        cwd: child!.workspaceDirectory,
        ownership: childLedger.reviewWorkspaceOwnership!,
      });
    } finally {
      await inspection.shutdown();
    }
    expect(await readFile(path.join(ownership.sourceCwd, "README.md"), "utf8")).toBe(
      "Preserve the original project.\n",
    );
  } finally {
    await runtime?.shutdown();
    await owned.cleanup();
  }
}, 20_000);
