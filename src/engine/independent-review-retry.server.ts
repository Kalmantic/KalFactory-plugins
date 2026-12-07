import { executionLimits, limitReached } from "../execution-limits.shared";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stationSourceRole } from "../contracts.shared";
import type { GitArtifactStore } from "../ports.shared";
import { extractJsonObject } from "../policy/structured-result.shared";
import { resolveReviewIndependenceRequirement } from "../policy/review-independence.shared";
import type { NativeCheckpoint } from "./native-engine.server";

const execFileAsync = promisify(execFile);

export class IndependentReviewRetryError extends Error {
  constructor(
    readonly code:
      | "stale_activity"
      | "capture_missing"
      | "capture_mismatch"
      | "earlier_review_unproven"
      | "parallel_expansion_retry_unavailable"
      | "review_retry_exhausted",
    message: string,
  ) {
    super(message);
    this.name = "IndependentReviewRetryError";
  }
}

export interface IndependentReviewRetryRequest {
  commandId: string;
  expectedActivityRevision: number;
}

export interface IndependentReviewRetryPreparation {
  checkpoint: NativeCheckpoint;
  capture: { cwd: string; commit: string; digest: string } | null;
  prepared: boolean;
}

/**
 * Converts only a recognized terminal review or pre-writer expansion failure into fresh work.
 * The command id and engine revision bind the explicit user Retry to one checkpoint.
 */
export async function prepareIndependentReviewRetry(input: {
  checkpoint: NativeCheckpoint;
  request: IndependentReviewRetryRequest;
  artifacts: GitArtifactStore;
  repoRoot: string;
}): Promise<IndependentReviewRetryPreparation> {
  if (input.checkpoint.commandIds.includes(input.request.commandId)) {
    const marker = input.checkpoint.independentReviewRetry;
    const capture =
      marker?.commandId === input.request.commandId
        ? await validateIndependentReviewRetryCapture({
            checkpoint: input.checkpoint,
            artifacts: input.artifacts,
            repoRoot: input.repoRoot,
          })
        : null;
    return { checkpoint: input.checkpoint, capture, prepared: false };
  }
  if (input.checkpoint.revision !== input.request.expectedActivityRevision) {
    throw new IndependentReviewRetryError(
      "stale_activity",
      "Factory activity changed before Retry. Refresh Agent Squad and retry.",
    );
  }
  const parallelExpansionRetry = prepareParallelExpansionRetryCheckpoint({
    checkpoint: input.checkpoint,
    request: input.request,
  });
  if (parallelExpansionRetry) {
    return { checkpoint: parallelExpansionRetry, capture: null, prepared: true };
  }
  const requirement = resolveReviewIndependenceRequirement(
    input.checkpoint.assembly,
    input.checkpoint.plan,
  );
  if (!requirement || !input.checkpoint.tasks.every((task) => task.status === "completed")) {
    const capture = input.checkpoint.independentReviewRetry
      ? await validateIndependentReviewRetryCapture({
          checkpoint: input.checkpoint,
          artifacts: input.artifacts,
          repoRoot: input.repoRoot,
        })
      : null;
    return { checkpoint: input.checkpoint, capture, prepared: false };
  }

  if (requirement === "require_different") {
    assertEarlierReviewsIndependentlyAccepted(input.checkpoint);
  }

  const candidates = input.checkpoint.plan.stations.flatMap((reviewer) => {
    if (!reviewer.reviewsOutput || stationSourceRole(reviewer) !== "checking") return [];
    const reviewerTask = input.checkpoint.tasks.find((task) => task.id === reviewer.stationId);
    if (reviewerTask?.status !== "completed") {
      return [];
    }
    const matchingAuthors = input.checkpoint.plan.stations.filter(
      (station) => station.role === reviewer.reviewsOutput,
    );
    const directAuthors = matchingAuthors.filter((station) =>
      reviewerTask.dependsOn.includes(station.stationId),
    );
    const author = directAuthors.length === 1 ? directAuthors[0] : undefined;
    const authorTask = author
      ? input.checkpoint.tasks.find((task) => task.id === author.stationId)
      : undefined;
    if (
      !author ||
      author.authority !== "write" ||
      authorTask?.status !== "completed" ||
      !authorTask.resolvedBinding
    ) {
      return [];
    }
    const rejected = reviewRejected(reviewerTask.lastRawText);
    const missingIdentity = !reviewerTask.resolvedBinding;
    const acceptedSameClass =
      requirement === "require_different" &&
      reviewAccepted(reviewerTask.lastRawText) &&
      authorTask.resolvedBinding.independenceClass ===
        reviewerTask.resolvedBinding?.independenceClass;
    if (!rejected && !missingIdentity && !acceptedSameClass) return [];
    return [{ reviewerTask, author, authorTask }];
  });
  if (candidates.length === 0) {
    return { checkpoint: input.checkpoint, capture: null, prepared: false };
  }

  const exhaustedReviewer = candidates.find(({ reviewerTask }) =>
    limitReached(
      reviewerTask.attempts,
      executionLimits(input.checkpoint.assembly).maxGenerationsPerRole,
    ),
  );
  if (exhaustedReviewer) {
    throw new IndependentReviewRetryError(
      "review_retry_exhausted",
      "The final review has reached its retry limit. Start a new Factory from this project; the existing output is preserved.",
    );
  }

  const authorIds = new Set(candidates.map(({ author }) => author.stationId));
  if (authorIds.size !== 1) {
    throw new IndependentReviewRetryError(
      "capture_mismatch",
      "Retry spans more than one sealed Maker artifact. Start a new Factory to reprove it.",
    );
  }
  const { author, authorTask } = candidates[0]!;
  const capture = await trustedAuthorCapture({
    artifacts: input.artifacts,
    factoryId: input.checkpoint.factoryId,
    stationId: author.stationId,
    generation: authorTask.resolvedBinding!.generation,
    repoRoot: input.repoRoot,
  });
  const reviewerIds = new Set(candidates.map(({ reviewerTask }) => reviewerTask.id));
  return {
    checkpoint: {
      ...input.checkpoint,
      revision: input.checkpoint.revision + 1,
      commandIds: [...input.checkpoint.commandIds, input.request.commandId],
      independentReviewRetry: {
        commandId: input.request.commandId,
        authorStationId: author.stationId,
        authorGeneration: authorTask.resolvedBinding!.generation,
        reviewerStationIds: [...reviewerIds],
        commit: capture.commit,
        digest: capture.digest,
      },
      engineFacts: [...input.checkpoint.engineFacts, "queued"],
      tasks: input.checkpoint.tasks.map((task) =>
        reviewerIds.has(task.id)
          ? {
              ...task,
              dependsOn: [...task.dependsOn],
              status: "queued" as const,
              lastRawText: undefined,
              resolvedBinding: undefined,
              freshSession: true,
              controlState: undefined,
              pauseError: undefined,
              resumeNote:
                "Retry this review against the preserved Maker capture with the required independent provider class.",
            }
          : { ...task, dependsOn: [...task.dependsOn] },
      ),
    },
    capture,
    prepared: true,
  };
}

