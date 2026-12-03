import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import { FactoryPlanSchema } from "./contracts.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import type { HostBrowserEvidenceStore } from "./execution/host-browser-evidence-store.server";
import { stampHostBrowserVerificationReview } from "./execution/host-browser-verification.server";
import {
  APPROVED_INTENT_FILE,
  intentContractDigest,
  pinApprovedIntent,
} from "./execution/approved-intent.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import { reproveSealedFactory, readExistingRunReportForReproof } from "./factory-dispatch.server";
import type { FactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import {
  loadFloorOverlay,
  readFactoryRunReport,
  writeFloorOverlay,
} from "./projections/floor-overlay-io.server";
import { emptyReceipts } from "./projections/floor-overlay.shared";
import { FactoryRunReportSchema, RUN_REPORT_RELATIVE } from "./projections/run-report.shared";
import { factoryRoot } from "./recovery/git-common-dir.server";

const roots: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("reproof report preservation", () => {
  test("restored failed test evidence remains visible without authorizing delivery", async () => {
    const fixture = await reproofFixture({ hostEvidence: "failed-tests" });
    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
        proveWorkingApp: readyProof,
      },
    });
    const restored = await readFactoryRunReport(fixture.cwd, fixture.factoryId);
    expect(restored?.testRun).toMatchObject({
      ran: true,
      passed: false,
      exitCode: 1,
      stationId: "station_checking",
    });
    expect(overlay.runReport?.testRun).toEqual(restored?.testRun);
    expect(fixture.statusUpdates.at(-1)).toBe("needs_attention");
  });

  test("allows a missing report without inventing prior provenance", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-reproof-report-"));
    roots.push(cwd);
    await expect(readExistingRunReportForReproof(cwd)).resolves.toBeNull();
  });

  test("reproof fails before proving and preserves malformed report bytes", async () => {
    const fixture = await reproofFixture();
    const reportPath = path.join(fixture.cwd, RUN_REPORT_RELATIVE);
    await mkdir(path.dirname(reportPath), { recursive: true });
    const malformed = Buffer.from("{not-valid-run-report\n");
    await writeFile(reportPath, malformed);

    let proved = false;
    await expect(
      reproveSealedFactory({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        service: fixture.service,
        pack: fixture.pack,
        plan: fixture.plan,
        ports: {
          async proveWorkingApp() {
            proved = true;
            throw new Error("must not prove after malformed report");
          },
        },
      }),
    ).rejects.toThrow(/incompatible and was preserved/);
    await expect(readFile(reportPath)).resolves.toEqual(malformed);
    expect(proved).toBe(false);
  });

  test("reproof replaces stale ready and report claims with the failed fresh proof and checkpoint", async () => {
    const fixture = await reproofFixture();
    await writeFloorOverlay(
      fixture.cwd,
      {
        factoryId: fixture.factoryId,
        receipts: { ...emptyReceipts(), runnable: true },
        runnable: {
          startCommand: ["node", "old-server.mjs"],
          cwd: fixture.cwd,
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
      },
      fixture.factoryId,
    );
    await mkdir(path.dirname(path.join(fixture.cwd, RUN_REPORT_RELATIVE)), { recursive: true });
    await writeFile(
      path.join(fixture.cwd, RUN_REPORT_RELATIVE),
      `${JSON.stringify(staleIndependentReport())}\n`,
    );

    const proofInputs: Array<{ readyUrl: string | null }> = [];
    const refreshed = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        async proveWorkingApp(input) {
          proofInputs.push({ readyUrl: input.readyUrl });
          return {
            crashed: true,
            ready: false,
            exitCode: 1,
            signal: null,
            httpStatus: 500,
            pageStatus: null,
            pageBody: null,
            screenshotPng: null,
            primaryPath: "/",
          };
        },
      },
    });

    expect(refreshed).toMatchObject({
      activityRevision: 1,
      ran: ["station_implementation", "station_checking"],
      tasks: [
        { id: "station_implementation", status: "completed", dependsOn: [] },
        {
          id: "station_checking",
          status: "completed",
          dependsOn: ["station_implementation"],
        },
      ],
    });
    expect(proofInputs).toEqual([{ readyUrl: expect.stringMatching(/\/$/) }]);
    const overlay = await loadFloorOverlay(fixture.cwd, fixture.factoryId);
    expect(overlay).toMatchObject({
      activityRevision: 1,
      ran: ["station_implementation", "station_checking"],
      runnable: {
        ready: false,
        crashed: true,
        httpStatus: 500,
        primaryPath: "/",
      },
    });
    const report = FactoryRunReportSchema.parse(
      JSON.parse(await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8")),
    );
    expect(report.chains[0]).toMatchObject({ independence: "single_path" });
    expect(report.visual.find((item) => item.id === "health")).toMatchObject({ status: "failed" });
  });

  test("does not infer a replacement path when persisted host metadata is malformed", async () => {
    const fixture = await reproofFixture();
    await writeFile(
      path.join(factoryRoot(fixture.gitCommonDir, fixture.factoryId), "host-reproof.v1.json"),
      "{not-json\n",
    );

    let proved = false;
    await expect(
      reproveSealedFactory({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        service: fixture.service,
        pack: fixture.pack,
        plan: fixture.plan,
        ports: {
          async proveWorkingApp() {
            proved = true;
            throw new Error("must not infer after malformed decision");
          },
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_decision" });
    expect(proved).toBe(false);
  });

  test("projects a current raw Checker rejection instead of a schema-valid stale accept", async () => {
    const fixture = await reproofFixture({
      checkerRawText: JSON.stringify({ verdict: "reject", blocking: [{ id: "missing_test" }] }),
    });
    await mkdir(path.dirname(path.join(fixture.cwd, RUN_REPORT_RELATIVE)), { recursive: true });
    await writeFile(
      path.join(fixture.cwd, RUN_REPORT_RELATIVE),
      `${JSON.stringify(staleIndependentReport())}\n`,
    );

    await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        async proveWorkingApp() {
          return {
            crashed: false,
            ready: true,
            exitCode: null,
            signal: null,
            httpStatus: 200,
            pageStatus: 200,
            pageBody: "<main>Current app</main>",
            screenshotPng: null,
            primaryPath: "/health",
          };
        },
      },
    });

    const report = FactoryRunReportSchema.parse(
      JSON.parse(await readFile(path.join(fixture.cwd, RUN_REPORT_RELATIVE), "utf8")),
    );
    expect(report.chains[0]).toMatchObject({ verdict: "reject" });
  });

  test("reproof projects a generic Checker's exact validated receipt envelope path", async () => {
    const fixture = await reproofFixture({ hostEvidence: "valid" });

    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
        proveWorkingApp: readyProof,
      },
    });

    expect(overlay.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "verified",
      path: fixture.receiptPath,
    });
  });

  test("reproof fails closed when a required generic run has no final Host receipt", async () => {
    const fixture = await reproofFixture({ requiredHostEvidence: true });

    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: { proveWorkingApp: readyProof },
    });

    expect(overlay).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
    });
    expect(overlay.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "failed",
      path: null,
    });
    expect(overlay.error).toContain("required Host browser receipt");
    expect(fixture.statusUpdates.at(-1)).toBe("needs_attention");
  });

  test("reproof accepts required generic evidence bound to the current reviewed intent", async () => {
    const fixture = await reproofFixture({
      hostEvidence: "valid",
      requiredHostEvidence: true,
    });

    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
        proveWorkingApp: readyProof,
      },
    });

    expect(overlay.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "verified",
      path: fixture.receiptPath,
    });
  });

  test("reproof fails closed when required generic evidence loses its reviewed intent", async () => {
    const fixture = await reproofFixture({
      hostEvidence: "valid",
      requiredHostEvidence: true,
    });
    await rm(path.join(factoryRoot(fixture.gitCommonDir, fixture.factoryId), APPROVED_INTENT_FILE));

    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
        proveWorkingApp: readyProof,
      },
    });

    expect(overlay).toMatchObject({
      productLook: "failed",
      pendingDecision: { id: "station_failed" },
    });
    expect(overlay.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
      status: "failed",
      path: null,
    });
  });

  test("reproof fails closed for a generic receipt path that diverges from its envelope", async () => {
    const fixture = await reproofFixture({ hostEvidence: "divergent" });

    const overlay = await reproveSealedFactory({
      cwd: fixture.cwd,
      factoryId: fixture.factoryId,
      service: fixture.service,
      pack: fixture.pack,
      plan: fixture.plan,
      ports: {
        hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
        proveWorkingApp: readyProof,
      },
    });

    expect(overlay.productLook).toBe("failed");
    expect(overlay.runReport?.visual.find((item) => item.id === "look")?.status).toBe("failed");
    expect(overlay.runReport?.visual.some((item) => item.path === fixture.receiptPath)).toBe(false);
    expect(fixture.statusUpdates.at(-1)).toBe("needs_attention");
  });

  test.each(["changed product", "digest-only capture"] as const)(
    "reproof fails closed for stamped generic evidence with a %s",
    async (failure) => {
      const fixture = await reproofFixture({ hostEvidence: "valid" });
      if (failure === "changed product") {
        await writeFile(path.join(fixture.cwd, "server.mjs"), "export const changed = true;\n");
      } else {
        await writeFile(
          path.join(fixture.cwd, ".openfactory", "module-captures.json"),
          `${JSON.stringify({ $productCapture: { digest: fixture.captureDigest } })}\n`,
        );
      }

      const overlay = await reproveSealedFactory({
        cwd: fixture.cwd,
        factoryId: fixture.factoryId,
        service: fixture.service,
        pack: fixture.pack,
        plan: fixture.plan,
        ports: {
          hostBrowserEvidenceStore: ACCEPTING_EVIDENCE_STORE,
          proveWorkingApp: readyProof,
        },
      });

      expect(overlay.productLook).toBe("failed");
      expect(overlay.runReport?.visual.find((item) => item.id === "look")).toMatchObject({
        status: "failed",
        path: null,
      });
      expect(fixture.statusUpdates.at(-1)).toBe("needs_attention");
    },
  );
});

