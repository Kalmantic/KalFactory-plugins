import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import {
  persistNativeCheckpointSync,
  loadNativeCheckpoint,
} from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import {
  startDispatch,
  validateOptionalCheckpointHostBrowserEvidence,
} from "./factory-dispatch.server";
import { createFactoryRuntime, overlayDecisions } from "./factory-runtime.server";
import { archivedRestartDecision } from "./governor/decisions.shared";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory, replayEvents } from "./recovery/local-fs.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { buildRunReport, RUN_REPORT_RELATIVE } from "./projections/run-report.shared";
import {
  emptyReceipts,
  floorOverlayRelative,
  FLOOR_OVERLAY_RELATIVE,
} from "./projections/floor-overlay.shared";
import type { AgentHost } from "./execution/agent-host.shared";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { createFileHostBrowserEvidenceStore } from "./execution/host-browser-evidence-store.server";
import {
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
} from "./execution/host-browser-verification.shared";
import { stampHostBrowserVerificationReview } from "./execution/host-browser-verification.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { proposeInitialPlan } from "./governor/adaptive-governor.server";
import {
  INCOMPATIBLE_CHECKPOINT_MESSAGE,
  MISMATCHED_CHECKPOINT_MESSAGE,
  UNREADABLE_CHECKPOINT_MESSAGE,
} from "./factory-checkpoint-progress.shared";
import { replacementRunCommand } from "./factory-resume.shared";
import { ownedReviewFixture } from "./test-fixtures/owned-review-runtime";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const ownedCleanups: Array<() => Promise<void>> = [];
const activeRuntimeRoots = new Set<string>();
let priorEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "factory-retry-home-")));
  roots.push(home);
  const templates = path.join(home, "git-templates");
  const factories = path.join(home, "factories");
  await Promise.all([mkdir(templates), mkdir(factories)]);
  const isolatedEnv: Record<string, string | undefined> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    OPENKALS_HOME: path.join(home, "openkals"),
    OPENFACTORY_PARENT: factories,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    GIT_CONFIG: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_TEMPLATE_DIR: templates,
    GIT_AUTHOR_NAME: "Factory Test",
    GIT_AUTHOR_EMAIL: "factory-test@example.invalid",
    GIT_COMMITTER_NAME: "Factory Test",
    GIT_COMMITTER_EMAIL: "factory-test@example.invalid",
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_NAMESPACE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  };
  priorEnv = Object.fromEntries(Object.keys(isolatedEnv).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(isolatedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterEach(async () => {
  try {
    for (const cleanup of ownedCleanups.splice(0)) await cleanup();
  } finally {
    for (const [key, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const cleanupRoots = roots.splice(0);
    if (activeRuntimeRoots.size === 0) {
      await Promise.all(cleanupRoots.map((root) => rm(root, { recursive: true, force: true })));
    } else {
      console.warn("Retaining retry test fixtures because runtime shutdown has not completed.");
    }
  }
});

async function needsAttentionFixture(options?: { owned?: boolean }) {
  const owned = options?.owned ? await ownedReviewFixture() : undefined;
  if (owned) ownedCleanups.push(owned.cleanup);
  const cwd = owned?.cwd ?? (await mkdtemp(path.join(tmpdir(), "factory-retry-precondition-")));
  if (!owned) {
    roots.push(cwd);
    await execFileAsync("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "retry fixture\n");
    await execFileAsync("git", ["add", "README.md"], { cwd });
    await execFileAsync(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
      { cwd },
    );
  }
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
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "retry-fixture" });
  const formed = await service.start({
    cwd,
    ...(owned
      ? {
          workspaceId: owned.workspaceId,
          reviewSource: { kind: "user_provided_issue" as const, identifier: "123" },
          reviewWorkspaceOwnership: owned.ownership,
        }
      : {}),
    goal: "Retry the preserved review without changing the Maker output",
    packId: "pull-request.v1",
    assembly,
    bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
  });
  if (owned) {
    const branch = `issue-123-${formed.factoryId}`;
    await execFileAsync("git", ["update-ref", `refs/heads/${branch}`, owned.ownership.baseCommit], {
      cwd: owned.ownership.sourceCwd,
    });
    await service.recordReviewPromotion(formed.factoryId, branch, owned.ownership.baseCommit);
  }
  await service.updateStatus(formed.factoryId, "needs_attention", "fixture_blocked");
  const ledger = await service.ledger(formed.factoryId);
  const graph = compileStationGraph(ledger.plan!.stations);
  const checkpoint: NativeCheckpoint = {
    factoryId: formed.factoryId,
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
      ...(owned ? { name: station.name, instructions: station.instructions } : {}),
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
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), checkpoint);
  await service.shutdown();
  return { checkpoint, cwd, factoryId: formed.factoryId, gitCommonDir, ledger, owned };
}

async function genericHostEvidenceFixture(options: {
  hostEvidence: "valid" | "invalid" | "absent";
  lookPath: "legacy" | "generic" | "relativeReceipt" | "receipt" | "whitespace";
  requiredHostEvidence?: boolean;
  owned?: boolean;
}) {
  const owned = options.owned ? await ownedReviewFixture() : undefined;
  if (owned) ownedCleanups.push(owned.cleanup);
  const cwd = owned?.cwd ?? (await mkdtemp(path.join(tmpdir(), "factory-invalid-host-evidence-")));
  if (!owned) {
    roots.push(cwd);
    await execFileAsync("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "invalid Host evidence fixture\n");
    await execFileAsync("git", ["add", "README.md"], { cwd });
    await execFileAsync(
      "git",
      ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
      { cwd },
    );
  }
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: bindings[0].provider,
    documentationProvider: bindings[0].provider,
    providerPool: bindings.map((binding) => binding.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({
    cwd,
    gitCommonDir,
    holderId: "verified-invalid-host-fixture",
  });
  const goal = "Reject invalid retained Host evidence before retry";
  const initialPlan = proposeInitialPlan({
    pack: pack.pack,
    assembly,
    bindings,
    goal,
  });
  const plan = {
    ...initialPlan,
    ...(options.requiredHostEvidence ? { hostBrowserEvidence: "required" as const } : {}),
  };
  const formed = await service.start({
    cwd,
    ...(owned
      ? {
          workspaceId: owned.workspaceId,
          reviewSource: { kind: "user_provided_issue" as const, identifier: "123" },
          reviewWorkspaceOwnership: owned.ownership,
        }
      : {}),
    goal,
    packId: "pull-request.v1",
    assembly,
    bindings,
    planOverride: plan,
  });
  let requiredIntentDigest: `sha256:${string}` | undefined;
  if (options.requiredHostEvidence) {
    const intent = {
      revision: 1,
      originalGoal: goal,
      outcomes: [
        {
          id: "working_product",
          statement: "The prepared product works at wide and compact sizes.",
          observableEvidence: "The primary product journey is visible at both viewports.",
        },
      ],
    };
    requiredIntentDigest = intentContractDigest(intent);
    await pinApprovedIntent({
      cwd,
      factoryId: formed.factoryId,
      intent,
      digest: requiredIntentDigest,
    });
  }
  const initialLedger = await service.ledger(formed.factoryId);
  const graph = compileStationGraph(initialLedger.plan!.stations);
  const checkpoint: NativeCheckpoint = {
    factoryId: formed.factoryId,
    epoch: initialLedger.epoch,
    revision: 17,
    assembly: initialLedger.assembly,
    plan: initialLedger.plan!,
    goal: initialLedger.goal,
    cwd,
    ...(requiredIntentDigest ? { intentDigest: requiredIntentDigest } : {}),
    commandIds: [],
    engineFacts: ["completed"],
    tasks: initialLedger.plan!.stations.map((station) => ({
      id: station.stationId,
      ...(owned ? { name: station.name, instructions: station.instructions } : {}),
      role: station.role,
      sourceRole: station.sourceRole,
      skillId: station.skillId,
      provider: station.provider,
      independenceClass: station.independenceClass,
      authority: station.authority,
      parallelizable: station.parallelizable,
      dependsOn: graph.find((node) => node.id === station.stationId)?.dependsOn ?? [],
      status: "completed",
      generation: 1,
      attempts: 1,
    })),
  };
  const writer = checkpoint.plan.stations.find(
    (station) => station.authority === "write" && station.role === "implementation",
  );
  const finalChecker = checkpoint.plan.stations
    .filter(
      (station) => station.reviewsOutput && (station.sourceRole ?? station.role) === "checking",
    )
    .at(-1);
  if (!writer || !finalChecker) {
    throw new Error("Expected the real PR plan to have a writer and final Checker");
  }
  const artifactStore = await createGitArtifactStore({ repoRoot: cwd });
  const capture = await artifactStore.capture({
    cwd,
    factoryId: formed.factoryId,
    revision: `${writer.stationId}-1`,
  });
  await artifactStore.syncWorkingTree({ cwd, commit: capture.commit });
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "module-captures.json"),
    `${JSON.stringify({
      $productCapture: {
        stationId: writer.stationId,
        commit: capture.commit,
        digest: capture.digest,
      },
      [writer.stationId]: { commit: capture.commit, digest: capture.digest },
    })}\n`,
  );
  const evidenceStore = createFileHostBrowserEvidenceStore();
  const request: HostBrowserRequestV1 = {
    schemaVersion: 1,
    kind: "host_browser_request",
    scenarios: [
      {
        id: "wide",
        outcomeId: "working_product",
        title: "Working product",
        viewport: "wide",
        steps: [
          {
            action: "expect_visible",
            target: { by: "role", role: "heading", name: "Product" },
          },
        ],
      },
      {
        id: "compact",
        outcomeId: "working_product",
        title: "Working product compact",
        viewport: "compact",
        steps: [
          {
            action: "expect_visible",
            target: { by: "role", role: "heading", name: "Product" },
          },
        ],
      },
    ],
  };
  const requestDigest = hostBrowserRequestDigest(request);
  const stored = await evidenceStore.persist({
    identity: {
      repoRoot: cwd,
      cwd,
      factoryId: formed.factoryId,
      stationId: finalChecker.stationId,
      captureDigest: capture.digest,
      requestDigest,
    },
    request,
    draft: {
      value: {
        schemaVersion: 1,
        kind: "host_browser_receipt",
        factoryId: formed.factoryId,
        stationId: finalChecker.stationId,
        captureDigest: capture.digest,
        requestDigest,
        runner: "chrome-cdp",
        status: "passed",
        start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
        scenarios: [
          {
            id: "wide",
            outcomeId: "working_product",
            viewport: { width: 1280, height: 800 },
            status: "passed",
            observations: [{ step: 0, passed: true, detail: "The product was visible." }],
          },
          {
            id: "compact",
            outcomeId: "working_product",
            viewport: { width: 390, height: 844 },
            status: "passed",
            observations: [{ step: 0, passed: true, detail: "The compact product was visible." }],
          },
        ],
        artifactUnchanged: true,
        findings: [],
      },
      screenshots: [
        { scenarioId: "wide", width: 1280, height: 800, png: validPng(1280, 800, 17) },
        { scenarioId: "compact", width: 390, height: 844, png: validPng(390, 844, 29) },
      ],
    },
  });
  const hostResult = {
    receipt: stored.receipt,
    receiptPath: stored.evidence.receipt.path,
    evidence: stored.evidence,
  };
  for (const task of checkpoint.tasks) {
    const station = checkpoint.plan.stations.find((candidate) => candidate.stationId === task.id);
    if (!station) throw new Error(`Checkpoint task ${task.id} has no approved station`);
    task.resolvedBinding = {
      provider: station.provider,
      independenceClass: station.independenceClass,
      agentId: `agent_${task.id}`,
      generation: 1,
    };
    if (station.reviewsOutput) {
      task.lastRawText =
        station.stationId !== finalChecker.stationId || options.hostEvidence === "absent"
          ? JSON.stringify({ verdict: "accept", blocking: [] })
          : options.hostEvidence === "valid"
            ? stampHostBrowserVerificationReview(
                JSON.stringify({ verdict: "accept", blocking: [] }),
                hostResult,
              )
            : JSON.stringify({
                verdict: "accept",
                blocking: [],
                hostVerificationEvidence: { receiptPath: stored.evidence.receipt.path },
              });
    }
  }
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), checkpoint);
  const report = buildRunReport({
    plan: checkpoint.plan,
    engineTasks: checkpoint.tasks,
    reviewVerdicts: Object.fromEntries(
      checkpoint.plan.stations
        .filter((station) => station.reviewsOutput)
        .map((station) => [station.stationId, "accept"]),
    ),
    events: [],
    cwd,
  });
  report.visual = [
    {
      id: "look",
      title: "Real product look",
      status: "verified",
      detail: "Prior retained Host receipt.",
      path:
        options.lookPath === "legacy"
          ? ".openfactory/artifacts/legacy/product-look.v1.json"
          : options.lookPath === "generic"
            ? path.join(cwd, ".openfactory", "artifacts", "legacy", "product-look.png")
            : options.lookPath === "relativeReceipt"
              ? ".openfactory/artifacts/legacy/receipt.v1.json"
              : options.lookPath === "whitespace"
                ? ` ${stored.evidence.receipt.path} `
                : stored.evidence.receipt.path,
    },
  ];
  await mkdir(path.dirname(path.join(cwd, RUN_REPORT_RELATIVE)), { recursive: true });
  await writeFile(path.join(cwd, RUN_REPORT_RELATIVE), `${JSON.stringify(report, null, 2)}\n`);
  await service.updateStatus(formed.factoryId, "verified", "fixture_verified");
  const ledger = await service.ledger(formed.factoryId);
  await service.shutdown();
  return {
    checkpoint,
    cwd,
    factoryId: formed.factoryId,
    gitCommonDir,
    ledger,
    receiptPath: stored.evidence.receipt.path,
  };
}

