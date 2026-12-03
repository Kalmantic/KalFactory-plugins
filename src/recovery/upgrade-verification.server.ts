import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  stationSourceRole,
  type FactoryPlan,
  type FactoryStatus,
  type ReceiptPresence,
} from "../contracts.shared";
import { FactoryServiceError } from "../factory-service.server";
import type { LoadedPack } from "../packs/pack-io.server";
import type { GitArtifactStore, ResolvedStationBinding, StationExecutor } from "../ports.shared";
import { loadNativeCheckpoint } from "../engine/native-checkpoint-io.server";
import {
  ResolvedStationBindingSchema,
  type NativeCheckpointFile,
} from "../engine/native-checkpoint.shared";
import {
  readSealedProductCapture,
  validateSealedProductCapture,
} from "../execution/sealed-artifact-verification.server";
import { extractJsonObject } from "../policy/structured-result.shared";
import { factoryRoot, resolveGitCommonDir } from "./git-common-dir.server";
import { persistUpgradeVerificationReport } from "./upgrade-report.server";

export interface UpgradeVerificationInput {
  cwd: string;
  factoryId: string;
  status: FactoryStatus;
  artifactCommit?: string;
  receipts?: ReceiptPresence;
  plan: FactoryPlan | null;
  pack: LoadedPack;
  inner: StationExecutor;
  artifacts: GitArtifactStore;
  goal: string;
}

export interface UpgradeVerificationResult {
  status: "verified" | "verified_with_gaps" | "delivered_single_path";
  secondPass: boolean;
  unchanged: boolean;
}

export async function runUpgradeVerification(
  input: UpgradeVerificationInput,
): Promise<UpgradeVerificationResult> {
  if (input.status !== "delivered_single_path") {
    throw new FactoryServiceError(
      "not_single_path",
      "Upgrade verification is only for a delivered single-path artifact",
    );
  }
  if (!input.artifactCommit) {
    throw new FactoryServiceError(
      "missing_artifact",
      "Upgrade verification needs the delivered artifact commit",
    );
  }
  const context = await loadUpgradeContext(input);
  const checking = input.pack.pack.roles.checking;
  if (!checking) {
    throw new FactoryServiceError("unsupported_pack", "Pack has no checking role");
  }
  const skill = await readFile(
    path.join(input.pack.root, "skills", `${checking.skill}.md`),
    "utf8",
  );
  const opened = await input.artifacts.openCheckerWorktree({ commit: context.capture.commit });
  const result = await input.inner.run(
    {
      stationId: "station_checking",
      skillId: checking.skill,
      provider:
        input.plan?.stations.find((station) => stationSourceRole(station) === "checking")
          ?.provider ??
        input.plan?.stations[0]?.provider ??
        "codex/gpt-5.4",
      prompt: skill,
      outputSchema: { type: "object" },
      factoryId: input.factoryId,
      cwd: opened.cwd,
      role: "checking",
      authority: "verify",
      freshSession: true,
      authorIndependenceClass: context.authors[0]!.binding.independenceClass,
      authorProvider: context.authors[0]!.binding.provider,
      goal: input.goal,
    },
    new AbortController().signal,
  );
  const verified = await input.artifacts.verifyUnchanged({
    cwd: opened.cwd,
    digest: context.capture.digest,
  });
  if (result.exitStatus !== "completed") {
    throw new FactoryServiceError(
      "upgrade_failed",
      result.rawText || "Upgrade verification checker did not complete",
    );
  }
  if (!verified.unchanged) {
    throw new FactoryServiceError(
      "artifact_changed",
      "Upgrade verification refused because the artifact changed",
    );
  }
  assertAcceptedReview(result.rawText);
  const checker = ResolvedStationBindingSchema.safeParse(result.resolvedBinding);
  if (
    !checker.success ||
    !knownBinding(checker.data) ||
    result.agentId !== checker.data.agentId ||
    result.generation !== checker.data.generation ||
    context.authors.some((author) => author.binding.agentId === checker.data.agentId)
  ) {
    throw identityRequired("The upgrade Checker did not record a fresh execution identity.");
  }
  const current = await loadUpgradeContext(input);
  if (JSON.stringify(current) !== JSON.stringify(context)) {
    throw new FactoryServiceError(
      "artifact_changed",
      "The captured product or its authors changed during verification. Retry against the current delivery.",
    );
  }
  if (
    context.authors.some(
      (author) => author.binding.independenceClass === checker.data.independenceClass,
    )
  ) {
    return { status: "delivered_single_path", secondPass: true, unchanged: true };
  }
  try {
    await persistUpgradeVerificationReport({
      cwd: input.cwd,
      evidence: {
        schemaVersion: 1,
        factoryId: input.factoryId,
        capture: context.capture,
        reviewedOutputs: context.reviewedOutputs,
        checker: checker.data,
        authors: context.authors,
        verdict: "accept",
        blocking: [],
        rawText: result.rawText,
      },
    });
  } catch {
    throw new FactoryServiceError(
      "upgrade_report_unavailable",
      "The accepted Checker evidence could not be saved to this Factory's report. The delivery stays single-path. Restore its report or resolve the write error, then retry verification.",
    );
  }
  return {
    status: input.receipts?.knowledge === false ? "verified_with_gaps" : "verified",
    secondPass: false,
    unchanged: true,
  };
}

const ReviewEnvelope = z.object({
  verdict: z.enum(["accept", "reject", "needs_host_verification"]),
  blocking: z.array(z.unknown()),
});

