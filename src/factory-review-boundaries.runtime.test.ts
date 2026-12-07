import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { softwareApplicationPreset, softwarePrPreset } from "./assemblies/presets.shared";
import { compileStationGraph } from "./engine/compile-graph.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { factoryReviewActions } from "./factory-review-actions.shared";
import { createFactoryRuntime, type FactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { prepareOwnedReviewWorkspace } from "./recovery/owned-review-workspace.server";
import { reviewReadyBranch } from "./recovery/review-branch.shared";

const exec = promisify(execFile);
const roots: string[] = [];
const runtimes: FactoryRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Real local service/checkpoint/process boundaries; review output is a synthetic fixture, not live-provider proof. */
describe.each([
  { mode: "pull_request", packId: "pull-request.v1" },
  { mode: "greenfield_product", packId: "software-application.v1" },
] as const)("review Run/Fix runtime boundary: $mode", ({ mode, packId }) => {
  test("runs only the recorded app, rejects stale fixes, and opens one approval-gated repair without agents", async () => {
    const project = await realpath(
      await mkdtemp(path.join(tmpdir(), "factory-review-boundaries-")),
    );
    roots.push(project);
    await writeFile(
      path.join(project, "server.mjs"),
      `import http from 'node:http';
const server = http.createServer((request,response)=>{response.writeHead(200,{'content-type':'text/plain'});response.end('isolated review boundary');});
server.listen(Number(process.env.PORT),'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));
`,
    );
    await exec("git", ["init"], { cwd: project });
    await exec("git", ["add", "server.mjs"], { cwd: project });
    await exec(
      "git",
      [
        "-c",
        "user.name=Factory Test",
        "-c",
        "user.email=factory@test",
        "commit",
        "-m",
        "isolated fixture",
      ],
      { cwd: project },
    );
    // A review run works in a Factory-owned worktree of the project; its Fix
    // continues from the run's promoted review branch in another such worktree.
    const workspaces: Array<{ id: string; workspaceDirectory: string; projectId: string }> = [];
    const hostWorkspaces = {
      async create(input: { source: { path: string; projectId?: string } }) {
        const id =
          workspaces.length === 0 ? "wks_review_boundary" : `wks_review_${workspaces.length}`;
        workspaces.push({
          id,
          workspaceDirectory: input.source.path,
          projectId: input.source.projectId ?? "prj_review_boundary",
        });
        return { id, directory: input.source.path };
      },
      async list() {
        return { entries: [...workspaces], pageInfo: { hasMore: false, nextCursor: null } };
      },
    };
    let cwd = project;
    let reviewWorkspaceOwnership;
    if (mode === "pull_request") {
      const factoryParent = await realpath(
        await mkdtemp(path.join(tmpdir(), "factory-review-boundaries-parent-")),
      );
      roots.push(factoryParent);
      vi.stubEnv("OPENFACTORY_PARENT", factoryParent);
      const owned = await prepareOwnedReviewWorkspace({
        sourceCwd: project,
        requestId: "review-boundary",
        host: { workspaces: hostWorkspaces },
        title: "Review boundary",
        projectId: "prj_review_boundary",
      });
      cwd = owned.cwd;
      reviewWorkspaceOwnership = owned.ownership;
    }
    const pack = await loadPackFromDir(bundledPackRoot(packId));
    const bindings = [
      { provider: "codex/gpt-5.5" as const, independenceClass: "openai-codex", healthy: true },
      { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
    ];
    const preset = {
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.5" as const,
      documentationProvider: "codex/gpt-5.5" as const,
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    };
    const gitCommonDir = await resolveGitCommonDir(cwd);
    const service = createFactoryService({
      cwd,
      gitCommonDir,
      holderId: "review-boundary-fixture",
    });
    const assembly =
      mode === "pull_request" ? softwarePrPreset(preset) : softwareApplicationPreset(preset);
    assembly.limits.maxGenerationsPerRole = 5;
    const formed = await service.start({
      cwd,
      workspaceId: "wks_review_boundary",
      goal: "Preserve filtered exports.",
      packId,
      assembly,
      bindings,
      ...(reviewWorkspaceOwnership ? { reviewWorkspaceOwnership } : {}),
    });
    if (reviewWorkspaceOwnership) {
      const branch = reviewReadyBranch(
        formed.factoryId,
        (await service.ledger(formed.factoryId)).reviewBranch,
      );
      await exec(
        "git",
        ["update-ref", `refs/heads/${branch}`, reviewWorkspaceOwnership.baseCommit],
        {
          cwd,
        },
      );
      await service.recordReviewPromotion(
        formed.factoryId,
        branch,
        reviewWorkspaceOwnership.baseCommit,
      );
    }
    await service.updateStatus(formed.factoryId, "needs_attention", "synthetic_review_exhausted");
    const ledger = await service.ledger(formed.factoryId);
    if (!ledger.plan) throw new Error("Expected a formed plan");
    const graph = compileStationGraph(ledger.plan.stations);
    const reviewer = ledger.plan.stations.find((station) => station.reviewsOutput);
    const maker = ledger.plan.stations.find((station) => station.role === reviewer?.reviewsOutput);
    if (!reviewer || !maker) throw new Error("Expected a Maker/Checker pair");
    const checkpoint: NativeCheckpoint = {
      factoryId: formed.factoryId,
      epoch: ledger.epoch,
      revision: 41,
      assembly: ledger.assembly,
      plan: ledger.plan,
      goal: ledger.goal,
      cwd,
      commandIds: [],
      engineFacts: ["completed"],
      tasks: ledger.plan.stations.map((station) => ({
        id: station.stationId,
        role: station.role,
        sourceRole: station.sourceRole,
        skillId: station.skillId,
        provider: station.provider,
        authority: station.authority,
        parallelizable: station.parallelizable,
        dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
        status:
          station.stationId === reviewer.stationId
            ? "failed"
            : station.stationId === maker.stationId
              ? "completed"
              : "canceled",
        generation: 1,
        attempts: station.stationId === maker.stationId ? 5 : 1,
        ...(station.stationId === reviewer.stationId
          ? {
              lastResultGeneration: 1,
              lastRawText: JSON.stringify({
                verdict: "reject",
                blocking: ["Synthetic fixture: export drops filters."],
                nonBlocking: [],
              }),
            }
          : {}),
      })),
    };
    persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), checkpoint);
    const checkpointPath = path.join(
      factoryRoot(gitCommonDir, formed.factoryId),
      "engine-checkpoint.json",
    );
    const before = await readFile(checkpointPath);
    await service.shutdown();
    await writeFloorOverlay(
      cwd,
      {
        factoryId: formed.factoryId,
        receipts: emptyReceipts(),
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd,
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
      },
      formed.factoryId,
    );
    const created: unknown[] = [];
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost({
      workspaces: {
        ...hostWorkspaces,
        ref: (id: string) => ({
          refresh: async () =>
            workspaces.find((entry) => entry.id === id) ?? { workspaceDirectory: cwd },
        }),
      },
      agents: {
        list: async () => ({ entries: [] }),
        listHistory: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }),
        create: async (request: unknown) => {
          created.push(request);
          throw new Error("Repair preparation must not dispatch agents");
        },
      },
    } as never);
    runtimes.push(runtime);
    const request = { cwd, workspaceId: "wks_review_boundary", factoryId: formed.factoryId };
    const initial = await runtime.snapshot(request);
    expect(initial.mode).toBe(mode);
    expect(factoryReviewActions(initial).fix).toMatchObject({
      action: "start_repair",
      disabled: false,
    });
    expect(factoryReviewActions(initial, { busy: true }).fix.disabled).toBe(true);
    expect(factoryReviewActions(initial, { runPending: true }).run.disabled).toBe(true);
    const running = await runtime.run(request);
    expect(running.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(new URL(running.previewUrl!).port).not.toBe("6767");
    expect(await (await fetch(running.previewUrl!)).text()).toBe("isolated review boundary");
    expect(created).toEqual([]);
    expect(await readFile(checkpointPath)).toEqual(before);
    const command = {
      id: `review-repair-${mode}`,
      kind: "start_repair" as const,
      expectedRevision: running.revision,
      expectedActivityRevision: 41,
    };
    await expect(
      runtime.command({
        ...request,
        command: { ...command, id: `${command.id}-stale-activity`, expectedActivityRevision: 40 },
      }),
    ).rejects.toMatchObject({ code: "stale_activity" });
    await expect(
      runtime.command({
        ...request,
        command: {
          ...command,
          id: `${command.id}-stale-ledger`,
          expectedRevision: running.revision - 1,
        },
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });
    expect((await runtime.preflight({ cwd, workspaceId: request.workspaceId })).factoryIds).toEqual(
      [formed.factoryId],
    );
    const [child, replayed] = await Promise.all([
      runtime.command({ ...request, command }),
      runtime.command({ ...request, command }),
    ]);
    expect(replayed.factoryId).toBe(child.factoryId);
    expect(child).toMatchObject({
      mode,
      linkedFromFactoryId: formed.factoryId,
      status: "forming",
      pendingDecision: { id: "accept_plan" },
      receipts: emptyReceipts(),
    });
    expect(child.factoryId).not.toBe(formed.factoryId);
    expect(child.goal).toContain("export drops filters");
    expect(created).toEqual([]);
    expect(await readFile(checkpointPath)).toEqual(before);
    if (mode === "pull_request") {
      // The review Fix runs in its own Factory-owned workspace, not the parent's.
      const childWorkspace = workspaces.at(-1)!;
      expect(childWorkspace.id).not.toBe(request.workspaceId);
      expect(childWorkspace.workspaceDirectory).not.toBe(cwd);
      expect(
        (await runtime.preflight({ cwd, workspaceId: request.workspaceId })).factoryIds,
      ).toEqual([formed.factoryId]);
      expect(
        (
          await runtime.preflight({
            cwd: childWorkspace.workspaceDirectory,
            workspaceId: childWorkspace.id,
          })
        ).factoryIds,
      ).toEqual([child.factoryId]);
    } else {
      expect(
        (await runtime.preflight({ cwd, workspaceId: request.workspaceId })).factoryIds,
      ).toHaveLength(2);
    }
    expect((await runtime.snapshot(request)).previewUrl).toBeNull();
    expect(child.receipts?.runnable).toBe(false);
  }, 20_000);
});
