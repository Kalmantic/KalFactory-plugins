import { bindingIndependenceClass } from "./harness/provider-binding-identity.shared";
import type {
  FactoryAssemblyV1,
  FactoryCommand,
  FactoryPlan,
  FactoryStatus,
} from "./contracts.shared";
import { FactoryAssemblySchema, FactoryCommandSchema, FactoryPlanSchema } from "./contracts.shared";
import {
  GamePlanPublicationSchema,
  type GamePlanPublication,
} from "./knowledge/game-plan-publication.shared";
import { formTeam, type HealthyBinding } from "./formation/form-team.shared";
import type { FactoryId, ProviderModelRef } from "./ids.shared";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import {
  authorizeAssurance,
  authorizeLimits,
  authorizePackGateReachability,
  authorizePlan,
  authorizeStationAuthority,
  authorizeStationGraph,
  assertCommandRevision,
  assertPolicy,
} from "./policy/factory-policy.shared";
import { FactoryPolicyError } from "./policy/factory-policy.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, open, readdir, realpath, rmdir } from "node:fs/promises";
import path from "node:path";
import {
  acquireLease,
  appendEvent,
  assertWriter,
  ensureFactoryDirs,
  listFactoryIds,
  listQuarantinedFactories,
  loadFactory,
  quarantineFactory,
  readFactoryRunMetadata,
  replayEvents,
  restoreQuarantinedFactory,
  withChecksum,
  writeFactoryRunMetadata,
  writeSnapshotAtomic,
} from "./recovery/local-fs.server";
import { LedgerError } from "./recovery/local-fs.server";
import { factoryRoot } from "./recovery/git-common-dir.server";
import { stableStringify } from "./recovery/checksum.shared";
import type {
  FactoryDamagedHistorySummary,
  FactoryQuarantineReceipt,
  FactorySavedRunSummary,
  LedgerSnapshot,
  LinkedReviewReservation,
  PreflightResult,
} from "./recovery/ledger-state.shared";
import { projectFloorSnapshot } from "./projections/project-floor.shared";
import {
  builderNodes,
  customDependenciesByStation,
  graphFromState,
  normalizeCustomEdges,
  planFingerprint,
  withoutSystemEdges,
  type FactoryBuilderEdge,
  type FactoryBuilderState,
} from "./builder/graph.shared";
import {
  activeBuilderCommandId,
  loadActiveBuilderGraph,
  writeBuilderGraph,
} from "./builder/graph-io.server";
import { compileStationGraph } from "./engine/compile-graph.shared";
import {
  loadApprovedIntent,
  pinApprovedIntentRecord,
  type ApprovedIntentV1,
} from "./execution/approved-intent.server";
import type { FactoryTemplateV1 } from "./templates/template.shared";
import {
  FactoryTemplateSnapshotError,
  loadFactoryTemplateSnapshot,
  writeFactoryTemplateSnapshot,
} from "./templates/snapshot.server";
import { compileFactoryTemplate, FactoryTemplateCompileError } from "./templates/compiler.server";
import { GitArtifactError } from "./execution/git-artifact.server";
import { FactoryTemplateStoreError } from "./templates/store.server";
import type { RolePromptSnapshot } from "./role-prompts/contracts.shared";
import { applyRolePromptsToPlan } from "./templates/role-prompts.shared";
import {
  createFactoryReviewBranch,
  reviewReadyBranch,
  type ReviewSource,
} from "./recovery/review-branch.shared";
import type { OwnedReviewWorkspaceOwnership } from "./recovery/owned-review-workspace.shared";
import {
  verifyDirectPromotion,
  verifyOwnedReviewWorkspace,
} from "./recovery/owned-review-workspace.server";
import {
  createFactoryRunContract,
  factoryRunContractDigest,
  sha256,
} from "./execution/run-contract.shared";
import { writeFactoryRunContract } from "./execution/run-contract.server";
import { isPullRequestPackId } from "./packs/pack.shared";

export class FactoryServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FactoryServiceError";
    this.code = code;
  }
}

function linkedCommandDigest(command: FactoryCommand): string {
  const normalized = JSON.parse(JSON.stringify(FactoryCommandSchema.parse(command)));
  return createHash("sha256").update(stableStringify(normalized)).digest("hex");
}

export interface FactoryService {
  start(input: StartFactoryInput): Promise<FactorySnapshot>;
  startLinked(
    fromFactoryId: FactoryId,
    command?: FactoryCommand,
    trustedGoalOverride?: string,
    reviewTarget?: {
      cwd: string;
      workspaceId: string;
      projectId: string;
      ownership: OwnedReviewWorkspaceOwnership;
    },
  ): Promise<FactorySnapshot>;
  reserveLinkedReview(
    fromFactoryId: FactoryId,
    command: FactoryCommand,
    projectId: string,
    trustedGoalOverride?: string,
  ): Promise<LinkedReviewReservation>;
  snapshot(factoryId: FactoryId): Promise<FactorySnapshot>;
  command(factoryId: FactoryId, command: FactoryCommand): Promise<FactorySnapshot>;
  preflight(
    workspaceId?: string,
    cwd?: string,
  ): Promise<
    PreflightResult & {
      unboundFactories?: FactoryWorkspaceSummary[];
      damagedFactories?: FactoryDamagedHistorySummary[];
      cleanupCandidateIds?: FactoryId[];
      primaryFactoryId?: FactoryId;
      savedRuns?: FactorySavedRunSummary[];
      quarantinedRuns?: FactoryQuarantineReceipt[];
    }
  >;
  cleanupSavedRuns(input: {
    workspaceId: string;
    cwd: string;
    runs: Array<{ factoryId: FactoryId; expectedRevision: number }>;
  }): Promise<FactoryQuarantineReceipt[]>;
  restoreSavedRun(input: {
    workspaceId: string;
    quarantineId: string;
    expectedRevision: number;
  }): Promise<FactoryQuarantineReceipt>;
  updateStatus(factoryId: FactoryId, status: FactoryStatus, kind: string): Promise<FactorySnapshot>;
  recordReviewPromotion(factoryId: FactoryId, branch: string, commit: string): Promise<void>;
  updateRecoveryTier(
    factoryId: FactoryId,
    recoveryTier: LedgerSnapshot["recoveryTier"],
  ): Promise<FactorySnapshot>;
  ledger(factoryId: FactoryId): Promise<LedgerSnapshot>;
  bindExecutionWorkspace(
    factoryId: FactoryId,
    workspaceId: string,
    expectedRevision?: number,
  ): Promise<void>;
  builder(input: { factoryId: FactoryId }): Promise<FactoryBuilderResult>;
  saveBuilder(input: SaveFactoryBuilderInput): Promise<FactoryBuilderResult>;
  shutdown(): Promise<void>;
}

export interface FactoryWorkspaceSummary {
  factoryId: FactoryId;
  status: FactoryStatus;
  goal: string;
  revision: number;
}

export interface FactoryBuilderResult {
  snapshot: FactorySnapshot;
  editable: boolean;
  state: FactoryBuilderState | null;
  diagnostic: { code: string; message: string } | null;
}

