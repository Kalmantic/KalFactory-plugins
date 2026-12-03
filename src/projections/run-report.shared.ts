import { z } from "zod";
import { ResolvedStationBindingSchema } from "../engine/native-checkpoint.shared";
import {
  stationSourceRole,
  type FactoryPlan,
  type ReceiptPresence,
  type RunnableHandoffReceipt,
} from "../contracts.shared";
import { ProviderModelRefSchema } from "../ids.shared";
import type { ResolvedStationBinding } from "../ports.shared";
import { reviewCapturedUi, reviewProductLook } from "../packs/visual-review.shared";
import { displayNameForStation } from "./watch-squads.shared";

export const RUN_REPORT_RELATIVE = ".openfactory/run-report.json";

export function runReportRelative(factoryId?: string | null): string {
  return factoryId ? `.openfactory/run-report.${factoryId}.json` : RUN_REPORT_RELATIVE;
}

export const ReviewCatchInputSchema = z
  .object({
    authorRole: z.string().min(1),
    reviewerRole: z.string().min(1),
    outcome: z.enum(["bounce", "exhausted"]),
    summary: z.string().min(1),
    generation: z.number().int().nonnegative(),
  })
  .strict();

export const RunGateSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    makerName: z.string().min(1),
    makerProvider: z.string().min(1),
    checkerName: z.string().min(1),
    checkerProvider: z.string().min(1),
    assignedPair: z
      .object({
        makerProvider: ProviderModelRefSchema,
        checkerProvider: ProviderModelRefSchema,
        differentClasses: z.boolean(),
      })
      .strict()
      .optional(),
    bindingEvidence: z.literal("resolved").optional(),
    acceptedOutcomeIds: z.array(z.string().min(1)).optional(),
    independence: z.enum(["independent", "single_path"]),
    verdict: z.enum(["accept", "reject", "pending", "canceled", "failed"]),
    bounceCount: z.number().int().nonnegative(),
    excerpt: z.string().min(1),
  })
  .strict();

export const RunCatchSchema = z
  .object({
    gate: z.string().min(1),
    checkerName: z.string().min(1),
    checkerProvider: z.string().min(1),
    makerName: z.string().min(1),
    makerProvider: z.string().min(1),
    bindingEvidence: z.literal("resolved").optional(),
    summary: z.string().min(1),
    outcome: z.enum(["bounce", "exhausted"]),
  })
  .strict();

export const VisualCheckSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    status: z.enum(["verified", "pending", "failed", "skipped"]),
    detail: z.string().min(1),
    path: z.string().nullable(),
  })
  .strict();

export const UpgradeVerificationEvidenceSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: z.string().min(1),
    capture: z
      .object({
        stationId: z.string().min(1),
        commit: z.string().min(1),
        digest: z.string().min(1),
      })
      .strict(),
    reviewedOutputs: z
      .array(
        z
          .object({
            checkerStationId: z.string().min(1),
            authorStationId: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
    checker: ResolvedStationBindingSchema,
    authors: z
      .array(
        z
          .object({
            stationId: z.string().min(1),
            binding: ResolvedStationBindingSchema,
          })
          .strict(),
      )
      .min(1),
    verdict: z.literal("accept"),
    blocking: z.array(z.never()),
    rawText: z.string(),
  })
  .strict();

export const ChangedFileSchema = z
  .object({
    path: z.string().min(1),
    status: z.enum(["added", "modified", "deleted"]),
  })
  .strict();

/**
 * Every file the run changed: the delivered capture against the run's start
 * (its `factory shape-…` capture). Product files only; the Factory's own
 * `.openfactory/` contract files are grouped apart.
 */
export const RunChangedFilesSchema = z
  .object({
    base: z.string().min(1),
    commit: z.string().min(1),
    files: z.array(ChangedFileSchema),
    /** Product files changed in all; `files` stops at CHANGED_FILES_LIMIT. */
    fileCount: z.number().int().nonnegative(),
    contractFiles: z.array(z.string().min(1)),
  })
  .strict();

export const CHANGED_FILES_LIMIT = 200;

/**
 * The host's own test run on the captured product: today the app profile's `npm test` in the
 * Checker's host verification. `ran` is false when the repository had no test script to run.
 * `exitCode` and `at` are null on receipts written before they were recorded.
 */
export const RunTestRunSchema = z
  .object({
    command: z.array(z.string().min(1)).min(1).max(8),
    ran: z.boolean(),
    passed: z.boolean(),
    exitCode: z.number().int().nullable(),
    at: z.string().datetime().nullable(),
    stationId: z.string().min(1).optional(),
    detail: z.string().min(1).max(400).optional(),
  })
  .strict();

/** A skill file a station created, changed or deleted, by its capture against where it began. */
export const RunSkillFileSchema = z
  .object({
    path: z.string().min(1),
    status: z.enum(["added", "modified", "deleted"]),
    /** Absent when the run's diff has the file but no station capture names it. */
    stationId: z.string().min(1).optional(),
  })
  .strict();

export const SKILL_FILES_LIMIT = 50;

export const FactoryRunReportSchema = z
  .object({
    chains: z.array(RunGateSchema),
    catches: z.array(RunCatchSchema),
    catchCount: z.number().int().nonnegative(),
    verified: z.array(z.string()),
    pending: z.array(z.string()),
    humanCounterfactual: z.string().min(1),
    visual: z.array(VisualCheckSchema),
    runSteps: z.array(z.string()),
    deploySteps: z.array(z.string()),
    docs: z.array(VisualCheckSchema).optional(),
    notVerified: z.array(z.string()).optional(),
    verificationUpgrades: z.array(UpgradeVerificationEvidenceSchema).optional(),
    changedFiles: RunChangedFilesSchema.optional(),
    /** Null: this run's checks do not run the tests. Absent: the report predates the field. */
    testRun: RunTestRunSchema.nullable().optional(),
    /** Skill files stations wrote; empty when none did. Absent: not worked out for this report. */
    skillFiles: z.array(RunSkillFileSchema).max(SKILL_FILES_LIMIT).optional(),
  })
  .strict();

export type RunTestRun = z.infer<typeof RunTestRunSchema>;
export type RunSkillFile = z.infer<typeof RunSkillFileSchema>;
export type ChangedFile = z.infer<typeof ChangedFileSchema>;
export type RunChangedFiles = z.infer<typeof RunChangedFilesSchema>;
export type ReviewCatchInput = z.infer<typeof ReviewCatchInputSchema>;
export type FactoryRunReport = z.infer<typeof FactoryRunReportSchema>;
export type UpgradeVerificationEvidence = z.infer<typeof UpgradeVerificationEvidenceSchema>;
export type VisualCheck = z.infer<typeof VisualCheckSchema>;
export type VerifiedProductLookEvidence = VisualCheck & {
  id: "look";
  status: "verified";
  path: string;
};

export interface PageProof {
  status: number | null;
  body: string | null;
}

export interface BuildRunReportInput {
  plan: FactoryPlan;
  engineTasks: ReadonlyArray<{
    id: string;
    status: string;
    resolvedBinding?: ResolvedStationBinding;
  }>;
  events: readonly ReviewCatchInput[];
  receipts?: ReceiptPresence;
  runnable?: RunnableHandoffReceipt | null;
  cwd: string;
  pageProof?: PageProof | null;
  screenshotCaptured?: boolean;
  digest?: string | null;
  docs?: VisualCheck[];
  reviewVerdicts?: Readonly<
    Record<string, "accept" | "reject" | "pending" | "canceled" | "failed">
  >;
  hostScenarioEvidence?: readonly HostScenarioEvidence[];
  changedFiles?: RunChangedFiles | null;
  testRun?: RunTestRun | null;
  skillFiles?: RunSkillFile[] | null;
}

export interface HostScenarioEvidence {
  checkerStationId: string;
  acceptedOutcomeIds: string[];
  visual: VisualCheck[];
}

/** Enrichment adds proof metadata without replacing retained review history. */
export function enrichRunGateOutcomes(
  report: FactoryRunReport,
  admitted: FactoryRunReport,
): FactoryRunReport {
  return {
    ...report,
    chains: report.chains.map((chain) => {
      const match = admitted.chains.find(
        (item) =>
          item.id === chain.id &&
          item.verdict === "accept" &&
          item.independence === "independent" &&
          item.bindingEvidence === "resolved" &&
          item.acceptedOutcomeIds !== undefined,
      );
      return match ? { ...chain, acceptedOutcomeIds: match.acceptedOutcomeIds } : chain;
    }),
  };
}

export function buildRunReport(input: BuildRunReportInput): FactoryRunReport {
  const tasksById = new Map(input.engineTasks.map((task) => [task.id, task]));
  const chains = input.plan.stations
    .filter((station) => station.reviewsOutput)
    .map((checker) => {
      const authorRole = checker.reviewsOutput;
      const maker = input.plan.stations.find((station) => station.role === authorRole);
      const bounceCount = input.events.filter(
        (event) => event.reviewerRole === checker.role && event.authorRole === authorRole,
      ).length;
      const last = [...input.events]
        .reverse()
        .find((event) => event.reviewerRole === checker.role && event.authorRole === authorRole);
      const makerName = maker
        ? (maker.name ?? displayNameForStation(stationSourceRole(maker), maker.stationId))
        : (authorRole ?? "Maker");
      const makerBinding = maker ? tasksById.get(maker.stationId)?.resolvedBinding : undefined;
      const checkerBinding = tasksById.get(checker.stationId)?.resolvedBinding;
      const makerProvider = providerForReport(makerBinding);
      const checkerName =
        checker.name ?? displayNameForStation(stationSourceRole(checker), checker.stationId);
      const independence = independentRun(makerBinding, checkerBinding)
        ? "independent"
        : "single_path";
      const projectedVerdict = input.reviewVerdicts?.[checker.stationId];
      const verdict =
        projectedVerdict ??
        gateVerdict(tasksById.get(checker.stationId)?.status ?? "queued", last?.outcome);
      const hostEvidence = input.hostScenarioEvidence?.find(
        (evidence) => evidence.checkerStationId === checker.stationId,
      );
      return {
        id: checker.stationId,
        label: gateLabel(authorRole ?? checker.role),
        makerName,
        makerProvider,
        checkerName,
        checkerProvider: providerForReport(checkerBinding),
        ...(maker
          ? {
              assignedPair: {
                makerProvider: maker.provider,
                checkerProvider: checker.provider,
                differentClasses: maker.independenceClass !== checker.independenceClass,
              },
            }
          : {}),
        ...(hasResolvedPair(makerBinding, checkerBinding)
          ? { bindingEvidence: "resolved" as const }
          : {}),
        ...(hostEvidence &&
        hasResolvedPair(makerBinding, checkerBinding) &&
        verdict === "accept" &&
        independence === "independent"
          ? { acceptedOutcomeIds: hostEvidence.acceptedOutcomeIds }
          : {}),
        independence,
        verdict,
        bounceCount,
        excerpt: last?.summary
          ? last.summary
          : projectedVerdict
            ? excerptForVerdict(projectedVerdict)
            : excerptForStatus(tasksById.get(checker.stationId)?.status ?? "queued"),
      } satisfies FactoryRunReport["chains"][number];
    });
  const catches = input.events.map((event) => {
    const maker = input.plan.stations.find((station) => station.role === event.authorRole);
    const checker = input.plan.stations.find((station) => station.role === event.reviewerRole);
    const makerBinding = maker ? tasksById.get(maker.stationId)?.resolvedBinding : undefined;
    const checkerBinding = checker ? tasksById.get(checker.stationId)?.resolvedBinding : undefined;
    return {
      gate: gateLabel(event.authorRole),
      checkerName: checker
        ? (checker.name ?? displayNameForStation(stationSourceRole(checker), checker.stationId))
        : event.reviewerRole,
      checkerProvider: providerForReport(checkerBinding),
      makerName: maker
        ? (maker.name ?? displayNameForStation(stationSourceRole(maker), maker.stationId))
        : event.authorRole,
      makerProvider: providerForReport(makerBinding),
      ...(hasResolvedPair(makerBinding, checkerBinding)
        ? { bindingEvidence: "resolved" as const }
        : {}),
      summary: event.summary,
      outcome: event.outcome,
    } satisfies FactoryRunReport["catches"][number];
  });
  const visual = [
    ...visualChecks(input),
    ...(input.hostScenarioEvidence
      ?.filter((item) =>
        chains.some(
          (chain) => chain.id === item.checkerStationId && chain.acceptedOutcomeIds !== undefined,
        ),
      )
      .flatMap((item) => item.visual) ?? []),
  ];
  const docs = input.docs ?? [];
  const verified = [
    ...chains.filter((chain) => chain.verdict === "accept").map((chain) => chain.label),
    ...visual.filter((item) => item.status === "verified").map((item) => item.title),
    ...docs.filter((item) => item.status === "verified").map((item) => item.title),
  ];
  const pending = [
    ...chains.filter((chain) => chain.verdict === "pending").map((chain) => chain.label),
    ...visual.filter((item) => item.status === "pending").map((item) => item.title),
    ...docs.filter((item) => item.status === "pending").map((item) => item.title),
  ];
  const notVerified = [
    ...chains.filter((chain) => chain.verdict !== "accept").map((chain) => chain.label),
    ...visual.filter((item) => item.status !== "verified").map((item) => item.title),
    ...docs.filter((item) => item.status !== "verified").map((item) => item.title),
  ];
  return FactoryRunReportSchema.parse({
    chains,
    catches,
    catchCount: catches.length,
    verified,
    pending,
    notVerified,
    humanCounterfactual: humanCounterfactual(chains, catches),
    visual,
    runSteps: runSteps(input.cwd, input.runnable),
    deploySteps: deploySteps(input.runnable),
    docs,
    ...(input.changedFiles ? { changedFiles: input.changedFiles } : {}),
    ...(input.testRun !== undefined ? { testRun: input.testRun } : {}),
    ...(input.skillFiles ? { skillFiles: input.skillFiles } : {}),
  });
}

/** The host test result a host check carries, shaped for the run report. */
interface HostTestsEvidence {
  status: "passed" | "failed";
  command: readonly string[];
  detail: string;
  ran?: boolean;
  exitCode?: number | null;
  ranAt?: string;
}

/**
 * The test run the accepted host checks recorded, the last one that ran tests. Null when the
 * checks carry no app baseline: this run's checks do not run the tests.
 */
export function hostTestRun(
  checks: ReadonlyArray<{
    checkerStationId: string;
    result: { receipt: { appBaseline?: { tests: HostTestsEvidence } } };
  }>,
): RunTestRun | null | undefined {
  const check = [...checks].reverse().find((item) => item.result.receipt.appBaseline);
  const tests = check?.result.receipt.appBaseline?.tests;
  if (!check || !tests) return null;
  if (tests.ran === undefined) return undefined;
  const detail = tests.detail.replace(/\s+/g, " ").trim();
  return {
    command: [...tests.command],
    ran: tests.ran,
    passed: tests.status === "passed",
    exitCode: tests.exitCode ?? null,
    at: tests.ranAt ?? null,
    stationId: check.checkerStationId,
    ...(detail ? { detail: detail.length > 400 ? `${detail.slice(0, 399)}…` : detail } : {}),
  };
}

/** Folders agents read skills from, each holding one folder per skill with a SKILL.md. */
const SKILL_ROOTS =
  /^(?:.*\/)?\.(?:claude|agents|codex|opencode|pi|openkals|github)\/skills\/[^/]+\/./;

/**
 * A skill file: a `SKILL.md` anywhere, or any file in a skill folder under an agent's skill root
 * (`.claude/skills/<name>/…`, `.agents/skills/<name>/…` and the like). The host's own Skills
 * library is outside the repository, so a station cannot change it through its capture.
 */
export function isSkillPath(relative: string): boolean {
  const normal = relative.replace(/\\/g, "/");
  if (normal === ".openfactory" || normal.startsWith(".openfactory/")) return false;
  return normal.split("/").at(-1) === "SKILL.md" || SKILL_ROOTS.test(normal);
}

/**
 * Orders a run's diff for whoever takes over: product files by path, the
 * Factory's `.openfactory/` contract files grouped apart, the list capped.
 */
export function projectChangedFiles(input: {
  base: string;
  commit: string;
  entries: readonly ChangedFile[];
}): RunChangedFiles {
  const byPath = (a: ChangedFile, b: ChangedFile) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  const product = input.entries
    .filter((entry) => !isContractPath(entry.path))
    .slice()
    .sort(byPath);
  const contract = input.entries
    .filter((entry) => isContractPath(entry.path))
    .map((entry) => entry.path)
    .sort();
  return {
    base: input.base,
    commit: input.commit,
    files: product.slice(0, CHANGED_FILES_LIMIT),
    fileCount: product.length,
    contractFiles: contract.slice(0, CHANGED_FILES_LIMIT),
  };
}

function isContractPath(relative: string): boolean {
  return relative === ".openfactory" || relative.startsWith(".openfactory/");
}

export function refreshHostEvidence(
  report: FactoryRunReport,
  visual: VisualCheck[],
  docs: VisualCheck[],
): FactoryRunReport {
  const chains = report.chains.map(normalizeChainProvenance);
  const catches = report.catches.map(normalizeCatchProvenance);
  return FactoryRunReportSchema.parse({
    ...report,
    chains,
    catches,
    humanCounterfactual: humanCounterfactual(chains, catches),
    visual,
    docs,
    verified: [
      ...chains.filter((chain) => chain.verdict === "accept").map((chain) => chain.label),
      ...visual.filter((item) => item.status === "verified").map((item) => item.title),
      ...docs.filter((item) => item.status === "verified").map((item) => item.title),
    ],
    pending: [
      ...chains.filter((chain) => chain.verdict === "pending").map((chain) => chain.label),
      ...visual.filter((item) => item.status === "pending").map((item) => item.title),
      ...docs.filter((item) => item.status === "pending").map((item) => item.title),
    ],
    notVerified: [
      ...chains.filter((chain) => chain.verdict !== "accept").map((chain) => chain.label),
      ...visual.filter((item) => item.status !== "verified").map((item) => item.title),
      ...docs.filter((item) => item.status !== "verified").map((item) => item.title),
    ],
  });
}

export function refreshProductLookEvidence(
  report: FactoryRunReport,
  evidence: VerifiedProductLookEvidence,
): FactoryRunReport {
  if (evidence.id !== "look" || evidence.status !== "verified" || !evidence.path) {
    throw new Error("Product-look evidence must be a persisted verified look check");
  }
  const visual = report.visual.map((item) => (item.id === "look" ? evidence : item));
  if (!visual.some((item) => item.id === "look")) {
    visual.push(evidence);
  }
  return refreshHostEvidence(report, visual, report.docs ?? []);
}

export function pagePreview(body: string | null): string {
  if (!body) {
    return "empty";
  }
  const title = body.match(/<title>([^<]*)<\/title>/i);
  if (title?.[1]?.trim()) {
    return title[1].trim();
  }
  return (
    body
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160) || "empty"
  );
}