async function reproofFixture(
  input: {
    checkerRawText?: string;
    hostEvidence?: "valid" | "divergent" | "failed-tests";
    requiredHostEvidence?: boolean;
  } = {},
): Promise<{
  cwd: string;
  factoryId: "factory_reproof01";
  gitCommonDir: string;
  service: FactoryService;
  pack: Awaited<ReturnType<typeof loadPackFromDir>>;
  plan: ReturnType<typeof FactoryPlanSchema.parse>;
  receiptPath?: string;
  captureDigest: string;
  statusUpdates: string[];
}> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-reproof-report-"));
  roots.push(cwd);
  await writeFile(path.join(cwd, "server.mjs"), "export {};\n");
  await execFileAsync("git", ["init", "-q"], { cwd });
  await execFileAsync("git", ["add", "server.mjs"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-qm", "base"],
    { cwd },
  );
  const factoryId = "factory_reproof01" as const;
  const gitCommonDir = path.join(cwd, ".git");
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
  const plan = FactoryPlanSchema.parse({
    revision: 1,
    resolvedAssurance: "independent",
    ...(input.requiredHostEvidence ? { hostBrowserEvidence: "required" } : {}),
    stations: [
      {
        stationId: "station_implementation",
        role: "implementation",
        skillId: "implementation",
        authority: "write",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        parallelizable: false,
        reviewsOutput: null,
      },
      {
        stationId: "station_checking",
        role: "checking",
        skillId: "checking",
        authority: "verify",
        provider: "codex/gpt-5.4",
        independenceClass: "openai-codex",
        providerPin: "preferred",
        parallelizable: false,
        reviewsOutput: "implementation",
      },
    ],
  });
  let requiredIntentDigest: `sha256:${string}` | undefined;
  if (input.requiredHostEvidence) {
    const intent = {
      revision: 1,
      originalGoal: "Verify the prepared pull request",
      outcomes: [
        {
          id: "working_product",
          statement: "The prepared product remains working.",
          observableEvidence: "The primary product journey is visible in the browser.",
        },
      ],
    };
    requiredIntentDigest = intentContractDigest(intent);
    await pinApprovedIntent({
      cwd,
      factoryId,
      intent,
      digest: requiredIntentDigest,
    });
  }
  let captureDigest = "a".repeat(40);
  let capture: { commit: string; digest: string } | null = null;
  if (input.hostEvidence) {
    const artifacts = await createGitArtifactStore({ repoRoot: cwd });
    capture = await artifacts.capture({
      cwd,
      factoryId,
      revision: "station_implementation-1",
    });
    captureDigest = capture.digest;
  }
  const stamped = input.hostEvidence
    ? genericStampedReceipt(factoryId, captureDigest, input.hostEvidence === "failed-tests")
    : undefined;
  if (stamped && capture) {
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(cwd, ".openfactory", "module-captures.json"),
      `${JSON.stringify({
        $productCapture: {
          stationId: "station_implementation",
          commit: capture.commit,
          digest: capture.digest,
        },
        station_implementation: { commit: capture.commit, digest: capture.digest },
      })}\n`,
    );
  }
  const checkerRawText =
    input.hostEvidence === "divergent"
      ? JSON.stringify({
          ...JSON.parse(stamped!.rawText),
          hostVerificationEvidence: {
            ...JSON.parse(stamped!.rawText).hostVerificationEvidence,
            receiptPath: "/tmp/factory-reproof-evidence/other/receipt.v1.json",
          },
        })
      : (stamped?.rawText ?? input.checkerRawText);
  persistNativeCheckpointSync(factoryRoot(gitCommonDir, factoryId), {
    factoryId,
    epoch: 1,
    revision: 1,
    assembly,
    plan,
    goal: "Verify the prepared pull request",
    cwd,
    ...(requiredIntentDigest ? { intentDigest: requiredIntentDigest } : {}),
    tasks: [
      {
        id: "station_implementation",
        role: "implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        authority: "write",
        parallelizable: false,
        dependsOn: [],
        status: "completed",
        generation: 1,
        attempts: 1,
        resolvedBinding: {
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          agentId: "agent_maker",
          generation: 1,
        },
      },
      {
        id: "station_checking",
        role: "checking",
        skillId: "checking",
        provider: "codex/gpt-5.4",
        authority: "verify",
        parallelizable: false,
        dependsOn: ["station_implementation"],
        status: "completed",
        generation: 1,
        attempts: 1,
        lastRawText: checkerRawText ?? JSON.stringify({ verdict: "accept", blocking: [] }),
        resolvedBinding: {
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          agentId: "agent_checker",
          generation: 1,
        },
      },
    ],
    commandIds: [],
    engineFacts: ["accepted", "queued", "started", "checkpointed", "completed"],
  } satisfies NativeCheckpoint);
  const statusUpdates: string[] = [];
  const service = {
    async ledger() {
      return { factoryId, gitCommonDir, assembly, plan };
    },
    async updateStatus(_factoryId: string, status: string) {
      statusUpdates.push(status);
      return undefined;
    },
  } as unknown as FactoryService;
  return {
    cwd,
    factoryId,
    gitCommonDir,
    service,
    pack,
    plan,
    receiptPath: stamped?.receiptPath,
    captureDigest,
    statusUpdates,
  };
}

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

