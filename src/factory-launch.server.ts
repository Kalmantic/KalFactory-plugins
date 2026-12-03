import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rmdir } from "node:fs/promises";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import type { output as ZodOutput } from "zod";
import type { FactoryRuntime } from "./factory-runtime.server";
import { factoryLaunchRpc } from "./factory-rpc.shared";
import {
  ensureFactoryGitForExistingFolder,
  prepareExistingFactoryWorkspace,
  prepareNamedFactoryWorkspace,
  prepareRequirementPrWorkspace,
  type PreparedFactoryWorkspace,
} from "./factory-prepare.server";
import { prepareFactoryPrWorkspace } from "./factory-prepare-pr.server";
import { FactoryServiceError, wrapServiceError } from "./factory-service.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { resolvedPackIdForTemplate, validateFactoryTemplate } from "./templates/validate.shared";
import { isPullRequestPackId } from "./packs/pack.shared";
import type { FactoryTemplateV1 } from "./templates/template.shared";
import type { FactoryStartAttachment } from "./factory-start-attachments.shared";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import type { IntentContractV1 } from "./execution/station-contracts.shared";
import type {
  FactoryExecutionStrategy,
  FactoryModelEffort,
  HostBrowserEvidenceRequirement,
} from "./contracts.shared";
import type { GamePlanPublication } from "./knowledge/game-plan-publication.shared";
import {
  VerifiedPullRequestSourceSchema,
  UserProvidedIssueSourceSchema,
  type VerifiedPullRequestSource,
} from "./recovery/review-branch.shared";
import {
  prepareOwnedReviewWorkspace,
  verifyOwnedReviewWorkspace,
} from "./recovery/owned-review-workspace.server";
import { prepareReservedPrCheckout } from "./recovery/reserved-pr-checkout.server";
import type { FactoryProviderSelectionSnapshotV1 } from "./provider-selection.shared";

export type FactoryLaunchInput = ZodOutput<typeof factoryLaunchRpc.input>;
export type FactoryLaunchResult = ZodOutput<typeof factoryLaunchRpc.output>;

export interface FactoryLaunchDependencies {
  runtime: Pick<FactoryRuntime, "withHost" | "start" | "command" | "preflight" | "snapshot">;
  prepareNew?: typeof prepareNamedFactoryWorkspace;
  prepareExisting?: typeof prepareExistingFactoryWorkspace;
  prepareRequirement?: typeof prepareRequirementPrWorkspace;
  preparePullRequest?: typeof prepareFactoryPrWorkspace;
  prepareOwnedReview?: typeof prepareOwnedReviewWorkspace;
  verifyOwnedReview?: typeof verifyOwnedReviewWorkspace;
  prepareReservedPr?: typeof prepareReservedPrCheckout;
  writeTemplate?: (cwd: string, template: FactoryTemplateV1) => Promise<unknown>;
  pinIntent?: typeof pinApprovedIntent;
  persistence?: FactoryLaunchPersistence | null;
}

interface LaunchRecord {
  fingerprint: string;
  operation: Promise<FactoryLaunchResult>;
  prepared: PreparedFactoryWorkspace | null;
  retryable: boolean;
}

export interface FactoryLaunchService {
  launch(
    input: FactoryLaunchInput,
    openkals: openKalsApi,
    options?: FactoryLaunchOptions,
  ): Promise<FactoryLaunchResult>;
}

export interface FactoryLaunchOptions {
  /** Trusted publication after Start approval, never accepted through the launch RPC. */
  gamePlanSource?: GamePlanPublication;
  /** Revalidated server-side intake evidence; never accepted by the launch RPC. */
  verifiedPullRequest?: VerifiedPullRequestSource;
  attachments?: FactoryStartAttachment[];
  /** Reviewed server-only execution metadata. */
  executionStrategy?: FactoryExecutionStrategy;
  modelEffort?: FactoryModelEffort;
  /** Reviewed server-owned provider authorization; never accepted through the launch RPC. */
  providerSelection?: FactoryProviderSelectionSnapshotV1;
  prepared?: PreparedFactoryWorkspace;
  approvedIntent?: {
    intent: IntentContractV1;
    digest: `sha256:${string}`;
  };
  hostBrowserEvidence?: HostBrowserEvidenceRequirement;
}

