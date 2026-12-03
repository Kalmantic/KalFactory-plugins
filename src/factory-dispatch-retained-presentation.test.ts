import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { appMakerCheckerPreset, softwarePrPreset } from "./assemblies/presets.shared";
import { FactoryPlanSchema } from "./contracts.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import {
  APPROVED_INTENT_FILE,
  pinApprovedIntent,
  intentContractDigest,
} from "./execution/approved-intent.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { createFileHostBrowserEvidenceStore } from "./execution/host-browser-evidence-store.server";
import {
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
} from "./execution/host-browser-verification.shared";
import { stampHostBrowserVerificationReview } from "./execution/host-browser-verification.server";
import { enrichVerifiedFactoryPresentation } from "./factory-dispatch.server";
import { createFactoryService, type FactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { buildRunReport, RUN_REPORT_RELATIVE } from "./projections/run-report.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import type { LedgerSnapshot } from "./recovery/ledger-state.shared";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
} from "./templates/catalog.shared";
import { compileFactoryTemplate } from "./templates/compiler.server";
import type { FactoryTemplateV1 } from "./templates/template.shared";
import { ensureBriefHasStagedDocumentProvenance } from "./intake/brief-provenance.shared";
import { stagedDocumentProvenanceExpectation } from "./intake/brief-provenance.server";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
let priorHome: string | undefined;
const PROVENANCE_GOAL = ensureBriefHasStagedDocumentProvenance(
  `# Factory brief

## Outcome

Build a working local app.

## Constraints and source material

Use the supplied requirement.
`,
  [
    {
      fileName: "requirement.md",
      relativePath: ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/requirement.md",
      sha256: "1".repeat(64),
      size: 42,
    },
  ],
);
const PROVENANCE_EXPECTATION = stagedDocumentProvenanceExpectation(PROVENANCE_GOAL)!;

beforeEach(async () => {
  priorHome = process.env.OPENKALS_HOME;
  process.env.OPENKALS_HOME = await temporary("factory-retained-home-");
});