export interface SaveFactoryBuilderInput {
  factoryId: FactoryId;
  commandId: string;
  expectedRevision: number;
  planFingerprint: string;
  customEdges: FactoryBuilderEdge[];
}

export interface StartFactoryInput {
  gamePlanSource?: GamePlanPublication;
  rolePromptSnapshot?: RolePromptSnapshot;
  goal: string;
  reviewSource?: ReviewSource;
  reviewWorkspaceOwnership?: OwnedReviewWorkspaceOwnership;
  launchFingerprint?: string;
  cwd: string;
  workspaceId?: string;
  packId: string;
  assembly: FactoryAssemblyV1;
  bindings: HealthyBinding[];
  planOverride?: FactoryPlan;
  template?: FactoryTemplateV1;
  preferredCheckerProvider?: ProviderModelRef;
  /**
   * A host is attached, so a provider that is not ready yet may still arrive.
   * The run forms and keeps its approval; the provider wait becomes a
   * recoverable state the Floor owns after approval. Without a host the user
   * has to connect one first, and the login decision is the only useful one.
   */
  mayFormWithoutProvider?: boolean;
}

export interface FactoryServiceOptions {
  gitCommonDir: string;
  holderId: string;
  cwd: string;
  now?: () => string;
  writeSnapshot?: typeof writeSnapshotAtomic;
  /** Test seam for a crash or competing reader during initial publication. */
  afterInitialLease?: (factoryId: FactoryId) => Promise<void>;
}

interface OpenFactory {
  snapshot: LedgerSnapshot;
  epoch: number;
}