export interface FactoryIntakeWorkspaceInput {
  requestId: string;
  title?: string;
  project: FactoryLaunchInput["project"];
  expectedBaseCommit?: string;
  reviewReady?: boolean;
}

export interface FactoryLaunchCheckpoint {
  schemaVersion: 1;
  requestId: string;
  fingerprint: string;
  /** Stable identity excluding PR evidence, used to find conflicting retries. */
  logicalKey?: string;
  baselineFactoryIds: string[];
  factoryId: string | null;
}

export interface FactoryLaunchPersistence {
  load(cwd: string, logicalKey: string): Promise<FactoryLaunchCheckpoint | null>;
  save(cwd: string, checkpoint: FactoryLaunchCheckpoint): Promise<void>;
  acquireLock?(cwd: string, logicalKey: string): Promise<() => Promise<void>>;
  bindRequest?(cwd: string, requestId: string, fingerprint: string): Promise<void>;
}

export function assertDirectPackStartAllowed(packId: string): void {
  if (packId === "app-maker-checker.v1") {
    throw approvedIntentRequired();
  }
  if (isPullRequestPackId(packId)) {
    throw intakeRequired();
  }
}

export function createFactoryLaunchService(
  dependencies: FactoryLaunchDependencies,
): FactoryLaunchService {
  const records = new Map<string, LaunchRecord>();

  return {
    launch(input, openkals, options = {}) {
      const modelEffort = options.modelEffort ?? input.modelEffort ?? "default";
      const normalizedInput = { ...input, modelEffort };
      const normalizedOptions = { ...options, modelEffort };
      const fingerprint = JSON.stringify({
        input: inputForIdentity(input, modelEffort),
        attachments: options.attachments ?? [],
        approvedIntent: options.approvedIntent ?? null,
        executionStrategy: options.executionStrategy ?? null,
        ...(options.verifiedPullRequest
          ? { verifiedPullRequest: options.verifiedPullRequest }
          : {}),
        ...(options.gamePlanSource ? { gamePlanSource: options.gamePlanSource } : {}),
        ...(options.hostBrowserEvidence
          ? { hostBrowserEvidence: options.hostBrowserEvidence }
          : {}),
        ...(options.providerSelection ? { providerSelection: options.providerSelection } : {}),
        ...(modelEffort === "default" ? {} : { modelEffort }),
      });
      const existing = records.get(input.requestId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          return Promise.resolve(
            failedResult(
              new FactoryServiceError(
                "request_conflict",
                "That launch request id is already attached to different inputs.",
              ),
            ),
          );
        }
        if (!existing.retryable) return existing.operation;
        existing.retryable = false;
        existing.operation = executeLaunch(normalizedInput, openkals, dependencies, {
          ...normalizedOptions,
          prepared: existing.prepared ?? options.prepared,
        }).then((outcome) => {
          existing.prepared = outcome.prepared ?? existing.prepared;
          existing.retryable = outcome.retryable;
          return outcome.result;
        });
        return existing.operation;
      }
      const record: LaunchRecord = {
        fingerprint,
        prepared: options.prepared ?? null,
        retryable: false,
        operation: Promise.resolve(failedResult(new Error("Launch has not started."))),
      };
      const operation = executeLaunch(
        normalizedInput,
        openkals,
        dependencies,
        normalizedOptions,
      ).then((outcome) => {
        record.prepared = outcome.prepared ?? record.prepared;
        record.retryable = outcome.retryable;
        return outcome.result;
      });
      record.operation = operation;
      records.set(input.requestId, record);
      return operation;
    },
  };
}