const PARALLEL_EXPANSION_FAILURE_CODES = new Set([
  "architecture_intent_mismatch",
  "missing_architecture_contract",
  "missing_integration_order",
  "missing_interface_tests",
  "missing_startable_owner",
  "missing_tests_owner",
  "module_station_collision",
  "overlapping_write_scope",
  "package_json_off_http_module",
  "parallel_modules_missing",
  "shared_owned_by_module",
]);

export function prepareParallelExpansionRetryCheckpoint(input: {
  checkpoint: NativeCheckpoint;
  request: IndependentReviewRetryRequest;
}): NativeCheckpoint | null {
  const { checkpoint, request } = input;
  if (checkpoint.plan.executionStrategy?.kind !== "parallel_modules") return null;
  const placeholders = checkpoint.tasks.filter((task) => {
    const station = checkpoint.plan.stations.find((candidate) => candidate.stationId === task.id);
    return (
      station !== undefined &&
      stationSourceRole(station) === "implementation" &&
      station.parallelizable === true &&
      !task.id.startsWith("station_implementation_")
    );
  });
  const placeholder = placeholders.length === 1 ? placeholders[0] : undefined;
  const failureCode = parallelExpansionFailureCode(placeholder?.lastRawText);
  if (
    !placeholder ||
    placeholder.status !== "failed" ||
    placeholder.generation !== 0 ||
    placeholder.attempts !== 0 ||
    !failureCode
  ) {
    return null;
  }
  if (checkpoint.tasks.some((task) => task.status === "started")) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "Architecture cannot be retried while a Factory station is still active. Wait or stop the active station, then retry.",
    );
  }
  if (!checkpoint.intentDigest) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "The approved intent digest is missing. Start a new Factory from this project; the existing files are preserved.",
    );
  }
  if (checkpoint.tasks.some((task) => task.id.startsWith("station_implementation_"))) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "Module work already exists for this parallel plan. Start a new Factory from this project instead of resetting Architecture.",
    );
  }
  const unexpectedTerminal = checkpoint.tasks.find(
    (task) =>
      (task.status === "failed" && task.id !== placeholder.id) ||
      (task.status === "canceled" && !dependsOnTask(checkpoint, task.id, placeholder.id)),
  );
  if (unexpectedTerminal) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "Another station failed outside Architecture expansion. Start a new Factory from this project; the existing files are preserved.",
    );
  }
  const architectureStations = checkpoint.plan.stations.filter(
    (station) => stationSourceRole(station) === "architecture",
  );
  const reviewStations = checkpoint.plan.stations.filter(
    (station) => stationSourceRole(station) === "architectureReview",
  );
  const architecture = architectureStations.length === 1 ? architectureStations[0] : undefined;
  const review = reviewStations.length === 1 ? reviewStations[0] : undefined;
  const architectureTask = architecture
    ? checkpoint.tasks.find((task) => task.id === architecture.stationId)
    : undefined;
  const reviewTask = review
    ? checkpoint.tasks.find((task) => task.id === review.stationId)
    : undefined;
  const exactReviewRelation =
    architecture !== undefined &&
    review?.reviewsOutput === architecture.role &&
    reviewTask?.dependsOn.includes(architecture.stationId) === true &&
    placeholder !== undefined &&
    reviewTask !== undefined &&
    dependsOnTask(checkpoint, placeholder.id, reviewTask.id);
  if (
    !architectureTask ||
    !reviewTask ||
    !exactReviewRelation ||
    architectureTask.status !== "completed" ||
    reviewTask.status !== "completed" ||
    !reviewAccepted(reviewTask.lastRawText)
  ) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "The failed parallel plan is missing its accepted Architecture review chain. Start a new Factory from this project; the existing files are preserved.",
    );
  }
  if (
    limitReached(
      architectureTask.attempts,
      executionLimits(checkpoint.assembly).maxGenerationsPerRole,
    ) ||
    limitReached(reviewTask.attempts, executionLimits(checkpoint.assembly).maxGenerationsPerRole)
  ) {
    throw new IndependentReviewRetryError(
      "parallel_expansion_retry_unavailable",
      "Architecture has reached its retry limit. Start a new Factory from this project; the existing files are preserved.",
    );
  }
  const retryIds = new Set([architectureTask.id, reviewTask.id]);
  return {
    ...checkpoint,
    revision: checkpoint.revision + 1,
    commandIds: [...checkpoint.commandIds, request.commandId],
    engineFacts: [
      ...checkpoint.engineFacts.filter((fact) => fact !== "failed" && fact !== "canceled"),
      "queued",
    ],
    tasks: checkpoint.tasks.map((task) =>
      retryIds.has(task.id)
        ? {
            ...task,
            dependsOn: [...task.dependsOn],
            status: "queued" as const,
            lastRawText: undefined,
            resolvedBinding: undefined,
            freshSession: true,
            controlState: undefined,
            pauseError: undefined,
            resumeNote:
              task.id === architectureTask.id
                ? `Rewrite Architecture against the exact approved intent digest ${checkpoint.intentDigest}.`
                : `Review the renewed Architecture against the exact approved intent digest ${checkpoint.intentDigest}.`,
          }
        : { ...task, dependsOn: [...task.dependsOn] },
    ),
  };
}

