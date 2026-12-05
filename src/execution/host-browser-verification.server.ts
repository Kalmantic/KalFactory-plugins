import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { extractJsonObject } from "../policy/structured-result.shared";
import { jobIdsFromIntent } from "../packs/intent-brief.shared";
import { resolveIntentEvidence } from "./docs-intent.shared";
import { reviewProductLook } from "../packs/visual-review.shared";
import { freePort } from "./free-port.server";
import {
  HOST_BROWSER_PHASE_1_BLOCKER,
  HostBrowserRequestEnvelopeSchema,
  HostBrowserRequestSchema,
  HostBrowserReceiptSchema,
  hostBrowserRequestDigest,
  type HostBrowserReceiptV1,
  type HostBrowserRequestV1,
  type HostBrowserScenarioV1,
  type HostBrowserStepV1,
  type HostAppBaselineV1,
} from "./host-browser-verification.shared";
import { runLaunchPrep } from "./launch-prep.server";
import { resolveStartCommand } from "./start-command.server";
import { startPreviewApp, stopPreviewProcess } from "./start-preview.server";
import {
  installedChromeBinary,
  withChromePage,
  type RenderedViewportCapture,
} from "./chrome-cdp-page.server";
import {
  createFileHostBrowserEvidenceStore,
  HostBrowserEvidenceEnvelopeV1Schema,
  type HostBrowserEvidenceIdentity,
  type HostBrowserEvidenceEnvelopeV1,
  type HostBrowserEvidenceStore,
  type HostBrowserReceiptDraft,
  type HostBrowserScreenshotInput,
} from "./host-browser-evidence-store.server";
import { inspectDocumentation, runHostTests } from "./app-maker-checker-verification.server";
import { IntentContractV1Schema, type IntentContractV1 } from "./station-contracts.shared";

const INTENT_RELATIVE = path.join(".openfactory", "intent-contract.v1.json");
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const VIEWPORTS = {
  wide: { width: 1280, height: 800 },
  compact: { width: 390, height: 844 },
} as const;

export type HostBrowserRequestParseResult =
  | {
      ok: true;
      request: HostBrowserRequestV1;
      requestDigest: string;
      blocker: typeof HOST_BROWSER_PHASE_1_BLOCKER;
    }
  | {
      ok: false;
      code: "not_requested" | "invalid_request" | "missing_intent";
      message: string;
    };

export interface HostBrowserVerificationObservation {
  step: number;
  passed: boolean;
  detail: string;
}

export interface HostBrowserScenarioResult {
  observations: HostBrowserVerificationObservation[];
  capture: RenderedViewportCapture | null;
  policyViolations: string[];
}

export interface HostBrowserVerificationSession {
  start: HostBrowserReceiptV1["start"];
  runScenario(
    scenario: HostBrowserScenarioV1,
    signal: AbortSignal,
  ): Promise<HostBrowserScenarioResult>;
  close(): Promise<void>;
}

export interface HostBrowserVerificationPorts {
  open(input: { cwd: string; signal: AbortSignal }): Promise<HostBrowserVerificationSession>;
  evidenceStore?: HostBrowserEvidenceStore;
}

export interface RunHostBrowserVerificationInput {
  factoryId: string;
  stationId: string;
  repoRoot: string;
  cwd: string;
  captureDigest: string;
  request: HostBrowserRequestV1;
  requestDigest: string;
  approvedIntent?: IntentContractV1;
  profile?: "app-maker-checker.v1";
  requiredDesignCitations?: readonly string[];
  provenanceDigest?: string;
  signal: AbortSignal;
  verifyUnchanged(): Promise<boolean>;
}

export interface HostBrowserVerificationResult {
  receipt: HostBrowserReceiptV1;
  receiptPath: string;
  evidence: HostBrowserEvidenceEnvelopeV1;
}

export const HostBrowserVerificationResultSchema = z
  .object({
    receipt: HostBrowserReceiptSchema,
    receiptPath: z.string().min(1),
    evidence: HostBrowserEvidenceEnvelopeV1Schema,
  })
  .strict()
  .superRefine((result, context) => {
    if (
      !path.isAbsolute(result.receiptPath) ||
      path.basename(result.receiptPath) !== "receipt.v1.json"
    ) {
      context.addIssue({
        code: "custom",
        path: ["receiptPath"],
        message: "Host receipt path must be an absolute receipt.v1.json path.",
      });
    }
    if (result.receiptPath !== result.evidence.receipt.path) {
      context.addIssue({
        code: "custom",
        path: ["receiptPath"],
        message: "Host receipt path must match the validated evidence envelope.",
      });
    }
  });

export type StampedHostBrowserVerificationValidation =
  | { kind: "absent" }
  | { kind: "valid"; result: HostBrowserVerificationResult }
  | { kind: "invalid"; findings: string[] };

export function stampHostBrowserVerificationReview(
  rawText: string,
  result: HostBrowserVerificationResult,
): string {
  const parsed = JSON.parse(extractJsonObject(rawText)) as unknown;
  if (!isRecord(parsed) || (parsed.verdict !== "accept" && parsed.verdict !== "reject")) {
    throw new Error("Final Checker result is not a valid acceptance verdict.");
  }
  return JSON.stringify({
    ...parsed,
    hostVerificationEvidence: HostBrowserVerificationResultSchema.parse(result),
  });
}

