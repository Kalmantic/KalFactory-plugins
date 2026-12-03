import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { extractJsonObject } from "../policy/structured-result.shared";
import { reviewProductLook } from "../packs/visual-review.shared";
import { type AppBrowserInspection, inspectAppInBrowser } from "./app-browser-inspection.server";
import { freePort } from "./free-port.server";
import { runLaunchPrep } from "./launch-prep.server";
import { resolveStartCommand } from "./start-command.server";
import { startPreviewApp, stopPreviewProcess } from "./start-preview.server";
import { inspectPng } from "./png-evidence.server";
import {
  documentationCoversRequired,
  REQUIRED_APP_DOCUMENTATION,
  VISIBLE_FACTORY_DOCS,
} from "../factory-wiki-path.shared";

export { inspectPng } from "./png-evidence.server";

const execFileAsync = promisify(execFile);

export const APP_MAKER_CHECKER_PROFILE = "app-maker-checker.v1";
export const APP_MAKER_CHECKER_VERIFICATION_RELATIVE = path.join(
  ".openfactory",
  "app-maker-checker-verification.v1.json",
);

const ObservationSchema = z
  .object({
    observed: z.boolean(),
    detail: z.string().min(1),
  })
  .strict();

const ScreenshotEvidenceSchema = z
  .object({
    path: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const AppMakerCheckerVerificationSchema = z
  .object({
    schemaVersion: z.literal(1),
    profile: z.literal(APP_MAKER_CHECKER_PROFILE),
    captureDigest: z.string().regex(/^[a-f0-9]{40,64}$/),
    status: z.enum(["verified", "failed"]),
    tests: z
      .object({
        status: z.enum(["verified", "failed"]),
        command: z.tuple([z.literal("npm"), z.literal("test")]),
        detail: z.string().min(1),
      })
      .strict(),
    browser: z
      .object({
        status: z.enum(["verified", "failed"]),
        driver: z.literal("chrome-cdp"),
        wide: ScreenshotEvidenceSchema.nullable(),
        compact: ScreenshotEvidenceSchema.nullable(),
        readyPath: z.string().min(1).nullable().optional(),
        primaryInteraction: ObservationSchema,
        emptyOrErrorState: ObservationSchema,
        productLook: z.enum(["verified", "failed"]),
      })
      .strict(),
    docs: z
      .object({
        status: z.enum(["verified", "failed"]),
        paths: z.array(z.string().min(1)),
      })
      .strict(),
    findings: z.array(z.string().min(1)),
  })
  .strict();

export type AppMakerCheckerVerification = z.infer<typeof AppMakerCheckerVerificationSchema>;

const ReviewerEnvelopeSchema = z
  .object({
    verdict: z.enum(["accept", "reject"]),
    blocking: z.array(z.unknown()).default([]),
  })
  .passthrough();

const MandatoryHostPhaseAcceptSchema = ReviewerEnvelopeSchema.extend({
  // Direct acceptance must explicitly attest to an empty blocker list; it must
  // not inherit the normal review parser's permissive missing-field default.
  blocking: z.array(z.unknown()),
});

/** True only for a complete direct Checker acceptance that lacks host evidence. */
export function isMandatoryHostPhaseDirectAccept(rawText: string): boolean {
  try {
    const raw: unknown = JSON.parse(rawText);
    const parsed = MandatoryHostPhaseAcceptSchema.safeParse(raw);
    return (
      parsed.success &&
      parsed.data.verdict === "accept" &&
      parsed.data.blocking.length === 0 &&
      raw !== null &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      !Object.hasOwn(raw, "hostVerificationRequest") &&
      !Object.hasOwn(raw, "hostVerificationEvidence")
    );
  } catch {
    return false;
  }
}

export interface AppMakerCheckerVerificationPorts {
  runTests(cwd: string): Promise<HostTestRun>;
  inspectBrowser(url: string): Promise<AppBrowserInspection>;
}

export interface ApplyAppMakerCheckerVerificationInput {
  repoRoot: string;
  cwd: string;
  captureDigest: string;
  rawText: string;
  ports?: AppMakerCheckerVerificationPorts;
}

export interface AppliedAppMakerCheckerVerification {
  rawText: string;
  report: AppMakerCheckerVerification | null;
}

export async function applyAppMakerCheckerVerification(
  input: ApplyAppMakerCheckerVerificationInput,
): Promise<AppliedAppMakerCheckerVerification> {
  const envelope = parseReviewerEnvelope(input.rawText);
  if (!envelope.ok) {
    const finding = envelope.finding;
    const report = await persistFailedReport(input, [finding]);
    return { rawText: rejectReview([finding]), report };
  }
  if (envelope.value.verdict === "reject" || envelope.value.blocking.length > 0) {
    const findings = reviewerFindings(envelope.value.blocking);
    await persistFailedReport(input, findings);
    return {
      rawText:
        envelope.value.verdict === "reject"
          ? input.rawText
          : rejectReview(findings.length > 0 ? findings : ["Checker reported blocking findings."]),
      report: null,
    };
  }

  const ports = input.ports ?? REAL_PORTS;
  const findings: string[] = [];
  const docs = await inspectDocumentation(input.cwd);
  findings.push(...docs.findings);

  let tests: { ok: boolean; detail: string };
  try {
    tests = await ports.runTests(input.cwd);
  } catch (error) {
    tests = { ok: false, detail: errorMessage(error, "Host test execution failed") };
  }
  if (!tests.ok) findings.push(tests.detail);

  let browserInspection: AppBrowserInspection | null = null;
  let browserReadyPath: string | null = null;
  let browserFailure: string | null = null;
  const start = await resolveStartCommand(input.cwd);
  if (!start) {
    browserFailure = "Host verification could not find a start command for the captured app.";
  } else {
    try {
      await runLaunchPrep(input.cwd, [start.command, ...start.args], [], {
        env: { npm_config_package_lock: "false" },
      });
      const port = await freePort();
      const preview = await startPreviewApp({
        cwd: input.cwd,
        command: start.command,
        args: start.args,
        env: { PORT: String(port) },
        readyUrl: `http://127.0.0.1:${port}${start.readyPath}`,
        fallbackReadyUrl: start.fallbackReadyPath
          ? `http://127.0.0.1:${port}${start.fallbackReadyPath}`
          : null,
        timeoutMs: 8_000,
      });
      browserReadyPath = preview.primaryPath;
      try {
        browserInspection = await ports.inspectBrowser(`http://127.0.0.1:${port}/`);
      } finally {
        await stopPreviewProcess(preview.child);
      }
    } catch (error) {
      browserFailure = errorMessage(error, "Host browser inspection failed");
    }
  }
  if (browserFailure) findings.push(browserFailure);

  let wide: AppMakerCheckerVerification["browser"]["wide"] = null;
  let compact: AppMakerCheckerVerification["browser"]["compact"] = null;
  let productLook: "verified" | "failed" = "failed";
  if (browserInspection) {
    const widePng = inspectPng(browserInspection.wide.png, 1280, 800);
    const compactPng = inspectPng(browserInspection.compact.png, 390, 844);
    if (!widePng.ok) findings.push(`Wide browser capture failed validation: ${widePng.detail}`);
    if (!compactPng.ok) {
      findings.push(`Compact browser capture failed validation: ${compactPng.detail}`);
    }
    if (!browserInspection.primaryInteraction.observed) {
      findings.push(browserInspection.primaryInteraction.detail);
    }
    if (!browserInspection.emptyOrErrorState.observed) {
      findings.push(browserInspection.emptyOrErrorState.detail);
    }
    const look = reviewProductLook({
      status: 200,
      body: browserInspection.wide.renderedHtml,
    });
    productLook = look.status === "verified" ? "verified" : "failed";
    if (productLook !== "verified") {
      findings.push(look.detail);
    }
    if (widePng.ok && compactPng.ok) {
      try {
        const stored = await storeScreenshots({
          repoRoot: input.repoRoot,
          captureDigest: input.captureDigest,
          wide: browserInspection.wide.png,
          compact: browserInspection.compact.png,
        });
        wide = stored.wide;
        compact = stored.compact;
      } catch (error) {
        findings.push(errorMessage(error, "Host screenshots could not be stored safely"));
      }
    }
  }

  const primaryInteraction = browserInspection?.primaryInteraction ?? {
    observed: false,
    detail: browserFailure ?? "Host primary interaction was not observed.",
  };
  const emptyOrErrorState = browserInspection?.emptyOrErrorState ?? {
    observed: false,
    detail: browserFailure ?? "Host empty or error state was not observed.",
  };
  const browserVerified = Boolean(
    browserInspection &&
    wide &&
    compact &&
    primaryInteraction.observed &&
    emptyOrErrorState.observed &&
    productLook === "verified",
  );
  const uniqueFindings = [...new Set(findings.filter((finding) => finding.trim().length > 0))];
  const report: AppMakerCheckerVerification = {
    schemaVersion: 1,
    profile: APP_MAKER_CHECKER_PROFILE,
    captureDigest: input.captureDigest,
    status:
      tests.ok && docs.ok && browserVerified && uniqueFindings.length === 0 ? "verified" : "failed",
    tests: {
      status: tests.ok ? "verified" : "failed",
      command: ["npm", "test"],
      detail: tests.detail,
    },
    browser: {
      status: browserVerified ? "verified" : "failed",
      driver: "chrome-cdp",
      wide,
      compact,
      readyPath: browserReadyPath,
      primaryInteraction,
      emptyOrErrorState,
      productLook,
    },
    docs: {
      status: docs.ok ? "verified" : "failed",
      paths: docs.paths,
    },
    findings: uniqueFindings,
  };

  let persisted: AppMakerCheckerVerification | null = null;
  try {
    await writeReport(input.repoRoot, report);
    const validation = await validateStoredAppMakerCheckerVerification({
      repoRoot: input.repoRoot,
      captureDigest: input.captureDigest,
    });
    if (!validation.ok) {
      report.status = "failed";
      report.findings = [...new Set([...report.findings, ...validation.findings])];
    }
    persisted = report;
  } catch (error) {
    report.status = "failed";
    report.findings = [
      ...new Set([
        ...report.findings,
        errorMessage(error, "Host verification evidence could not be persisted safely"),
      ]),
    ];
  }

  return report.status === "verified"
    ? {
        rawText: JSON.stringify({
          ...envelope.value,
          verdict: "accept",
          blocking: [],
          hostVerification: {
            profile: APP_MAKER_CHECKER_PROFILE,
            captureDigest: input.captureDigest,
            report: toPortable(APP_MAKER_CHECKER_VERIFICATION_RELATIVE),
          },
        }),
        report: persisted,
      }
    : { rawText: rejectReview(report.findings), report: persisted };
}

export async function validateStoredAppMakerCheckerVerification(input: {
  repoRoot: string;
  captureDigest: string;
}): Promise<
  | { ok: true; report: AppMakerCheckerVerification }
  | { ok: false; findings: string[]; report?: AppMakerCheckerVerification }
> {
  const findings: string[] = [];
  let parsed: AppMakerCheckerVerification;
  try {
    const reportPath = await containedExistingPath(
      input.repoRoot,
      input.repoRoot,
      APP_MAKER_CHECKER_VERIFICATION_RELATIVE,
    );
    parsed = AppMakerCheckerVerificationSchema.parse(
      JSON.parse(await readFile(reportPath, "utf8")),
    );
  } catch (error) {
    return {
      ok: false,
      findings: [errorMessage(error, "Host app verification report is missing or invalid")],
    };
  }
  if (parsed.captureDigest !== input.captureDigest) {
    findings.push("Host app verification belongs to a different Maker capture.");
  }
  if (parsed.status !== "verified") findings.push(...parsed.findings);
  if (parsed.tests.status !== "verified") findings.push(parsed.tests.detail);
  if (parsed.browser.status !== "verified") {
    findings.push("Host browser inspection did not pass.");
  }
  if (!parsed.browser.primaryInteraction.observed) {
    findings.push(parsed.browser.primaryInteraction.detail);
  }
  if (!parsed.browser.emptyOrErrorState.observed) {
    findings.push(parsed.browser.emptyOrErrorState.detail);
  }
  if (parsed.browser.productLook !== "verified") {
    findings.push("Rendered product look did not pass host inspection.");
  }
  if (parsed.docs.status !== "verified")
    findings.push("README and documentation pages are incomplete.");
  if (!documentationCoversRequired(parsed.docs.paths)) {
    findings.push(
      "Host documentation evidence paths do not match the required README, docs/, and OpenWiki pages.",
    );
  }
  for (const evidencePath of parsed.docs.paths) {
    try {
      await containedExistingPath(input.repoRoot, input.repoRoot, evidencePath);
    } catch (error) {
      findings.push(errorMessage(error, `Documentation evidence ${evidencePath} is not contained`));
    }
  }

  const expectedScreens = [
    { name: "wide", evidence: parsed.browser.wide, width: 1280, height: 800 },
    { name: "compact", evidence: parsed.browser.compact, width: 390, height: 844 },
  ] as const;
  for (const expected of expectedScreens) {
    if (!expected.evidence) {
      findings.push(`Host ${expected.name} screenshot is missing.`);
      continue;
    }
    if (
      expected.evidence.width !== expected.width ||
      expected.evidence.height !== expected.height
    ) {
      findings.push(
        `Host ${expected.name} screenshot metadata is ${expected.evidence.width}×${expected.evidence.height}; expected ${expected.width}×${expected.height}.`,
      );
    }
    try {
      const artifactRoot = path.join(
        input.repoRoot,
        ".openfactory",
        "artifacts",
        input.captureDigest,
      );
      const screenshot = await containedExistingPath(
        input.repoRoot,
        artifactRoot,
        expected.evidence.path,
      );
      const bytes = await readFile(screenshot);
      const inspected = inspectPng(bytes, expected.width, expected.height);
      if (!inspected.ok) {
        findings.push(`Host ${expected.name} screenshot is invalid: ${inspected.detail}`);
      }
      if (expected.evidence.bytes !== bytes.length) {
        findings.push(`Host ${expected.name} screenshot byte count changed after verification.`);
      }
      if (expected.evidence.sha256 !== sha256(bytes)) {
        findings.push(`Host ${expected.name} screenshot digest changed after verification.`);
      }
    } catch (error) {
      findings.push(errorMessage(error, `Host ${expected.name} screenshot is not contained`));
    }
  }

  const docs = await inspectDocumentation(input.repoRoot);
  if (!docs.ok) findings.push(...docs.findings);
  const unique = [...new Set(findings.filter((finding) => finding.trim().length > 0))];
  return unique.length === 0
    ? { ok: true, report: parsed }
    : { ok: false, findings: unique, report: parsed };
}

export async function invalidateStoredAppMakerCheckerVerification(input: {
  repoRoot: string;
  captureDigest: string;
  finding: string;
}): Promise<AppMakerCheckerVerification | null> {
  try {
    const reportPath = await containedExistingPath(
      input.repoRoot,
      input.repoRoot,
      APP_MAKER_CHECKER_VERIFICATION_RELATIVE,
    );
    const report = AppMakerCheckerVerificationSchema.parse(
      JSON.parse(await readFile(reportPath, "utf8")),
    );
    const invalidated: AppMakerCheckerVerification = {
      ...report,
      captureDigest: input.captureDigest,
      status: "failed",
      findings: [...new Set([...report.findings, input.finding])],
    };
    await writeReport(input.repoRoot, invalidated);
    return invalidated;
  } catch {
    return null;
  }
}

export async function inspectDocumentation(
  cwd: string,
  requiredDesignCitations: readonly string[] = [],
): Promise<{ ok: boolean; paths: string[]; findings: string[] }> {
  const findings: string[] = [];
  const paths: string[] = [];
  let designBody: string | null = null;
  for (const candidates of REQUIRED_APP_DOCUMENTATION) {
    const acceptedCandidates =
      requiredDesignCitations.length > 0 && candidates[0] === "docs/design.md"
        ? ["docs/design.md"]
        : candidates;
    const relative = await firstExistingDocumentation(cwd, acceptedCandidates);
    if (!relative) {
      findings.push(`${candidates[0]} is missing or outside the captured workspace.`);
      continue;
    }
    paths.push(relative);
    try {
      const file = await containedExistingPath(cwd, cwd, relative);
      const body = await readFile(file, "utf8");
      if (relative === "docs/design.md") designBody = body;
      if (body.trim().length < 20)
        findings.push(`${relative} is too short to document the shipped app.`);
    } catch {
      findings.push(`${relative} is missing or outside the captured workspace.`);
    }
  }
  for (const relativePath of new Set(requiredDesignCitations)) {
    if (designBody === null || !hasExactDocumentationCitationToken(designBody, relativePath)) {
      findings.push(
        `docs/design.md does not cite the exact attached requirement path ${relativePath}.`,
      );
    }
  }
  // A minimum satisfied by OpenWiki does not prove the brief's docs/ paths.
  // Retain every additional checked standard document, without promoting a
  // missing, unreadable or placeholder file to verified evidence.
  const additional = new Set([
    ...REQUIRED_APP_DOCUMENTATION.flat(),
    ...Object.values(VISIBLE_FACTORY_DOCS),
  ]);
  for (const relative of additional) {
    if (paths.includes(relative)) continue;
    if (requiredDesignCitations.length > 0 && relative === "openwiki/design.md") continue;
    try {
      const file = await containedExistingPath(cwd, cwd, relative);
      if ((await readFile(file, "utf8")).trim().length >= 20) paths.push(relative);
    } catch {
      // Optional evidence stays absent when the captured file cannot be checked.
    }
  }
  return { ok: findings.length === 0, paths, findings };
}

function isDocumentationCitationBoundary(character: string | undefined): boolean {
  return character === undefined || /[\s`"'()[\]{}<>,;:!?]/.test(character);
}

function hasExactDocumentationCitationToken(markdown: string, relativePath: string): boolean {
  let searchFrom = 0;
  while (searchFrom < markdown.length) {
    const index = markdown.indexOf(relativePath, searchFrom);
    if (index === -1) return false;
    const before = index === 0 ? undefined : markdown[index - 1];
    const afterIndex = index + relativePath.length;
    const after = afterIndex === markdown.length ? undefined : markdown[afterIndex];
    const afterPeriod = after === "." && isDocumentationCitationBoundary(markdown[afterIndex + 1]);
    if (
      isDocumentationCitationBoundary(before) &&
      (isDocumentationCitationBoundary(after) || afterPeriod)
    ) {
      return true;
    }
    searchFrom = index + 1;
  }
  return false;
}

async function firstExistingDocumentation(
  cwd: string,
  candidates: readonly string[],
): Promise<string | null> {
  for (const relative of candidates) {
    try {
      await containedExistingPath(cwd, cwd, relative);
      return relative;
    } catch {
      // Try the next readable location.
    }
  }
  return null;
}

/**
 * One host `npm test` attempt. `ran` is false when the repository gave the host nothing to run;
 * `exitCode` is null when the process was killed (timeout) or never started.
 */
export interface HostTestRun {
  ok: boolean;
  detail: string;
  ran?: boolean;
  exitCode?: number | null;
  ranAt?: string;
}

export async function runHostTests(
  cwd: string,
  now: () => Date = () => new Date(),
): Promise<HostTestRun> {
  const ranAt = now().toISOString();
  let packageJson: { scripts?: Record<string, unknown> };
  try {
    packageJson = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8")) as {
      scripts?: Record<string, unknown>;
    };
  } catch {
    return {
      ok: false,
      detail: "Host verification requires a readable package.json.",
      ran: false,
      exitCode: null,
      ranAt,
    };
  }
  const testScript = packageJson.scripts?.test;
  if (
    typeof testScript !== "string" ||
    testScript.trim().length === 0 ||
    /no test specified/i.test(testScript)
  ) {
    return {
      ok: false,
      detail: "Host verification requires a real npm test script.",
      ran: false,
      exitCode: null,
      ranAt,
    };
  }
  try {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = await execFileAsync(npm, ["--silent", "test"], {
      cwd,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, CI: "1" },
    });
    const summary = `${result.stdout}\n${result.stderr}`.trim().replace(/\s+/g, " ").slice(-400);
    return {
      ok: true,
      detail: summary.length > 0 ? `Host npm test passed: ${summary}` : "Host npm test passed.",
      ran: true,
      exitCode: 0,
      ranAt,
    };
  } catch (error) {
    return {
      ok: false,
      detail: errorMessage(error, "Host npm test failed"),
      ran: true,
      exitCode: processExitCode(error),
      ranAt,
    };
  }
}

/** The child's exit status from an execFile rejection; null for a kill, a timeout or a spawn error. */
function processExitCode(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number" && Number.isInteger(code) ? code : null;
}

const REAL_PORTS: AppMakerCheckerVerificationPorts = {
  runTests: (cwd) => runHostTests(cwd),
  inspectBrowser: inspectAppInBrowser,
};

async function storeScreenshots(input: {
  repoRoot: string;
  captureDigest: string;
  wide: Buffer;
  compact: Buffer;
}): Promise<{
  wide: z.infer<typeof ScreenshotEvidenceSchema>;
  compact: z.infer<typeof ScreenshotEvidenceSchema>;
}> {
  assertDigest(input.captureDigest);
  const evidenceDirectory = path.join(
    input.repoRoot,
    ".openfactory",
    "artifacts",
    input.captureDigest,
    "app-maker-checker",
  );
  await ensureContainedDirectory(input.repoRoot, evidenceDirectory);
  const wideRelative = path.join(
    ".openfactory",
    "artifacts",
    input.captureDigest,
    "app-maker-checker",
    "wide.png",
  );
  const compactRelative = path.join(
    ".openfactory",
    "artifacts",
    input.captureDigest,
    "app-maker-checker",
    "compact.png",
  );
  await safeWriteFile(input.repoRoot, wideRelative, input.wide);
  await safeWriteFile(input.repoRoot, compactRelative, input.compact);
  return {
    wide: screenshotEvidence(wideRelative, 1280, 800, input.wide),
    compact: screenshotEvidence(compactRelative, 390, 844, input.compact),
  };
}

function screenshotEvidence(
  relative: string,
  width: number,
  height: number,
  bytes: Buffer,
): z.infer<typeof ScreenshotEvidenceSchema> {
  return {
    path: toPortable(relative),
    width,
    height,
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
}

async function persistFailedReport(
  input: ApplyAppMakerCheckerVerificationInput,
  findings: string[],
): Promise<AppMakerCheckerVerification | null> {
  try {
    assertDigest(input.captureDigest);
    const report: AppMakerCheckerVerification = {
      schemaVersion: 1,
      profile: APP_MAKER_CHECKER_PROFILE,
      captureDigest: input.captureDigest,
      status: "failed",
      tests: { status: "failed", command: ["npm", "test"], detail: "Host tests not accepted." },
      browser: {
        status: "failed",
        driver: "chrome-cdp",
        wide: null,
        compact: null,
        primaryInteraction: { observed: false, detail: "Host primary interaction not accepted." },
        emptyOrErrorState: { observed: false, detail: "Host empty/error state not accepted." },
        productLook: "failed",
      },
      docs: { status: "failed", paths: [] },
      findings,
    };
    await writeReport(input.repoRoot, report);
    return report;
  } catch {
    return null;
  }
}

async function writeReport(repoRoot: string, report: AppMakerCheckerVerification): Promise<void> {
  AppMakerCheckerVerificationSchema.parse(report);
  await ensureContainedDirectory(repoRoot, path.join(repoRoot, ".openfactory"));
  await safeWriteFile(
    repoRoot,
    APP_MAKER_CHECKER_VERIFICATION_RELATIVE,
    Buffer.from(`${JSON.stringify(report, null, 2)}\n`),
  );
}

async function safeWriteFile(root: string, relative: string, bytes: Buffer): Promise<void> {
  const target = path.resolve(root, relative);
  assertLexicallyContained(root, target);
  await ensureContainedDirectory(root, path.dirname(target));
  try {
    const current = await lstat(target);
    if (current.isSymbolicLink() || !current.isFile()) {
      throw new Error(`${toPortable(relative)} is not a safe host-owned file target.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const handle = await open(target, "w", 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

async function ensureContainedDirectory(root: string, directory: string): Promise<void> {
  assertLexicallyContained(root, directory);
  await mkdir(directory, { recursive: true });
  const [rootReal, directoryReal] = await Promise.all([realpath(root), realpath(directory)]);
  assertLexicallyContained(rootReal, directoryReal);
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`${directory} is not a safe evidence directory.`);
  }
}

async function containedExistingPath(
  repoRoot: string,
  allowedRoot: string,
  relativeFromRepo: string,
): Promise<string> {
  if (path.isAbsolute(relativeFromRepo)) {
    throw new Error("Evidence paths must be relative to the project.");
  }
  const target = path.resolve(repoRoot, relativeFromRepo);
  assertLexicallyContained(repoRoot, target);
  const [allowedReal, targetReal] = await Promise.all([realpath(allowedRoot), realpath(target)]);
  assertLexicallyContained(allowedReal, targetReal);
  const info = await stat(targetReal);
  if (!info.isFile()) throw new Error(`${relativeFromRepo} is not a file.`);
  return targetReal;
}

function assertLexicallyContained(root: string, target: string): void {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    return;
  }
  throw new Error(`${target} is outside ${root}.`);
}

function assertDigest(digest: string): void {
  if (!/^[a-f0-9]{40,64}$/.test(digest)) {
    throw new Error("Maker capture digest is invalid.");
  }
}

function parseReviewerEnvelope(
  rawText: string,
): { ok: true; value: z.infer<typeof ReviewerEnvelopeSchema> } | { ok: false; finding: string } {
  try {
    const parsed = ReviewerEnvelopeSchema.safeParse(JSON.parse(extractJsonObject(rawText)));
    if (!parsed.success) {
      return {
        ok: false,
        finding:
          "Checker must return verdict accept or reject with blocking[]; no valid verdict was provided.",
      };
    }
    return { ok: true, value: parsed.data };
  } catch {
    return {
      ok: false,
      finding: "Checker must return one JSON verdict object; the response was not valid JSON.",
    };
  }
}

function reviewerFindings(blocking: unknown[]): string[] {
  const findings = blocking.flatMap((item) => {
    if (typeof item === "string" && item.trim().length > 0) return [item.trim()];
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    for (const key of ["issue", "finding", "message", "reason", "detail"]) {
      const value = row[key];
      if (typeof value === "string" && value.trim().length > 0) return [value.trim()];
    }
    return [];
  });
  return findings.length > 0 ? findings : ["Checker rejected the captured app."];
}

function rejectReview(findings: string[]): string {
  return JSON.stringify({ verdict: "reject", blocking: findings });
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toPortable(value: string): string {
  return value.split(path.sep).join("/");
}

function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : "";
  return message.length > 0 ? `${fallback}: ${message}` : `${fallback}.`;
}