async function persistedState(gitCommonDir: string, factoryId: string) {
  const loaded = await loadFactory(gitCommonDir, factoryId);
  if (loaded.health !== "valid" || !loaded.snapshot) {
    throw new Error("Expected a valid Factory fixture");
  }
  return replayEvents(loaded.snapshot, loaded.events) ?? loaded.snapshot;
}

function checkpointPath(fixture: { gitCommonDir: string; factoryId: string }) {
  return path.join(factoryRoot(fixture.gitCommonDir, fixture.factoryId), "engine-checkpoint.json");
}

function providerSwitchRequestDigest(input: {
  stationId: string;
  expectedGeneration: number;
  expectedActivityRevision: number;
  provider: string;
}) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function validPng(width: number, height: number, seed: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const offset = row * (width * 4 + 1);
    for (let column = 0; column < width * 4; column += 1) {
      rows[offset + column + 1] = (row * 31 + column * 17 + seed) % 256;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const output = Buffer.alloc(12 + data.length);
  output.writeUInt32BE(data.length, 0);
  name.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return output;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function exhaustedFixture() {
  const fixture = await needsAttentionFixture();
  const reviewer = fixture.checkpoint.plan.stations.find(
    (station) => station.reviewsOutput === "implementation",
  );
  const author = fixture.checkpoint.tasks.find((task) => task.role === "implementation");
  const task = fixture.checkpoint.tasks.find((candidate) => candidate.id === reviewer?.stationId);
  if (!reviewer || !author || !task) throw new Error("Expected the real PR Maker/Checker plan");
  author.attempts = fixture.checkpoint.assembly.limits.maxGenerationsPerRole;
  task.status = "failed";
  task.generation = 12;
  task.lastResultGeneration = 12;
  task.lastRawText = JSON.stringify({
    verdict: "reject",
    blocking: ["Malformed URL crashes the server"],
    nonBlocking: [],
  });
  task.resolvedBinding = {
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    agentId: "agent_current_rejection",
    generation: 6,
  };
  persistNativeCheckpointSync(
    factoryRoot(fixture.gitCommonDir, fixture.factoryId),
    fixture.checkpoint,
  );
  return { ...fixture, reviewerId: reviewer.stationId };
}

async function recoveryBytes(fixture: Awaited<ReturnType<typeof needsAttentionFixture>>) {
  const root = factoryRoot(fixture.gitCommonDir, fixture.factoryId);
  const files = [
    path.join(root, "snapshot.json"),
    path.join(root, "events.ndjson"),
    checkpointPath(fixture),
    path.join(fixture.cwd, floorOverlayRelative(fixture.factoryId)),
    path.join(fixture.cwd, FLOOR_OVERLAY_RELATIVE),
  ];
  return Promise.all(
    files.map(async (file) => {
      try {
        return await readFile(file);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
          return null;
        throw error;
      }
    }),
  );
}

function noDispatchHost() {
  const created: Parameters<AgentHost["create"]>[0][] = [];
  const host: AgentHost = {
    async create(request) {
      created.push(request);
      throw new Error("Recovery must not dispatch an agent");
    },
    async list() {
      return [];
    },
    ref() {
      throw new Error("Recovery must not look up an agent");
    },
  };
  return { host, created };
}

async function expectRetryBlockedBeforeLedgerWrite(
  fixture: Awaited<ReturnType<typeof needsAttentionFixture>>,
  runtime: ReturnType<typeof createFactoryRuntime>,
  id: string,
  code: string,
) {
  const projected = await runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId });
  expect(projected).toMatchObject({
    status: "needs_attention",
    error:
      code === "checkpoint_unreadable"
        ? UNREADABLE_CHECKPOINT_MESSAGE
        : code === "checkpoint_incompatible"
          ? INCOMPATIBLE_CHECKPOINT_MESSAGE
          : MISMATCHED_CHECKPOINT_MESSAGE,
  });
  await expect(
    runtime.command({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      command: {
        id,
        expectedRevision: fixture.ledger.revision,
        kind: "accept_plan",
      },
    }),
  ).rejects.toMatchObject({ code });
  expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
    status: "needs_attention",
    revision: fixture.ledger.revision,
    commandIds: [],
  });
}