export function hostBrowserVerificationFromReview(
  rawText: string,
): HostBrowserVerificationResult | null {
  try {
    const parsed = JSON.parse(extractJsonObject(rawText)) as unknown;
    if (!isRecord(parsed)) return null;
    const result = HostBrowserVerificationResultSchema.safeParse(parsed.hostVerificationEvidence);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function validateStampedHostBrowserVerification(input: {
  rawText: string;
  factoryId: string;
  stationId: string;
  captureDigest?: string;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<StampedHostBrowserVerificationValidation> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(input.rawText)) as unknown;
  } catch {
    return { kind: "absent" };
  }
  if (!isRecord(parsed) || !Object.hasOwn(parsed, "hostVerificationEvidence")) {
    return { kind: "absent" };
  }
  const decoded = HostBrowserVerificationResultSchema.safeParse(parsed.hostVerificationEvidence);
  if (!decoded.success) {
    return {
      kind: "invalid",
      findings: ["The Checker host evidence envelope is malformed or has an untrusted path."],
    };
  }
  const result = decoded.data;
  const receipt = result.receipt;
  const exactIdentity =
    input.captureDigest !== undefined &&
    receipt.factoryId === input.factoryId &&
    receipt.stationId === input.stationId &&
    receipt.captureDigest === input.captureDigest;
  const passed =
    exactIdentity &&
    receipt.status === "passed" &&
    receipt.artifactUnchanged &&
    receipt.findings.length === 0 &&
    receipt.scenarios.length > 0 &&
    receipt.scenarios.every(
      (scenario) =>
        scenario.status === "passed" &&
        Boolean(scenario.screenshot) &&
        scenario.observations.length > 0 &&
        scenario.observations.every((observation) => observation.passed),
    );
  if (!passed) {
    return {
      kind: "invalid",
      findings: [
        "The Checker host evidence does not prove a passed, unchanged product for this Factory, station, and capture.",
      ],
    };
  }
  if (!(await validateHostBrowserVerificationEvidence(result, input.evidenceStore))) {
    return {
      kind: "invalid",
      findings: ["The trusted Checker host evidence bytes changed or are missing."],
    };
  }
  return { kind: "valid", result };
}

export async function validateRequiredHostBrowserVerification(input: {
  rawText: string;
  approvedIntent: IntentContractV1;
  factoryId: string;
  stationId: string;
  captureDigest: string;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<
  { ok: true; result: HostBrowserVerificationResult } | { ok: false; findings: string[] }
> {
  const stamped = await validateStampedHostBrowserVerification(input);
  if (stamped.kind === "absent") {
    return { ok: false, findings: ["The final Checker has no required Host browser receipt."] };
  }
  if (stamped.kind === "invalid") {
    return { ok: false, findings: stamped.findings };
  }
  const intent = IntentContractV1Schema.parse(input.approvedIntent);
  const approvedOutcomeIds = new Set(jobIdsFromIntent(intent));
  const coverableOutcomeIds = hostBrowserCoverableOutcomeIds(intent);
  const receiptOutcomeIds = new Set(
    stamped.result.receipt.scenarios.map((scenario) => scenario.outcomeId),
  );
  const exactOutcomeBoundary =
    coverableOutcomeIds.length > 0 &&
    [...receiptOutcomeIds].every((outcomeId) => approvedOutcomeIds.has(outcomeId)) &&
    coverableOutcomeIds.every((outcomeId) => receiptOutcomeIds.has(outcomeId));
  if (!exactOutcomeBoundary) {
    return {
      ok: false,
      findings: [
        "The final Checker Host receipt does not cover the current approved browser-observable outcomes.",
      ],
    };
  }
  return { ok: true, result: stamped.result };
}

export async function validateApprovedAppHostBrowserVerification(input: {
  rawText: string;
  approvedIntent: IntentContractV1;
  factoryId: string;
  stationId: string;
  captureDigest: string;
  expectedProvenanceDigest?: string;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<
  { ok: true; result: HostBrowserVerificationResult } | { ok: false; findings: string[] }
> {
  const stamped = await validateStampedHostBrowserVerification(input);
  if (stamped.kind === "absent") {
    return { ok: false, findings: ["The Checker result has no trusted host evidence receipt."] };
  }
  if (stamped.kind === "invalid") {
    return { ok: false, findings: stamped.findings };
  }
  const result = stamped.result;
  const intent = IntentContractV1Schema.parse(input.approvedIntent);
  const receiptOutcomeIds = new Set(result.receipt.scenarios.map((scenario) => scenario.outcomeId));
  const exactProvenance =
    input.expectedProvenanceDigest === undefined
      ? result.receipt.appBaseline?.docs.provenanceDigest === undefined
      : /^[a-f0-9]{64}$/.test(input.expectedProvenanceDigest) &&
        result.receipt.appBaseline?.docs.provenanceDigest === input.expectedProvenanceDigest;
  const coverableOutcomeIds = new Set(hostBrowserCoverableOutcomeIds(intent));
  const completeOutcomeCoverage =
    coverableOutcomeIds.size > 0 &&
    [...coverableOutcomeIds].every((outcomeId) => receiptOutcomeIds.has(outcomeId));
  const passed =
    exactProvenance &&
    completeOutcomeCoverage &&
    result.receipt.status === "passed" &&
    result.receipt.artifactUnchanged &&
    result.receipt.findings.length === 0 &&
    result.receipt.scenarios.length > 0 &&
    result.receipt.scenarios.every(
      (scenario) =>
        scenario.status === "passed" &&
        Boolean(scenario.screenshot) &&
        scenario.observations.length > 0 &&
        scenario.observations.every((observation) => observation.passed),
    ) &&
    hostAppBaselinePassed(result);
  if (!passed) {
    return {
      ok: false,
      findings: [
        "The Checker host evidence does not prove the approved outcomes, tests, documentation, and product look for this captured artifact.",
      ],
    };
  }
  return { ok: true, result };
}

export function hostAppBaselinePassed(result: HostBrowserVerificationResult): boolean {
  const baseline = result.receipt.appBaseline;
  return Boolean(
    baseline &&
    baseline.status === "passed" &&
    baseline.tests.status === "passed" &&
    baseline.docs.status === "passed" &&
    baseline.productLook.status === "passed",
  );
}

export class HostBrowserVerificationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostBrowserVerificationUnavailableError";
  }
}

export async function parseHostBrowserVerificationRequest(input: {
  rawText: string;
  repoRoot: string;
  approvedIntent?: IntentContractV1;
  requireAllOutcomes?: boolean;
}): Promise<HostBrowserRequestParseResult> {
  let decoded: unknown;
  try {
    decoded = normalizePhase1BlockerIssue(
      nestFlattenedHostBrowserTargets(JSON.parse(extractJsonObject(input.rawText))),
    );
  } catch {
    return {
      ok: false,
      code: "invalid_request",
      message: "Checker host-verification output is not valid JSON.",
    };
  }
  if (!isRecord(decoded) || decoded.verdict !== "needs_host_verification") {
    return {
      ok: false,
      code: "not_requested",
      message: "Checker did not request host browser verification.",
    };
  }
  const envelope = HostBrowserRequestEnvelopeSchema.safeParse(decoded);
  if (!envelope.success) {
    return {
      ok: false,
      code: "invalid_request",
      message: boundedRequestContractMessage(envelope.error),
    };
  }
  const intent = await loadApprovedIntent(input.repoRoot, input.approvedIntent);
  const outcomeIds = intent ? new Set(jobIdsFromIntent(intent)) : new Set<string>();
  if (!intent || outcomeIds.size === 0) {
    return {
      ok: false,
      code: "missing_intent",
      message:
        "Host browser verification requires a readable intent contract with approved outcome IDs.",
    };
  }
  const unknown = envelope.data.hostVerificationRequest.scenarios.find(
    (scenario) => !outcomeIds.has(scenario.outcomeId),
  );
  if (unknown) {
    return {
      ok: false,
      code: "invalid_request",
      message: `Host browser scenario ${unknown.id} references an unapproved outcome ID.`,
    };
  }
  if (input.requireAllOutcomes) {
    const coverable = hostBrowserCoverableOutcomeIds(intent);
    if (coverable.length === 0) {
      return {
        ok: false,
        code: "invalid_request",
        message:
          "Simple app host verification needs at least one browser-observable approved outcome.",
      };
    }
    const missing = coverable.filter(
      (outcomeId) =>
        !envelope.data.hostVerificationRequest.scenarios.some(
          (scenario) => scenario.outcomeId === outcomeId,
        ),
    );
    if (missing.length > 0) {
      return {
        ok: false,
        code: "invalid_request",
        message: `Simple app host verification must cover every browser-observable approved outcome. Missing: ${missing.join(", ")}.`,
      };
    }
  }
  const request = envelope.data.hostVerificationRequest;
  return {
    ok: true,
    request,
    requestDigest: hostBrowserRequestDigest(request),
    blocker: envelope.data.blocking[0],
  };
}

function normalizePhase1BlockerIssue(decoded: unknown): unknown {
  if (!isRecord(decoded) || decoded.verdict !== "needs_host_verification") {
    return decoded;
  }
  const envelopeKeys = Object.keys(decoded);
  if (
    !Object.hasOwn(decoded, "hostVerificationRequest") ||
    envelopeKeys.some(
      (key) =>
        key !== "verdict" &&
        key !== "blocking" &&
        key !== "findings" &&
        key !== "hostVerificationRequest",
    )
  ) {
    return decoded;
  }
  if (!Array.isArray(decoded.blocking) || decoded.blocking.length !== 1) {
    return decoded;
  }
  const blocker = decoded.blocking[0];
  if (
    !isRecord(blocker) ||
    Object.keys(blocker).length !== 2 ||
    blocker.id !== HOST_BROWSER_PHASE_1_BLOCKER.id ||
    typeof blocker.issue !== "string"
  ) {
    return decoded;
  }
  return { ...decoded, blocking: [{ ...HOST_BROWSER_PHASE_1_BLOCKER }] };
}

export async function runHostBrowserVerification(
  input: RunHostBrowserVerificationInput,
  ports: Partial<HostBrowserVerificationPorts> = {},
): Promise<HostBrowserVerificationResult> {
  const resolvedPorts: HostBrowserVerificationPorts = { ...REAL_PORTS, ...ports };
  assertRunInput(input);
  throwIfAborted(input.signal);
  const approvedOutcomes = await intentOutcomeIds(input.repoRoot, input.approvedIntent);
  if (
    approvedOutcomes.size === 0 ||
    input.request.scenarios.some((scenario) => !approvedOutcomes.has(scenario.outcomeId))
  ) {
    throw new Error("Host browser request no longer matches the approved intent outcomes.");
  }
  let start: HostBrowserReceiptV1["start"] = { command: [], readyPath: "/", httpStatus: null };
  let session: HostBrowserVerificationSession | null = null;
  let status: HostBrowserReceiptV1["status"] = "passed";
  let artifactUnchanged = await input.verifyUnchanged();
  const findings: string[] = [];
  const scenarios: HostBrowserReceiptDraft["value"]["scenarios"] = [];
  const screenshots: HostBrowserScreenshotInput[] = [];
  let appTests: Awaited<ReturnType<typeof runHostTests>> | null = null;
  let appDocs: Awaited<ReturnType<typeof inspectDocumentation>> | null = null;
  let wideRenderedHtml: string | null = null;
  if (!artifactUnchanged) {
    status = "failed";
    findings.push(
      "The Checker worktree did not match the captured Maker artifact before host verification.",
    );
  } else {
    try {
      if (input.profile === "app-maker-checker.v1") {
        [appTests, appDocs] = await Promise.all([
          runHostTests(input.cwd),
          inspectDocumentation(input.cwd, input.requiredDesignCitations),
        ]);
      }
      session = await resolvedPorts.open({ cwd: input.cwd, signal: input.signal });
      start = session.start;
      for (const scenario of input.request.scenarios) {
        throwIfAborted(input.signal);
        const viewport = VIEWPORTS[scenario.viewport];
        const outcome = await session.runScenario(scenario, input.signal);
        const failed = outcome.observations.some((observation) => !observation.passed);
        findings.push(...outcome.policyViolations);
        const screenshot = outcome.capture
          ? validatedScreenshot(scenario.id, viewport, outcome.capture)
          : null;
        if (scenario.viewport === "wide" && outcome.capture && wideRenderedHtml === null) {
          wideRenderedHtml = outcome.capture.renderedHtml;
        }
        const scenarioStatus =
          failed || outcome.policyViolations.length > 0 || !screenshot ? "failed" : "passed";
        if (scenarioStatus === "failed") status = "failed";
        scenarios.push({
          id: scenario.id,
          outcomeId: scenario.outcomeId,
          viewport,
          status: scenarioStatus,
          observations: outcome.observations,
        });
        if (screenshot) screenshots.push(screenshot);
      }
    } catch (error) {
      if (isAbortError(error) || input.signal.aborted) throw abortError();
      status = error instanceof HostBrowserVerificationUnavailableError ? "unavailable" : "failed";
      findings.push(errorMessage(error, "Host browser verification could not run."));
    } finally {
      try {
        await session?.close();
      } catch (error) {
        findings.push(errorMessage(error, "Host browser verification could not stop safely."));
        // A close failure is not a product verdict. Keep failed/passed so Floor
        // Retry does not treat a real Checker miss as missing Chrome.
        if (status !== "failed" && status !== "passed") {
          status = "unavailable";
        }
      }
    }
    throwIfAborted(input.signal);
    artifactUnchanged = await input.verifyUnchanged();
    if (!artifactUnchanged) {
      status = "failed";
      findings.push("Host browser verification changed or lost the captured Maker artifact.");
    }
  }

  const appBaseline =
    input.profile === "app-maker-checker.v1"
      ? buildAppBaseline(appTests, appDocs, wideRenderedHtml, input.provenanceDigest)
      : undefined;
  const observedBaselineFailure =
    appBaseline &&
    (appBaseline.tests.status === "failed" ||
      appBaseline.docs.status === "failed" ||
      (wideRenderedHtml !== null && appBaseline.productLook.status === "failed"));
  if (appBaseline?.status === "failed" && (status !== "unavailable" || observedBaselineFailure)) {
    status = "failed";
    if (appBaseline.tests.status === "failed") findings.push(appBaseline.tests.detail);
    findings.push(...appBaseline.docs.findings);
    if (appBaseline.productLook.status === "failed") {
      findings.push(appBaseline.productLook.detail);
    }
  }

  const stored = await (
    resolvedPorts.evidenceStore ?? createFileHostBrowserEvidenceStore()
  ).persist({
    identity: evidenceIdentity(input),
    request: input.request,
    draft: {
      value: {
        schemaVersion: 1,
        kind: "host_browser_receipt",
        factoryId: input.factoryId,
        stationId: input.stationId,
        captureDigest: input.captureDigest,
        requestDigest: input.requestDigest,
        runner: "chrome-cdp",
        status,
        start,
        scenarios,
        artifactUnchanged,
        findings: uniqueFindings(findings),
        ...(appBaseline ? { appBaseline } : {}),
      },
      screenshots,
    },
  });
  return {
    receipt: stored.receipt,
    receiptPath: stored.evidence.receipt.path,
    evidence: stored.evidence,
  };
}

export async function loadReusableHostBrowserVerification(
  input: {
    factoryId: string;
    stationId: string;
    repoRoot: string;
    captureDigest: string;
    requestDigest: string;
    profile?: "app-maker-checker.v1";
    cwd?: string;
    requiredDesignCitations?: readonly string[];
    provenanceDigest?: string;
  },
  evidenceStore: HostBrowserEvidenceStore = createFileHostBrowserEvidenceStore(),
): Promise<HostBrowserVerificationResult | null> {
  assertProvenanceInput(input);
  if (
    input.profile === "app-maker-checker.v1" &&
    input.requiredDesignCitations?.length &&
    (!input.cwd || !(await inspectDocumentation(input.cwd, input.requiredDesignCitations)).ok)
  ) {
    return null;
  }
  const stored = await evidenceStore.load(evidenceIdentity(input));
  if (
    !stored ||
    stored.receipt.status !== "passed" ||
    !stored.receipt.artifactUnchanged ||
    stored.receipt.start.command.length === 0 ||
    stored.receipt.findings.length > 0 ||
    stored.receipt.scenarios.some(
      (scenario) =>
        scenario.status !== "passed" ||
        !scenario.screenshot ||
        scenario.observations.some((observation) => !observation.passed),
    ) ||
    (input.profile === "app-maker-checker.v1" &&
      !hostAppBaselinePassed({
        receipt: stored.receipt,
        receiptPath: stored.evidence.receipt.path,
        evidence: stored.evidence,
      }))
  ) {
    return null;
  }
  return {
    receipt: stored.receipt,
    receiptPath: stored.evidence.receipt.path,
    evidence: stored.evidence,
  };
}

export async function validateHostBrowserVerificationEvidence(
  result: HostBrowserVerificationResult,
  evidenceStore: HostBrowserEvidenceStore = createFileHostBrowserEvidenceStore(),
): Promise<boolean> {
  return await evidenceStore.validate(result.evidence, result.receipt);
}

const REAL_PORTS: HostBrowserVerificationPorts = {
  async open({ cwd, signal }) {
    throwIfAborted(signal);
    const chrome = installedChromeBinary();
    if (!chrome) {
      throw new HostBrowserVerificationUnavailableError(
        "Chrome or Chromium was not found on this host.",
      );
    }
    const resolved = await resolveStartCommand(cwd);
    if (!resolved) throw new Error("No host-owned start command was found for the captured app.");
    await runLaunchPrep(cwd, [resolved.command, ...resolved.args], [], {
      env: { npm_config_package_lock: "false" },
    });
    throwIfAborted(signal);
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const preview = await startPreviewApp({
      cwd,
      command: resolved.command,
      args: resolved.args,
      env: { PORT: String(port) },
      readyUrl: `${origin}${resolved.readyPath}`,
      fallbackReadyUrl: resolved.fallbackReadyPath
        ? `${origin}${resolved.fallbackReadyPath}`
        : null,
      timeoutMs: 8_000,
    });
    if (signal.aborted) {
      await stopPreviewProcess(preview.child);
      throw abortError();
    }
    return {
      start: {
        command: [resolved.command, ...resolved.args],
        readyPath: preview.primaryPath,
        httpStatus: preview.httpStatus,
      },
      async runScenario(scenario, scenarioSignal) {
        const viewport = VIEWPORTS[scenario.viewport];
        try {
          return await withChromePage(
            chrome,
            viewport.width,
            viewport.height,
            async (page) => {
              await page.restrictToOrigin(origin);
              await page.navigate(`${origin}/`);
              const observations: HostBrowserVerificationObservation[] = [];
              for (const [index, step] of scenario.steps.entries()) {
                throwIfAborted(scenarioSignal);
                const observation = await executeBrowserStep(page, step, index, scenarioSignal);
                observations.push(observation);
                if (!observation.passed) break;
              }
              const capture = await page.capture();
              return {
                observations,
                capture,
                policyViolations: await page.policyViolations(),
              };
            },
            scenarioSignal,
          );
        } catch (error) {
          if (isAbortError(error) || scenarioSignal.aborted) throw abortError();
          throw new HostBrowserVerificationUnavailableError(
            errorMessage(error, "Chrome could not execute the bounded host scenario."),
          );
        }
      },
      async close() {
        await stopPreviewProcess(preview.child);
      },
    };
  },
};

async function executeBrowserStep(
  page: import("./chrome-cdp-page.server").ChromeCdpPage,
  step: HostBrowserStepV1,
  index: number,
  signal: AbortSignal,
): Promise<HostBrowserVerificationObservation> {
  if (step.action === "reload") {
    await page.reload();
    return { step: index, passed: true, detail: "Reloaded the same-origin app." };
  }
  if (step.action === "expect_url_path") {
    const actual = await page.call<string>(
      "function () { return location.pathname + location.search; }",
    );
    return {
      step: index,
      passed: actual === step.equals,
      detail:
        actual === step.equals
          ? `Observed URL path ${step.equals}.`
          : `Expected URL path ${step.equals}, observed ${actual.slice(0, 256)}.`,
    };
  }
  const action = await executeTargetOperation(page, step, signal);
  if (step.action === "click") {
    await delay(150);
    await page.waitForDocument();
  }
  const diagnostic = [
    action.detail,
    ...(action.suggestedText
      ? [`Unique full visible text: ${JSON.stringify(action.suggestedText)}.`]
      : []),
    ...(action.observedText !== undefined
      ? [`Observed target text: ${JSON.stringify(action.observedText)}.`]
      : []),
    `Step ${index}: ${JSON.stringify(step)}.`,
  ].join(" ");
  return {
    step: index,
    passed: action.ok,
    detail: action.ok
      ? action.detail.slice(0, 500)
      : `${diagnostic.slice(0, 440)} This scenario stopped here; later steps did not run.`,
  };
}

const READ_ONLY_EXPECTATION_TIMEOUT_MS = 2_000;
const READ_ONLY_EXPECTATION_POLL_MS = 50;

async function executeTargetOperation(
  page: import("./chrome-cdp-page.server").ChromeCdpPage,
  step: Exclude<HostBrowserStepV1, { action: "reload" | "expect_url_path" }>,
  signal: AbortSignal,
): Promise<TargetOperationResult> {
  const execute = async (action = step.action) => {
    throwIfAborted(signal);
    return await page.call<TargetOperationResult>(HOST_BROWSER_TARGET_OPERATION, [
      step.target,
      action,
      expectedStepValue(step),
    ]);
  };
  if (step.action === "click" || step.action === "fill") {
    // Smooth scrolling and hydration can reveal a control after the previous
    // step. Poll only the read-only precondition; never replay an action.
    const ready = await executeTargetOperation(
      page,
      { action: "expect_visible", target: step.target },
      signal,
    );
    if (!ready.ok) return ready;
    return execute();
  }
  let result = await execute();
  if (!shouldPollReadOnlyExpectation(step.action, result)) return result;

  const deadline = Date.now() + READ_ONLY_EXPECTATION_TIMEOUT_MS;
  while (!result.ok && Date.now() < deadline) {
    await delay(Math.min(READ_ONLY_EXPECTATION_POLL_MS, deadline - Date.now()));
    result = await execute();
    if (!shouldPollReadOnlyExpectation(step.action, result)) break;
  }
  return result;
}

function shouldPollReadOnlyExpectation(
  action: HostBrowserStepV1["action"],
  result: TargetOperationResult,
): boolean {
  if (result.ok) return false;
  if (action === "expect_visible") {
    return result.detail === "The requested accessible target was not visible.";
  }
  if (action === "expect_text") {
    return (
      result.detail === "The requested accessible target was not visible." ||
      result.detail === "The requested text was not present on the target."
    );
  }
  if (action === "expect_checked") {
    return (
      result.detail === "The requested accessible target was not visible." ||
      result.detail === "The requested checked state did not match."
    );
  }
  return false;
}

function expectedStepValue(step: HostBrowserStepV1): string | boolean | null {
  switch (step.action) {
    case "fill":
      return step.value;
    case "expect_text":
      return step.contains;
    case "expect_value":
    case "expect_enabled":
    case "expect_checked":
      return step.equals;
    default:
      return null;
  }
}

interface TargetOperationResult {
  ok: boolean;
  detail: string;
  observedText?: string;
  suggestedText?: string;
}

export const HOST_BROWSER_TARGET_OPERATION = `function (target, operation, expected) {
  const normalized = (value) => String(value || "").replace(/\\s+/g, " ").trim();
  const visible = (element) => {
    if (!(element instanceof HTMLElement)) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
  };
  const implicitRole = (element) => {
    if (element instanceof HTMLButtonElement) return "button";
    if (element instanceof HTMLAnchorElement && element.hasAttribute("href")) return "link";
    if (element instanceof HTMLTextAreaElement) return "textbox";
  if (element instanceof HTMLSelectElement) return "combobox";
    if (/^H[1-6]$/.test(element.tagName)) return "heading";
    if (element.tagName === "OUTPUT") return "status";
    if (element.tagName === "MAIN") return "main";
    if (element.tagName === "ARTICLE") return "article";
    if (element.tagName === "SECTION") return "region";
    if (!(element instanceof HTMLInputElement)) return "";
    if (element.type === "checkbox") return "checkbox";
    if (element.type === "radio") return "radio";
    if (element.type === "number") return "spinbutton";
    if (["button", "submit", "reset", "image"].includes(element.type)) return "button";
    if (!["hidden", "file", "range", "color"].includes(element.type)) return "textbox";
    return "";
  };
  const visibleText = (element) => {
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
      if (!(node instanceof Element)) return "";
      if (node.getAttribute("aria-hidden") === "true") return "";
      return [...node.childNodes].map(walk).join(" ");
    };
    return walk(element);
  };
  const accessibleName = (element) => {
    const labelledBy = normalized(element.getAttribute("aria-labelledby"));
    if (labelledBy) {
      const text = labelledBy.split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" ");
      if (normalized(text)) return normalized(text);
    }
    const aria = normalized(element.getAttribute("aria-label"));
    if (aria) return aria;
    if ("labels" in element && element.labels) {
      const labels = normalized([...element.labels].map((label) => label.textContent || "").join(" "));
      if (labels) return labels;
    }
    const value =
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
        ? element.value
        : "";
    return normalized(element.getAttribute("alt") || element.getAttribute("title") || value || visibleText(element));
  };
  const nameMatches = (actual, expectedName) => {
    if (actual === expectedName) return true;
    if (expectedName.length >= 4 && actual.includes(expectedName)) return true;
    if (actual.length >= 4 && expectedName.includes(actual)) return true;
    return false;
  };
  let matches = [];
  let suggestedText;
  if (target.by === "test_id") {
    matches = [...document.querySelectorAll("[data-testid]")].filter((element) => element.getAttribute("data-testid") === target.value && visible(element));
  } else if (target.by === "id") {
    matches = [...document.querySelectorAll("[id]")].filter((element) => element.id === target.value && visible(element));
  } else if (target.by === "text") {
    const candidates = [...document.querySelectorAll("body *")].filter((element) =>
      !["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(element.tagName) && visible(element),
    );
    const textOf = (element) => normalized(element.innerText || visibleText(element));
    const exact = candidates.filter((element) => textOf(element) === normalized(target.value));
    // A wrapper and its child can have the same text. Keep the deepest matches;
    // separate matching elements remain ambiguous and cannot authorize an action.
    matches = exact.filter((element) => !exact.some((other) => other !== element && element.contains(other)));
    if (matches.length === 0 && normalized(target.value).length >= 4) {
      // Suggestions never authorize an operation. Include rendered case changes
      // (for example CSS uppercase) so the Checker can correct an exact locator.
      const partial = candidates.filter((element) => textOf(element).toLocaleLowerCase().includes(normalized(target.value).toLocaleLowerCase()));
      const deepest = partial.filter((element) => !partial.some((other) => other !== element && element.contains(other)));
      if (deepest.length === 1 && textOf(deepest[0]).length <= 160) suggestedText = textOf(deepest[0]);
    }
  } else {
    const expectedName = normalized(target.name).toLocaleLowerCase();
    const roleOf = (element) => normalized(element.getAttribute("role")) || implicitRole(element);
    const roleVisible = [...document.querySelectorAll("body *")].filter(
      (element) => visible(element) && roleOf(element) === target.role,
    );
    if (!expectedName && (target.role === "alert" || target.role === "status")) {
      matches = roleVisible;
    } else {
      const exact = roleVisible.filter((element) => accessibleName(element).toLocaleLowerCase() === expectedName);
      matches = exact.length > 0 ? exact : roleVisible.filter((element) => nameMatches(accessibleName(element).toLocaleLowerCase(), expectedName));
      // A live region's name is not its content, and checkers often name one after its id
      // ("Greeting" for #greeting). Take the region with that id, else the page's only one.
      if (matches.length === 0 && (target.role === "alert" || target.role === "status")) {
        const byId = roleVisible.filter((element) => normalized(element.id).toLocaleLowerCase() === expectedName);
        matches = byId.length > 0 ? byId : roleVisible.length === 1 ? roleVisible : [];
      }
    }
    // Landmarks labelled by a heading share that name. Prefer the heading; only
    // fall back when the page has no heading with the requested name.
    if (matches.length === 0 && target.role === "heading") {
      const landmarks = [...document.querySelectorAll("body *")].filter((element) => {
        const role = roleOf(element);
        return visible(element) && (role === "main" || role === "article" || role === "region");
      });
      const exactLandmarks = landmarks.filter((element) => accessibleName(element).toLocaleLowerCase() === expectedName);
      matches = exactLandmarks.length > 0 ? exactLandmarks : landmarks.filter((element) => nameMatches(accessibleName(element).toLocaleLowerCase(), expectedName));
    }
  }
  if (matches.length === 0 && (target.by === "id" || target.by === "test_id")) {
    const marked = [...document.querySelectorAll("body *")].filter((element) =>
      visible(element) && (element.classList.contains(target.value) || element.hasAttribute("data-" + target.value)),
    );
    if (marked.length === 1) {
      const text = normalized(marked[0].innerText || visibleText(marked[0]));
      if (text && text.length <= 160) suggestedText = text;
    }
  }
  if (matches.length !== 1) {
    return { ok: false, detail: matches.length === 0 ? "The requested accessible target was not visible." : "The requested accessible target was ambiguous.", ...(suggestedText ? {suggestedText} : {}) };
  }
  const element = matches[0];
  if (operation === "expect_visible") return { ok: true, detail: "The requested target was visible." };
  if (operation === "expect_text") {
    const actual = normalized(element.innerText || element.textContent || element.value);
    const ok = actual.includes(normalized(expected));
    return { ok, detail: ok ? "The requested text was visible." : "The requested text was not present on the target.", ...(!ok ? {observedText:actual.slice(0,160)} : {}) };
  }
  if (operation === "expect_value") {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || (element instanceof HTMLInputElement && ["checkbox", "radio", "button", "submit", "reset", "image", "file", "hidden", "range", "color"].includes(element.type))) {
      return { ok: false, detail: "The requested target does not expose a text value." };
    }
    const ok = element.value === expected;
    return { ok, detail: ok ? "The requested value matched." : "The requested value did not match." };
  }
  if (operation === "expect_enabled") {
    const interactive = element instanceof HTMLButtonElement || element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement || (element instanceof HTMLAnchorElement && element.hasAttribute("href")) || ["button", "link", "textbox", "combobox", "spinbutton", "checkbox", "radio"].includes(element.getAttribute("role") || "");
    if (!interactive) return { ok: false, detail: "The requested target is not an interactive control." };
    const disabled = element.matches(":disabled") || element.closest('[aria-disabled="true"]') !== null;
    const ok = !disabled === expected;
    return { ok, detail: ok ? "The requested enabled state matched." : "The requested enabled state did not match." };
  }
  if (operation === "expect_checked") {
    const nativeChoice = element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");
    const ariaChoice = element.getAttribute("role") === "checkbox" || element.getAttribute("role") === "radio";
    if (!nativeChoice && !ariaChoice) return { ok: false, detail: "The requested target is not a checkbox or radio control." };
    const ariaChecked = element.getAttribute("aria-checked");
    if (ariaChecked === "mixed" || (nativeChoice && element.indeterminate)) return { ok: false, detail: "The requested control has a mixed checked state." };
    if (!nativeChoice && ariaChecked !== "true" && ariaChecked !== "false") return { ok: false, detail: "The requested control has no valid checked state." };
    const checked = nativeChoice ? element.checked : ariaChecked === "true";
    const ok = checked === expected;
    return { ok, detail: ok ? "The requested checked state matched." : "The requested checked state did not match." };
  }
  if (operation === "click") {
    if (("disabled" in element && element.disabled) || element.getAttribute("aria-disabled") === "true") {
      return { ok: false, detail: "The requested target was disabled." };
    }
    element.click();
    return { ok: true, detail: "Activated the requested target." };
  }
  if (operation === "fill") {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) {
      return { ok: false, detail: "The requested target cannot receive text." };
    }
    if (element.disabled || element.readOnly) return { ok: false, detail: "The requested target was not editable." };
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(element, String(expected)); else element.value = String(expected);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, detail: "Filled the requested target." };
  }
  return { ok: false, detail: "Unsupported host browser operation." };
}`;

const NONINTERACTIVE_HOST_OUTCOME =
  /\bchecker (?:reviews|verification)\b|\bafter the maker finishes\b|\bproject scripts and documentation\b|\b(?:local-preview only|local preview only)\b.*\b(?:no deployment|documentation|scripts)\b|\bno deployment\b.*\b(?:external writes|credentials|purchases)\b/i;
const DOCUMENTED_MARKDOWN_ARTIFACT =
  /\b(?:is|are|was|were)\s+(?:documented|recorded)\s+(?:in|at)\s+`?(docs\/(?:[a-z0-9._-]+\/)*[a-z0-9._-]+\.md)`?/gi;
const BROWSER_OBSERVABLE_OUTCOME =
  /\b(?:running\s+)?(?:app|product|page|screen|browser|interface|ui)\b[^.!?\n]{0,160}\b(?:shows?|displays?|renders?|responds?|allows?|lets?|supports?|works?|is visible|visibly\s+(?:shows?|renders?))\b|\b(?:rendered|shown|displayed)\s+(?:in|by|on)\s+(?:the\s+)?(?:app|product|page|screen|browser|interface|ui)\b|\b(?:user|teacher)\s+can\b|\b(?:click|tap|type|enter|submit|reload|navigate|open)\b|\b(?:wide|compact|mobile|desktop)\s+viewports?\b/i;
const UI_SURFACE_REFERENCE = /\b(?:app|screen|interface|page|browser|ui|viewports?)\b/i;

const COMMAND_TEST_EVIDENCE =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bnode\s+--test\b|\b(?:pytest|vitest)\b|\b(?:cargo|go|dotnet)\s+test\b/i;
const HTTP_ENDPOINT_EVIDENCE = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+`?\/[^\s`]+/i;

export function hostBrowserCoverableOutcomeIds(intent: IntentContractV1): string[] {
  return intent.outcomes
    .filter((outcome) => !isNoninteractiveHostOutcome(outcome))
    .map((outcome) => outcome.id);
}

function isNoninteractiveHostOutcome(outcome: {
  id: string;
  statement: string;
  observableEvidence: string;
}): boolean {
  if (/\bchecker[-_.]?review\b/i.test(outcome.id)) return true;
  const blob = `${outcome.statement} ${outcome.observableEvidence}`;
  // Explicit command/API evidence belongs to the independent review and Host
  // tests, not a rendered-control scenario. Mixed UI promises still need browser
  // coverage; unfamiliar evidence keeps the existing conservative default.
  const executionOnly =
    (COMMAND_TEST_EVIDENCE.test(blob) || HTTP_ENDPOINT_EVIDENCE.test(blob)) &&
    !UI_SURFACE_REFERENCE.test(blob) &&
    !BROWSER_OBSERVABLE_OUTCOME.test(blob);
  // "Run the page locally" is process evidence when the complete promise is
  // local execution and its evidence names scripts; mixed UI promises stay rendered checks.
  const localRuntimeOnly =
    /^(?:a |the )?(?:maintainer|developer|operator) can (?:run|start|launch)(?: and (?:verify|test))? (?:the |a )?(?:dependency-free )?(?:app|application|page|project|server) locally[.!?]?$/i.test(
      outcome.statement.trim(),
    ) &&
    /\b(?:package\.json|test\.[cm]?js)\b/i.test(outcome.observableEvidence) &&
    /\b(?:scripts?|loopback)\b/i.test(outcome.observableEvidence) &&
    !UI_SURFACE_REFERENCE.test(outcome.observableEvidence) &&
    !BROWSER_OBSERVABLE_OUTCOME.test(blob);
  return (
    localRuntimeOnly ||
    NONINTERACTIVE_HOST_OUTCOME.test(blob) ||
    isDocumentationOnlyHostOutcome(outcome) ||
    isSourceFileHostOutcome(outcome) ||
    isProcessOnlyHostOutcome(outcome) ||
    executionOnly
  );
}

/**
 * Exact-output and error-free execution promises are checker-process evidence.
 * A rendered UI promise stays browser work; the phrasing guards keep this
 * classification narrow.
 */
function isProcessOnlyHostOutcome(outcome: {
  statement: string;
  observableEvidence: string;
}): boolean {
  const blob = `${outcome.statement} ${outcome.observableEvidence}`;
  if (UI_SURFACE_REFERENCE.test(blob) || BROWSER_OBSERVABLE_OUTCOME.test(blob)) return false;
  return (
    /\b(?:repl(?:y|ies)|respond(?:s|ed|ing)?|outputs?|prints?)\s+with\s+exactly\b/i.test(blob) ||
    /\bproduces?\s+exact(?:ly)?\s+output\b/i.test(blob) ||
    /\b(?:executes?|runs?|completes?)\s+without\s+errors?\b/i.test(blob) ||
    /\bno\s+errors\s+during\b[^.!?\n]{0,120}\bexecution\b/i.test(blob) ||
    /\b(?:stages?|steps?)\b[^.!?\n]{0,120}\b(?:execute|run|complete|finish)(?:s|d)?\b/i.test(blob)
  );
}

/** Source inspection and Host baselines own file contents; mixed UI promises remain browser work. */
function isSourceFileHostOutcome(outcome: {
  statement: string;
  observableEvidence: string;
}): boolean {
  const blob = `${outcome.statement} ${outcome.observableEvidence}`;
  if (UI_SURFACE_REFERENCE.test(blob) || BROWSER_OBSERVABLE_OUTCOME.test(blob)) return false;
  const markdownFiles = /\b(?:[a-z0-9._-]+\.md)\b/i;
  const fileContentCheck =
    /\b(?:files?|documentation|documents?)\b[^.!?\n]{0,180}\b(?:exist(?:s|ed|ing)?|contain(?:s|ed|ing)?|substantive)\b/i;
  if (markdownFiles.test(blob)) {
    // An outcome that names an explicit markdown artifact and promises no
    // rendered behavior is about the file, whatever verb the planner used.
    const contentCheck =
      fileContentCheck.test(blob) ||
      /\b(?:content|lines?|text|readable|unmodified)\b/i.test(blob) ||
      /\b(?:contain(?:s)?|include(?:s)?)\b[^.!?\n]{0,120}\bdocumentation\b/i.test(blob);
    if (contentCheck) return true;
  }
  // Do not turn an asset's rendered appearance or interaction into a source-only check.
  if (
    /\b(?:render(?:s|ed|ing)?|visib(?:le|ly)|click(?:s|ed|ing)?|tap(?:s|ped|ping)?|on[- ]screen|display(?:s|ed)?|responsive)\b/i.test(
      blob,
    )
  )
    return false;
  return (
    /\b(?:index\.html|server\.[cm]?js|package\.json)\b/i.test(outcome.observableEvidence) &&
    /\b(?:inline|dependencies|imports?)\b/i.test(outcome.observableEvidence)
  );
}

function isDocumentationOnlyHostOutcome(outcome: {
  statement: string;
  observableEvidence: string;
}): boolean {
  const artifacts = [
    ...outcome.statement.matchAll(new RegExp(DOCUMENTED_MARKDOWN_ARTIFACT.source, "gi")),
  ].flatMap((match) => (match[1] ? [match[1]] : []));
  return (
    artifacts.some((artifact) => hasExactTextToken(outcome.observableEvidence, artifact)) &&
    !UI_SURFACE_REFERENCE.test(outcome.observableEvidence) &&
    !BROWSER_OBSERVABLE_OUTCOME.test(`${outcome.statement} ${outcome.observableEvidence}`)
  );
}

function hasExactTextToken(text: string, token: string): boolean {
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const index = text.indexOf(token, searchFrom);
    if (index === -1) return false;
    const before = index === 0 ? undefined : text[index - 1];
    const afterIndex = index + token.length;
    const after = afterIndex === text.length ? undefined : text[afterIndex];
    const afterPeriod = after === "." && isTextTokenBoundary(text[afterIndex + 1]);
    if (isTextTokenBoundary(before) && (isTextTokenBoundary(after) || afterPeriod)) return true;
    searchFrom = index + 1;
  }
  return false;
}

function isTextTokenBoundary(character: string | undefined): boolean {
  return character === undefined || /[\s`"'()[\]{}<>,;:!?]/.test(character);
}

function boundedRequestContractMessage(error: z.ZodError): string {
  const detail = error.issues
    .slice(0, 4)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "request";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
  return `Checker host-verification request failed the bounded request contract. ${detail}`;
}

async function loadApprovedIntent(
  repoRoot: string,
  approvedIntent?: IntentContractV1,
): Promise<IntentContractV1 | null> {
  try {
    const testCases = await readProjectText(repoRoot, path.join("docs", "test-cases.md"));
    const source =
      approvedIntent ??
      JSON.parse(
        await readBoundedText(await safeExistingFile(repoRoot, INTENT_RELATIVE), 512 * 1024),
      );
    return IntentContractV1Schema.parse(resolveIntentEvidence(source, testCases));
  } catch {
    return null;
  }
}

async function readProjectText(repoRoot: string, relative: string): Promise<string | null> {
  try {
    return await readBoundedText(await safeExistingFile(repoRoot, relative), 512 * 1024);
  } catch {
    return null;
  }
}

async function intentOutcomeIds(
  repoRoot: string,
  approvedIntent?: IntentContractV1,
): Promise<Set<string>> {
  const intent = await loadApprovedIntent(repoRoot, approvedIntent);
  return intent ? new Set(jobIdsFromIntent(intent)) : new Set();
}

async function safeExistingFile(root: string, relative: string): Promise<string> {
  if (path.isAbsolute(relative)) throw new Error("Evidence path must be project-relative.");
  await assertNoSymlinkAncestors(root, relative);
  const target = path.resolve(root, relative);
  assertContained(root, target);
  const targetReal = await realpath(target);
  const rootReal = await realpath(root);
  assertContained(rootReal, targetReal);
  const info = await lstat(target);
  if (info.isSymbolicLink() || !info.isFile())
    throw new Error("Evidence path is not a regular file.");
  return targetReal;
}

async function assertNoSymlinkAncestors(root: string, relative: string): Promise<void> {
  const rootReal = await realpath(root);
  const segments = relative.split(/[\\/]+/).filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw new Error("Unsafe evidence path.");
  let current = rootReal;
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error("Evidence path cannot cross a symlink.");
  }
}

function assertContained(root: string, target: string): void {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    return;
  }
  throw new Error("Evidence path is outside the Factory project.");
}

function assertRunInput(input: RunHostBrowserVerificationInput): void {
  HostBrowserRequestSchema.parse(input.request);
  assertDigest(input.captureDigest, "capture");
  assertDigest(input.requestDigest, "request", 64);
  if (hostBrowserRequestDigest(input.request) !== input.requestDigest) {
    throw new Error("Host browser request digest does not match the request.");
  }
  if (!input.factoryId || !input.stationId)
    throw new Error("Factory and station IDs are required.");
  assertProvenanceInput(input);
}

function assertProvenanceInput(input: {
  profile?: "app-maker-checker.v1";
  requiredDesignCitations?: readonly string[];
  provenanceDigest?: string;
}): void {
  const hasCitations = Boolean(input.requiredDesignCitations?.length);
  const hasDigest = input.provenanceDigest !== undefined;
  if (hasCitations !== hasDigest || (hasDigest && input.profile !== "app-maker-checker.v1")) {
    throw new Error(
      "Attached requirement citations and provenance digest must be bound together on an app Checker host run.",
    );
  }
  if (input.provenanceDigest) assertDigest(input.provenanceDigest, "provenance", 64);
}

function assertDigest(value: string, label: string, exact?: number): void {
  const pattern = exact ? new RegExp(`^[a-f0-9]{${exact}}$`) : /^[a-f0-9]{40,64}$/;
  if (!pattern.test(value)) throw new Error(`Host browser ${label} digest is invalid.`);
}

async function readBoundedText(file: string, maxBytes: number): Promise<string> {
  const info = await lstat(file);
  if (!info.isFile() || info.size > maxBytes)
    throw new Error("Host browser evidence is too large.");
  return await readFile(file, "utf8");
}

function evidenceIdentity(
  input: Omit<HostBrowserEvidenceIdentity, "cwd"> & { cwd?: string },
): HostBrowserEvidenceIdentity {
  return {
    repoRoot: input.repoRoot,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    factoryId: input.factoryId,
    stationId: input.stationId,
    captureDigest: input.captureDigest,
    requestDigest: input.requestDigest,
    ...(input.provenanceDigest ? { provenanceDigest: input.provenanceDigest } : {}),
  };
}

function validatedScreenshot(
  scenarioId: string,
  viewport: { width: number; height: number },
  capture: RenderedViewportCapture,
): HostBrowserScreenshotInput | null {
  if (
    capture.width !== viewport.width ||
    capture.height !== viewport.height ||
    capture.png.length > MAX_SCREENSHOT_BYTES
  ) {
    return null;
  }
  return {
    scenarioId,
    width: viewport.width,
    height: viewport.height,
    png: capture.png,
  };
}

function buildAppBaseline(
  tests: Awaited<ReturnType<typeof runHostTests>> | null,
  docs: Awaited<ReturnType<typeof inspectDocumentation>> | null,
  wideRenderedHtml: string | null,
  provenanceDigest?: string,
): HostAppBaselineV1 {
  const look = reviewProductLook(
    wideRenderedHtml === null ? null : { status: 200, body: wideRenderedHtml },
  );
  const testResult = tests ?? {
    ok: false,
    detail: "Host npm test did not run on the captured app.",
  };
  const docsResult = docs ?? {
    ok: false,
    paths: [],
    findings: ["Host documentation checks did not run on the captured app."],
  };
  const productLook = {
    status: look.status === "verified" ? ("passed" as const) : ("failed" as const),
    detail:
      wideRenderedHtml === null
        ? "Product appearance: not checked. The host browser did not return a rendered page."
        : look.detail.slice(0, 2_000),
  };
  return {
    profile: "app-maker-checker.v1",
    status: testResult.ok && docsResult.ok && productLook.status === "passed" ? "passed" : "failed",
    tests: {
      status: testResult.ok ? "passed" : "failed",
      command: ["npm", "test"],
      detail: testResult.detail.slice(0, 2_000),
      ...(tests
        ? {
            ...(tests.ran !== undefined ? { ran: tests.ran } : {}),
            ...(tests.exitCode !== undefined ? { exitCode: tests.exitCode } : {}),
            ...(tests.ranAt !== undefined ? { ranAt: tests.ranAt } : {}),
          }
        : { ran: false }),
    },
    docs: {
      status: docsResult.ok ? "passed" : "failed",
      paths: docsResult.paths.slice(0, 16),
      findings: uniqueFindings(docsResult.findings),
      ...(provenanceDigest ? { provenanceDigest } : {}),
    },
    productLook,
  };
}

function uniqueFindings(findings: readonly string[]): string[] {
  return [...new Set(findings.map((finding) => finding.trim()).filter(Boolean))]
    .slice(0, 16)
    .map((finding) => finding.slice(0, 500));
}

function nestFlattenedHostBrowserTargets(decoded: unknown): unknown {
  if (!isRecord(decoded) || !isRecord(decoded.hostVerificationRequest)) {
    return decoded;
  }
  const request = decoded.hostVerificationRequest;
  if (!Array.isArray(request.scenarios)) {
    return decoded;
  }
  return {
    ...decoded,
    hostVerificationRequest: {
      ...request,
      scenarios: request.scenarios.map((scenario) => {
        if (!isRecord(scenario) || !Array.isArray(scenario.steps)) {
          return scenario;
        }
        return {
          ...scenario,
          steps: scenario.steps.map((step) => nestFlattenedHostBrowserStepTarget(step)),
        };
      }),
    },
  };
}

function nestFlattenedHostBrowserStepTarget(step: unknown): unknown {
  if (
    !isRecord(step) ||
    isRecord(step.target) ||
    step.by !== "role" ||
    typeof step.role !== "string" ||
    step.action === "reload" ||
    step.action === "expect_url_path"
  ) {
    return step;
  }
  const { by, role, name, ...rest } = step;
  return {
    ...rest,
    target: typeof name === "string" ? { by, role, name } : { by, role },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function abortError(): Error {
  return Object.assign(new Error("Host browser verification was canceled."), {
    name: "AbortError",
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message.slice(0, 500) : fallback;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