function visualChecks(input: BuildRunReportInput): VisualCheck[] {
  const digest = input.digest ?? "unbound";
  const artifactDir = `.openfactory/artifacts/${digest}`;
  const runnable = input.runnable;
  const readyPath = effectiveReadyPath(runnable);
  const attempted = hostProveAttempted(runnable);
  const healthOk = Boolean(runnable && !runnable.crashed && runnable.ready);
  const page = input.pageProof;
  const pageOk =
    page?.status !== undefined && page.status !== null && page.status >= 200 && page.status < 400;
  const pixels = reviewCapturedUi(page);
  const look = reviewProductLook(page);
  const shot: VisualCheck | null = input.screenshotCaptured
    ? {
        id: "shot",
        title: "Host screenshot of the running UI",
        status: "verified",
        detail: "PNG captured from the running app during host prove.",
        path: `${artifactDir}/primary.png`,
      }
    : attempted || page
      ? {
          id: "shot",
          title: "Host screenshot of the running UI",
          status: "skipped",
          detail: "shot skipped",
          path: null,
        }
      : null;
  return [
    {
      id: "health",
      title: `Host capture of GET ${readyPath}`,
      status: healthStatus(attempted, healthOk),
      detail:
        attempted && runnable
          ? `GET ${readyPath} → ${String(runnable.httpStatus ?? "no response")}`
          : "Host HTTP prove has not run.",
      path: attempted ? `${artifactDir}/host-health.json` : null,
    },
    {
      id: "page",
      title: "Host capture of the exact submitted build",
      status: pageStatus(Boolean(runnable), Boolean(page), pageOk),
      detail: page
        ? `GET / → ${String(page.status ?? "no response")} · ${pagePreview(page.body)}`
        : "Primary page capture waits on the host HTTP prove.",
      path: page ? `${artifactDir}/primary.html` : null,
    },
    ...(shot ? [shot] : []),
    {
      id: "pixels",
      title: "Independent visual review of the running UI",
      status: pixels.status,
      detail: pixels.detail,
      path: page ? `${artifactDir}/visual-review.v1.json` : null,
    },
    {
      id: "look",
      title: "Real product look (layout, CSS, and graphics)",
      status: look.status,
      detail: look.detail,
      path: page ? `${artifactDir}/product-look.v1.json` : null,
    },
  ];
}

