import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import { compileStationGraph } from "./engine/compile-graph.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
} from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { loadFloorOverlay, writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { floorOverlayRelative } from "./projections/floor-overlay.shared";
import { factoryRoot } from "./recovery/git-common-dir.server";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-host-reproof-runtime-"));
  roots.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  const gitCommonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: bindings[0].provider,
    documentationProvider: bindings[0].provider,
    providerPool: bindings.map((item) => item.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_selected",
    goal: "Verify the sealed pull request output",
    packId: pack.pack.id,
    assembly,
    bindings,
  });
  const snapshot = await service.command(formed.factoryId, {
    id: "accept-fixture-plan",
    kind: "accept_plan",
    expectedRevision: formed.revision,
  });
  await service.shutdown();
  return { cwd, gitCommonDir, snapshot };
}

function host(cwd: string, createAgent = vi.fn()): openKalsApi {
  return {
    workspaces: {
      ref() {
        return {
          async refresh() {
            return { workspaceDirectory: cwd };
          },
        };
      },
    },
    agents: {
      create: createAgent,
      async list() {
        return { entries: [] };
      },
    },
  } as unknown as openKalsApi;
}

describe("Factory host reproof runtime wiring", () => {
  test("fences workspace ownership and status before persisting a host decision", async () => {
    const { cwd, gitCommonDir, snapshot } = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(host(cwd));
    try {
      await expect(
        runtime.hostReproofContext({
          cwd,
          workspaceId: "wks_other",
          factoryId: snapshot.factoryId,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });

      const context = await runtime.hostReproofContext({
        cwd,
        workspaceId: "wks_selected",
        factoryId: snapshot.factoryId,
      });
      expect(context).toMatchObject({ available: false, revision: snapshot.revision });
      expect(context.reason).toMatch(/only when delivery is waiting/i);

      await expect(
        runtime.hostReproof({
          requestId: "reproof-before-needs-attention",
          cwd,
          workspaceId: "wks_selected",
          factoryId: snapshot.factoryId,
          expectedRevision: snapshot.revision,
          expectedCaptureDigest: "a".repeat(40),
          expectedStartCommandDigest: `sha256:${"b".repeat(64)}`,
          readyPath: "/",
        }),
      ).rejects.toMatchObject({ code: "host_reproof_unavailable" });
      await expect(
        access(path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "host-reproof.v1.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await runtime.shutdown();
    }
  });

  test("projects sidebar seats without restoring a running Factory", async () => {
    const { cwd, snapshot } = await fixture();
    const createAgent = vi.fn();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(
      host(cwd, createAgent),
    );
    try {
      await expect(
        runtime.seats({
          cwd,
          workspaceId: "wks_selected",
          factoryId: snapshot.factoryId,
        }),
      ).resolves.toHaveLength(3);
      expect(createAgent).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  });

  test("projects a reopened needs-attention overlay without rewriting it", async () => {
    const fixture = await sealedReproofFixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(
      host(fixture.cwd),
    );
    try {
      await writeFloorOverlay(
        fixture.cwd,
        {
          factoryId: fixture.factoryId,
          error: "Delivery requires the runnable receipt",
        },
        fixture.factoryId,
      );
      const overlayPath = path.join(fixture.cwd, floorOverlayRelative(fixture.factoryId));
      const overlayBefore = await readFile(overlayPath, "utf8");

      const refreshed = await runtime.snapshot({
        cwd: fixture.cwd,
        workspaceId: "wks_selected",
        factoryId: fixture.factoryId,
      });
      const checkpoint = await loadNativeCheckpoint(
        factoryRoot(fixture.gitCommonDir, fixture.factoryId),
      );
      expect(checkpoint).not.toBeNull();
      expect(refreshed).toMatchObject({
        activityRevision: checkpoint!.revision,
        retryActivityRevision: checkpoint!.revision,
        watch: {
          routing: {
            ran: checkpoint!.tasks.map((task) => task.id),
          },
        },
      });
      await expect(readFile(overlayPath, "utf8")).resolves.toBe(overlayBefore);
    } finally {
      await runtime.shutdown();
    }
  });

  test.each([true, false])(
    "replaces a stale preview cache with fresh readiness %s",
    async (ready) => {
      const fixture = await sealedReproofFixture();
      let releaseProof!: () => void;
      let markProofStarted!: () => void;
      const proofStarted = new Promise<void>((resolve) => {
        markProofStarted = resolve;
      });
      const proofGate = new Promise<void>((resolve) => {
        releaseProof = resolve;
      });
      const runtime = createFactoryRuntime({
        skipLiveModes: true,
        bindings: [],
        async proveWorkingApp() {
          markProofStarted();
          await proofGate;
          return {
            crashed: false,
            ready,
            exitCode: null,
            signal: null,
            httpStatus: ready ? 200 : 503,
            pageStatus: 200,
            pageBody: "<main>Fresh host proof</main>",
            screenshotPng: null,
            primaryPath: "/",
          };
        },
      }).withHost(host(fixture.cwd));
      try {
        await writeFloorOverlay(
          fixture.cwd,
          {
            factoryId: fixture.factoryId,
            receipts: {
              approach: true,
              intent: true,
              experience: false,
              technical: true,
              runnable: true,
              dependency: true,
              knowledge: false,
              integrity: true,
            },
            runnable: {
              startCommand: ["node", "server.mjs"],
              cwd: fixture.cwd,
              crashed: false,
              ready: true,
              exitCode: null,
              signal: null,
              httpStatus: 200,
              primaryPath: "/",
            },
            error: "Delivery requires the runnable receipt",
          },
          fixture.factoryId,
        );
        await runtime.run({
          cwd: fixture.cwd,
          workspaceId: "wks_selected",
          factoryId: fixture.factoryId,
        });
        const context = await runtime.hostReproofContext({
          cwd: fixture.cwd,
          workspaceId: "wks_selected",
          factoryId: fixture.factoryId,
        });
        expect(context).toMatchObject({ available: true, attemptedPath: "/" });
        const reproof = runtime.hostReproof({
          requestId: "fresh-host-proof",
          cwd: fixture.cwd,
          workspaceId: "wks_selected",
          factoryId: fixture.factoryId,
          expectedRevision: context.revision!,
          expectedCaptureDigest: context.captureDigest!,
          expectedStartCommandDigest: context.startCommandDigest!,
          readyPath: "/",
        });
        await proofStarted;
        const queuedSnapshot = runtime.snapshot({
          cwd: fixture.cwd,
          workspaceId: "wks_selected",
          factoryId: fixture.factoryId,
        });
        const queuedRun = runtime.run({
          cwd: fixture.cwd,
          workspaceId: "wks_selected",
          factoryId: fixture.factoryId,
        });
        releaseProof();
        const [reproved, refreshed, rerun] = await Promise.all([
          reproof,
          queuedSnapshot,
          queuedRun,
        ]);
        const expectedError = ready ? null : "Delivery requires the runnable receipt";

        expect(reproved.snapshot).toMatchObject({
          error: expectedError,
          receipts: { runnable: ready },
          runnable: { ready, crashed: false, primaryPath: "/" },
        });
        expect(refreshed).toMatchObject({ error: expectedError, receipts: { runnable: ready } });
        expect(rerun.error).toBe(expectedError);
        expect(rerun.receipts?.runnable).toBe(ready);
        expect(rerun.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
        await expect(
          runtime.snapshot({
            cwd: fixture.cwd,
            workspaceId: "wks_selected",
            factoryId: fixture.factoryId,
          }),
        ).resolves.toMatchObject({ error: expectedError, receipts: { runnable: ready } });
        await expect(
          runtime.snapshot({
            cwd: fixture.cwd,
            workspaceId: "wks_selected",
            factoryId: fixture.factoryId,
          }),
        ).resolves.toMatchObject({ error: expectedError, receipts: { runnable: ready } });
        await expect(loadFloorOverlay(fixture.cwd, fixture.factoryId)).resolves.toMatchObject({
          error: expectedError,
          receipts: { runnable: ready },
        });
        await expect(loadFloorOverlay(fixture.cwd)).resolves.toMatchObject({
          error: expectedError,
          receipts: { runnable: ready },
        });
      } finally {
        await runtime.shutdown();
      }
    },
    // A real git fixture and host proof take about 2.5s alone; the default 5s runs out under load.
    20_000,
  );
});

async function sealedReproofFixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-host-reproof-sealed-runtime-"));
  roots.push(cwd);
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "host reproof fixture\n");
  await writeFile(path.join(cwd, "server.mjs"), previewServer());
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  const gitCommonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: bindings[0].provider,
    documentationProvider: bindings[0].provider,
    providerPool: bindings.map((item) => item.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "sealed-runtime-fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_selected",
    goal: "Verify a sealed pull request output",
    packId: pack.pack.id,
    assembly,
    bindings,
  });
  await service.command(formed.factoryId, {
    id: "accept-sealed-runtime-fixture",
    kind: "accept_plan",
    expectedRevision: formed.revision,
  });
  await service.updateStatus(formed.factoryId, "needs_attention", "delivery_blocked");
  const ledger = await service.ledger(formed.factoryId);
  if (!ledger.plan) throw new Error("Fixture did not persist a Factory plan");
  const artifacts = await createGitArtifactStore({ repoRoot: cwd });
  const capture = await artifacts.capture({
    cwd,
    factoryId: formed.factoryId,
    revision: "station_implementation-1",
  });
  await artifacts.syncWorkingTree({ cwd, commit: capture.commit });
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "module-captures.json"),
    `${JSON.stringify({
      $productCapture: {
        stationId: "station_implementation",
        commit: capture.commit,
        digest: capture.digest,
      },
    })}\n`,
  );
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), {
    factoryId: formed.factoryId,
    epoch: 1,
    revision: ledger.revision,
    assembly: ledger.assembly,
    plan: ledger.plan,
    goal: ledger.goal,
    cwd,
    tasks: compileStationGraph(ledger.plan.stations).map((station) => ({
      id: station.id,
      role: station.role,
      sourceRole: station.sourceRole,
      skillId: station.skillId,
      provider: station.provider,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: station.dependsOn,
      status: "completed" as const,
      generation: 1,
      attempts: 1,
      ...(station.authority === "verify"
        ? { lastRawText: JSON.stringify({ verdict: "accept", blocking: [] }) }
        : {}),
      resolvedBinding: {
        provider: station.authority === "verify" ? "claude/opus" : "codex/gpt-5.4",
        independenceClass: station.authority === "verify" ? "anthropic-claude" : "openai-codex",
        agentId: `agent_${station.id}`,
        generation: 1,
      },
    })),
    commandIds: [],
    engineFacts: ["accepted", "queued", "started", "checkpointed", "completed"],
  } satisfies NativeCheckpoint);
  await service.shutdown();
  return { cwd, factoryId: formed.factoryId, gitCommonDir };
}

function previewServer(): string {
  return `import http from "node:http";
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<main>Preview</main>");
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
}
