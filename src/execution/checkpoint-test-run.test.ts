import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { checkpointTestRun } from "./checkpoint-test-run.server";
import { createFileHostBrowserEvidenceStore } from "./host-browser-evidence-store.server";
import {
  stampHostBrowserVerificationReview,
  validateStampedHostBrowserVerification,
} from "./host-browser-verification.server";
import {
  hostBrowserRequestDigest,
  type HostBrowserRequestV1,
} from "./host-browser-verification.shared";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("failed host tests remain readable while delivery stays refused", async () => {
  const fixture = await failedTestEvidence();
  const input = structuredClone(fixture.input);
  const evidenceStore = createFileHostBrowserEvidenceStore({ root: fixture.stateRoot });
  await expect(checkpointTestRun({ ...input, evidenceStore })).resolves.toMatchObject({
    ran: true,
    passed: false,
    exitCode: 1,
    at: "2026-11-15T10:00:00.000Z",
  });
  await expect(
    validateStampedHostBrowserVerification({
      rawText: fixture.input.tasks[0]!.lastRawText,
      factoryId: fixture.input.factoryId,
      stationId: "checker",
      captureDigest: fixture.input.captureDigest,
      evidenceStore,
    }),
  ).resolves.toMatchObject({ kind: "invalid" });
});

test("missing, mismatched and modified host evidence stay unknown", async () => {
  const fixture = await failedTestEvidence();
  const evidenceStore = createFileHostBrowserEvidenceStore({ root: fixture.stateRoot });
  await expect(
    checkpointTestRun({ ...fixture.input, tasks: [], evidenceStore }),
  ).resolves.toBeUndefined();
  await expect(
    checkpointTestRun({ ...fixture.input, factoryId: "other_factory", evidenceStore }),
  ).resolves.toBeUndefined();
  await expect(
    checkpointTestRun({ ...fixture.input, captureDigest: "b".repeat(40), evidenceStore }),
  ).resolves.toBeUndefined();
  await writeFile(fixture.receiptPath, "modified evidence");
  await expect(checkpointTestRun({ ...fixture.input, evidenceStore })).resolves.toBeUndefined();
});

async function failedTestEvidence() {
  const repoRoot = await mkdtemp(path.join(tmpdir(), "inspector-test-repo-"));
  const stateRoot = await mkdtemp(path.join(tmpdir(), "inspector-test-state-"));
  roots.push(repoRoot, stateRoot);
  const evidenceStore = createFileHostBrowserEvidenceStore({ root: stateRoot });
  const request: HostBrowserRequestV1 = {
    schemaVersion: 1,
    kind: "host_browser_request",
    scenarios: [
      {
        id: "wide",
        outcomeId: "save-item",
        title: "Save an item",
        viewport: "wide",
        steps: [{ action: "expect_visible", target: { by: "test_id", value: "app" } }],
      },
      {
        id: "compact",
        outcomeId: "save-item",
        title: "Save an item on a phone",
        viewport: "compact",
        steps: [{ action: "expect_visible", target: { by: "test_id", value: "app" } }],
      },
    ],
  };
  const identity = {
    repoRoot,
    factoryId: "factory_tests",
    stationId: "checker",
    captureDigest: "a".repeat(40),
    requestDigest: hostBrowserRequestDigest(request),
  };
  const stored = await evidenceStore.persist({
    identity,
    request,
    draft: {
      value: {
        schemaVersion: 1,
        kind: "host_browser_receipt",
        factoryId: identity.factoryId,
        stationId: identity.stationId,
        captureDigest: identity.captureDigest,
        requestDigest: identity.requestDigest,
        runner: "chrome-cdp",
        status: "failed",
        start: { command: ["npm", "start"], readyPath: "/", httpStatus: 200 },
        scenarios: [],
        artifactUnchanged: true,
        findings: ["One test failed."],
        appBaseline: {
          profile: "app-maker-checker.v1",
          status: "failed",
          tests: {
            status: "failed",
            command: ["npm", "test"],
            detail: "One test failed.",
            ran: true,
            exitCode: 1,
            ranAt: "2026-11-15T10:00:00.000Z",
          },
          docs: { status: "passed", paths: [], findings: [] },
          productLook: { status: "passed", detail: "The app rendered." },
        },
      },
      screenshots: [],
    },
  });
  const result = { ...stored, receiptPath: stored.evidence.receipt.path };
  const input = {
    factoryId: identity.factoryId,
    captureDigest: identity.captureDigest,
    tasks: [
      {
        id: "checker",
        role: "checking" as const,
        lastRawText: stampHostBrowserVerificationReview(
          JSON.stringify({ verdict: "reject", blocking: [] }),
          result,
        ),
      },
    ],
  };
  return { input, stateRoot, receiptPath: result.receiptPath };
}