afterEach(async () => {
  if (priorHome === undefined) delete process.env.OPENKALS_HOME;
  else process.env.OPENKALS_HOME = priorHome;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("retained verified presentation", () => {
  test("enriches a persisted report when the reloaded overlay has no run report", async () => {
    const fixture = await verifiedFixture();
    const checkpointPath = path.join(
      factoryRoot(fixture.ledger.gitCommonDir, fixture.ledger.factoryId),
      "engine-checkpoint.json",
    );
    const checkpointBefore = await readFile(checkpointPath);
    const capturesBefore = await readFile(
      path.join(fixture.cwd, ".openfactory", "module-captures.json"),
    );

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched.runReport?.chains[0]?.acceptedOutcomeIds).toEqual(["working_app"]);
    const hostRows = enriched.runReport?.visual.filter((item) => item.id.startsWith("host:"));
    expect(hostRows).toHaveLength(2);
    expect(hostRows?.every((item) => item.status === "verified" && item.path)).toBe(true);
    for (const item of hostRows ?? []) {
      await expect(readFile(path.join(fixture.cwd, item.path!))).resolves.toBeInstanceOf(Buffer);
    }
    await expect(readFile(checkpointPath)).resolves.toEqual(checkpointBefore);
    await expect(
      readFile(path.join(fixture.cwd, ".openfactory", "module-captures.json")),
    ).resolves.toEqual(capturesBefore);
  });

  test("does not inherit a persisted report while the Factory is forming", async () => {
    const fixture = await verifiedFixture();
    const forming: FactoryService = {
      ...fixture.service,
      async ledger() {
        return { ...fixture.ledger, status: "forming" as const };
      },
    };
    const overlay = { factoryId: fixture.ledger.factoryId };

    await expect(
      enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: forming,
        overlay,
      }),
    ).resolves.toBe(overlay);
  });

  test("preserves malformed report bytes and refuses presentation enrichment", async () => {
    const fixture = await verifiedFixture();
    const reportPath = path.join(fixture.cwd, RUN_REPORT_RELATIVE);
    const malformed = Buffer.from('{"chains": [');
    await writeFile(reportPath, malformed);

    await expect(
      enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay: { factoryId: fixture.ledger.factoryId },
      }),
    ).rejects.toThrow();
    await expect(readFile(reportPath)).resolves.toEqual(malformed);
  });

  test("refuses a retained pre-gate receipt that is not bound to checkpoint provenance", async () => {
    const fixture = await verifiedFixture({ goal: PROVENANCE_GOAL });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
    });
  });

  test("accepts retained evidence with the exact checkpoint provenance digest", async () => {
    const fixture = await verifiedFixture({
      goal: PROVENANCE_GOAL,
      receiptProvenanceDigest: PROVENANCE_EXPECTATION.digest,
    });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched.runReport?.chains[0]?.acceptedOutcomeIds).toEqual(["working_app"]);
  });

  test.each([
    ["pull-request.v1", PULL_REQUEST_TEMPLATE],
    ["maintenance.v1", MAINTENANCE_TEMPLATE],
  ] as const)(
    "reload projects %s Host evidence from its exact envelope path",
    async (_, template) => {
      const fixture = await verifiedFixture({ template });

      const enriched = await enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay: { factoryId: fixture.ledger.factoryId },
      });

      expect(path.isAbsolute(fixture.receiptPath)).toBe(true);
      expect(enriched.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
        status: "verified",
        path: fixture.receiptPath,
      });
    },
  );

  test("reload fails closed when a generic stamped receipt path diverges from its envelope", async () => {
    const fixture = await verifiedFixture({
      template: MAINTENANCE_TEMPLATE,
      divergentReceiptPath: true,
    });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
      runReport: {
        visual: expect.arrayContaining([
          expect.objectContaining({ id: "look", status: "failed", path: null }),
        ]),
      },
    });
  });

  test("reload ignores incidental Host evidence on an earlier reviewer", async () => {
    const fixture = await verifiedFixture({
      template: PULL_REQUEST_TEMPLATE,
      poisonEarlierReview: true,
    });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "verified",
      path: fixture.receiptPath,
    });
  });

  test.each(["changed product", "digest-only capture"] as const)(
    "reload fails closed for stamped generic evidence with a %s",
    async (failure) => {
      const fixture = await verifiedFixture({ template: MAINTENANCE_TEMPLATE });
      if (failure === "changed product") {
        await writeFile(path.join(fixture.cwd, "app.js"), "export const changed = true;\n");
      } else {
        await writeFile(
          path.join(fixture.cwd, ".openfactory", "module-captures.json"),
          `${JSON.stringify({ $productCapture: { digest: fixture.captureDigest } })}\n`,
        );
      }

      const enriched = await enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay: { factoryId: fixture.ledger.factoryId },
      });

      expect(enriched).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
        runReport: {
          visual: expect.arrayContaining([
            expect.objectContaining({ id: "look", status: "failed", path: null }),
          ]),
        },
      });
    },
  );

  test("reload fails closed for an unstamped receipt claim when the sealed capture is invalid", async () => {
    const fixture = await verifiedFixture({
      template: MAINTENANCE_TEMPLATE,
      omitHostEvidence: true,
      retainedReceiptClaim: true,
    });
    await writeFile(path.join(fixture.cwd, "app.js"), "export const changed = true;\n");

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
      runReport: {
        visual: expect.arrayContaining([
          expect.objectContaining({ id: "look", status: "failed", path: null }),
        ]),
      },
    });
  });

  test.each(["missing checkpoint", "mismatched checkpoint", "unsatisfied review gate"] as const)(
    "reload fails closed for an unstamped receipt claim with a %s",
    async (failure) => {
      const fixture = await verifiedFixture({
        template: MAINTENANCE_TEMPLATE,
        omitHostEvidence: true,
        retainedReceiptClaim: true,
      });
      const checkpointPath = path.join(
        factoryRoot(fixture.ledger.gitCommonDir, fixture.ledger.factoryId),
        "engine-checkpoint.json",
      );
      if (failure === "missing checkpoint") {
        await rm(checkpointPath);
      } else {
        const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8")) as NativeCheckpoint;
        if (failure === "mismatched checkpoint") {
          checkpoint.plan.revision += 1;
        } else {
          checkpoint.tasks.filter((task) => task.sourceRole === "checking").at(-1)!.status =
            "failed";
        }
        persistNativeCheckpointSync(
          factoryRoot(fixture.ledger.gitCommonDir, fixture.ledger.factoryId),
          checkpoint,
        );
      }

      const enriched = await enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay: { factoryId: fixture.ledger.factoryId },
      });

      expect(enriched).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
        runReport: {
          visual: expect.arrayContaining([
            expect.objectContaining({ id: "look", status: "failed", path: null }),
          ]),
        },
      });
    },
  );

  test("reload keeps a legacy accepted PR with no Host evidence compatible", async () => {
    const fixture = await verifiedFixture({
      template: PULL_REQUEST_TEMPLATE,
      omitHostEvidence: true,
    });
    const overlay = { factoryId: fixture.ledger.factoryId };

    await expect(
      enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay,
      }),
    ).resolves.toBe(overlay);
  });

  test("reload fails closed for a required accepted PR with no Host evidence", async () => {
    const fixture = await verifiedFixture({
      template: PULL_REQUEST_TEMPLATE,
      omitHostEvidence: true,
      requiredHostEvidence: true,
    });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
      runReport: {
        visual: expect.arrayContaining([
          expect.objectContaining({ id: "look", status: "failed", path: null }),
        ]),
      },
    });
    expect(enriched.error).toContain("required Host browser receipt");
  });

  test("reload accepts required generic evidence bound to the current reviewed intent", async () => {
    const fixture = await verifiedFixture({
      template: MAINTENANCE_TEMPLATE,
      requiredHostEvidence: true,
    });

    const enriched = await enrichVerifiedFactoryPresentation({
      cwd: fixture.cwd,
      factoryId: fixture.ledger.factoryId,
      service: fixture.service,
      overlay: { factoryId: fixture.ledger.factoryId },
    });

    expect(enriched.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "verified",
      path: fixture.receiptPath,
    });
  });

  test.each(["missing", "changed"] as const)(
    "reload fails closed when a required generic run has a %s reviewed intent",
    async (failure) => {
      const fixture = await verifiedFixture({
        template: MAINTENANCE_TEMPLATE,
        requiredHostEvidence: true,
      });
      const intentPath = path.join(
        factoryRoot(fixture.ledger.gitCommonDir, fixture.ledger.factoryId),
        APPROVED_INTENT_FILE,
      );
      if (failure === "missing") {
        await rm(intentPath);
      } else {
        const changedIntent = {
          revision: 1,
          originalGoal: "A different reviewed goal",
          outcomes: [
            {
              id: "working_app",
              statement: "A materially different requirement uses the same outcome id.",
              observableEvidence: "A different journey is visible in the browser.",
            },
          ],
        };
        await writeFile(
          intentPath,
          `${JSON.stringify({
            schemaVersion: 1,
            factoryId: fixture.ledger.factoryId,
            digest: intentContractDigest(changedIntent),
            intent: changedIntent,
          })}\n`,
        );
      }

      const enriched = await enrichVerifiedFactoryPresentation({
        cwd: fixture.cwd,
        factoryId: fixture.ledger.factoryId,
        service: fixture.service,
        overlay: { factoryId: fixture.ledger.factoryId },
      });

      expect(enriched).toMatchObject({
        productLook: "failed",
        pendingDecision: { id: "station_failed" },
        runReport: {
          visual: expect.arrayContaining([
            expect.objectContaining({ id: "look", status: "failed", path: null }),
          ]),
        },
      });
    },
  );
});

