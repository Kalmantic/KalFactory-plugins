import { stationSourceRole } from "../contracts.shared";
import {
  nativeCheckpointReviewVerdicts,
  type NativeCheckpoint,
} from "../engine/native-engine.server";
import type { ApprovedIntentV1 } from "./approved-intent.server";
import type { HostBrowserEvidenceStore } from "./host-browser-evidence-store.server";
import {
  validateApprovedAppHostBrowserVerification,
  validateStampedHostBrowserVerification,
} from "./host-browser-verification.server";
import { stagedDocumentProvenanceExpectation } from "../intake/brief-provenance.server";

const HOST_VERIFICATION_RETRY_NOTE =
  "Retry the independent review and host verification against the preserved Maker capture.";

export async function prepareOptionalHostBrowserRetryCheckpoint(input: {
  checkpoint: NativeCheckpoint;
  captureDigest?: string;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<NativeCheckpoint> {
  if (!input.checkpoint.tasks.every((task) => task.status === "completed")) {
    return input.checkpoint;
  }
  const verdicts = nativeCheckpointReviewVerdicts(input.checkpoint);
  const invalidCheckerIds: string[] = [];
  const checker = input.checkpoint.plan.stations
    .filter((station) => station.reviewsOutput && stationSourceRole(station) === "checking")
    .at(-1);
  if (checker && verdicts[checker.stationId] === "accept") {
    const task = input.checkpoint.tasks.find((candidate) => candidate.id === checker.stationId);
    if (task?.lastRawText) {
      const validation = await validateStampedHostBrowserVerification({
        rawText: task.lastRawText,
        factoryId: input.checkpoint.factoryId,
        stationId: checker.stationId,
        ...(input.captureDigest ? { captureDigest: input.captureDigest } : {}),
        ...(input.evidenceStore ? { evidenceStore: input.evidenceStore } : {}),
      });
      if (validation.kind === "invalid") invalidCheckerIds.push(checker.stationId);
    }
  }
  return invalidCheckerIds.length > 0
    ? requeueCheckers(input.checkpoint, invalidCheckerIds)
    : input.checkpoint;
}

export async function prepareAppMakerCheckerRetryCheckpoint(input: {
  checkpoint: NativeCheckpoint;
  repoRoot: string;
  captureDigest: string;
  approvedIntent?: ApprovedIntentV1;
  evidenceStore?: HostBrowserEvidenceStore;
}): Promise<NativeCheckpoint> {
  if (!input.checkpoint.tasks.every((task) => task.status === "completed")) {
    return input.checkpoint;
  }
  const checkerIds = input.checkpoint.plan.stations
    .filter((station) => stationSourceRole(station) === "checking")
    .map((station) => station.stationId);
  const approvedIntent = input.approvedIntent;
  let provenanceExpectation: ReturnType<typeof stagedDocumentProvenanceExpectation>;
  try {
    provenanceExpectation = stagedDocumentProvenanceExpectation(input.checkpoint.goal);
  } catch {
    return requeueCheckers(input.checkpoint, checkerIds);
  }
  const checks = approvedIntent
    ? await Promise.all(
        checkerIds.map(async (stationId) => {
          const task = input.checkpoint.tasks.find((candidate) => candidate.id === stationId);
          if (task?.status !== "completed" || !task.lastRawText) return false;
          const validation = await validateApprovedAppHostBrowserVerification({
            rawText: task.lastRawText,
            approvedIntent: approvedIntent.intent,
            factoryId: input.checkpoint.factoryId,
            stationId,
            captureDigest: input.captureDigest,
            ...(provenanceExpectation
              ? { expectedProvenanceDigest: provenanceExpectation.digest }
              : {}),
            ...(input.evidenceStore ? { evidenceStore: input.evidenceStore } : {}),
          });
          return validation.ok;
        }),
      )
    : checkerIds.map(() => false);
  if (checks.length > 0 && checks.every(Boolean)) {
    return input.checkpoint;
  }
  return requeueCheckers(input.checkpoint, checkerIds);
}

function requeueCheckers(
  checkpoint: NativeCheckpoint,
  checkerIds: readonly string[],
): NativeCheckpoint {
  const checkerIdSet = new Set(checkerIds);
  return {
    ...checkpoint,
    tasks: checkpoint.tasks.map((candidate) =>
      checkerIdSet.has(candidate.id)
        ? {
            ...candidate,
            dependsOn: [...candidate.dependsOn],
            status: "queued" as const,
            attempts: 0,
            resumeNote: HOST_VERIFICATION_RETRY_NOTE,
            freshSession: true,
          }
        : { ...candidate, dependsOn: [...candidate.dependsOn] },
    ),
  };
}