async function readyProof() {
  return {
    crashed: false,
    ready: true,
    exitCode: null,
    signal: null,
    httpStatus: 200,
    pageStatus: 200,
    pageBody: "<main>Current app</main>",
    screenshotPng: null,
    primaryPath: "/",
  };
}

function genericStampedReceipt(
  factoryId: string,
  captureDigest: string,
  failedTests = false,
): { rawText: string; receiptPath: string } {
  const receiptPath = "/tmp/factory-reproof-evidence/receipt.v1.json";
  return {
    receiptPath,
    rawText: stampHostBrowserVerificationReview(
      JSON.stringify({ verdict: failedTests ? "reject" : "accept", blocking: [] }),
      {
        receipt: {
          schemaVersion: 1,
          kind: "host_browser_receipt",
          factoryId,
          stationId: "station_checking",
          captureDigest,
          requestDigest: "b".repeat(64),
          runner: "chrome-cdp",
          status: failedTests ? "failed" : "passed",
          ...(failedTests
            ? {
                appBaseline: {
                  profile: "app-maker-checker.v1" as const,
                  status: "failed" as const,
                  tests: {
                    status: "failed" as const,
                    command: ["npm", "test"] as ["npm", "test"],
                    detail: "One test failed.",
                    ran: true,
                    exitCode: 1,
                    ranAt: "2026-11-15T10:00:00.000Z",
                  },
                  docs: { status: "passed" as const, paths: [], findings: [] },
                  productLook: { status: "passed" as const, detail: "The app rendered." },
                },
              }
            : {}),
          start: { command: ["npm", "start"], readyPath: "/", httpStatus: 200 },
          scenarios: [
            {
              id: "review-wide",
              outcomeId: "working_product",
              viewport: { width: 1280, height: 800 },
              status: "passed",
              observations: [{ step: 0, passed: true, detail: "The change is visible." }],
              screenshot: {
                path: "/tmp/factory-reproof-evidence/review-wide.png",
                width: 1280,
                height: 800,
                bytes: 1,
                sha256: "c".repeat(64),
              },
            },
          ],
          artifactUnchanged: true,
          findings: [],
        },
        receiptPath,
        evidence: {
          schemaVersion: 1,
          storeKey: "d".repeat(64),
          request: {
            path: "/tmp/factory-reproof-evidence/request.v1.json",
            bytes: 1,
            sha256: "e".repeat(64),
          },
          receipt: { path: receiptPath, bytes: 1, sha256: "f".repeat(64) },
          screenshots: [
            {
              scenarioId: "review-wide",
              path: "/tmp/factory-reproof-evidence/review-wide.png",
              width: 1280,
              height: 800,
              bytes: 1,
              sha256: "c".repeat(64),
            },
          ],
        },
      },
    ),
  };
}

function staleIndependentReport() {
  return FactoryRunReportSchema.parse({
    chains: [
      {
        id: "station_checking",
        label: "Implementation check",
        makerName: "Maker",
        makerProvider: "Codex / GPT-5.4",
        checkerName: "Checker",
        checkerProvider: "Claude / Opus",
        bindingEvidence: "resolved",
        independence: "independent",
        verdict: "accept",
        bounceCount: 0,
        excerpt: "Stale report claim.",
      },
    ],
    catches: [],
    catchCount: 0,
    verified: ["Implementation check"],
    pending: [],
    notVerified: [],
    humanCounterfactual: "Stale report claim.",
    visual: [],
    runSteps: [],
    deploySteps: [],
  });
}