async function executeLaunch(
  input: FactoryLaunchInput,
  openkals: openKalsApi,
  dependencies: FactoryLaunchDependencies,
  options: FactoryLaunchOptions,
): Promise<{
  result: FactoryLaunchResult;
  prepared: PreparedFactoryWorkspace | null;
  retryable: boolean;
}> {
  let prepared: PreparedFactoryWorkspace | null = null;
  let snapshot: FactoryLaunchResult["snapshot"] = null;
  let durableBaseline = false;
  const releaseLaunchLocks: Array<() => Promise<void>> = [];
  try {
    const packId = validateLaunch(input);
    if (
      (packId === "app-maker-checker.v1" || packId === "pull-request-shaped.v1") &&
      !options.approvedIntent
    ) {
      throw approvedIntentRequired();
    }
    if (options.hostBrowserEvidence === "required" && !options.approvedIntent) {
      throw requiredHostBrowserIntentRequired();
    }
    if (
      options.approvedIntent &&
      intentContractDigest(options.approvedIntent.intent) !== options.approvedIntent.digest
    ) {
      throw new FactoryServiceError(
        "approved_intent_stale",
        "The reviewed Factory intent changed before launch. Review the latest brief again.",
      );
    }
    const verifiedPullRequest = options.verifiedPullRequest
      ? VerifiedPullRequestSourceSchema.parse(options.verifiedPullRequest)
      : undefined;
    if (input.project.kind === "pull_request" && !verifiedPullRequest) {
      throw new FactoryServiceError(
        "intake_pr_review_required",
        "Review the PR in the planning conversation before starting its Factory.",
      );
    }
    if (
      verifiedPullRequest &&
      (input.project.kind !== "pull_request" ||
        verifiedPullRequest.number !== input.project.pullRequest.number)
    ) {
      throw new FactoryServiceError(
        "pr_source_mismatch",
        "The verified PR no longer matches the selected project.",
      );
    }
    prepared =
      options.prepared ??
      (await prepareLaunchWorkspace(input, openkals, dependencies, verifiedPullRequest?.headOid));
    if (prepared.ownership)
      await (dependencies.verifyOwnedReview ?? verifyOwnedReviewWorkspace)({
        cwd: prepared.cwd,
        ownership: prepared.ownership,
      });
    if (isPullRequestPackId(packId) && !prepared.ownership) {
      throw new FactoryServiceError(
        "review_workspace_unverified",
        "This review workflow needs a Factory-owned worktree. Start a new run with an explicit review workflow to protect the project checkout.",
      );
    }
    if (verifiedPullRequest && prepared.ownership?.baseCommit !== verifiedPullRequest.headOid) {
      throw new FactoryServiceError(
        "pr_source_mismatch",
        "The Factory worktree does not match the reviewed PR head.",
      );
    }
    const reviewSource =
      verifiedPullRequest ??
      (input.project.kind === "existing" && input.project.issue
        ? UserProvidedIssueSourceSchema.parse(input.project.issue)
        : undefined);
    dependencies.runtime.withHost(openkals);
    const persistence =
      dependencies.persistence === undefined ? fileLaunchPersistence : dependencies.persistence;
    if (!persistence) {
      await (dependencies.writeTemplate ?? writePendingFactoryTemplate)(
        prepared.cwd,
        input.template,
      );
      snapshot = await dependencies.runtime.start({
        ...(options.gamePlanSource ? { gamePlanSource: options.gamePlanSource } : {}),
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        goal: launchGoal(input),
        ...(reviewSource ? { reviewSource } : {}),
        ...(prepared.ownership ? { reviewWorkspaceOwnership: prepared.ownership } : {}),
        packId,
        attachments: options.attachments,
        ...(options.hostBrowserEvidence
          ? { hostBrowserEvidence: options.hostBrowserEvidence }
          : {}),
        ...(options.executionStrategy ? { executionStrategy: options.executionStrategy } : {}),
        modelEffort: options.modelEffort ?? "default",
        ...(options.providerSelection
          ? { expectedProviderSelection: options.providerSelection }
          : {}),
      });
    } else {
      const logicalKey = executionFingerprint(
        input,
        options.attachments ?? [],
        options.approvedIntent,
        options.executionStrategy,
        options.hostBrowserEvidence,
        options.gamePlanSource,
        options.modelEffort,
        options.providerSelection,
      );
      const fingerprint = verifiedPullRequest
        ? createHash("sha256")
            .update(JSON.stringify({ logicalKey, verifiedPullRequest }))
            .digest("hex")
        : logicalKey;
      if (persistence.acquireLock) {
        releaseLaunchLocks.push(
          await persistence.acquireLock(prepared.cwd, `request:${input.requestId}`),
        );
        releaseLaunchLocks.push(
          await persistence.acquireLock(prepared.cwd, `launch:${logicalKey}`),
        );
      }
      await persistence.bindRequest?.(prepared.cwd, input.requestId, fingerprint);
      let checkpoint = await persistence.load(prepared.cwd, logicalKey);
      if (checkpoint && checkpoint.fingerprint !== fingerprint) {
        throw new FactoryServiceError(
          "request_conflict",
          "That launch request id is already attached to different inputs.",
        );
      }
      if (!checkpoint) {
        checkpoint = {
          schemaVersion: 1,
          requestId: input.requestId,
          fingerprint,
          ...(fingerprint !== logicalKey ? { logicalKey } : {}),
          baselineFactoryIds: (
            await dependencies.runtime.preflight({
              cwd: prepared.cwd,
              workspaceId: prepared.workspaceId,
            })
          ).factoryIds,
          factoryId: null,
        };
        await persistence.save(prepared.cwd, checkpoint);
      }
      durableBaseline = true;
      const activeCheckpoint = checkpoint;
      if (activeCheckpoint.factoryId) {
        const persistedSnapshot = await dependencies.runtime.snapshot({
          cwd: prepared.cwd,
          workspaceId: prepared.workspaceId,
          factoryId: activeCheckpoint.factoryId,
        });
        if (persistedSnapshot.launchFingerprint !== fingerprint) {
          throw new FactoryServiceError(
            "launch_state_conflict",
            "This launch checkpoint no longer identifies its Factory. Open the prepared workspace to recover it.",
          );
        }
        snapshot = persistedSnapshot;
      } else {
        const preparedCwd = prepared.cwd;
        const preparedWorkspaceId = prepared.workspaceId;
        const currentIds = (
          await dependencies.runtime.preflight({
            cwd: prepared.cwd,
            workspaceId: prepared.workspaceId,
          })
        ).factoryIds;
        const createdIds = currentIds.filter(
          (id) => !activeCheckpoint.baselineFactoryIds.includes(id),
        );
        const matchingSnapshots = (
          await Promise.all(
            createdIds.map((factoryId) =>
              dependencies.runtime.snapshot({
                cwd: preparedCwd,
                workspaceId: preparedWorkspaceId,
                factoryId,
              }),
            ),
          )
        ).filter((candidate) => candidate.launchFingerprint === fingerprint);
        if (matchingSnapshots.length > 1) {
          throw new FactoryServiceError(
            "launch_state_ambiguous",
            "More than one Factory claims this interrupted launch. Open the workspace to choose one.",
          );
        }
        if (matchingSnapshots[0]) {
          snapshot = matchingSnapshots[0];
        } else {
          await (dependencies.writeTemplate ?? writePendingFactoryTemplate)(
            prepared.cwd,
            input.template,
          );
          snapshot = await dependencies.runtime.start({
            ...(options.gamePlanSource ? { gamePlanSource: options.gamePlanSource } : {}),
            cwd: prepared.cwd,
            workspaceId: prepared.workspaceId,
            launchFingerprint: fingerprint,
            goal: launchGoal(input),
            ...(reviewSource ? { reviewSource } : {}),
            ...(prepared.ownership ? { reviewWorkspaceOwnership: prepared.ownership } : {}),
            packId,
            attachments: options.attachments,
            ...(options.hostBrowserEvidence
              ? { hostBrowserEvidence: options.hostBrowserEvidence }
              : {}),
            ...(options.executionStrategy ? { executionStrategy: options.executionStrategy } : {}),
            modelEffort: options.modelEffort ?? "default",
            ...(options.providerSelection
              ? { expectedProviderSelection: options.providerSelection }
              : {}),
          });
        }
        checkpoint = { ...activeCheckpoint, factoryId: snapshot.factoryId };
        await persistence.save(prepared.cwd, checkpoint);
      }
    }
    if (
      (packId === "app-maker-checker.v1" ||
        packId === "pull-request-shaped.v1" ||
        options.hostBrowserEvidence === "required") &&
      options.approvedIntent
    ) {
      await (dependencies.pinIntent ?? pinApprovedIntent)({
        cwd: prepared.cwd,
        factoryId: snapshot.factoryId,
        intent: options.approvedIntent.intent,
        digest: options.approvedIntent.digest,
      });
    }
    if (snapshot.pendingDecision?.id === "accept_plan") {
      snapshot = await dependencies.runtime.command({
        cwd: prepared.cwd,
        workspaceId: prepared.workspaceId,
        factoryId: snapshot.factoryId,
        command: {
          id: `launch:${input.requestId}:accept`,
          expectedRevision: snapshot.revision,
          kind: "accept_plan",
        },
      });
    }
    return {
      result: {
        ok: true,
        code: null,
        message: null,
        workspaceId: prepared.workspaceId,
        cwd: prepared.cwd,
        name: prepared.name,
        snapshot,
      },
      prepared,
      retryable: false,
    };
  } catch (error) {
    return {
      result: failedResult(error, prepared, snapshot),
      prepared,
      // A durable baseline makes the retry scan authoritative even if saving
      // factoryId or the final accept response failed after Factory creation.
      retryable: prepared === null || durableBaseline,
    };
  } finally {
    for (const release of releaseLaunchLocks.reverse()) await release().catch(() => undefined);
  }
}