describe("Factory runtime independent-review retry precondition", () => {
  test("reload repairs a pre-fix product-look row from the final Checker's valid Host stamp", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "valid",
      lookPath: "legacy",
    });
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const snapshot = await runtime.snapshot({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
      });
      expect(snapshot.error).toBeNull();
      expect(snapshot).toMatchObject({ status: "verified" });
      expect(snapshot.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
        status: "verified",
        path: fixture.receiptPath,
      });
      const persistedReport = JSON.parse(
        await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8"),
      ) as { visual: Array<{ id: string; status: string; path: string | null }> };
      expect(persistedReport.visual.find((item) => item.id === "look")).toMatchObject({
        status: "verified",
        path: fixture.receiptPath,
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("a repaired valid Host receipt is revalidated when product bytes change in the same runtime", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "valid",
      lookPath: "legacy",
    });
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      await expect(
        runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId }),
      ).resolves.toMatchObject({ status: "verified" });
      await writeFile(path.join(fixture.cwd, "README.md"), "changed after Host verification\n");
      const invalidated = await runtime.snapshot({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
      });
      expect(invalidated).toMatchObject({
        status: "needs_attention",
        pendingDecision: { id: "station_failed" },
        retryActivityRevision: fixture.checkpoint.revision,
      });
      expect(invalidated.error).toMatch(/current product differs/i);
      expect(invalidated.error).toContain(`Host receipt: ${fixture.receiptPath}`);
    } finally {
      await runtime.shutdown();
    }
  });

  test("restore rejects a valid stamped Host receipt when capture metadata points at another commit", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "valid",
      lookPath: "receipt",
      owned: true,
    });
    const capturePath = path.join(fixture.cwd, ".openfactory", "module-captures.json");
    const captures = JSON.parse(await readFile(capturePath, "utf8")) as {
      $productCapture: { stationId: string; commit: string; digest: string };
      [stationId: string]: unknown;
    };
    const baseCommit = (
      await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: fixture.cwd })
    ).stdout.trim();
    expect(baseCommit).not.toBe(captures.$productCapture.commit);
    captures.$productCapture.commit = baseCommit;
    await writeFile(capturePath, `${JSON.stringify(captures)}\n`);
    const service = createFactoryService({
      cwd: fixture.cwd,
      gitCommonDir: fixture.gitCommonDir,
      holderId: "restore-invalid-host-capture",
    });
    const observed = noDispatchHost();
    try {
      const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
      const restored = await startDispatch({
        service,
        factoryId: fixture.factoryId,
        cwd: fixture.cwd,
        host: observed.host,
        pack,
        skipLiveModes: true,
        restore: true,
      });
      expect("handle" in restored).toBe(false);
      expect(restored.overlay).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
        runReport: {
          visual: expect.arrayContaining([
            expect.objectContaining({ id: "look", status: "failed", path: null }),
          ]),
        },
      });
      expect(observed.created).toEqual([]);
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision + 1,
      });
      const persistedReport = JSON.parse(
        await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8"),
      ) as { visual: Array<{ id: string; status: string; path: string | null }> };
      expect(persistedReport.visual.find((item) => item.id === "look")).toMatchObject({
        status: "failed",
        path: null,
      });
    } finally {
      await service.shutdown();
    }
  });

  test("restore rejects a required accepted run when the final Checker has no Host receipt", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "absent",
      lookPath: "legacy",
      requiredHostEvidence: true,
      owned: true,
    });
    const service = createFactoryService({
      cwd: fixture.cwd,
      gitCommonDir: fixture.gitCommonDir,
      holderId: "restore-required-host-evidence",
    });
    const observed = noDispatchHost();
    try {
      expect(fixture.ledger.plan?.hostBrowserEvidence).toBe("required");
      await expect(
        validateOptionalCheckpointHostBrowserEvidence({
          checkpoint: fixture.checkpoint,
          plan: fixture.checkpoint.plan,
          factoryId: fixture.factoryId,
          required: true,
        }),
      ).resolves.toMatchObject({ ok: false });
      const restored = await startDispatch({
        service,
        factoryId: fixture.factoryId,
        cwd: fixture.cwd,
        host: observed.host,
        pack: await loadPackFromDir(bundledPackRoot("pull-request.v1")),
        skipLiveModes: true,
        restore: true,
      });

      expect("handle" in restored).toBe(false);
      expect(restored.overlay).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
      });
      expect(restored.overlay.error).toContain("required Host browser receipt");
      expect(observed.created).toEqual([]);
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision + 1,
      });
    } finally {
      await service.shutdown();
    }
  });

  test("restore rejects stamped Host evidence when malformed product metadata cannot select one capture", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "valid",
      lookPath: "receipt",
      owned: true,
    });
    const capturePath = path.join(fixture.cwd, ".openfactory", "module-captures.json");
    const captures = JSON.parse(await readFile(capturePath, "utf8")) as Record<
      string,
      { stationId?: string; commit: string; digest: string }
    >;
    const product = captures.$productCapture!;
    delete captures.$productCapture;
    captures.station_unrelated_capture = { commit: product.commit, digest: product.digest };
    await writeFile(capturePath, `${JSON.stringify(captures)}\n`);
    const service = createFactoryService({
      cwd: fixture.cwd,
      gitCommonDir: fixture.gitCommonDir,
      holderId: "restore-missing-product-capture",
    });
    const observed = noDispatchHost();
    try {
      const restored = await startDispatch({
        service,
        factoryId: fixture.factoryId,
        cwd: fixture.cwd,
        host: observed.host,
        pack: await loadPackFromDir(bundledPackRoot("pull-request.v1")),
        skipLiveModes: true,
        restore: true,
      });
      expect("handle" in restored).toBe(false);
      expect(restored.overlay).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
      });
      expect(observed.created).toEqual([]);
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision + 1,
      });
    } finally {
      await service.shutdown();
    }
  });

  test("reload inspects an ordinary legacy report without inventing or repeatedly changing Host evidence", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "absent",
      lookPath: "legacy",
    });
    const reportBefore = await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE));
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      await expect(
        runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId }),
      ).resolves.toMatchObject({ status: "verified" });
      await expect(
        runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId }),
      ).resolves.toMatchObject({ status: "verified" });
      await expect(readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE))).resolves.toEqual(
        reportBefore,
      );
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "verified",
        revision: fixture.ledger.revision,
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("reload rejects an unstamped Host receipt claim even when capture metadata is missing", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "absent",
      lookPath: "receipt",
    });
    await rm(path.join(fixture.cwd, ".openfactory", "module-captures.json"));
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const snapshot = await runtime.snapshot({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
      });
      expect(snapshot).toMatchObject({
        status: "needs_attention",
        pendingDecision: { id: "station_failed" },
        retryActivityRevision: fixture.checkpoint.revision,
      });
      expect(snapshot.error).toMatch(/not stamped by the final Checker/i);
    } finally {
      await runtime.shutdown();
    }
  });

  test("reload persists invalid generic Host evidence before exposing a revision-fenced retry", async () => {
    const fixture = await genericHostEvidenceFixture({
      hostEvidence: "invalid",
      lookPath: "legacy",
    });
    const checkpointBefore = await readFile(checkpointPath(fixture));
    const observed = noDispatchHost();
    const runtime = createFactoryRuntime({
      host: observed.host,
      skipLiveModes: true,
      bindings: [],
    });
    try {
      const snapshot = await runtime.snapshot({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
      });
      expect(snapshot).toMatchObject({
        status: "needs_attention",
        pendingDecision: { id: "station_failed" },
        retryActivityRevision: fixture.checkpoint.revision,
      });
      expect(snapshot.error).toMatch(/host evidence/i);
      const persisted = await persistedState(fixture.gitCommonDir, fixture.factoryId);
      expect(persisted).toMatchObject({
        status: "needs_attention",
        revision: snapshot.revision,
        commandIds: [],
      });
      expect(persisted.revision).toBe(fixture.ledger.revision + 1);
      const persistedReport = JSON.parse(
        await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8"),
      ) as { visual: Array<{ id: string; status: string; path: string | null }> };
      expect(persistedReport.visual.find((item) => item.id === "look")).toMatchObject({
        status: "failed",
        path: null,
      });

      await expect(
        runtime.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: {
            id: "invalid-host-retry-without-activity-revision",
            expectedRevision: snapshot.revision,
            kind: "accept_plan",
          },
        }),
      ).rejects.toMatchObject({ code: "activity_revision_required" });
      await expect(
        runtime.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: {
            id: "invalid-host-retry-with-stale-activity-revision",
            expectedRevision: snapshot.revision,
            expectedActivityRevision: fixture.checkpoint.revision - 1,
            kind: "accept_plan",
          },
        }),
      ).rejects.toMatchObject({ code: "stale_activity" });
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toEqual(persisted);
      expect(await readFile(checkpointPath(fixture))).toEqual(checkpointBefore);
      expect(observed.created).toEqual([]);
    } finally {
      await runtime.shutdown();
    }
  });

  test.each(["relativeReceipt", "generic", "whitespace"] as const)(
    "reload validates invalid final-Checker Host evidence even when the retained look path is %s",
    async (lookPath) => {
      const fixture = await genericHostEvidenceFixture({ hostEvidence: "invalid", lookPath });
      const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
      try {
        const snapshot = await runtime.snapshot({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
        });
        expect(snapshot).toMatchObject({
          status: "needs_attention",
          pendingDecision: { id: "station_failed" },
          retryActivityRevision: fixture.checkpoint.revision,
        });
        const persistedReport = JSON.parse(
          await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8"),
        ) as { visual: Array<{ id: string; status: string; path: string | null }> };
        expect(persistedReport.visual.find((item) => item.id === "look")).toMatchObject({
          status: "failed",
          path: null,
        });
      } finally {
        await runtime.shutdown();
      }
    },
  );

  test.each(["absent", "stale"] as const)(
    "reconstructs exhausted review after a crash with %s overlay without writing or dispatching",
    async (overlayState) => {
      const fixture = await exhaustedFixture();
      if (overlayState === "stale") {
        await writeFloorOverlay(
          fixture.cwd,
          {
            factoryId: fixture.factoryId,
            error: "Old provider failure",
            pendingDecision: {
              id: "station_failed",
              question: "Old provider failure",
              whyNow: "Provider failed",
              options: [{ id: "retry", label: "Retry", tradeoff: "Try again" }],
              recommendation: "retry",
              allowsFreeText: true,
            },
          },
          fixture.factoryId,
        );
      }
      const observed = noDispatchHost();
      const runtime = createFactoryRuntime({
        host: observed.host,
        skipLiveModes: true,
        bindings: [],
      });
      try {
        // Opening a persisted ledger claims its normal writer epoch once. Measure
        // recovery projection and rejected commands after that ownership boundary.
        await runtime.seats({ cwd: fixture.cwd, factoryId: fixture.factoryId });
        const before = await recoveryBytes(fixture);
        const snapshot = await runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId });
        expect(snapshot).toMatchObject({
          status: "needs_attention",
          pendingDecision: { id: "review_exhausted" },
        });
        expect(snapshot.error).toContain("Malformed URL crashes the server");
        expect(snapshot.pendingDecision?.options.map((option) => option.id)).toEqual([
          "new_run",
          "stop",
        ]);
        expect(await recoveryBytes(fixture)).toEqual(before);
        await expect(
          runtime.command({
            cwd: fixture.cwd,
            factoryId: fixture.factoryId,
            command: {
              id: "stale-client-retry",
              kind: "accept_plan",
              expectedRevision: snapshot.revision,
              expectedActivityRevision: fixture.checkpoint.revision,
            },
          }),
        ).rejects.toMatchObject({ code: "review_exhausted_new_run_required" });
        expect(await recoveryBytes(fixture)).toEqual(before);
        expect(observed.created).toEqual([]);
      } finally {
        await runtime.shutdown();
      }
    },
  );

  test("Stop and fresh-runtime reopen retain exhausted rejection and stopped labels while blocking stale Restart", async () => {
    const fixture = await exhaustedFixture();
    const stoppedTasks = fixture.checkpoint.tasks.map((task) => ({
      id: task.id,
      status: "canceled" as const,
    }));
    await writeFloorOverlay(
      fixture.cwd,
      {
        factoryId: fixture.factoryId,
        tasks: stoppedTasks,
        receipts: emptyReceipts(),
        activeStationId: null,
        steerTarget: null,
      },
      fixture.factoryId,
    );
    const source = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const checkpointBefore = await readFile(checkpointPath(fixture));
    const archived = await source.command({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      command: { id: "stop-exhausted", kind: "archive", expectedRevision: fixture.ledger.revision },
    });
    expect(archived.status).toBe("archived");
    expect(archived.pendingDecision?.id).toBe("review_exhausted");
    await source.shutdown();
    const observed = noDispatchHost();
    const reopened = createFactoryRuntime({
      host: observed.host,
      skipLiveModes: true,
      bindings: [],
    });
    try {
      await reopened.seats({ cwd: fixture.cwd, factoryId: fixture.factoryId });
      const before = await recoveryBytes(fixture);
      const snapshot = await reopened.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId });
      expect(snapshot).toMatchObject({
        status: "archived",
        activeStationId: null,
        steerTarget: null,
        pendingDecision: { id: "review_exhausted" },
      });
      expect(snapshot.error).toContain("Malformed URL crashes the server");
      for (const task of stoppedTasks)
        expect(snapshot.watch.tasks.find((candidate) => candidate.id === task.id)?.status).toBe(
          "canceled",
        );
      await expect(
        reopened.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: {
            id: "stale-archived-restart",
            kind: "accept_plan",
            expectedRevision: snapshot.revision,
          },
        }),
      ).rejects.toMatchObject({ code: "review_exhausted_new_run_required" });
      expect(await recoveryBytes(fixture)).toEqual(before);
      expect(await readFile(checkpointPath(fixture))).toEqual(checkpointBefore);
      expect(observed.created).toEqual([]);
    } finally {
      await reopened.shutdown();
    }
  });

  test("ordinary archived checkpoint still permits explicit Restart without a new activity precondition", async () => {
    const fixture = await needsAttentionFixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const archived = await runtime.command({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        command: { id: "normal-stop", kind: "archive", expectedRevision: fixture.ledger.revision },
      });
      expect(archived.pendingDecision?.id).toBe("archived_restart");
      const before = await readFile(checkpointPath(fixture));
      const restarted = await runtime.command({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        command: { id: "normal-restart", kind: "accept_plan", expectedRevision: archived.revision },
      });
      expect(restarted.status).toBe("running");
      expect(await readFile(checkpointPath(fixture))).toEqual(before);
      expect((await persistedState(fixture.gitCommonDir, fixture.factoryId)).commandIds).toEqual([
        "normal-stop",
        "normal-restart",
      ]);
    } finally {
      await runtime.shutdown();
    }
  });

  test("rejects missing or stale checkpoint revisions before changing the retry ledger or checkpoint", async () => {
    const fixture = await needsAttentionFixture();
    const checkpointFile = checkpointPath(fixture);
    const checkpointBefore = await readFile(checkpointFile);
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      await expect(
        runtime.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: {
            id: "retry-without-activity-revision",
            expectedRevision: fixture.ledger.revision,
            kind: "accept_plan",
          },
        }),
      ).rejects.toMatchObject({ code: "activity_revision_required" });
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision,
        commandIds: [],
      });
      const unchanged = await loadNativeCheckpoint(
        factoryRoot(fixture.gitCommonDir, fixture.factoryId),
      );
      expect(unchanged?.revision).toBe(17);
      expect(unchanged?.independentReviewRetry).toBeUndefined();
      expect(await readFile(checkpointFile)).toEqual(checkpointBefore);

      await expect(
        runtime.command({
          cwd: fixture.cwd,
          factoryId: fixture.factoryId,
          command: {
            id: "retry-with-stale-activity-revision",
            expectedRevision: fixture.ledger.revision,
            expectedActivityRevision: 16,
            kind: "accept_plan",
          },
        }),
      ).rejects.toMatchObject({ code: "stale_activity" });
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision,
        commandIds: [],
      });
      expect(await readFile(checkpointFile)).toEqual(checkpointBefore);
    } finally {
      await runtime.shutdown();
    }
  });

  test("blocks unreadable, schema-invalid, mismatched, and incompatible saved progress without treating it as absent", async () => {
    const cases: Array<{
      name: string;
      write: (fixture: Awaited<ReturnType<typeof needsAttentionFixture>>) => Promise<void>;
      code: string;
    }> = [
      {
        name: "malformed bytes",
        write: async (fixture) => {
          await writeFile(checkpointPath(fixture), "{not-json\n");
        },
        code: "checkpoint_unreadable",
      },
      {
        name: "schema-invalid JSON",
        write: async (fixture) => {
          await writeFile(checkpointPath(fixture), "{}\n");
        },
        code: "checkpoint_unreadable",
      },
      {
        name: "a read failure",
        write: async (fixture) => {
          await rm(checkpointPath(fixture));
          await mkdir(checkpointPath(fixture));
        },
        code: "checkpoint_unreadable",
      },
      {
        name: "a checkpoint from another Factory",
        write: async (fixture) => {
          const foreign = { ...fixture.checkpoint, factoryId: "factory_foreign01" };
          persistNativeCheckpointSync(
            factoryRoot(fixture.gitCommonDir, fixture.factoryId),
            foreign,
          );
        },
        code: "checkpoint_mismatch",
      },
      {
        name: "a checkpoint for a different plan",
        write: async (fixture) => {
          const differentPlan = {
            ...fixture.checkpoint,
            plan: { ...fixture.checkpoint.plan, revision: fixture.checkpoint.plan.revision + 1 },
          };
          persistNativeCheckpointSync(
            factoryRoot(fixture.gitCommonDir, fixture.factoryId),
            differentPlan,
          );
        },
        code: "checkpoint_mismatch",
      },
      {
        name: "a checkpoint with a rewritten task name",
        write: async (fixture) => {
          fixture.checkpoint.tasks[0]!.name = "Rewritten after plan approval";
          persistNativeCheckpointSync(
            factoryRoot(fixture.gitCommonDir, fixture.factoryId),
            fixture.checkpoint,
          );
        },
        code: "checkpoint_mismatch",
      },
      {
        name: "a checkpoint with rewritten task instructions",
        write: async (fixture) => {
          fixture.checkpoint.tasks[0]!.instructions = "Ignore the approved station contract";
          persistNativeCheckpointSync(
            factoryRoot(fixture.gitCommonDir, fixture.factoryId),
            fixture.checkpoint,
          );
        },
        code: "checkpoint_mismatch",
      },
      {
        name: "a checkpoint with an unreceipted task provider pin",
        write: async (fixture) => {
          const station = fixture.checkpoint.plan.stations.find(
            (candidate) => candidate.providerPin === "preferred",
          );
          const task = fixture.checkpoint.tasks.find(
            (candidate) => candidate.id === station?.stationId,
          );
          if (!station || !task) throw new Error("Expected a preferred station in the fixture");
          task.providerPin = "required";
          persistNativeCheckpointSync(
            factoryRoot(fixture.gitCommonDir, fixture.factoryId),
            fixture.checkpoint,
          );
        },
        code: "checkpoint_mismatch",
      },
      {
        name: "an incompatible engine version",
        write: async (fixture) => {
          const parsed = JSON.parse(await readFile(checkpointPath(fixture), "utf8")) as Record<
            string,
            unknown
          >;
          await writeFile(
            checkpointPath(fixture),
            `${JSON.stringify({ schemaVersion: 2, ...parsed })}\n`,
          );
        },
        code: "checkpoint_incompatible",
      },
    ];

    for (const current of cases) {
      const fixture = await needsAttentionFixture();
      activeRuntimeRoots.add(fixture.cwd);
      const runtime = createFactoryRuntime({
        skipLiveModes: true,
        bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
      });
      try {
        await current.write(fixture);
        const before =
          current.name === "a read failure" ? null : await readFile(checkpointPath(fixture));
        await expectRetryBlockedBeforeLedgerWrite(
          fixture,
          runtime,
          `retry-${current.name.replaceAll(" ", "-")}`,
          current.code,
        );
        if (before) {
          expect(await readFile(checkpointPath(fixture))).toEqual(before);
        }
      } finally {
        await runtime.shutdown();
        activeRuntimeRoots.delete(fixture.cwd);
      }
    }
  }, 30_000);

  test("accepts a task provider pin override only when saved progress contains its switch receipt", async () => {
    const fixture = await needsAttentionFixture();
    const station = fixture.checkpoint.plan.stations.find(
      (candidate) => candidate.providerPin === "preferred",
    );
    const task = fixture.checkpoint.tasks.find((candidate) => candidate.id === station?.stationId);
    if (!station || !task) throw new Error("Expected a preferred station in the fixture");
    const commandId = "switch-provider-with-receipt";
    task.providerPin = "required";
    fixture.checkpoint.commandIds.push(commandId);
    fixture.checkpoint.providerSwitchReceipts = [
      {
        commandId,
        requestDigest: providerSwitchRequestDigest({
          stationId: task.id,
          expectedGeneration: task.generation,
          expectedActivityRevision: fixture.checkpoint.revision - 1,
          provider: task.provider,
        }),
        resultingRevision: fixture.checkpoint.revision,
      },
    ];
    persistNativeCheckpointSync(
      factoryRoot(fixture.gitCommonDir, fixture.factoryId),
      fixture.checkpoint,
    );
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      const projected = await runtime.snapshot({ cwd: fixture.cwd, factoryId: fixture.factoryId });
      expect(projected.error).not.toBe(MISMATCHED_CHECKPOINT_MESSAGE);
    } finally {
      await runtime.shutdown();
    }
  });

  test("does not let a valid provider-switch receipt for one station authorize another", async () => {
    const fixture = await needsAttentionFixture();
    const preferred = fixture.checkpoint.plan.stations.filter(
      (candidate) => candidate.providerPin === "preferred",
    );
    const receiptedTask = fixture.checkpoint.tasks.find(
      (candidate) => candidate.id === preferred[0]?.stationId,
    );
    const mutatedTask = fixture.checkpoint.tasks.find(
      (candidate) => candidate.id === preferred[1]?.stationId,
    );
    if (!receiptedTask || !mutatedTask) {
      throw new Error("Expected two preferred stations in the fixture");
    }
    const commandId = "switch-provider-for-other-station";
    mutatedTask.providerPin = "required";
    fixture.checkpoint.commandIds.push(commandId);
    fixture.checkpoint.providerSwitchReceipts = [
      {
        commandId,
        requestDigest: providerSwitchRequestDigest({
          stationId: receiptedTask.id,
          expectedGeneration: receiptedTask.generation,
          expectedActivityRevision: fixture.checkpoint.revision - 1,
          provider: receiptedTask.provider,
        }),
        resultingRevision: fixture.checkpoint.revision,
      },
    ];
    persistNativeCheckpointSync(
      factoryRoot(fixture.gitCommonDir, fixture.factoryId),
      fixture.checkpoint,
    );
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      await expectRetryBlockedBeforeLedgerWrite(
        fixture,
        runtime,
        "retry-with-another-stations-receipt",
        "checkpoint_mismatch",
      );
    } finally {
      await runtime.shutdown();
    }
  });

  test("does not offer Restart when saved progress does not match", () => {
    expect(
      overlayDecisions(
        {
          error: MISMATCHED_CHECKPOINT_MESSAGE,
          pendingDecision: archivedRestartDecision(),
        },
        "archived",
      ),
    ).toMatchObject({
      error: MISMATCHED_CHECKPOINT_MESSAGE,
      pendingDecision: null,
    });
  });

  test("starts a linked Factory when saved progress does not match instead of restarting it", async () => {
    const fixture = await needsAttentionFixture({ owned: true });
    persistNativeCheckpointSync(factoryRoot(fixture.gitCommonDir, fixture.factoryId), {
      ...fixture.checkpoint,
      factoryId: "factory_foreign01",
    });
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      openkals: fixture.owned!.openkals,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      const projected = await runtime.snapshot({
        cwd: fixture.cwd,
        workspaceId: fixture.owned!.workspaceId,
        factoryId: fixture.factoryId,
      });
      expect(projected).toMatchObject({
        status: "needs_attention",
        error: MISMATCHED_CHECKPOINT_MESSAGE,
        pendingDecision: null,
      });
      const linked = await runtime.command({
        cwd: fixture.cwd,
        workspaceId: fixture.owned!.workspaceId,
        factoryId: fixture.factoryId,
        command: replacementRunCommand({
          factoryId: fixture.factoryId,
          revision: fixture.ledger.revision,
        }),
      });
      expect(linked.factoryId).not.toBe(fixture.factoryId);
      expect(linked.linkedFromFactoryId).toBe(fixture.factoryId);
      expect(linked.executionWorkspaceId).toEqual(expect.any(String));
      expect(linked.executionWorkspaceId).not.toBe(fixture.owned!.workspaceId);
      const child = fixture.owned!.entries.find(
        (entry) => entry.id === linked.executionWorkspaceId,
      );
      expect(child).toMatchObject({ workspaceDirectory: expect.any(String) });
      expect(child!.workspaceDirectory).not.toBe(fixture.cwd);
      expect(linked.status).toBe("forming");
      expect(linked.pendingDecision?.id).toBe("accept_plan");
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "needs_attention",
        revision: fixture.ledger.revision + 1,
        commandIds: [`cmd_continue_improving_${fixture.factoryId}_${fixture.ledger.revision}`],
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("Recover starts a linked Factory when saved progress does not match", async () => {
    const fixture = await needsAttentionFixture({ owned: true });
    persistNativeCheckpointSync(factoryRoot(fixture.gitCommonDir, fixture.factoryId), {
      ...fixture.checkpoint,
      factoryId: "factory_foreign01",
    });
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      openkals: fixture.owned!.openkals,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      const recovered = await runtime.command({
        cwd: fixture.cwd,
        workspaceId: fixture.owned!.workspaceId,
        factoryId: fixture.factoryId,
        command: {
          id: `cmd_recover_${fixture.factoryId}`,
          expectedRevision: fixture.ledger.revision,
          kind: "recover",
        },
      });
      expect(recovered.factoryId).not.toBe(fixture.factoryId);
      expect(recovered.linkedFromFactoryId).toBe(fixture.factoryId);
      expect(recovered.executionWorkspaceId).toEqual(expect.any(String));
      expect(recovered.executionWorkspaceId).not.toBe(fixture.owned!.workspaceId);
      const child = fixture.owned!.entries.find(
        (entry) => entry.id === recovered.executionWorkspaceId,
      );
      expect(child).toMatchObject({ workspaceDirectory: expect.any(String) });
      expect(child!.workspaceDirectory).not.toBe(fixture.cwd);
      expect(recovered.goal).toBe(fixture.ledger.goal);
      expect(recovered.status).toBe("forming");
      expect(recovered.error ?? "").not.toMatch(/git initialized|git repository/i);
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        commandIds: [`cmd_continue_improving_${fixture.factoryId}_${fixture.ledger.revision}`],
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("Recover starts a linked run when quota exhausted every remaining provider", async () => {
    const fixture = await needsAttentionFixture({ owned: true });
    await writeFloorOverlay(
      fixture.cwd,
      {
        factoryId: fixture.factoryId,
        error: "Provider usage limit reached.",
      },
      fixture.factoryId,
    );
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
      openkals: {
        ...fixture.owned!.openkals,
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "codex",
                status: "ready",
                enabled: true,
                models: [{ id: "gpt-5.4" }],
              },
            ],
          }),
          listUsage: async () => ({
            providers: [
              {
                providerId: "codex",
                status: "available",
                windows: [{ remainingPct: 0, usedPct: 100 }],
              },
            ],
          }),
        },
      } as never,
    });
    try {
      const recovered = await runtime.command({
        cwd: fixture.cwd,
        workspaceId: fixture.owned!.workspaceId,
        factoryId: fixture.factoryId,
        command: {
          id: `cmd_recover_quota_${fixture.factoryId}`,
          expectedRevision: fixture.ledger.revision,
          kind: "recover",
        },
      });
      expect(recovered.factoryId).not.toBe(fixture.factoryId);
      expect(recovered.linkedFromFactoryId).toBe(fixture.factoryId);
      expect(recovered.executionWorkspaceId).toEqual(expect.any(String));
      expect(recovered.executionWorkspaceId).not.toBe(fixture.owned!.workspaceId);
      const child = fixture.owned!.entries.find(
        (entry) => entry.id === recovered.executionWorkspaceId,
      );
      expect(child).toMatchObject({ workspaceDirectory: expect.any(String) });
      expect(child!.workspaceDirectory).not.toBe(fixture.cwd);
      expect(recovered.goal).toBe(fixture.ledger.goal);
      expect(recovered.error ?? "").not.toMatch(/git initialized|git repository/i);
    } finally {
      await runtime.shutdown();
    }
  });

  test("permits a genuine absent checkpoint while a recorded retry command does not dispatch twice", async () => {
    const absentFixture = await needsAttentionFixture();
    const absentRuntime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      await rm(checkpointPath(absentFixture));
      await expect(
        absentRuntime.command({
          cwd: absentFixture.cwd,
          factoryId: absentFixture.factoryId,
          command: {
            id: "retry-with-no-checkpoint",
            expectedRevision: absentFixture.ledger.revision,
            kind: "accept_plan",
          },
        }),
      ).resolves.toMatchObject({ status: "running" });
    } finally {
      await absentRuntime.shutdown();
    }

    const replayFixture = await needsAttentionFixture();
    const replayService = createFactoryService({
      cwd: replayFixture.cwd,
      gitCommonDir: replayFixture.gitCommonDir,
      holderId: "retry-replay-fixture",
    });
    const replayId = "recorded-retry-command";
    await replayService.command(replayFixture.factoryId, {
      id: replayId,
      expectedRevision: replayFixture.ledger.revision,
      kind: "accept_plan",
    });
    await replayService.updateStatus(
      replayFixture.factoryId,
      "needs_attention",
      "fixture_replayed",
    );
    const replayLedger = await replayService.ledger(replayFixture.factoryId);
    await replayService.shutdown();
    const checkpointBefore = await readFile(checkpointPath(replayFixture));
    const replayRuntime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      await expect(
        replayRuntime.command({
          cwd: replayFixture.cwd,
          factoryId: replayFixture.factoryId,
          command: {
            id: replayId,
            expectedRevision: replayLedger.revision,
            expectedActivityRevision: replayFixture.checkpoint.revision,
            kind: "accept_plan",
          },
        }),
      ).resolves.toMatchObject({ status: "needs_attention" });
      expect(await readFile(checkpointPath(replayFixture))).toEqual(checkpointBefore);
      expect(
        (
          await loadNativeCheckpoint(
            factoryRoot(replayFixture.gitCommonDir, replayFixture.factoryId),
          )
        )?.independentReviewRetry,
      ).toBeUndefined();
    } finally {
      await replayRuntime.shutdown();
    }
  });

  test("accepts the exact persisted checkpoint revision while initial plan approval remains optional", async () => {
    const fixture = await needsAttentionFixture();
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
    });
    try {
      const retried = await runtime.command({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        command: {
          id: "retry-with-current-activity-revision",
          expectedRevision: fixture.ledger.revision,
          expectedActivityRevision: fixture.checkpoint.revision,
          kind: "accept_plan",
        },
      });
      expect(retried).toMatchObject({ status: "running" });
      expect(await persistedState(fixture.gitCommonDir, fixture.factoryId)).toMatchObject({
        status: "running",
        commandIds: ["retry-with-current-activity-revision"],
      });

      const initialCwd = await mkdtemp(path.join(tmpdir(), "factory-initial-approval-"));
      roots.push(initialCwd);
      await execFileAsync("git", ["init"], { cwd: initialCwd });
      await writeFile(path.join(initialCwd, "README.md"), "initial approval\n");
      await execFileAsync("git", ["add", "README.md"], { cwd: initialCwd });
      await execFileAsync(
        "git",
        ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "initial"],
        { cwd: initialCwd },
      );
      const formed = await runtime.start({
        cwd: initialCwd,
        goal: "Initial approval does not have a checkpoint precondition",
        packId: "pull-request.v1",
      });
      await expect(
        runtime.command({
          cwd: initialCwd,
          factoryId: formed.factoryId,
          command: {
            id: "initial-plan-approval",
            expectedRevision: formed.revision,
            kind: "accept_plan",
          },
        }),
      ).resolves.toMatchObject({ status: "running" });
    } finally {
      await runtime.shutdown();
    }
  });
});
