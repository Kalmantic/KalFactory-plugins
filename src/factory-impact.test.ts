import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "./assemblies/presets.shared";
import { currentFactoryCounts } from "./factory-impact.shared";
import { handleFactoryImpactGet } from "./factory-impact.server";
import { createFactoryService } from "./factory-service.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "./harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { writeFactoryRunReport } from "./projections/floor-overlay-io.server";
import { RUN_REPORT_RELATIVE } from "./projections/run-report.shared";
import { factoryRoot } from "./recovery/git-common-dir.server";
import {
  FACTORY_RUN_METADATA_FILE,
  loadFactory,
  writeSnapshotAtomic,
} from "./recovery/local-fs.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function savedFactory() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-impact-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  const commonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const assembly = softwareApplicationPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({ gitCommonDir: commonDir, holderId: "impact-test", cwd });
  const run = await service.start({
    goal: "Build a test application",
    cwd,
    workspaceId: "workspace_impact",
    packId: "software-application.v1",
    assembly,
    bindings: [
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
    ],
  });
  return { cwd, commonDir, run };
}

function context(cwd: string): PluginHandlerContext {
  return {
    openkals: {
      workspaces: {
        async list() {
          return {
            entries: [{ id: "workspace_impact", workspaceDirectory: cwd }],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    },
  } as unknown as PluginHandlerContext;
}

async function markDelivered(input: Awaited<ReturnType<typeof savedFactory>>) {
  const loaded = await loadFactory(input.commonDir, input.run.factoryId);
  await writeSnapshotAtomic(factoryRoot(input.commonDir, input.run.factoryId), {
    ...loaded.snapshot!,
    status: "verified",
  });
}

function report() {
  const gate = (id: string, bounceCount: number) => ({
    id,
    label: id,
    makerName: "Maker",
    makerProvider: "codex/gpt-5.4",
    checkerName: "Checker",
    checkerProvider: "claude/opus",
    independence: "independent" as const,
    verdict: "accept" as const,
    bounceCount,
    excerpt: "Accepted with evidence",
  });
  return {
    chains: [gate("first", 0), gate("second", 1)],
    catches: [
      {
        gate: "second",
        checkerName: "Checker",
        checkerProvider: "claude/opus",
        makerName: "Maker",
        makerProvider: "codex/gpt-5.4",
        summary: "Needs correction",
        outcome: "bounce" as const,
      },
    ],
    catchCount: 1,
    verified: [],
    pending: [],
    humanCounterfactual: "No measured human baseline",
    visual: [],
    runSteps: [],
    deploySteps: [],
  };
}

describe("Factory impact observed evidence", () => {
  test("current counts include only known statuses and confirmed live occupancy", () => {
    const row = (
      status: "running" | "needs_attention" | "waiting_for_provider",
      occupiesSlot: boolean | null,
    ) => ({
      factoryId: "factory_known",
      workspaceId: "workspace_impact",
      cwd: "/tmp/known",
      name: "Known",
      revision: 1,
      status,
      mode: "greenfield_product" as const,
      engineAttached: true,
      occupiesSlot,
      pendingDecisionId: null,
      pendingDecisionQuestion: null,
      stageLabel: null,
      lastActivityAt: null,
      attentionAgents: [],
    });
    expect(
      currentFactoryCounts({
        schemaVersion: 1,
        coverage: "partial",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [
          row("running", true),
          row("needs_attention", null),
          row("waiting_for_provider", false),
        ],
        errors: [{ cwd: null, factoryId: null, code: "scan_limit", message: "cap" }],
      }),
    ).toEqual({
      coverage: "partial",
      savedFactories: 3,
      occupyingSlots: 1,
      needsAttention: 2,
      providerWaits: 1,
      delivered: 0,
      unreadableFacts: 1,
    });
  });

  test("a running Factory with a verified agent permission wait counts as attention", () => {
    expect(
      currentFactoryCounts({
        schemaVersion: 1,
        coverage: "complete",
        observedAt: "2026-10-08T00:00:00.000Z",
        rows: [
          {
            factoryId: "factory_waiting",
            workspaceId: "workspace_impact",
            cwd: "/tmp/waiting",
            name: "Waiting",
            revision: 1,
            status: "running",
            mode: "greenfield_product",
            engineAttached: true,
            occupiesSlot: false,
            pendingDecisionId: null,
            pendingDecisionQuestion: null,
            stageLabel: "Implementation",
            lastActivityAt: null,
            attentionAgents: [
              {
                agentId: "agent_maker",
                stationId: "station_implementation",
                stationLabel: "Implementation",
              },
            ],
          },
        ],
        errors: [],
      }),
    ).toMatchObject({ savedFactories: 1, needsAttention: 1, providerWaits: 0 });
  });

  test("reports bounded review outcomes from an exact-ID report started within 30 days", async () => {
    const input = await savedFactory();
    await markDelivered(input);
    await writeFactoryRunReport(input.cwd, report(), input.run.factoryId);
    const observedAt = new Date().toISOString();
    const impact = await handleFactoryImpactGet({}, context(input.cwd), undefined, observedAt);
    expect(impact.window).toMatchObject({ basis: "run_started", days: 30 });
    expect(impact.current).toMatchObject({ coverage: "complete", savedFactories: 1, delivered: 1 });
    expect(impact.reviews).toEqual({
      coverage: "complete",
      eligibleRuns: 1,
      reportedRuns: 1,
      acceptedGates: 2,
      firstPassAcceptedGates: 1,
      reviewBounces: 1,
      excludedLegacyRuns: 0,
      excludedOlderRuns: 0,
      unreadableReviewRecords: 0,
    });
  });

  test("legacy-only cwd report cannot impersonate the exact Factory report", async () => {
    const input = await savedFactory();
    await markDelivered(input);
    await mkdir(path.join(input.cwd, ".openfactory"), { recursive: true });
    await writeFile(path.join(input.cwd, RUN_REPORT_RELATIVE), JSON.stringify(report()));
    const impact = await handleFactoryImpactGet({}, context(input.cwd));
    expect(impact.reviews).toMatchObject({
      coverage: "partial",
      eligibleRuns: 1,
      reportedRuns: 0,
      unreadableReviewRecords: 1,
    });
  });

  test("old runs are excluded by recorded start time without becoming recent activity", async () => {
    const input = await savedFactory();
    await markDelivered(input);
    await writeFactoryRunReport(input.cwd, report(), input.run.factoryId);
    const metadataPath = path.join(
      factoryRoot(input.commonDir, input.run.factoryId),
      FACTORY_RUN_METADATA_FILE,
    );
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    await writeFile(
      metadataPath,
      JSON.stringify({ ...metadata, createdAt: "2020-01-01T00:00:00.000Z" }),
    );
    const impact = await handleFactoryImpactGet({}, context(input.cwd));
    expect(impact.reviews).toMatchObject({
      coverage: "complete",
      eligibleRuns: 0,
      reportedRuns: 0,
      excludedOlderRuns: 1,
    });
  });

  test("a delivered legacy run without recorded start time is excluded, not assigned to today", async () => {
    const input = await savedFactory();
    await markDelivered(input);
    await writeFactoryRunReport(input.cwd, report(), input.run.factoryId);
    await unlink(
      path.join(factoryRoot(input.commonDir, input.run.factoryId), FACTORY_RUN_METADATA_FILE),
    );
    const impact = await handleFactoryImpactGet({}, context(input.cwd));
    expect(impact.reviews).toMatchObject({
      coverage: "partial",
      eligibleRuns: 0,
      reportedRuns: 0,
      excludedLegacyRuns: 1,
    });
  });

  test("an oversized exact report produces partial coverage without reading unbounded bytes", async () => {
    const input = await savedFactory();
    await markDelivered(input);
    const reportPath = path.join(
      input.cwd,
      ".openfactory",
      `run-report.${input.run.factoryId}.json`,
    );
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, "x".repeat(1024 * 1024 + 1));
    const impact = await handleFactoryImpactGet({}, context(input.cwd));
    expect(impact.reviews).toMatchObject({
      coverage: "partial",
      eligibleRuns: 1,
      reportedRuns: 0,
      unreadableReviewRecords: 1,
    });
  });
});