function intakeRequired(): FactoryServiceError {
  return new FactoryServiceError(
    "intake_required",
    "Pull request runs start from the Factory planning conversation. Open the planning panel, review the brief and team, and start the pull request from there; this workspace is unchanged.",
  );
}

function approvedIntentRequired(): FactoryServiceError {
  return new FactoryServiceError(
    "approved_intent_required",
    "This Factory run requires a reviewed planning conversation. Return to intake, review the brief and team, and start a new run; existing files are unchanged.",
  );
}

function requiredHostBrowserIntentRequired(): FactoryServiceError {
  return new FactoryServiceError(
    "approved_intent_required",
    "Required host browser evidence needs a reviewed intent. Return to New Factory, review the brief, and start a new run; existing files are unchanged.",
  );
}

export function validateLaunch(input: FactoryLaunchInput): string {
  const validation = validateFactoryTemplate(input.template);
  const packId = resolvedPackIdForTemplate(input.template);
  const firstError = validation.issues.find((issue) => issue.severity === "error");
  if (!validation.runnable || !packId) {
    throw new FactoryServiceError(
      firstError?.code ?? "template_not_runnable",
      firstError?.message ?? "This Factory template cannot run yet.",
    );
  }
  const expectedTarget =
    input.project.kind === "new"
      ? "new_workspace"
      : input.project.kind === "existing"
        ? "existing_workspace"
        : "pull_request";
  if (input.template.target !== expectedTarget) {
    throw new FactoryServiceError(
      "template_target_mismatch",
      `${input.template.name} cannot launch against this project target.`,
    );
  }
  return packId;
}

