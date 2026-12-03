import type { NativeCheckpoint } from "../engine/native-engine.server";
import { hostTestRun, type RunTestRun } from "../projections/run-report.shared";
import type { HostBrowserEvidenceStore } from "./host-browser-evidence-store.server";
import {
  hostBrowserVerificationFromReview,
  validateHostBrowserVerificationEvidence,
} from "./host-browser-verification.server";

type RecordedChecker = Pick<
  NativeCheckpoint["tasks"][number],
  "id" | "role" | "sourceRole" | "lastRawText"
>;

interface CheckpointTestRunInput {
  tasks: readonly RecordedChecker[];
  factoryId: string;
  captureDigest: string;
  evidenceStore?: HostBrowserEvidenceStore;
}

/** Failed host checks are evidence too; reading them never authorizes delivery. */
export async function checkpointTestRun(
  input: CheckpointTestRunInput,
): Promise<RunTestRun | null | undefined> {
  const checks: Parameters<typeof hostTestRun>[0][number][] = [];
  for (const task of input.tasks) {
    if ((task.sourceRole ?? task.role) !== "checking" || !task.lastRawText) continue;
    const result = hostBrowserVerificationFromReview(task.lastRawText);
    if (!result) continue;
    const receipt = result.receipt;
    const matchesCapture =
      receipt.factoryId === input.factoryId &&
      receipt.stationId === task.id &&
      receipt.captureDigest === input.captureDigest;
    if (!matchesCapture) continue;
    if (!(await validateHostBrowserVerificationEvidence(result, input.evidenceStore))) continue;
    checks.push({ checkerStationId: task.id, result });
  }
  return checks.length > 0 ? hostTestRun(checks) : undefined;
}