function hostProveAttempted(runnable: BuildRunReportInput["runnable"]): boolean {
  if (!runnable) {
    return false;
  }
  return runnable.ready || runnable.crashed || runnable.httpStatus !== null;
}

function healthStatus(proved: boolean, ok: boolean): VisualCheck["status"] {
  if (!proved) {
    return "pending";
  }
  if (ok) {
    return "verified";
  }
  return "failed";
}

function pageStatus(proved: boolean, captured: boolean, ok: boolean): VisualCheck["status"] {
  if (!proved || !captured) {
    return "pending";
  }
  if (ok) {
    return "verified";
  }
  return "failed";
}

function runSteps(cwd: string, runnable: RunnableHandoffReceipt | null | undefined): string[] {
  if (!runnable) {
    return ["Waiting for a crash-free prove before run steps exist."];
  }
  const command = displayStartCommand(runnable.startCommand);
  const steps = [`cd ${cwd}`];
  if (usesNpmStart(runnable.startCommand)) {
    steps.push("npm install");
  }
  steps.push(`PORT=3000 ${command}`);
  steps.push(`Open http://127.0.0.1:3000${effectiveReadyPath(runnable)} for the health check.`);
  steps.push("Open http://127.0.0.1:3000/ for the app.");
  return steps;
}