function dependsOnTask(
  checkpoint: NativeCheckpoint,
  stationId: string,
  ancestorId: string,
): boolean {
  const tasks = new Map(checkpoint.tasks.map((task) => [task.id, task]));
  const pending = [...(tasks.get(stationId)?.dependsOn ?? [])];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const current = pending.shift();
    if (!current || visited.has(current)) continue;
    if (current === ancestorId) return true;
    visited.add(current);
    pending.push(...(tasks.get(current)?.dependsOn ?? []));
  }
  return false;
}

function parallelExpansionFailureCode(rawText: string | undefined): string | null {
  if (!rawText) return null;
  try {
    const value = JSON.parse(extractJsonObject(rawText)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    return record.ok === false &&
      typeof record.code === "string" &&
      PARALLEL_EXPANSION_FAILURE_CODES.has(record.code)
      ? record.code
      : null;
  } catch {
    return null;
  }
}

function assertEarlierReviewsIndependentlyAccepted(checkpoint: NativeCheckpoint): void {
  for (const reviewer of checkpoint.plan.stations) {
    if (!reviewer.reviewsOutput || stationSourceRole(reviewer) === "checking") continue;
    const pair = resolveReviewPair(checkpoint, reviewer);
    const acceptedIndependently =
      pair?.reviewerTask.status === "completed" &&
      pair.authorTask.status === "completed" &&
      reviewAccepted(pair.reviewerTask.lastRawText) &&
      pair.reviewerTask.resolvedBinding !== undefined &&
      pair.authorTask.resolvedBinding !== undefined &&
      pair.reviewerTask.resolvedBinding.independenceClass !==
        pair.authorTask.resolvedBinding.independenceClass;
    if (acceptedIndependently) continue;
    const label = reviewer.name?.trim() || reviewer.role;
    throw new IndependentReviewRetryError(
      "earlier_review_unproven",
      `${label} does not have an accepted independent result. Start a new Factory from this project to re-run the required reviews; the existing output is preserved.`,
    );
  }
}

function resolveReviewPair(
  checkpoint: NativeCheckpoint,
  reviewer: NativeCheckpoint["plan"]["stations"][number],
):
  | {
      reviewerTask: NativeCheckpoint["tasks"][number];
      authorTask: NativeCheckpoint["tasks"][number];
    }
  | undefined {
  if (!reviewer.reviewsOutput) return undefined;
  const reviewerTask = checkpoint.tasks.find((task) => task.id === reviewer.stationId);
  if (!reviewerTask) return undefined;
  const matchingAuthors = checkpoint.plan.stations.filter(
    (station) => station.role === reviewer.reviewsOutput,
  );
  const directAuthors = matchingAuthors.filter((station) =>
    reviewerTask.dependsOn.includes(station.stationId),
  );
  const author = directAuthors.length === 1 ? directAuthors[0] : undefined;
  const authorTask = author
    ? checkpoint.tasks.find((task) => task.id === author.stationId)
    : undefined;
  return authorTask ? { reviewerTask, authorTask } : undefined;
}

export async function validateIndependentReviewRetryCapture(input: {
  checkpoint: NativeCheckpoint;
  artifacts: GitArtifactStore;
  repoRoot: string;
}): Promise<{ cwd: string; commit: string; digest: string } | null> {
  const marker = input.checkpoint.independentReviewRetry;
  if (!marker) return null;
  const capture = await trustedAuthorCapture({
    artifacts: input.artifacts,
    factoryId: input.checkpoint.factoryId,
    stationId: marker.authorStationId,
    generation: marker.authorGeneration,
    repoRoot: input.repoRoot,
  });
  if (capture.commit !== marker.commit || capture.digest !== marker.digest) {
    throw new IndependentReviewRetryError(
      "capture_mismatch",
      "The sealed Maker capture changed after Retry was approved. Start a new Factory to reprove it.",
    );
  }
  return capture;
}

function reviewAccepted(rawText: string | undefined): boolean {
  if (!rawText) return false;
  if (reviewRejected(rawText)) return false;
  try {
    const value = JSON.parse(extractJsonObject(rawText)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return [record.verdict, record.status, record.decision].some(
      (item) => item === "accept" || item === "pass" || item === "approved",
    );
  } catch {
    return false;
  }
}

function reviewRejected(rawText: string | undefined): boolean {
  if (!rawText) return false;
  try {
    const value = JSON.parse(extractJsonObject(rawText)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return (
      [record.verdict, record.status, record.decision].some(
        (item) =>
          item === "reject" ||
          item === "rejected" ||
          item === "changes_requested" ||
          item === "block" ||
          item === "blocked",
      ) ||
      record.safe_to_start_parallel_writers === false ||
      (Array.isArray(record.blocking) && record.blocking.length > 0)
    );
  } catch {
    return false;
  }
}

async function trustedAuthorCapture(input: {
  artifacts: GitArtifactStore;
  factoryId: NativeCheckpoint["factoryId"];
  stationId: string;
  generation: number;
  repoRoot: string;
}): Promise<{ cwd: string; commit: string; digest: string }> {
  const revision = `${input.stationId}-${input.generation}`;
  const captures = await input.artifacts.listCaptures(input.factoryId);
  const match = captures.find((capture) => capture.revision === revision);
  if (!match) {
    throw new IndependentReviewRetryError(
      "capture_missing",
      "The sealed Maker capture for this review is missing. Start a new Factory to reprove it.",
    );
  }
  let digest: string;
  try {
    const result = await execFileAsync("git", ["rev-parse", `${match.commit}^{tree}`], {
      cwd: input.repoRoot,
    });
    digest = result.stdout.trim();
  } catch {
    throw new IndependentReviewRetryError(
      "capture_mismatch",
      "The sealed Maker capture cannot be validated. Start a new Factory to reprove it.",
    );
  }
  if (!/^[a-f0-9]{40,64}$/.test(digest)) {
    throw new IndependentReviewRetryError(
      "capture_mismatch",
      "The sealed Maker capture has an invalid digest. Start a new Factory to reprove it.",
    );
  }
  return { cwd: input.repoRoot, commit: match.commit, digest };
}