function assertAcceptedReview(rawText: string): void {
  let value: unknown;
  try {
    value = JSON.parse(extractJsonObject(rawText));
  } catch {
    value = null;
  }
  const review = ReviewEnvelope.safeParse(value);
  if (review.success && review.data.verdict === "needs_host_verification") {
    throw new FactoryServiceError(
      "upgrade_host_verification_required",
      "The Checker needs host visual verification. Keep this delivery single-path and run the Factory's full verification flow.",
    );
  }
  if (!review.success || review.data.verdict !== "accept" || review.data.blocking.length !== 0) {
    throw new FactoryServiceError(
      "upgrade_review_unaccepted",
      "The Checker did not accept the captured product without blockers. Keep this delivery single-path; address its findings before retrying verification.",
    );
  }
}

function identityRequired(detail: string): FactoryServiceError {
  return new FactoryServiceError(
    "upgrade_identity_required",
    `${detail} Open this Factory's verification details and run a fresh checked continuation; the existing delivery is unchanged.`,
  );
}

function knownBinding(binding: ResolvedStationBinding): boolean {
  const normalized = binding.independenceClass.trim();
  return (
    normalized.length > 0 &&
    normalized === binding.independenceClass &&
    normalized.toLowerCase() !== "unknown" &&
    binding.generation > 0
  );
}

/** Completed writer ancestry is execution evidence; planned model assignments are not. */
export function resolveCompletedProductAuthors(
  checkpoint: NativeCheckpointFile,
): Array<{ stationId: string; binding: ResolvedStationBinding }> {
  const tasks = new Map(checkpoint.tasks.map((task) => [task.id, task]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const authors = new Map<string, ResolvedStationBinding>();
  function visit(id: string): void {
    if (visiting.has(id)) throw identityRequired("The saved writer dependencies contain a cycle.");
    if (visited.has(id)) return;
    const task = tasks.get(id);
    if (!task) throw identityRequired("A saved writer dependency is missing.");
    visiting.add(id);
    for (const dependency of task.dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
    if (task.authority === "write" && task.status === "completed") {
      if (!task.resolvedBinding || !knownBinding(task.resolvedBinding))
        throw identityRequired("A completed product writer has no recorded execution identity.");
      authors.set(id, task.resolvedBinding);
    }
  }
  for (const output of resolveReviewedOutputs(checkpoint)) visit(output.authorStationId);
  if (authors.size === 0)
    throw identityRequired("The saved Factory has no provable completed product author.");
  return [...authors]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([stationId, binding]) => ({ stationId, binding }));
}

function resolveReviewedOutputs(checkpoint: NativeCheckpointFile) {
  return checkpoint.plan.stations
    .filter((station) => stationSourceRole(station) === "checking" && station.reviewsOutput)
    .map((reviewer) => {
      const reviewerTask = checkpoint.tasks.find((task) => task.id === reviewer.stationId);
      const targets = checkpoint.plan.stations.filter(
        (station) =>
          station.role === reviewer.reviewsOutput &&
          reviewerTask?.dependsOn.includes(station.stationId),
      );
      if (
        targets.length !== 1 ||
        checkpoint.tasks.find((task) => task.id === targets[0]!.stationId)?.status !== "completed"
      )
        throw identityRequired("The reviewed product output is missing or ambiguous.");
      return { checkerStationId: reviewer.stationId, authorStationId: targets[0]!.stationId };
    })
    .sort((left, right) => left.checkerStationId.localeCompare(right.checkerStationId));
}

async function loadUpgradeContext(input: UpgradeVerificationInput) {
  const checkpoint = await loadNativeCheckpoint(
    factoryRoot(await resolveGitCommonDir(input.cwd), input.factoryId),
  );
  const capture = await readSealedProductCapture(input.cwd);
  if (
    !checkpoint ||
    checkpoint.factoryId !== input.factoryId ||
    !capture ||
    capture.commit !== input.artifactCommit
  )
    throw identityRequired("The delivered artifact is not bound to a readable Factory checkpoint.");
  const capturedTask = checkpoint.tasks.find((task) => task.id === capture.stationId);
  if (capturedTask?.status !== "completed")
    throw identityRequired("The sealed capture has no completed, recorded producer.");
  let captureGeneration: number;
  if (capturedTask.resolvedBinding && knownBinding(capturedTask.resolvedBinding)) {
    captureGeneration = capturedTask.resolvedBinding.generation;
  } else {
    const producer = checkpoint.plan.stations.find(
      (station) => station.stationId === capturedTask.id,
    );
    let knowledgeReceipt: unknown;
    try {
      knowledgeReceipt = JSON.parse(capturedTask.lastRawText ?? "");
    } catch {
      knowledgeReceipt = null;
    }
    if (
      capturedTask.resolvedBinding ||
      !producer ||
      stationSourceRole(producer) !== "documentation" ||
      capturedTask.skillId !== producer.skillId ||
      !z
        .object({ ok: z.literal(true), knowledge: z.literal(true) })
        .strict()
        .safeParse(knowledgeReceipt).success
    )
      throw identityRequired("The sealed capture has no completed, recorded producer.");
    // The host KnowledgeProvider path has no agent identity. finishDocumentation
    // seals its successful receipt at generation 1; it is not a product Maker.
    captureGeneration = 1;
  }
  const sealed = await validateSealedProductCapture({
    cwd: input.cwd,
    factoryId: input.factoryId,
    capture,
    // Captures use the executor generation, which can differ from the engine generation after restart.
    expectedRevision: `${capturedTask.id}-${captureGeneration}`,
  });
  if (!sealed.ok) throw new FactoryServiceError("artifact_changed", sealed.finding);
  return {
    capture,
    authors: resolveCompletedProductAuthors(checkpoint),
    reviewedOutputs: resolveReviewedOutputs(checkpoint),
  };
}