export function parseStartCommandFromRunSteps(
  steps: readonly string[],
): { command: string; args: string[]; readyPath: string } | null {
  for (const step of steps) {
    const match = /PORT=\d+\s+(.+)$/.exec(step.trim());
    if (!match?.[1]) {
      continue;
    }
    const parts = match[1].split(/\s+/).filter((part) => part.length > 0);
    const bin = parts[0];
    if (!bin) {
      continue;
    }
    return { command: bin, args: parts.slice(1), readyPath: readyPathFromRunSteps(steps) };
  }
  return null;
}

function effectiveReadyPath(runnable: RunnableHandoffReceipt | null | undefined): string {
  return runnable?.primaryPath?.startsWith("/") ? runnable.primaryPath : "/health";
}

function readyPathFromRunSteps(steps: readonly string[]): string {
  for (const step of steps) {
    const match = /^Open http:\/\/127\.0\.0\.1:\d+(\/[^\s]*) for the health check\.$/.exec(
      step.trim(),
    );
    if (match?.[1]) return match[1];
  }
  return "/health";
}

export function launchPrepArgv(
  startCommand: readonly string[],
  runSteps: readonly string[] = [],
): string[][] {
  const wantsInstall =
    runSteps.some((step) => step.trim() === "npm install") || usesNpmStart(startCommand);
  if (!wantsInstall) {
    return [];
  }
  return [
    ["npm", "install"],
    ["npm", "rebuild"],
  ];
}