export async function prepareLaunchWorkspace(
  input: FactoryLaunchInput,
  openkals: openKalsApi,
  dependencies: Pick<
    FactoryLaunchDependencies,
    | "prepareNew"
    | "prepareExisting"
    | "prepareRequirement"
    | "preparePullRequest"
    | "prepareOwnedReview"
    | "prepareReservedPr"
  >,
  expectedBaseCommit?: string,
): Promise<PreparedFactoryWorkspace> {
  const isReviewReady = isPullRequestPackId(resolvedPackIdForTemplate(input.template) ?? "");
  const allocationFingerprint = isReviewReady
    ? createHash("sha256").update(JSON.stringify(input)).digest("hex")
    : inputFingerprint(input);
  const stableRequestId = `factory-launch-${allocationFingerprint.slice(0, 24)}`;
  if (input.project.kind === "new") {
    const workspace = await (dependencies.prepareNew ?? prepareNamedFactoryWorkspace)({
      openkals,
      parentDirectory: input.project.parentDirectory,
      name: input.project.name,
      title: input.title,
      requestId: stableRequestId,
    });
    if (!isPullRequestPackId(resolvedPackIdForTemplate(input.template) ?? "")) return workspace;
    return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewWorkspace)({
      host: openkals,
      sourceCwd: workspace.cwd,
      title: input.title ?? input.project.name,
      requestId: `${stableRequestId}:review`,
    });
  }
  if (input.project.kind === "existing") {
    const prepareExisting = dependencies.prepareExisting ?? prepareExistingFactoryWorkspace;
    if (isPullRequestPackId(resolvedPackIdForTemplate(input.template) ?? "")) {
      return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewOfExistingFolder)({
        host: openkals,
        sourceCwd: input.project.cwd,
        projectId: input.project.projectId,
        title: input.title ?? "Factory change",
        requestId: `${stableRequestId}:workspace`,
      });
    }
    return await prepareExisting({
      openkals,
      cwd: input.project.cwd,
      projectId: input.project.projectId,
      title: input.title,
      requestId: `${stableRequestId}:workspace`,
    });
  }
  if (!expectedBaseCommit)
    throw new FactoryServiceError(
      "intake_pr_review_required",
      "Review the PR in the planning conversation before starting its Factory.",
    );
  const selectedPr = input.project;
  const prWorkspace = await (dependencies.prepareReservedPr ?? prepareReservedPrCheckout)({
    repositoryCwd: input.project.cwd,
    requestId: stableRequestId,
    prNumber: input.project.pullRequest.number,
    expectedBaseCommit,
    projectId: input.project.projectId,
    host: openkals,
    create: () =>
      (dependencies.preparePullRequest ?? prepareFactoryPrWorkspace)({
        openkals,
        project: { projectId: selectedPr.projectId, cwd: selectedPr.cwd },
        prUrl: selectedPr.pullRequest.url,
        prNumber: selectedPr.pullRequest.number,
        title: input.title ?? selectedPr.pullRequest.title,
        entropy: stableEntropy(allocationFingerprint),
        requestId: stableRequestId,
      }),
  });
  return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewWorkspace)({
    host: openkals,
    sourceCwd: prWorkspace.cwd,
    projectId: input.project.projectId,
    title: input.title ?? input.project.pullRequest.title,
    requestId: `${stableRequestId}:review`,
    expectedBaseCommit,
  });
}

