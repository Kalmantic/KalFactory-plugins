import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import type { output as ZodOutput } from "zod";
import {
  currentFactoryCounts,
  factoryImpactGetRpc,
  type FactoryImpactResult,
} from "./factory-impact.shared";
import { handleFactorySidebarSummary } from "./sidebar-summary.server";
import { resolveGitCommonDir, factoryRoot } from "./recovery/git-common-dir.server";
import { FACTORY_RUN_METADATA_FILE, readTextFileLimited } from "./recovery/local-fs.server";
import { FactoryRunMetadataSchema } from "./recovery/ledger-state.shared";
import { FactoryRunReportSchema, runReportRelative } from "./projections/run-report.shared";

const DAYS = 30;
const REVIEW_READ_BUDGET_MS = 6_000;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_REPORT_BYTES = 1024 * 1024;

type LiveStateReader = Parameters<typeof handleFactorySidebarSummary>[2];

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function beforeDeadline<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Factory impact read timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Factory impact read timed out")), remaining);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isDelivered(status: string): boolean {
  return ["verified", "verified_with_gaps", "delivered_single_path"].includes(status);
}

/** Reads only exact Factory-ID reports; the legacy cwd-wide report is not attributable. */
export async function handleFactoryImpactGet(
  _input: ZodOutput<typeof factoryImpactGetRpc.input>,
  context?: PluginHandlerContext,
  observeLiveState?: LiveStateReader,
  observedAt = new Date().toISOString(),
): Promise<FactoryImpactResult> {
  const summary = await handleFactorySidebarSummary({}, context, observeLiveState);
  const startAt = new Date(Date.parse(observedAt) - DAYS * 24 * 60 * 60 * 1000).toISOString();
  const current = currentFactoryCounts(summary);
  const reviews: FactoryImpactResult["reviews"] = {
    coverage: summary.coverage,
    eligibleRuns: 0,
    reportedRuns: 0,
    acceptedGates: 0,
    firstPassAcceptedGates: 0,
    reviewBounces: 0,
    excludedLegacyRuns: 0,
    excludedOlderRuns: 0,
    unreadableReviewRecords: 0,
  };
  if (summary.coverage === "unavailable") {
    return {
      schemaVersion: 1,
      observedAt,
      window: { basis: "run_started", days: DAYS, startAt },
      current,
      reviews,
    };
  }

  const deadline = Date.now() + REVIEW_READ_BUDGET_MS;
  const commonDirs = new Map<string, Promise<string>>();
  const windowStartMs = Date.parse(startAt);
  const observedAtMs = Date.parse(observedAt);
  for (const row of summary.rows) {
    if (!isDelivered(row.status)) continue;
    if (Date.now() >= deadline) {
      reviews.coverage = "partial";
      break;
    }
    try {
      let commonDir = commonDirs.get(row.cwd);
      if (!commonDir) {
        commonDir = resolveGitCommonDir(row.cwd);
        commonDirs.set(row.cwd, commonDir);
      }
      const root = factoryRoot(await beforeDeadline(commonDir, deadline), row.factoryId);
      let metadataText: string;
      try {
        metadataText = await beforeDeadline(
          readTextFileLimited(path.join(root, FACTORY_RUN_METADATA_FILE), MAX_METADATA_BYTES),
          deadline,
        );
      } catch (error) {
        if (!isNotFound(error)) throw error;
        reviews.excludedLegacyRuns += 1;
        reviews.coverage = "partial";
        continue;
      }
      const metadata = FactoryRunMetadataSchema.parse(JSON.parse(metadataText));
      if (metadata.factoryId !== row.factoryId) throw new Error("Run metadata identity mismatch");
      const runStartedMs = Date.parse(metadata.createdAt);
      if (runStartedMs < windowStartMs) {
        reviews.excludedOlderRuns += 1;
        continue;
      }
      if (runStartedMs > observedAtMs) throw new Error("Run metadata is in the future");
      reviews.eligibleRuns += 1;
      const reportText = await beforeDeadline(
        readTextFileLimited(path.join(row.cwd, runReportRelative(row.factoryId)), MAX_REPORT_BYTES),
        deadline,
      );
      const report = FactoryRunReportSchema.parse(JSON.parse(reportText));
      reviews.reportedRuns += 1;
      reviews.acceptedGates += report.chains.filter((chain) => chain.verdict === "accept").length;
      reviews.firstPassAcceptedGates += report.chains.filter(
        (chain) => chain.verdict === "accept" && chain.bounceCount === 0,
      ).length;
      reviews.reviewBounces += report.catches.filter((item) => item.outcome === "bounce").length;
    } catch {
      reviews.unreadableReviewRecords += 1;
      reviews.coverage = "partial";
    }
  }

  return {
    schemaVersion: 1,
    observedAt,
    window: { basis: "run_started", days: DAYS, startAt },
    current,
    reviews,
  };
}