export function withRunnableSteps(
  report: FactoryRunReport,
  cwd: string,
  runnable: RunnableHandoffReceipt | null | undefined,
): FactoryRunReport {
  if (!runnable || runnable.crashed || !runnable.ready) {
    return report;
  }
  const waiting =
    report.runSteps.length === 1 &&
    (report.runSteps[0]?.startsWith("Waiting for a crash-free prove") ?? false);
  if (!waiting) {
    return report;
  }
  return {
    ...report,
    runSteps: runSteps(cwd, runnable),
    deploySteps: deploySteps(runnable),
  };
}

function deploySteps(runnable: RunnableHandoffReceipt | null | undefined): string[] {
  if (!runnable) {
    return ["Waiting for a crash-free prove before deploy steps exist."];
  }
  const command = displayStartCommand(runnable.startCommand);
  const steps = [
    "Factory does not publish this app to a host.",
    "Copy this directory to the machine that should run it.",
  ];
  if (!startCommandNeedsNode(runnable.startCommand)) {
    steps.push(
      "Install Python 3 if that machine does not have it. No extra build step when server.py is present.",
    );
  } else if (usesNpmStart(runnable.startCommand)) {
    steps.push("Install Node if that machine does not have it, then run npm install.");
    steps.push("npm install");
  } else {
    steps.push(
      "Install Node if that machine does not have it. No extra build step when server.mjs is present.",
    );
  }
  steps.push(`Start with: PORT=3000 ${command}`);
  steps.push("Put a reverse proxy in front if you need a public URL.");
  return steps;
}