/**
 * A review run on an existing folder works in a Factory-owned worktree of it.
 * The worktree needs a commit to branch from, so a folder without Git, or
 * with Git and no HEAD yet, gets Git opened first, as every other existing
 * folder does.
 */
async function prepareOwnedReviewOfExistingFolder(
  input: Parameters<typeof prepareOwnedReviewWorkspace>[0],
): ReturnType<typeof prepareOwnedReviewWorkspace> {
  await ensureFactoryGitForExistingFolder(path.resolve(input.sourceCwd));
  return await prepareOwnedReviewWorkspace(input);
}

/** Prepare only the user-selected project; requirements and execution stay in intake. */
export async function prepareFactoryIntakeWorkspace(
  input: FactoryIntakeWorkspaceInput,
  openkals: openKalsApi,
  dependencies: Pick<
    FactoryLaunchDependencies,
    | "prepareNew"
    | "prepareExisting"
    | "preparePullRequest"
    | "prepareOwnedReview"
    | "prepareReservedPr"
  >,
): Promise<PreparedFactoryWorkspace> {
  const logicalInput = {
    ...(input.project.kind !== "new" || input.reviewReady ? { requestId: input.requestId } : {}),
    ...(input.title ? { title: input.title } : {}),
    project: input.project,
  };
  const stableRequestId = `factory-intake-${createHash("sha256")
    .update(JSON.stringify(logicalInput))
    .digest("hex")
    .slice(0, 24)}`;
  if (input.project.kind === "new") {
    const workspace = await (dependencies.prepareNew ?? prepareNamedFactoryWorkspace)({
      openkals,
      parentDirectory: input.project.parentDirectory,
      name: input.project.name,
      title: input.title,
      requestId: stableRequestId,
    });
    if (!input.reviewReady) return workspace;
    return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewWorkspace)({
      host: openkals,
      sourceCwd: workspace.cwd,
      title: input.title ?? input.project.name,
      requestId: `${stableRequestId}:review`,
    });
  }
  if (input.project.kind === "pull_request") {
    if (!input.expectedBaseCommit)
      throw new FactoryServiceError(
        "intake_pr_review_required",
        "Factory needs the verified PR head before preparing its worktree.",
      );
    const selectedPr = input.project;
    const prWorkspace = await (dependencies.prepareReservedPr ?? prepareReservedPrCheckout)({
      repositoryCwd: input.project.cwd,
      requestId: stableRequestId,
      prNumber: input.project.pullRequest.number,
      expectedBaseCommit: input.expectedBaseCommit,
      projectId: input.project.projectId,
      host: openkals,
      create: () =>
        (dependencies.preparePullRequest ?? prepareFactoryPrWorkspace)({
          openkals,
          project: { projectId: selectedPr.projectId, cwd: selectedPr.cwd },
          prUrl: selectedPr.pullRequest.url,
          prNumber: selectedPr.pullRequest.number,
          title: input.title ?? selectedPr.pullRequest.title,
          entropy: stableEntropy(input.requestId),
          requestId: stableRequestId,
        }),
    });
    return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewWorkspace)({
      host: openkals,
      sourceCwd: prWorkspace.cwd,
      projectId: input.project.projectId,
      title: input.title ?? input.project.pullRequest.title,
      requestId: `${stableRequestId}:review`,
      ...(input.expectedBaseCommit ? { expectedBaseCommit: input.expectedBaseCommit } : {}),
    });
  }
  if (!input.reviewReady)
    return await (dependencies.prepareExisting ?? prepareExistingFactoryWorkspace)({
      openkals,
      cwd: input.project.cwd,
      projectId: input.project.projectId,
      title: input.title,
      requestId: `${stableRequestId}:workspace`,
    });
  return await (dependencies.prepareOwnedReview ?? prepareOwnedReviewOfExistingFolder)({
    host: openkals,
    sourceCwd: input.project.cwd,
    projectId: input.project.projectId,
    title: input.title ?? "Factory project",
    requestId: `${stableRequestId}:workspace`,
  });
}