async function verifiedFixture(
  options: {
    goal?: string;
    receiptProvenanceDigest?: string;
    template?: FactoryTemplateV1;
    divergentReceiptPath?: boolean;
    omitHostEvidence?: boolean;
    poisonEarlierReview?: boolean;
    retainedReceiptClaim?: boolean;
    requiredHostEvidence?: boolean;
  } = {},
): Promise<{
  cwd: string;
  service: FactoryService;
  ledger: LedgerSnapshot;
  receiptPath: string;
  captureDigest: string;
}> {
  const cwd = await temporary("factory-retained-project-");
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "retained presentation fixture\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-qm", "base"],
    { cwd },
  );
  const template = options.template ?? APP_MAKER_CHECKER_TEMPLATE;
  const appProfile = template.id === APP_MAKER_CHECKER_TEMPLATE.id;
  const pack = await loadPackFromDir(
    bundledPackRoot(appProfile ? "app-maker-checker.v1" : "pull-request.v1"),
  );
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = (appProfile ? appMakerCheckerPreset : softwarePrPreset)({
    packDigest: pack.digest,
    defaultMakerProvider: bindings[0].provider,
    documentationProvider: bindings[0].provider,
    providerPool: bindings.map((binding) => binding.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const compiled = compileFactoryTemplate({
    template,
    pack: pack.pack,
    assembly,
    bindings,
  });
  const plan = FactoryPlanSchema.parse({
    ...compiled.plan,
    ...(options.requiredHostEvidence ? { hostBrowserEvidence: "required" } : {}),
  });
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "retained-fixture" });
  const formed = await service.start({
    cwd,
    workspaceId: "wks_retained_fixture",
    goal: options.goal ?? "Build a working local app",
    packId: pack.pack.id,
    assembly,
    bindings,
    planOverride: plan,
    template,
  });
  const intent = {
    revision: 1,
    originalGoal: "Build a working local app",
    outcomes: [
      {
        id: "working_app",
        statement: "The local app works at wide and compact sizes.",
        observableEvidence: "The primary interaction is visible at both approved viewports.",
      },
    ],
  };
  if (appProfile || options.requiredHostEvidence) {
    await pinApprovedIntent({
      cwd,
      factoryId: formed.factoryId,
      intent,
      digest: intentContractDigest(intent),
    });
  }
  await writeFile(path.join(cwd, "app.js"), "export const working = true;\n");
  const artifacts = await createGitArtifactStore({ repoRoot: cwd });
  const writer = plan.stations.find((station) => station.authority === "write")!;
  const checker = plan.stations.filter((station) => station.reviewsOutput).at(-1)!;
  const capture = await artifacts.capture({
    cwd,
    factoryId: formed.factoryId,
    revision: `${writer.stationId}-4`,
  });
  await artifacts.syncWorkingTree({ cwd, commit: capture.commit });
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
  const request: HostBrowserRequestV1 = {
    schemaVersion: 1,
    kind: "host_browser_request",
    scenarios: [
      {
        id: "wide",
        outcomeId: "working_app",
        title: "Wide app",
        viewport: "wide",
        steps: [{ action: "expect_visible", target: { by: "role", role: "heading", name: "App" } }],
      },
      {
        id: "compact",
        outcomeId: "working_app",
        title: "Compact app",
        viewport: "compact",
        steps: [{ action: "expect_visible", target: { by: "role", role: "heading", name: "App" } }],
      },
    ],
  };
  const requestDigest = hostBrowserRequestDigest(request);
  const evidenceStore = createFileHostBrowserEvidenceStore();
  const wide = validPng(1280, 800, 11);
  const compact = validPng(390, 844, 29);
  const stored = await evidenceStore.persist({
    identity: {
      repoRoot: cwd,
      cwd,
      factoryId: formed.factoryId,
      stationId: checker.stationId,
      captureDigest: capture.digest,
      requestDigest,
      ...(options.receiptProvenanceDigest
        ? { provenanceDigest: options.receiptProvenanceDigest }
        : {}),
    },
    request,
    draft: {
      value: {
        schemaVersion: 1,
        kind: "host_browser_receipt",
        factoryId: formed.factoryId,
        stationId: checker.stationId,
        captureDigest: capture.digest,
        requestDigest,
        runner: "chrome-cdp",
        status: "passed",
        start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
        scenarios: request.scenarios.map((scenario, index) => ({
          id: scenario.id,
          outcomeId: scenario.outcomeId,
          viewport: index === 0 ? { width: 1280, height: 800 } : { width: 390, height: 844 },
          status: "passed" as const,
          observations: [{ step: 0, passed: true, detail: "The approved app was visible." }],
        })),
        artifactUnchanged: true,
        findings: [],
        ...(appProfile
          ? {
              appBaseline: {
                profile: "app-maker-checker.v1" as const,
                status: "passed" as const,
                tests: {
                  status: "passed" as const,
                  command: ["npm", "test"] as ["npm", "test"],
                  detail: "Tests passed.",
                },
                docs: {
                  status: "passed" as const,
                  paths: ["README.md"],
                  findings: [],
                  ...(options.receiptProvenanceDigest
                    ? { provenanceDigest: options.receiptProvenanceDigest }
                    : {}),
                },
                productLook: { status: "passed" as const, detail: "The product look passed." },
              },
            }
          : {}),
      },
      screenshots: [
        { scenarioId: "wide", width: 1280, height: 800, png: wide },
        { scenarioId: "compact", width: 390, height: 844, png: compact },
      ],
    },
  });
  const hostResult = {
    receipt: stored.receipt,
    receiptPath: stored.evidence.receipt.path,
    evidence: stored.evidence,
  };
  const finalChecker = options.omitHostEvidence
    ? JSON.stringify({ verdict: "accept", blocking: [] })
    : options.divergentReceiptPath
      ? JSON.stringify({
          verdict: "accept",
          blocking: [],
          hostVerificationEvidence: {
            ...hostResult,
            receiptPath: path.join(
              path.dirname(stored.evidence.receipt.path),
              "..",
              "receipt.v1.json",
            ),
          },
        })
      : stampHostBrowserVerificationReview(
          JSON.stringify({ verdict: "accept", blocking: [] }),
          hostResult,
        );
  const tasks: NativeCheckpoint["tasks"] = plan.stations.map((station) => ({
    id: station.stationId,
    role: station.role,
    sourceRole: station.sourceRole,
    name: station.name,
    instructions: station.instructions,
    skillId: station.skillId,
    provider: station.provider,
    independenceClass: station.independenceClass,
    providerPin: station.providerPin,
    authority: station.authority,
    parallelizable: station.parallelizable,
    dependsOn: station.dependsOn ?? [],
    status: "completed",
    generation: station.stationId === writer.stationId ? 5 : 6,
    attempts: 1,
    lastRawText:
      station.stationId === checker.stationId
        ? finalChecker
        : station.reviewsOutput
          ? options.poisonEarlierReview
            ? JSON.stringify({
                verdict: "accept",
                blocking: [],
                hostVerificationEvidence: { receiptPath: "relative/receipt.v1.json" },
              })
            : JSON.stringify({ verdict: "accept", blocking: [] })
          : '{"ok":true}',
    resolvedBinding: {
      provider: station.provider,
      independenceClass: station.independenceClass,
      agentId: `agent_${station.stationId}`,
      generation: 1,
    },
  }));
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, formed.factoryId), {
    factoryId: formed.factoryId,
    epoch: 1,
    revision: 12,
    assembly,
    plan,
    goal: options.goal ?? intent.originalGoal,
    cwd,
    ...(appProfile || options.requiredHostEvidence
      ? { intentDigest: intentContractDigest(intent) }
      : {}),
    tasks,
    commandIds: [],
    engineFacts: ["accepted", "queued", "started", "completed"],
  });
  await service.updateStatus(formed.factoryId, "verified", "fixture_verified");
  const report = buildRunReport({
    plan,
    engineTasks: tasks,
    reviewVerdicts: Object.fromEntries(
      plan.stations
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
      detail: "Prior retained visual proof.",
      path: options.retainedReceiptClaim
        ? stored.evidence.receipt.path
        : ".openfactory/artifacts/prior/primary.png",
    },
  ];
  await writeFile(path.join(cwd, RUN_REPORT_RELATIVE), `${JSON.stringify(report, null, 2)}\n`);
  return {
    cwd,
    service,
    ledger: await service.ledger(formed.factoryId),
    receiptPath: stored.evidence.receipt.path,
    captureDigest: capture.digest,
  };
}

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function validPng(width: number, height: number, seed: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const offset = row * (width * 4 + 1);
    for (let column = 0; column < width * 4; column += 1)
      rows[offset + column + 1] = (row * 31 + column * 17 + seed) % 256;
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
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