export function createFactoryService(options: FactoryServiceOptions): FactoryService {
  const cache = new Map<FactoryId, OpenFactory>();
  const uncertainFactories = new Set<FactoryId>();
  const writeLocks = new Map<FactoryId, Promise<unknown>>();
  let admitting = true;

  async function withFactoryTransactionLock<T>(
    factoryId: FactoryId,
    work: () => Promise<T>,
  ): Promise<T> {
    if (!/^factory_[a-z0-9]+$/.test(factoryId))
      throw new FactoryServiceError("invalid_factory", "Invalid Factory identity.");
    const common = await realpath(options.gitCommonDir);
    let base = common;
    for (const part of ["openkals", "factory-transaction-locks"]) {
      base = path.join(base, part);
      try {
        await mkdir(base, { mode: 0o700 });
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))
          throw error;
      }
      const info = await lstat(base);
      if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(base)) !== base)
        throw new FactoryServiceError(
          "factory_transaction_unsafe",
          "Factory transaction storage is not a safe directory.",
        );
    }
    const lock = path.join(base, `${factoryId}.lock`);
    try {
      await mkdir(lock, { mode: 0o700 });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EEXIST")
        throw new FactoryServiceError(
          "factory_transaction_busy",
          "Another process or an interrupted operation owns this Factory. Wait for an active operation or contact support for recovery.",
        );
      throw error;
    }
    const syncDir = async () => {
      if (process.platform === "win32") return;
      const fd = await open(base, "r");
      try {
        await fd.sync();
      } finally {
        await fd.close();
      }
    };
    await syncDir();
    try {
      return await work();
    } finally {
      await rmdir(lock);
      await syncDir();
    }
  }

  function lockFactory<T>(factoryId: FactoryId, work: () => Promise<T>): Promise<T> {
    const previous = writeLocks.get(factoryId) ?? Promise.resolve();
    const run = () => withFactoryTransactionLock(factoryId, work);
    const next = previous.then(run, run);
    writeLocks.set(
      factoryId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  async function restore(factoryId: FactoryId): Promise<OpenFactory> {
    return lockFactory(factoryId, async () => {
      if (uncertainFactories.has(factoryId))
        throw new FactoryServiceError(
          "factory_persistence_uncertain",
          "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
        );
      const cached = cache.get(factoryId);
      if (cached) {
        return cached;
      }
      const loaded = await loadFactory(options.gitCommonDir, factoryId);
      if (loaded.health === "corrupt") {
        throw new FactoryServiceError(
          "corrupt",
          "Factory history is unprovable; start a linked Factory after confirmation",
        );
      }
      if (loaded.health === "unsupported_version") {
        throw new FactoryServiceError(
          "unsupported_pack",
          "Factory configuration version is unsupported",
        );
      }
      if (loaded.health === "incomplete" || !loaded.snapshot) {
        throw new FactoryServiceError(
          "incomplete_assembly",
          "Factory snapshot is missing or incomplete",
        );
      }
      let replayed: LedgerSnapshot;
      try {
        replayed = replayEvents(loaded.snapshot, loaded.events) ?? loaded.snapshot;
      } catch (error) {
        throw new FactoryServiceError(
          "corrupt",
          error instanceof Error ? error.message : "Replay failed",
        );
      }
      const nextEpoch = (loaded.lease?.epoch ?? 0) + 1;
      const root = await ensureFactoryDirs(options.gitCommonDir, factoryId);
      const lease = await acquireLease(root, options.holderId, nextEpoch);
      const restored = { ...replayed, epoch: lease.epoch };
      await writeSnapshotAtomic(root, restored);
      const open = { snapshot: restored, epoch: lease.epoch };
      cache.set(factoryId, open);
      return open;
    });
  }

  async function persist(
    factoryId: FactoryId,
    kind: string,
    idempotencyKey: string,
    payload: Record<string, unknown>,
    patch: (snapshot: LedgerSnapshot) => LedgerSnapshot,
  ): Promise<LedgerSnapshot> {
    if (uncertainFactories.has(factoryId))
      throw new FactoryServiceError(
        "factory_persistence_uncertain",
        "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
      );
    return lockFactory(factoryId, async () =>
      persistUnlocked(factoryId, kind, idempotencyKey, payload, patch),
    );
  }

  async function persistUnlocked(
    factoryId: FactoryId,
    kind: string,
    idempotencyKey: string,
    payload: Record<string, unknown>,
    patch: (snapshot: LedgerSnapshot) => LedgerSnapshot,
  ): Promise<LedgerSnapshot> {
    if (uncertainFactories.has(factoryId))
      throw new FactoryServiceError(
        "factory_persistence_uncertain",
        "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
      );
    const open = cache.get(factoryId);
    if (!open) {
      throw new FactoryServiceError("missing_config", `Factory ${factoryId} is not loaded`);
    }
    const root = factoryRoot(options.gitCommonDir, factoryId);
    await assertWriter(root, options.holderId, open.epoch);
    const next = patch(open.snapshot);
    const event = withChecksum({
      sequence: open.snapshot.sequence + 1,
      factoryId,
      epoch: open.epoch,
      schemaVersion: next.schemaVersion,
      idempotencyKey,
      kind,
      payload,
    });
    const written = { ...next, sequence: event.sequence, epoch: open.epoch };
    try {
      await appendEvent(root, event);
      await (options.writeSnapshot ?? writeSnapshotAtomic)(root, written);
    } catch {
      uncertainFactories.add(factoryId);
      throw new FactoryServiceError(
        "factory_persistence_uncertain",
        "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
      );
    }
    cache.set(factoryId, { snapshot: written, epoch: open.epoch });
    return written;
  }

  async function builderResult(snapshot: LedgerSnapshot): Promise<FactoryBuilderResult> {
    if (!snapshot.plan) {
      return {
        snapshot: projectFloorSnapshot(snapshot),
        editable: false,
        state: null,
        diagnostic: null,
      };
    }
    const root = factoryRoot(options.gitCommonDir, snapshot.factoryId);
    const expectedFingerprint = planFingerprint(snapshot.packDigest, snapshot.plan);
    const activeCommandId = activeBuilderCommandId(snapshot.commandIds);
    let diagnostic: FactoryBuilderResult["diagnostic"] = null;
    let graph;
    try {
      graph = await loadActiveBuilderGraph(root, snapshot.commandIds);
    } catch (error) {
      diagnostic = {
        code: "builder_graph_corrupt",
        message:
          error instanceof Error
            ? `The saved workflow graph is unreadable: ${error.message}`
            : "The saved workflow graph is unreadable.",
      };
    }
    if (!diagnostic && activeCommandId && !graph) {
      diagnostic = {
        code: "builder_graph_missing",
        message: "The saved workflow graph is missing. Save this workflow to repair it.",
      };
    }
    if (
      graph &&
      (graph.factoryId !== snapshot.factoryId || graph.planFingerprint !== expectedFingerprint)
    ) {
      diagnostic = {
        code: "builder_graph_stale",
        message: "The saved workflow no longer matches the Factory plan. Review and save it again.",
      };
      graph = null;
    }
    const systemEdges = compileStationGraph(snapshot.plan.stations).flatMap((station) =>
      station.dependsOn.map((from) => ({ from, to: station.id })),
    );
    let customEdges: FactoryBuilderEdge[] = [];
    if (graph) {
      try {
        customEdges = withoutSystemEdges(
          normalizeCustomEdges(builderNodes(snapshot.plan), graph.customEdges),
          systemEdges,
        );
      } catch (error) {
        diagnostic = {
          code: "builder_graph_invalid",
          message: error instanceof Error ? error.message : "The saved workflow graph is invalid.",
        };
        customEdges = [];
      }
    }
    const customDependencies = customDependenciesByStation(customEdges);
    try {
      compileStationGraph(snapshot.plan.stations, {
        customDependenciesByStation: customDependencies,
      });
    } catch (error) {
      diagnostic = {
        code: "builder_graph_invalid",
        message: error instanceof Error ? error.message : "The saved workflow graph is invalid.",
      };
      customEdges = [];
    }
    return {
      snapshot: projectFloorSnapshot(
        snapshot,
        diagnostic ? { error: diagnostic.message } : {},
        customDependenciesByStation(customEdges),
      ),
      editable: snapshot.status === "forming",
      state: {
        schemaVersion: 1,
        factoryId: snapshot.factoryId,
        planFingerprint: expectedFingerprint,
        nodes: builderNodes(snapshot.plan),
        systemEdges,
        customEdges,
      },
      diagnostic,
    };
  }

  async function createStartedFactory(input: {
    gamePlanSource?: GamePlanPublication;
    rolePromptSnapshot?: RolePromptSnapshot;
    goal: string;
    reviewSource?: ReviewSource;
    reviewWorkspaceOwnership?: OwnedReviewWorkspaceOwnership;
    launchFingerprint?: string;
    cwd: string;
    workspaceId?: string;
    packId: string;
    assembly: FactoryAssemblyV1;
    bindings: HealthyBinding[];
    mayFormWithoutProvider?: boolean;
    planOverride?: FactoryPlan;
    template?: FactoryTemplateV1;
    linkedFromFactoryId: FactoryId | null;
    factoryId?: FactoryId;
    preferredCheckerProvider?: ProviderModelRef;
  }): Promise<FactorySnapshot> {
    if (!admitting) {
      throw new FactoryServiceError("shutdown", "Factory service is not admitting work");
    }
    const assembled = FactoryAssemblySchema.safeParse(input.assembly);
    if (!assembled.success) {
      throw new FactoryServiceError("incomplete_assembly", "Assembly is incomplete");
    }
    let pack;
    try {
      pack = await loadPackFromDir(bundledPackRoot(input.packId));
    } catch {
      throw new FactoryServiceError("unsupported_pack", `Unsupported pack ${input.packId}`);
    }
    if (assembled.data.pack !== pack.pack.id) {
      throw new FactoryServiceError(
        "unsupported_pack",
        "Assembly pack does not match the loaded pack",
      );
    }
    if (assembled.data.packDigest !== pack.digest) {
      throw new FactoryServiceError(
        "unsupported_pack",
        "Assembly pack digest does not match the loaded pack",
      );
    }
    const formed = formTeam({
      pack: pack.pack,
      assembly: assembled.data,
      bindings: input.bindings,
      preferredCheckerProvider: input.preferredCheckerProvider,
    });
    const basePlan = input.planOverride ? FactoryPlanSchema.parse(input.planOverride) : formed.plan;
    const rolePlan = input.rolePromptSnapshot
      ? applyRolePromptsToPlan(basePlan, input.rolePromptSnapshot)
      : basePlan;
    // Only the trusted Start commissioning seam owns source identity. In particular,
    // a reused/model-authored plan cannot carry another run's approval into a new run.
    const plan = { ...rolePlan };
    delete plan.gamePlanSource;
    if (input.gamePlanSource)
      plan.gamePlanSource = GamePlanPublicationSchema.parse(input.gamePlanSource);
    if (plan.stations.length > 0 && plan.resolvedAssurance !== "waiting_for_provider") {
      assertPolicy(authorizePlan(pack.pack, assembled.data, plan));
      assertPolicy(authorizeStationAuthority(pack.pack, plan));
      assertPolicy(authorizeLimits(assembled.data, plan));
      assertPolicy(authorizeAssurance(assembled.data, plan));
      assertPolicy(authorizeStationGraph(plan));
      assertPolicy(authorizePackGateReachability(pack.pack, plan));
    }
    const factoryId = input.factoryId ?? createFactoryId();
    return await lockFactory(factoryId, async () => {
      const root = await ensureFactoryDirs(options.gitCommonDir, factoryId);
      await writeFactoryRunMetadata(root, factoryId, options.now?.() ?? new Date().toISOString());
      const lease = await acquireLease(root, options.holderId, 1);
      await options.afterInitialLease?.(factoryId);
      if (input.template) {
        await writeFactoryTemplateSnapshot({
          gitCommonDir: options.gitCommonDir,
          factoryId,
          template: input.template,
        });
      }
      // A run that has not been approved has not started. A provider that is
      // not ready yet is a recoverable condition the Floor surfaces after
      // approval, not a reason to withhold the approval itself. Without a host
      // there is nothing to wait for, so the login decision stands.
      const status: FactoryStatus =
        plan.resolvedAssurance === "waiting_for_provider" && !input.mayFormWithoutProvider
          ? "waiting_for_provider"
          : "forming";
      const snapshot: LedgerSnapshot = {
        schemaVersion: input.reviewSource || input.reviewWorkspaceOwnership ? 2 : 1,
        factoryId,
        epoch: lease.epoch,
        sequence: 0,
        revision: 1,
        status,
        goal: input.goal,
        ...(input.reviewSource
          ? { reviewBranch: createFactoryReviewBranch(factoryId, input.reviewSource) }
          : {}),
        ...(input.reviewWorkspaceOwnership
          ? { reviewWorkspaceOwnership: input.reviewWorkspaceOwnership }
          : {}),
        launchFingerprint: input.launchFingerprint,
        cwd: input.cwd,
        gitCommonDir: options.gitCommonDir,
        packId: pack.pack.id,
        packDigest: pack.digest,
        assembly: assembled.data,
        plan,
        commandIds: [],
        sourceWorkspaceId: null,
        executionWorkspaceId: input.workspaceId ?? null,
        linkedFromFactoryId: input.linkedFromFactoryId,
        recoveryTier: "local_only",
      };
      await writeSnapshotAtomic(root, snapshot);
      cache.set(factoryId, { snapshot, epoch: lease.epoch });
      const written = await persistUnlocked(
        factoryId,
        "factory_started",
        `start:${factoryId}`,
        { status, goal: input.goal, linkedFromFactoryId: input.linkedFromFactoryId },
        (current) => current,
      );
      return projectFloorSnapshot(written);
    });
  }

  async function approvedIntentForLinkedFactory(
    parent: LedgerSnapshot,
  ): Promise<ApprovedIntentV1 | null> {
    if (
      parent.packId !== "app-maker-checker.v1" &&
      parent.plan?.hostBrowserEvidence !== "required"
    ) {
      return null;
    }
    const approved = await loadApprovedIntent({
      cwd: parent.cwd,
      factoryId: parent.factoryId,
    });
    if (!approved) {
      throw new FactoryServiceError(
        "approved_intent_required",
        "This Factory requires its parent reviewed intent before starting a linked run.",
      );
    }
    return approved;
  }

  async function pinLinkedApprovedIntent(
    cwd: string,
    factoryId: FactoryId,
    approved: ApprovedIntentV1 | null,
  ): Promise<void> {
    if (!approved) {
      return;
    }
    await pinApprovedIntentRecord({
      cwd,
      factoryId,
      intent: approved.intent,
      digest: approved.digest,
    });
  }

  return {
    async start(input) {
      return createStartedFactory({ ...input, linkedFromFactoryId: null });
    },

    async reserveLinkedReview(fromFactoryId, command, projectId, trustedGoalOverride) {
      await restore(fromFactoryId);
      return await lockFactory(fromFactoryId, async () => {
        if (uncertainFactories.has(fromFactoryId))
          throw new FactoryServiceError(
            "factory_persistence_uncertain",
            "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
          );
        const current = cache.get(fromFactoryId)!;
        await assertWriter(
          factoryRoot(options.gitCommonDir, fromFactoryId),
          options.holderId,
          current.epoch,
        );
        const parent = current.snapshot;
        if (
          !isPullRequestPackId(parent.packId) ||
          !parent.reviewPromotion ||
          !parent.reviewWorkspaceOwnership
        )
          throw new FactoryServiceError(
            "review_continuation_unavailable",
            "A verified review branch and owned Factory worktree are required to continue this review.",
          );
        const childFactoryId = `factory_${createHash("sha256").update(`${fromFactoryId}:${command.id}`).digest("hex").slice(0, 24)}`;
        const goalDigest = createHash("sha256")
          .update(trustedGoalOverride ?? parent.goal)
          .digest("hex");
        const requestId = `linked-${fromFactoryId}-${createHash("sha256").update(command.id).digest("hex")}-${parent.reviewPromotion.commit}`;
        if (!projectId)
          throw new FactoryServiceError(
            "review_continuation_unverified",
            "The parent project identity is unavailable.",
          );
        const reservation: LinkedReviewReservation = {
          parentFactoryId: fromFactoryId,
          commandId: command.id,
          commandDigest: linkedCommandDigest(command),
          expectedRevision: command.expectedRevision,
          childFactoryId,
          requestId,
          projectId,
          branch: parent.reviewPromotion.branch,
          commit: parent.reviewPromotion.commit,
          goalDigest,
        };
        const existing = parent.linkedReviewReservations?.find(
          (entry) => entry.commandId === command.id,
        );
        if (existing) {
          if (stableStringify(existing) !== stableStringify(reservation))
            throw new FactoryServiceError(
              "request_conflict",
              "That continuation request is already bound to different review evidence.",
            );
          return existing;
        }
        const revision = assertCommandRevision(parent.revision, command);
        if (!revision.ok) throw new FactoryServiceError(revision.code, revision.message);
        if (parent.commandIds.includes(command.id))
          throw new FactoryServiceError(
            "request_conflict",
            "That continuation command was already used.",
          );
        await persistUnlocked(
          fromFactoryId,
          "linked_review_reserved",
          `linked_review_reserved:${command.id}`,
          reservation,
          (current) => ({
            ...current,
            schemaVersion: 2,
            linkedReviewReservations: [...(current.linkedReviewReservations ?? []), reservation],
          }),
        );
        return reservation;
      });
    },

    async startLinked(fromFactoryId, command, trustedGoalOverride, reviewTarget) {
      await restore(fromFactoryId);
      return lockFactory(fromFactoryId, async () => {
        if (uncertainFactories.has(fromFactoryId))
          throw new FactoryServiceError(
            "factory_persistence_uncertain",
            "Factory history could not be saved reliably. Restart Factory to verify and recover its journal before retrying.",
          );
        const parent = cache.get(fromFactoryId)!;
        await assertWriter(
          factoryRoot(options.gitCommonDir, fromFactoryId),
          options.holderId,
          parent.epoch,
        );
        if (isPullRequestPackId(parent.snapshot.packId) && (!command || !reviewTarget)) {
          throw new FactoryServiceError(
            "review_continuation_requires_new_workspace",
            "Start a new review run in its own Factory worktree. Continuing this run in the same checkout is not yet supported safely.",
          );
        }
        if (isPullRequestPackId(parent.snapshot.packId) && command && reviewTarget) {
          const reservation = parent.snapshot.linkedReviewReservations?.find(
            (entry) => entry.commandId === command.id,
          );
          const goalDigest = createHash("sha256")
            .update(trustedGoalOverride ?? parent.snapshot.goal)
            .digest("hex");
          const expectedChild = `factory_${createHash("sha256").update(`${fromFactoryId}:${command.id}`).digest("hex").slice(0, 24)}`;
          if (
            !reservation ||
            reservation.parentFactoryId !== fromFactoryId ||
            reservation.commandDigest !== linkedCommandDigest(command) ||
            reservation.childFactoryId !== expectedChild ||
            reservation.projectId !== reviewTarget.projectId ||
            reservation.expectedRevision !== command.expectedRevision ||
            reservation.goalDigest !== goalDigest ||
            !parent.snapshot.reviewPromotion ||
            reservation.branch !== parent.snapshot.reviewPromotion.branch ||
            reservation.commit !== parent.snapshot.reviewPromotion.commit ||
            reviewTarget.ownership.requestId !== reservation.requestId ||
            reviewTarget.ownership.baseCommit !== reservation.commit ||
            reviewTarget.ownership.gitCommonDir !== parent.snapshot.gitCommonDir ||
            reviewTarget.cwd === parent.snapshot.cwd ||
            !reviewTarget.workspaceId
          )
            throw new FactoryServiceError(
              "review_continuation_unverified",
              "The continuation does not match its saved review reservation.",
            );
          if (!parent.snapshot.reviewWorkspaceOwnership)
            throw new FactoryServiceError(
              "review_continuation_unverified",
              "The parent Factory workspace is not verified.",
            );
          await verifyOwnedReviewWorkspace({
            cwd: parent.snapshot.cwd,
            ownership: parent.snapshot.reviewWorkspaceOwnership,
          });
          await verifyOwnedReviewWorkspace({
            cwd: reviewTarget.cwd,
            ownership: reviewTarget.ownership,
          });
          await verifyDirectPromotion(parent.snapshot.cwd, parent.snapshot.reviewPromotion);
        }
        // A continuation is a new run, not replay of an old engine checkpoint.
        // Stable identity survives a lost response or a process restart after creation.
        const linkedId = command
          ? `factory_${createHash("sha256").update(`${fromFactoryId}:${command.id}`).digest("hex").slice(0, 24)}`
          : undefined;
        const existingLinked =
          linkedId && (await listFactoryIds(options.gitCommonDir)).includes(linkedId)
            ? (await restore(linkedId)).snapshot
            : null;
        if (existingLinked && existingLinked.linkedFromFactoryId !== fromFactoryId) {
          throw new FactoryServiceError(
            "request_conflict",
            "The linked Factory belongs to another parent.",
          );
        }
        if (
          existingLinked &&
          reviewTarget &&
          (existingLinked.cwd !== reviewTarget.cwd ||
            existingLinked.executionWorkspaceId !== reviewTarget.workspaceId ||
            JSON.stringify(existingLinked.reviewWorkspaceOwnership) !==
              JSON.stringify(reviewTarget.ownership))
        )
          throw new FactoryServiceError(
            "review_continuation_unverified",
            "The existing continuation belongs to a different workspace.",
          );
        const parentApprovedIntent =
          command?.kind === "review_legacy_intent"
            ? null
            : await approvedIntentForLinkedFactory(parent.snapshot);
        if (existingLinked && command && parent.snapshot.commandIds.includes(command.id)) {
          await pinLinkedApprovedIntent(
            reviewTarget?.cwd ?? parent.snapshot.cwd,
            existingLinked.factoryId,
            parentApprovedIntent,
          );
          return projectFloorSnapshot(existingLinked);
        }
        if (command && !parent.snapshot.commandIds.includes(command.id)) {
          const revision = assertCommandRevision(parent.snapshot.revision, command);
          if (!revision.ok) throw new FactoryServiceError(revision.code, revision.message);
        }
        let linked: FactorySnapshot;
        if (existingLinked) {
          linked = projectFloorSnapshot(existingLinked);
        } else {
          const pinned = await loadFactoryTemplateSnapshot({
            gitCommonDir: options.gitCommonDir,
            factoryId: fromFactoryId,
          });
          if (parent.snapshot.plan?.templateOrigin && !pinned) {
            throw new FactoryServiceError(
              "template_snapshot_missing",
              "The Factory template snapshot is missing; the linked run cannot be reproduced safely.",
            );
          }
          const pack = await loadPackFromDir(bundledPackRoot(parent.snapshot.packId));
          const assembly = { ...parent.snapshot.assembly, packDigest: pack.digest };
          const bindings = bindingsFromAssembly(assembly);
          const changedPack = parent.snapshot.packDigest !== pack.digest;
          // Recompile custom station bindings against current skills and policies. Never
          // stamp a new digest on an old execution plan and treat it as verified.
          const recompiledPlan =
            changedPack && pinned
              ? compileFactoryTemplate({
                  template: pinned.template,
                  pack: pack.pack,
                  assembly,
                  bindings,
                }).plan
              : undefined;
          const planOverride = changedPack
            ? recompiledPlan
              ? {
                  ...recompiledPlan,
                  ...(parent.snapshot.plan?.hostBrowserEvidence === "required"
                    ? { hostBrowserEvidence: "required" as const }
                    : {}),
                }
              : undefined
            : (parent.snapshot.plan ?? undefined);
          linked = await createStartedFactory({
            factoryId: linkedId,
            goal: trustedGoalOverride ?? parent.snapshot.goal,
            ...(parent.snapshot.reviewBranch
              ? { reviewSource: parent.snapshot.reviewBranch.source }
              : {}),
            ...(reviewTarget?.ownership
              ? { reviewWorkspaceOwnership: reviewTarget.ownership }
              : {}),
            cwd: reviewTarget?.cwd ?? parent.snapshot.cwd,
            packId: parent.snapshot.packId,
            assembly,
            bindings,
            planOverride,
            rolePromptSnapshot: parent.snapshot.plan?.rolePromptSnapshot,
            template: pinned?.template,
            linkedFromFactoryId: fromFactoryId,
            workspaceId:
              reviewTarget?.workspaceId ?? parent.snapshot.executionWorkspaceId ?? undefined,
          });
        }
        await pinLinkedApprovedIntent(
          reviewTarget?.cwd ?? parent.snapshot.cwd,
          linked.factoryId,
          parentApprovedIntent,
        );
        await copyDecisionFiles(options.gitCommonDir, fromFactoryId, linked.factoryId);
        if (command && !parent.snapshot.commandIds.includes(command.id)) {
          await persistUnlocked(
            fromFactoryId,
            "command_accepted",
            command.id,
            { kind: command.kind, status: parent.snapshot.status },
            (current) => ({
              ...current,
              commandIds: [...current.commandIds, command.id],
              revision: current.revision + 1,
            }),
          );
        }
        return linked;
      });
    },

    async bindExecutionWorkspace(factoryId, workspaceId, expectedRevision) {
      await restore(factoryId);
      await lockFactory(factoryId, async () => {
        const current = cache.get(factoryId)!.snapshot;
        if (current.executionWorkspaceId === workspaceId) return;
        if (current.executionWorkspaceId) {
          throw new FactoryServiceError(
            "workspace_conflict",
            "Open this Factory in its original workspace.",
          );
        }
        if (expectedRevision !== undefined && current.revision !== expectedRevision) {
          throw new FactoryServiceError(
            "stale_revision",
            `Factory revision changed from ${String(expectedRevision)} to ${String(current.revision)}. Refresh before continuing.`,
          );
        }
        await persistUnlocked(
          factoryId,
          "execution_workspace_bound",
          `workspace:${workspaceId}`,
          { executionWorkspaceId: workspaceId },
          (snapshot) => ({ ...snapshot, executionWorkspaceId: workspaceId }),
        );
      });
    },

    async snapshot(factoryId) {
      const open = await restore(factoryId);
      return (await builderResult(open.snapshot)).snapshot;
    },

    async command(factoryId, command) {
      await restore(factoryId);
      return lockFactory(factoryId, async () => {
        const open = cache.get(factoryId);
        if (!open) {
          throw new FactoryServiceError("missing_config", `Factory ${factoryId} is not loaded`);
        }
        if (
          command.kind === "upgrade_verification" &&
          open.snapshot.packId === "app-maker-checker.v1"
        ) {
          throw new FactoryServiceError(
            "trusted_verification_required",
            "Simple apps cannot use the legacy upgrade checker. Retry trusted verification when offered, or start a new reviewed run. Existing files stay unchanged.",
          );
        }
        if (open.snapshot.commandIds.includes(command.id)) {
          return (await builderResult(open.snapshot)).snapshot;
        }
        const revision = assertCommandRevision(open.snapshot.revision, command);
        if (!revision.ok) {
          throw new FactoryServiceError(revision.code, revision.message);
        }
        if (command.kind === "confirm_recovery" && command.createNewFactory) {
          throw new FactoryServiceError(
            "new_linked",
            "Create a new Factory instead of resuming unprovable history",
          );
        }
        const status: FactoryStatus =
          command.kind === "archive"
            ? "archived"
            : command.kind === "accept_plan"
              ? "running"
              : open.snapshot.status;
        let runContract: LedgerSnapshot["runContract"];
        if (command.kind === "accept_plan" && !open.snapshot.runContract) {
          if (!open.snapshot.plan) {
            throw new FactoryServiceError(
              "missing_plan",
              "No Factory plan is available to approve",
            );
          }
          const briefDigest =
            open.snapshot.plan.gamePlanSource?.approvedBriefDigest ?? sha256(open.snapshot.goal);
          const activeBuilderId = activeBuilderCommandId(open.snapshot.commandIds);
          const builderGraph = activeBuilderId
            ? await loadActiveBuilderGraph(
                factoryRoot(options.gitCommonDir, factoryId),
                open.snapshot.commandIds,
              )
            : null;
          // The builder's own edges are sealed with the approval. The approved
          // plan keeps its shape, so a checkpoint still matches its ledger.
          const customDependencies = builderGraph
            ? customDependenciesByStation(builderGraph.customEdges)
            : undefined;
          const contract = createFactoryRunContract({
            factoryId,
            revision: open.snapshot.plan.revision,
            // The approval identity, not the command id: a retried approval
            // seals the same contract, and a fenced controller never writes one.
            requestId: `run-${factoryId}-r${open.snapshot.plan.revision}`,
            briefDigest,
            goal: open.snapshot.goal,
            stations: open.snapshot.plan.stations,
            ...(customDependencies ? { customDependencies } : {}),
          });
          const root = factoryRoot(options.gitCommonDir, factoryId);
          await assertWriter(root, options.holderId, open.epoch);
          await writeFactoryRunContract({ root, contract });
          runContract = {
            contractId: contract.contractId,
            digest: factoryRunContractDigest(contract),
            briefDigest,
          };
        }
        const written = await persistUnlocked(
          factoryId,
          "command_accepted",
          command.id,
          { kind: command.kind, status, ...(runContract ? { runContract } : {}) },
          (current) => ({
            ...current,
            commandIds: [...current.commandIds, command.id],
            revision: current.revision + 1,
            status,
            ...(runContract ? { runContract } : {}),
          }),
        );
        return (await builderResult(written)).snapshot;
      });
    },

    async recordReviewPromotion(factoryId, branch, commit) {
      await restore(factoryId);
      await lockFactory(factoryId, async () => {
        const current = cache.get(factoryId)?.snapshot;
        if (!current) throw new FactoryServiceError("missing_config", "Factory is not loaded.");
        const expected = reviewReadyBranch(factoryId, current.reviewBranch);
        if (
          branch !== expected ||
          !/^[a-f0-9]{40,64}$/.test(commit) ||
          (current.reviewPromotion &&
            (current.reviewPromotion.branch !== branch ||
              current.reviewPromotion.commit !== commit))
        )
          throw new FactoryServiceError(
            "review_promotion_conflict",
            "The saved review branch does not match this promotion.",
          );
        if (current.reviewPromotion) return;
        await persistUnlocked(
          factoryId,
          "review_promoted",
          `review_promoted:${branch}:${commit}`,
          { branch, commit },
          (snapshot) => ({ ...snapshot, schemaVersion: 2, reviewPromotion: { branch, commit } }),
        );
      });
    },

    async updateStatus(factoryId, status, kind) {
      const open = await restore(factoryId);
      if (open.snapshot.status === status) {
        return projectFloorSnapshot(open.snapshot);
      }
      if (open.snapshot.status === "archived" && status !== "archived") {
        return projectFloorSnapshot(open.snapshot);
      }
      const written = await persist(
        factoryId,
        kind,
        `${kind}:${open.snapshot.revision}`,
        { status },
        (current) => ({
          ...current,
          revision: current.revision + 1,
          status,
        }),
      );
      return projectFloorSnapshot(written);
    },

    async updateRecoveryTier(factoryId, recoveryTier) {
      const open = await restore(factoryId);
      if (open.snapshot.recoveryTier === recoveryTier) {
        return projectFloorSnapshot(open.snapshot);
      }
      const written = await persist(
        factoryId,
        "recovery_tier",
        `recovery_tier:${open.snapshot.revision}`,
        { recoveryTier },
        (current) => ({
          ...current,
          recoveryTier,
        }),
      );
      return projectFloorSnapshot(written);
    },

    async ledger(factoryId) {
      const open = await restore(factoryId);
      return open.snapshot;
    },

    async builder(input) {
      const open = await restore(input.factoryId);
      return builderResult(open.snapshot);
    },

    async saveBuilder(input) {
      await restore(input.factoryId);
      return lockFactory(input.factoryId, async () => {
        const open = cache.get(input.factoryId);
        if (!open) {
          throw new FactoryServiceError(
            "missing_config",
            `Factory ${input.factoryId} is not loaded`,
          );
        }
        if (open.snapshot.commandIds.includes(input.commandId)) {
          return builderResult(open.snapshot);
        }
        if (open.snapshot.status !== "forming") {
          throw new FactoryServiceError(
            "not_editable",
            "The workflow can only be edited while forming",
          );
        }
        if (!open.snapshot.plan) {
          throw new FactoryServiceError("missing_plan", "No Factory plan is available to edit");
        }
        const revision = assertCommandRevision(open.snapshot.revision, {
          id: input.commandId,
          expectedRevision: input.expectedRevision,
          kind: "accept_plan",
        });
        if (!revision.ok) {
          throw new FactoryServiceError(revision.code, revision.message);
        }
        const expectedFingerprint = planFingerprint(open.snapshot.packDigest, open.snapshot.plan);
        if (input.planFingerprint !== expectedFingerprint) {
          throw new FactoryServiceError(
            "stale_plan",
            "The Factory plan changed; reload the workflow",
          );
        }
        const nodes = builderNodes(open.snapshot.plan);
        const systemEdges = compileStationGraph(open.snapshot.plan.stations).flatMap((station) =>
          station.dependsOn.map((from) => ({ from, to: station.id })),
        );
        const customEdges = withoutSystemEdges(
          normalizeCustomEdges(nodes, input.customEdges),
          systemEdges,
        );
        const customDependencies = customDependenciesByStation(customEdges);
        try {
          compileStationGraph(open.snapshot.plan.stations, {
            customDependenciesByStation: customDependencies,
          });
        } catch (error) {
          throw new FactoryServiceError(
            "invalid_graph",
            error instanceof Error ? error.message : "Workflow graph is invalid",
          );
        }
        const root = factoryRoot(options.gitCommonDir, input.factoryId);
        await assertWriter(root, options.holderId, open.epoch);
        await writeBuilderGraph(
          root,
          graphFromState({
            factoryId: input.factoryId,
            commandId: input.commandId,
            planFingerprint: expectedFingerprint,
            customEdges,
          }),
        );
        const written = await persistUnlocked(
          input.factoryId,
          "builder_graph_saved",
          input.commandId,
          { status: open.snapshot.status },
          (current) => ({
            ...current,
            commandIds: [...current.commandIds, input.commandId],
            revision: current.revision + 1,
          }),
        );
        return builderResult(written);
      });
    },

    async preflight(workspaceId, cwd) {
      return preflightGit(options.gitCommonDir, workspaceId, cwd ?? options.cwd);
    },

    async cleanupSavedRuns(input) {
      const requested = [
        ...new Map(input.runs.map((run) => [run.factoryId, run] as const)).values(),
      ];
      const receipts: FactoryQuarantineReceipt[] = [];
      try {
        for (const run of requested) {
          const factoryId = run.factoryId;
          const receipt = await lockFactory(factoryId, async () => {
            const preflight = await preflightGit(
              options.gitCommonDir,
              input.workspaceId,
              input.cwd,
            );
            if (!preflight.cleanupCandidateIds?.includes(factoryId)) {
              throw new FactoryServiceError(
                "saved_run_not_cleanup_candidate",
                "This saved Factory cannot be cleaned up. Keep the active/latest run and any run used as provenance.",
              );
            }
            const summary = preflight.savedRuns?.find((item) => item.factoryId === factoryId);
            if (!summary || summary.revision !== run.expectedRevision) {
              throw new FactoryServiceError(
                "stale_revision",
                "This saved Factory changed. Refresh before cleaning it up.",
              );
            }
            const quarantined = await quarantineFactory(
              options.gitCommonDir,
              factoryId,
              "saved_run_cleanup",
              {
                workspaceId: input.workspaceId,
                revision: summary.revision,
                status: summary.status,
                goal: summary.goal,
              },
            );
            cache.delete(factoryId);
            return quarantined;
          });
          receipts.push(receipt);
        }
      } catch (error) {
        try {
          for (const receipt of [...receipts].reverse()) {
            await restoreQuarantinedFactory(options.gitCommonDir, receipt.quarantineId);
          }
        } catch {
          throw new FactoryServiceError(
            "saved_run_cleanup_uncertain",
            "Saved-run cleanup could not restore every run after a storage failure. The preserved bytes remain in Factory recovery storage.",
          );
        }
        throw error;
      }
      return receipts;
    },

    async restoreSavedRun(input) {
      const receipt = (await listQuarantinedFactories(options.gitCommonDir)).find(
        (item) => item.quarantineId === input.quarantineId,
      );
      if (
        !receipt ||
        receipt.reason !== "saved_run_cleanup" ||
        receipt.workspaceId !== input.workspaceId
      ) {
        throw new FactoryServiceError(
          "saved_run_restore_unavailable",
          "This preserved Factory run is not available for this workspace.",
        );
      }
      if (receipt.revision !== input.expectedRevision) {
        throw new FactoryServiceError(
          "stale_revision",
          "This preserved Factory receipt changed. Refresh before restoring it.",
        );
      }
      await restoreQuarantinedFactory(options.gitCommonDir, receipt.quarantineId);
      return receipt;
    },

    async shutdown() {
      admitting = false;
      const factoryIds = [...cache.keys()];
      // A repository deleted under its Factories took their ledgers with it:
      // there is nothing left to save or fence, and the transaction lock cannot
      // resolve the git common dir.
      const repositoryGone = await lstat(options.gitCommonDir).then(
        () => false,
        (error: unknown) =>
          Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT"),
      );
      if (repositoryGone) {
        cache.clear();
        return;
      }
      for (const factoryId of factoryIds) {
        const root = factoryRoot(options.gitCommonDir, factoryId);
        try {
          await lockFactory(factoryId, async () => {
            const open = cache.get(factoryId);
            if (!open) {
              return;
            }
            if (uncertainFactories.has(factoryId)) {
              await acquireLease(root, `${options.holderId}-fenced`, open.epoch + 1);
              return;
            }
            await persistUnlocked(
              factoryId,
              "shutdown",
              `shutdown:${open.epoch}`,
              { status: open.snapshot.status },
              (current) => current,
            );
            const latest = cache.get(factoryId) ?? open;
            await acquireLease(root, `${options.holderId}-fenced`, latest.epoch + 1);
          });
        } catch (error) {
          if (error instanceof LedgerError && error.code === "epoch_fenced") {
            continue;
          }
          throw error;
        }
      }
      cache.clear();
    },
  };
}

function damagedResumeHealth(
  damagedFactories: FactoryDamagedHistorySummary[],
): "corrupt" | "unsupported_version" | "incomplete" | null {
  if (damagedFactories.some((item) => item.health === "corrupt")) {
    return "corrupt";
  }
  if (damagedFactories.some((item) => item.health === "unsupported_version")) {
    return "unsupported_version";
  }
  if (damagedFactories.some((item) => item.health === "incomplete")) {
    return "incomplete";
  }
  return null;
}

export async function preflightGit(
  gitCommonDir: string,
  workspaceId?: string,
  cwd?: string,
): Promise<
  PreflightResult & {
    unboundFactories?: FactoryWorkspaceSummary[];
    damagedFactories?: FactoryDamagedHistorySummary[];
    cleanupCandidateIds?: FactoryId[];
    primaryFactoryId?: FactoryId;
    savedRuns?: FactorySavedRunSummary[];
    quarantinedRuns?: FactoryQuarantineReceipt[];
  }
> {
  const ids = await listFactoryIds(gitCommonDir);
  const quarantinedRuns = (await listQuarantinedFactories(gitCommonDir)).filter(
    (receipt) =>
      receipt.reason === "saved_run_cleanup" &&
      (workspaceId === undefined || receipt.workspaceId === workspaceId),
  );
  const preservedRuns = quarantinedRuns.length > 0 ? { quarantinedRuns } : {};
  if (ids.length === 0) {
    return {
      health: "absent",
      factoryIds: [],
      resume: "none",
      quarantinePath: null,
      ...preservedRuns,
    };
  }
  const loaded = await Promise.all(
    ids.map(async (id) => {
      try {
        const factory = await loadFactory(gitCommonDir, id, { repairTruncatedTail: false });
        return {
          id,
          factory,
          metadata: await readFactoryRunMetadata(factoryRoot(gitCommonDir, id)).catch(() => null),
          snapshot:
            factory.health === "valid"
              ? (replayEvents(factory.snapshot, factory.events) ?? factory.snapshot)
              : factory.snapshot,
        };
      } catch {
        return {
          id,
          factory: {
            snapshot: null,
            events: [],
            lease: null,
            health: "corrupt" as const,
            truncatedFinal: false,
          },
          metadata: null,
          snapshot: null,
        };
      }
    }),
  );
  const damagedFactories = loaded.flatMap(({ id, factory }) => {
    const health = factory.health === "absent" ? "incomplete" : factory.health;
    return health === "corrupt" || health === "incomplete" || health === "unsupported_version"
      ? [{ factoryId: id, health, ownership: "unknown" as const }]
      : [];
  });
  const requestedCwd = workspaceId && cwd ? await realpath(cwd).catch(() => null) : null;
  const unboundFactories: FactoryWorkspaceSummary[] | undefined = workspaceId ? [] : undefined;
  if (unboundFactories && requestedCwd) {
    for (const { factory, snapshot } of loaded) {
      const current = factory.health === "valid" ? snapshot : null;
      if (!current || current.executionWorkspaceId !== null) continue;
      const currentCwd = await realpath(current.cwd).catch(() => null);
      if (currentCwd !== requestedCwd) continue;
      unboundFactories.push({
        factoryId: current.factoryId,
        status: current.status,
        goal: current.goal,
        revision: current.revision,
      });
    }
  }
  const scoped = workspaceId
    ? loaded.filter(
        ({ factory, snapshot }) =>
          factory.health === "valid" && snapshot?.executionWorkspaceId === workspaceId,
      )
    : loaded.filter(({ factory, snapshot }) => factory.health === "valid" && snapshot);
  if (workspaceId && scoped.length === 0) {
    if (unboundFactories && unboundFactories.length > 0) {
      return {
        health: "valid",
        factoryIds: [],
        resume: "exact",
        quarantinePath: null,
        unboundFactories,
        ...(damagedFactories.length > 0 ? { damagedFactories } : {}),
        ...preservedRuns,
      };
    }
    const damagedHealth = damagedResumeHealth(damagedFactories);
    if (damagedHealth) {
      return {
        health: damagedHealth,
        factoryIds: [],
        resume: "new_linked",
        quarantinePath: null,
        unboundFactories,
        damagedFactories,
        ...preservedRuns,
      };
    }
    return {
      health: "absent",
      factoryIds: [],
      resume: "none",
      quarantinePath: null,
      unboundFactories,
      ...(damagedFactories.length > 0 ? { damagedFactories } : {}),
      ...preservedRuns,
    };
  }
  const scopedSorted = [...scoped].sort((left, right) => {
    const leftArchived = left.snapshot?.status === "archived" ? 1 : 0;
    const rightArchived = right.snapshot?.status === "archived" ? 1 : 0;
    if (leftArchived !== rightArchived) {
      return leftArchived - rightArchived;
    }
    if (left.metadata && right.metadata) {
      const created = right.metadata.createdAt.localeCompare(left.metadata.createdAt);
      if (created !== 0) return created;
    } else if (left.metadata || right.metadata) {
      return left.metadata ? -1 : 1;
    }
    return left.id.localeCompare(right.id);
  });
  const scopedIds = scopedSorted.map((item) => item.id);
  const savedRuns: FactorySavedRunSummary[] = scopedSorted.flatMap(({ id, metadata, snapshot }) =>
    snapshot
      ? [
          {
            factoryId: id,
            status: snapshot.status,
            goal: snapshot.goal,
            revision: snapshot.revision,
            createdAt: metadata?.createdAt ?? null,
            chronology: metadata ? "recorded" : "legacy_unknown",
          },
        ]
      : [],
  );
  const primaryFactoryId = savedRuns[0]?.factoryId;
  const referencedFactoryIds = new Set(
    loaded.flatMap(({ snapshot }) =>
      snapshot?.linkedFromFactoryId ? [snapshot.linkedFromFactoryId] : [],
    ),
  );
  const cleanupCandidateIds = scopedSorted
    .slice(1)
    .filter(({ id, snapshot }) => snapshot?.status === "archived" && !referencedFactoryIds.has(id))
    .map(({ id }) => id);
  const runPresentation = {
    ...(primaryFactoryId ? { primaryFactoryId } : {}),
    savedRuns,
    ...(cleanupCandidateIds.length > 0 ? { cleanupCandidateIds } : {}),
    ...preservedRuns,
  };
  if (!workspaceId) {
    const damagedHealth = damagedResumeHealth(damagedFactories);
    if (damagedHealth) {
      return {
        health: damagedHealth,
        factoryIds: scopedIds,
        resume: "new_linked",
        quarantinePath: null,
        ...(unboundFactories ? { unboundFactories } : {}),
        damagedFactories,
        ...runPresentation,
      };
    }
  }
  return {
    health: "valid",
    factoryIds: scopedIds,
    resume: "exact",
    quarantinePath: null,
    ...(unboundFactories ? { unboundFactories } : {}),
    ...(damagedFactories.length > 0 ? { damagedFactories } : {}),
    ...runPresentation,
  };
}

export function wrapServiceError(error: unknown): FactoryServiceError {
  if (error instanceof FactoryServiceError) {
    return error;
  }
  if (error instanceof FactoryPolicyError) {
    return new FactoryServiceError(error.code, error.message);
  }
  if (error instanceof LedgerError) {
    return new FactoryServiceError(error.code, error.message);
  }
  if (error instanceof FactoryTemplateCompileError) {
    return new FactoryServiceError(error.code, error.message);
  }
  if (error instanceof FactoryTemplateStoreError) {
    return new FactoryServiceError(error.code, error.message);
  }
  if (error instanceof FactoryTemplateSnapshotError) {
    return new FactoryServiceError(error.code, error.message);
  }
  if (error instanceof GitArtifactError) {
    return new FactoryServiceError(error.code, error.message);
  }
  return new FactoryServiceError(
    "factory_error",
    error instanceof Error ? error.message : "Factory failed",
  );
}

function createFactoryId(): FactoryId {
  return `factory_${randomBytes(6).toString("hex")}`;
}

function bindingsFromAssembly(assembly: FactoryAssemblyV1): HealthyBinding[] {
  return assembly.providerPool.map((provider) => {
    return {
      provider,
      independenceClass:
        bindingIndependenceClass(provider, assembly.resolvedProviderClasses) ?? "unknown",
      healthy: true,
    };
  });
}

async function copyDecisionFiles(
  gitCommonDir: string,
  fromFactoryId: FactoryId,
  toFactoryId: FactoryId,
): Promise<void> {
  const fromDir = path.join(factoryRoot(gitCommonDir, fromFactoryId), "decisions");
  const toDir = path.join(factoryRoot(gitCommonDir, toFactoryId), "decisions");
  let names: string[] = [];
  try {
    names = await readdir(fromDir);
  } catch {
    return;
  }
  await mkdir(toDir, { recursive: true });
  for (const name of names) {
    if (name.startsWith(".")) {
      continue;
    }
    await copyFile(path.join(fromDir, name), path.join(toDir, name));
  }
}