function launchGoal(input: FactoryLaunchInput): string {
  if (input.project.kind !== "pull_request") return input.goal;
  if (input.goal.includes(input.project.pullRequest.url)) return input.goal;
  return `${input.goal}\n\nPull request: ${input.project.pullRequest.url}`;
}

function inputFingerprint(input: FactoryLaunchInput): string {
  const { requestId: _requestId, modelEffort, ...logicalInput } = input;
  if (modelEffort && modelEffort !== "default") {
    return createHash("sha256")
      .update(JSON.stringify({ ...logicalInput, modelEffort }))
      .digest("hex");
  }
  return createHash("sha256").update(JSON.stringify(logicalInput)).digest("hex");
}

function inputForIdentity(
  input: FactoryLaunchInput,
  modelEffort: FactoryModelEffort,
): Omit<FactoryLaunchInput, "modelEffort"> & { modelEffort?: FactoryModelEffort } {
  const { modelEffort: _inputEffort, ...legacyInput } = input;
  return modelEffort === "default" ? legacyInput : { ...legacyInput, modelEffort };
}

function executionFingerprint(
  input: FactoryLaunchInput,
  attachments: readonly FactoryStartAttachment[],
  approvedIntent?: FactoryLaunchOptions["approvedIntent"],
  executionStrategy?: FactoryLaunchOptions["executionStrategy"],
  hostBrowserEvidence?: FactoryLaunchOptions["hostBrowserEvidence"],
  gamePlanSource?: GamePlanPublication,
  modelEffort?: FactoryLaunchOptions["modelEffort"],
  providerSelection?: FactoryLaunchOptions["providerSelection"],
): string {
  const identityInput = inputForIdentity(input, modelEffort ?? "default");
  return createHash("sha256")
    .update(
      JSON.stringify({
        input: { ...identityInput, requestId: undefined },
        attachments,
        approvedIntent: approvedIntent ?? null,
        executionStrategy: executionStrategy ?? null,
        ...(hostBrowserEvidence ? { hostBrowserEvidence } : {}),
        ...(gamePlanSource ? { gamePlanSource } : {}),
        ...((modelEffort ?? "default") === "default" ? {} : { modelEffort }),
        ...(providerSelection ? { providerSelection } : {}),
      }),
    )
    .digest("hex");
}