function usesNpmStart(startCommand: readonly string[]): boolean {
  const [bin, ...args] = startCommand;
  const base = bin?.split(/[/\\]/).pop() ?? bin;
  return base === "npm" || base === "npm.cmd" || args[0] === "start";
}

function displayStartCommand(startCommand: string[]): string {
  const [bin, ...args] = startCommand;
  if (!bin) {
    return startCommand.join(" ");
  }
  const base = bin.split(/[/\\]/).pop() ?? bin;
  if (base === "node" || base === "nodejs") {
    return ["node", ...args].join(" ");
  }
  return startCommand.join(" ");
}

function startCommandNeedsNode(startCommand: string[]): boolean {
  const joined = startCommand.join(" ");
  return !joined.includes("server.py") && !/(^|[/\\])python3?(?:\s|$)/.test(joined);
}

function humanCounterfactual(
  chains: FactoryRunReport["chains"],
  catches: FactoryRunReport["catches"],
): string {
  const independent = chains.filter((chain) => chain.independence === "independent").length;
  const observed = `Observed checker independence: ${String(independent)}/${String(chains.length)} gates.`;
  if (catches.length === 0) return `${observed} No checker findings were recorded.`;
  const summaries = catches.map((item) => `${item.gate}: ${item.summary}`).join("; ");
  return `${observed} ${String(catches.length)} checker ${catches.length === 1 ? "finding" : "findings"}: ${summaries}`;
}

function gateLabel(authorRole: string): string {
  if (authorRole === "approach") {
    return "Approach";
  }
  if (authorRole === "architecture") {
    return "Architecture";
  }
  if (authorRole === "integration") {
    return "Integrated product";
  }
  if (authorRole === "implementation") {
    return "Implementation";
  }
  return authorRole;
}

function gateVerdict(
  status: string,
  lastOutcome: ReviewCatchInput["outcome"] | undefined,
): FactoryRunReport["chains"][number]["verdict"] {
  if (lastOutcome === "exhausted") {
    return "reject";
  }
  if (status === "completed") {
    return "accept";
  }
  if (status === "canceled") {
    return "canceled";
  }
  if (status === "failed") {
    return "failed";
  }
  return "pending";
}

function excerptForStatus(status: string): string {
  if (status === "completed") {
    return "Checker accepted.";
  }
  if (status === "failed") {
    return "Checker failed before a verdict.";
  }
  if (status === "canceled") {
    return "Gate canceled.";
  }
  return "Independent verification pending.";
}

function excerptForVerdict(verdict: FactoryRunReport["chains"][number]["verdict"]): string {
  if (verdict === "accept") return "Checker accepted.";
  if (verdict === "reject") return "Checker rejected.";
  if (verdict === "failed") return "Checker failed before a verdict.";
  if (verdict === "canceled") return "Gate canceled.";
  return "Independent verification pending.";
}

function providerForReport(binding: ResolvedStationBinding | undefined): string {
  return binding?.provider ?? "not recorded";
}

function hasResolvedPair(
  maker: ResolvedStationBinding | undefined,
  checker: ResolvedStationBinding | undefined,
): maker is ResolvedStationBinding {
  return Boolean(maker && checker);
}

function independentRun(
  maker: ResolvedStationBinding | undefined,
  checker: ResolvedStationBinding | undefined,
): boolean {
  return Boolean(maker && checker && maker.independenceClass !== checker.independenceClass);
}

function normalizeChainProvenance(
  chain: FactoryRunReport["chains"][number],
): FactoryRunReport["chains"][number] {
  if (chain.bindingEvidence === "resolved") {
    return chain;
  }
  return {
    ...chain,
    makerProvider: "not recorded",
    checkerProvider: "not recorded",
    independence: "single_path",
  };
}

function normalizeCatchProvenance(
  catchEntry: FactoryRunReport["catches"][number],
): FactoryRunReport["catches"][number] {
  if (catchEntry.bindingEvidence === "resolved") {
    return catchEntry;
  }
  return {
    ...catchEntry,
    makerProvider: "not recorded",
    checkerProvider: "not recorded",
  };
}