export const fileLaunchPersistence: FactoryLaunchPersistence = {
  async bindRequest(cwd, requestId, fingerprint) {
    const file = `${await launchCheckpointPath(cwd, `request:${requestId}`)}.request`;
    await mkdir(path.dirname(file), { recursive: true });
    try {
      const handle = await open(file, "wx", 0o600);
      try {
        await handle.writeFile(`${fingerprint}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncLaunchDirectory(path.dirname(file));
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
      const existing = await readFile(file, "utf8");
      if (existing !== `${fingerprint}\n`) {
        throw new FactoryServiceError(
          "request_conflict",
          "That launch request id is already attached to different inputs or PR evidence.",
        );
      }
    }
  },
  async acquireLock(cwd, logicalKey) {
    const file = await launchCheckpointPath(cwd, logicalKey);
    await mkdir(path.dirname(file), { recursive: true });
    const lock = `${file}.lock`;
    try {
      await mkdir(lock);
      await syncLaunchDirectory(path.dirname(lock));
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EEXIST"
      ) {
        throw new FactoryServiceError(
          "launch_in_progress",
          "Another launch or an interrupted launch owns this Factory request. Wait for an active launch to finish; if it was interrupted, contact support for recovery before retrying.",
        );
      }
      throw error;
    }
    return async () => {
      await rmdir(lock);
      await syncLaunchDirectory(path.dirname(lock));
    };
  },
  async load(cwd, key) {
    const file = await launchCheckpointPath(cwd, key);
    try {
      return parseLaunchCheckpoint(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if (isMissingFile(error)) return null;
      if (error instanceof FactoryServiceError) throw error;
      throw new FactoryServiceError(
        "launch_state_corrupt",
        "This launch checkpoint is unreadable. Open the prepared workspace to recover it.",
      );
    }
  },
  async save(cwd, checkpoint) {
    const file = await launchCheckpointPath(cwd, checkpoint.logicalKey ?? checkpoint.fingerprint);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(checkpoint)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
    await syncLaunchDirectory(path.dirname(file));
  },
};

async function launchCheckpointPath(cwd: string, logicalKey: string): Promise<string> {
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const id = createHash("sha256").update(logicalKey).digest("hex");
  return path.join(gitCommonDir, "openkals", "launches", `${id}.json`);
}

async function syncLaunchDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function parseLaunchCheckpoint(value: unknown): FactoryLaunchCheckpoint {
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("requestId" in value) ||
    typeof value.requestId !== "string" ||
    !("fingerprint" in value) ||
    typeof value.fingerprint !== "string" ||
    !("baselineFactoryIds" in value) ||
    !Array.isArray(value.baselineFactoryIds) ||
    !value.baselineFactoryIds.every((id) => typeof id === "string") ||
    !("factoryId" in value) ||
    (value.factoryId !== null && typeof value.factoryId !== "string")
  ) {
    throw new FactoryServiceError(
      "launch_state_corrupt",
      "This launch checkpoint is unreadable. Open the prepared workspace to recover it.",
    );
  }
  return value as FactoryLaunchCheckpoint;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function stableEntropy(requestId: string): string {
  let hash = 2166136261;
  for (const character of requestId) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 8);
}

function failedResult(
  error: unknown,
  prepared: PreparedFactoryWorkspace | null = null,
  snapshot: FactoryLaunchResult["snapshot"] = null,
): FactoryLaunchResult {
  const wrapped = wrapServiceError(error);
  return {
    ok: false,
    code: wrapped.code,
    message: wrapped.message,
    workspaceId: prepared?.workspaceId ?? null,
    cwd: prepared?.cwd ?? null,
    name: prepared?.name ?? null,
    snapshot,
  };
}
