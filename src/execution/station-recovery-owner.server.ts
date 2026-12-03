import { createHash, randomUUID } from "node:crypto";
import {
  AGENT_RECOVERY_OWNER_LABELS,
  FactoryRecoverySourceControlSchema,
  type FactoryRecoverySourceControl,
  type FactoryRecoverySourceRetirement,
  RecoveryConstraintsSchema,
  evaluateRecoveryAdmission,
  recoveryConstraintMessages,
  type AgentRecoveryOwnerReply,
  type AgentRecoveryOwnerRequest,
  type RecoveryConstraints,
} from "@openkals/plugin/server";
import type { AgentCreateRequest } from "./agent-host.shared";

type Block = Extract<AgentRecoveryOwnerReply, { kind: "blocked" }>;
export interface StationSourceRecovery {
  prepare(
    request: Extract<AgentRecoveryOwnerRequest, { operation: "prepare_source" }>,
  ): Promise<FactoryRecoverySourceControl>;
  paused(
    request: Extract<AgentRecoveryOwnerRequest, { operation: "source_paused" }>,
  ): Promise<void>;
  confirmed(receipt: FactoryRecoverySourceRetirement): Promise<void>;
}
export interface StationRecoveryRegistration {
  ownerId: string;
  pluginId: string;
  source: AgentCreateRequest;
  constraints: RecoveryConstraints;
  extraConstraints?: RecoveryConstraints;
  targets: readonly { binding: string; independenceClass: string; nativeGoalRequired?: boolean }[];
  localAttempts?: { used: number; limit: number };
  nativeGoal?: string;
  sourceRecovery?: StationSourceRecovery;
  signal: AbortSignal;
  now?: () => number;
}
export interface StationRecoveryLease {
  labels: Record<string, string>;
  readonly nativeGoal?: string;
  bindAgent(agentId: string): void;
  observeRequest(requestId: string): void;
  yieldRequest(requestId: string): boolean;
  acknowledgeNativeGoal(): boolean;
  release(): void;
}
interface Entry {
  input: StationRecoveryRegistration;
  revision: string;
  sourceHash: string;
  agentId: string | null;
  released: boolean;
  requestId: string | null;
  captureInvalid: boolean;
  yielded: boolean;
  nativeGoalAcknowledged: boolean;
  sourceJournalLane: Promise<void>;
  sourceRetirement?: FactoryRecoverySourceRetirement;
  preparedSource?: {
    failureId: string;
    targetModel: string;
    control: FactoryRecoverySourceControl;
    paused: boolean;
  };
  admission?: {
    failureId: string;
    requestId: string;
    targetModel: string;
    settled: boolean;
    outcome?: Extract<AgentRecoveryOwnerRequest, { operation: "settle" }>["outcome"];
  };
}
function blocked(reason: Block["reason"], message: string): Block {
  return { kind: "blocked", reason, message };
}

/** Live scheduling authority only. Disk history is evidence, never a replacement for this lease. */
export class StationRecoveryOwners {
  private readonly entries = new Map<string, Set<Entry>>();
  private readonly current = new Map<string, Entry>();

  register(raw: StationRecoveryRegistration): StationRecoveryLease {
    // Capture data before an asynchronous create; callers retain their original object.
    const constraints = RecoveryConstraintsSchema.safeParse(raw.constraints);
    const extra =
      raw.extraConstraints === undefined
        ? undefined
        : RecoveryConstraintsSchema.safeParse(raw.extraConstraints);
    const input: StationRecoveryRegistration = {
      ...raw,
      source: structuredClone(raw.source),
      constraints: constraints.success ? constraints.data : structuredClone(raw.constraints),
      extraConstraints: extra?.success ? extra.data : structuredClone(raw.extraConstraints),
      targets: structuredClone(raw.targets),
      localAttempts: structuredClone(raw.localAttempts),
      sourceRecovery: raw.sourceRecovery ? { ...raw.sourceRecovery } : undefined,
    };
    const entry: Entry = {
      input,
      revision: randomUUID(),
      sourceJournalLane: Promise.resolve(),
      agentId: null,
      released: false,
      requestId: null,
      yielded: false,
      nativeGoalAcknowledged: false,
      captureInvalid:
        !constraints.success ||
        (extra !== undefined && !extra.success) ||
        (input.nativeGoal !== undefined &&
          (input.nativeGoal.length === 0 || input.nativeGoal.length > 32_000)),
      sourceHash: createHash("sha256")
        .update(input.source.systemPrompt ?? "")
        .digest("hex"),
    };
    const group = this.entries.get(input.ownerId) ?? new Set<Entry>();
    group.add(entry);
    this.entries.set(input.ownerId, group);
    this.current.set(input.ownerId, entry);
    return {
      nativeGoal: input.nativeGoal,
      labels: {
        [AGENT_RECOVERY_OWNER_LABELS.scope]: "factory",
        [AGENT_RECOVERY_OWNER_LABELS.ownerId]: input.ownerId,
        [AGENT_RECOVERY_OWNER_LABELS.pluginId]: input.pluginId,
      },
      bindAgent: (agentId) => {
        if (entry.released || (entry.agentId !== null && entry.agentId !== agentId))
          throw new Error("Factory recovery source cannot be rebound");
        entry.agentId = agentId;
      },
      observeRequest: (requestId) => {
        if (entry.released) throw new Error("Factory recovery lease is released");
        entry.requestId = requestId;
        entry.yielded = false;
      },
      yieldRequest: (requestId) => {
        if (
          entry.released ||
          input.signal.aborted ||
          this.current.get(input.ownerId) !== entry ||
          entry.requestId !== requestId
        )
          return false;
        entry.yielded = true;
        return true;
      },
      acknowledgeNativeGoal: () => {
        if (
          entry.released ||
          input.signal.aborted ||
          this.current.get(input.ownerId) !== entry ||
          !input.nativeGoal
        )
          return false;
        entry.nativeGoalAcknowledged = true;
        return true;
      },
      release: () => {
        entry.released = true;
        group.delete(entry);
        if (group.size === 0) this.entries.delete(input.ownerId);
        if (this.current.get(input.ownerId) === entry) this.current.delete(input.ownerId);
      },
    };
  }

  handle(request: AgentRecoveryOwnerRequest): AgentRecoveryOwnerReply {
    if (request.operation === "prepare_source" || request.operation === "source_paused")
      return blocked(
        "owner_not_checked",
        "Source journal controls require asynchronous owner admission.",
      );
    const entry = this.entryFor(request);
    if (!entry || entry.released)
      return blocked(
        "owner_not_checked",
        "This station's live scheduling authority is not checked. The saved run remains preserved.",
      );
    const { input } = entry;
    if (
      request.scope !== "factory" ||
      request.cwd !== input.source.cwd ||
      request.workspaceId !== input.source.workspaceId ||
      request.sourceModel !== input.source.provider ||
      (request.sourceRequestId ?? null) !== entry.requestId ||
      request.systemPromptSha256 !== entry.sourceHash
    )
      return blocked(
        "context_not_recorded",
        "The station, workspace, model or captured task does not match this recovery source.",
      );
    if (request.operation === "settle") {
      if (input.sourceRecovery)
        return blocked(
          "owner_not_checked",
          "Source retirement requires its journal acknowledgement.",
        );
      return this.settle(entry, request);
    }
    if (input.signal.aborted || this.current.get(request.ownerId) !== entry)
      return blocked("canceled", "Stop or newer station activity replaced this recovery attempt.");
    if (!entry.yielded)
      return blocked(
        "owner_not_checked",
        "The station executor has not yielded this request for quota recovery.",
      );
    if (entry.captureInvalid)
      return blocked(
        "context_not_recorded",
        "The captured station goal or limits exceed the recovery contract. The original work is preserved; automatic continuation is withheld.",
      );
    if (request.operation === "verify") {
      const admission = entry.admission;
      if (
        request.revision !== entry.revision ||
        !admission ||
        admission.failureId !== request.failureId ||
        admission.requestId !== request.requestId ||
        admission.targetModel !== request.targetModel ||
        (admission.settled && admission.outcome !== "healed")
      )
        return blocked(
          "owner_not_checked",
          "The station dispatch receipt does not match this verification.",
        );
      return (
        this.targetFailure(entry, request.targetModel, request.nativeGoalTransferV1 === true) ??
        this.ready(entry, request.nativeGoalTransferV1 === true)
      );
    }
    if (request.operation === "admit") return this.admit(entry, request);
    if (entry.admission)
      return blocked(
        "owner_not_checked",
        "Station recovery is already admitted. Its startup receipt must be reconciled before another dispatch.",
      );
    for (const constraints of [input.constraints, input.extraConstraints]) {
      if (!constraints) continue;
      const admission = evaluateRecoveryAdmission(constraints, null, (input.now ?? Date.now)());
      if (admission.kind === "blocked")
        return blocked(admission.reason, recoveryConstraintMessages[admission.reason]);
    }
    return this.ready(entry, request.nativeGoalTransferV1 === true);
  }

  private entryFor(request: AgentRecoveryOwnerRequest): Entry | undefined {
    const entries = [...(this.entries.get(request.ownerId) ?? [])];
    return (
      entries.find(
        (candidate) =>
          candidate.agentId === request.agentId &&
          candidate.input.source.provider === request.sourceModel &&
          candidate.requestId === (request.sourceRequestId ?? null),
      ) ?? entries.find((candidate) => candidate.agentId === request.agentId)
    );
  }

  async handleAsync(request: AgentRecoveryOwnerRequest): Promise<AgentRecoveryOwnerReply> {
    const entry = this.entryFor(request);
    if (
      !entry?.input.sourceRecovery ||
      !["prepare_source", "source_paused", "settle"].includes(request.operation)
    )
      return this.handle(request);
    const task = entry.sourceJournalLane.then(() => this.handleSourceRequest(entry, request));
    entry.sourceJournalLane = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async handleSourceRequest(
    entry: Entry,
    request: AgentRecoveryOwnerRequest,
  ): Promise<AgentRecoveryOwnerReply> {
    if (request.operation === "prepare_source" || request.operation === "source_paused") {
      const ready = this.handle({ ...request, operation: "inspect" });
      if (ready.kind !== "ready") return ready;
      if (!entry?.input.sourceRecovery || request.revision !== entry.revision)
        return blocked("owner_not_checked", "The managed source journal is not checked.");
      const target = this.targetFailure(
        entry,
        request.targetModel,
        request.nativeGoalTransferV1 === true,
      );
      if (target) return target;
      if (request.operation === "prepare_source") return this.prepareSource(entry, request);
      return this.sourcePaused(entry, request);
    }
    if (request.operation === "settle" && entry?.input.sourceRecovery) {
      const identity = this.sourceIdentityFailure(entry, request);
      if (identity) return identity;
      const invalid = this.settlementFailure(entry, request);
      if (invalid) return invalid;
      if (request.outcome === "healed") {
        const prepared = entry.preparedSource,
          receipt = request.sourceRetirement;
        if (
          !prepared?.paused ||
          !receipt ||
          !entry.admission ||
          receipt.sourceSessionId !== prepared.control.sessionId ||
          receipt.sourceGoalRevision !== prepared.control.expectedRevision + 1 ||
          receipt.agentId !== entry.agentId ||
          receipt.targetBinding !== prepared.targetModel ||
          receipt.providerGeneration !== prepared.control.generation + 1 ||
          receipt.requestId !== entry.admission.requestId
        )
          return blocked(
            "owner_not_checked",
            "Source shutdown and target startup did not match this journal.",
          );
        if (entry.sourceRetirement && !sameSourceRetirement(entry.sourceRetirement, receipt))
          return blocked(
            "owner_not_checked",
            "A conflicting source retirement receipt was refused.",
          );
        if (!entry.sourceRetirement) {
          await entry.input.sourceRecovery!.confirmed(receipt);
          entry.sourceRetirement = structuredClone(receipt);
        }
      }
      return this.settle(entry, request);
    }
    return this.handle(request);
  }

  private sourceIdentityFailure(entry: Entry, request: AgentRecoveryOwnerRequest): Block | null {
    const input = entry.input;
    if (
      entry.released ||
      request.scope !== "factory" ||
      request.cwd !== input.source.cwd ||
      request.workspaceId !== input.source.workspaceId ||
      request.sourceModel !== input.source.provider ||
      request.sourceRequestId !== entry.requestId ||
      request.systemPromptSha256 !== entry.sourceHash
    )
      return blocked(
        "context_not_recorded",
        "The source journal no longer matches this station request.",
      );
    return null;
  }

  private async prepareSource(
    entry: Entry,
    request: Extract<AgentRecoveryOwnerRequest, { operation: "prepare_source" }>,
  ): Promise<AgentRecoveryOwnerReply> {
    const prior = entry.preparedSource;
    if (
      prior &&
      (prior.failureId !== request.failureId ||
        prior.targetModel !== request.targetModel ||
        prior.control.recoveryRevision !== request.recoveryRevision)
    )
      return blocked("owner_not_checked", "A different source handoff is already recorded.");
    const control =
      prior?.control ??
      FactoryRecoverySourceControlSchema.parse(await entry.input.sourceRecovery!.prepare(request));
    const current = this.handle({ ...request, operation: "inspect" });
    if (current.kind !== "ready") return current;
    if (control.recoveryRevision !== request.recoveryRevision)
      return blocked("owner_not_checked", "The source journal returned another native revision.");
    entry.preparedSource ??= {
      failureId: request.failureId,
      targetModel: request.targetModel,
      control,
      paused: false,
    };
    return { ...current, sourceControl: structuredClone(control) };
  }

  private async sourcePaused(
    entry: Entry,
    request: Extract<AgentRecoveryOwnerRequest, { operation: "source_paused" }>,
  ): Promise<AgentRecoveryOwnerReply> {
    const prepared = entry.preparedSource;
    if (
      !prepared ||
      prepared.failureId !== request.failureId ||
      prepared.targetModel !== request.targetModel ||
      !sameSourceControl(prepared.control, request.control) ||
      request.pausedRevision !== prepared.control.expectedRevision + 1
    )
      return blocked(
        "owner_not_checked",
        "The native pause did not match the prepared source journal.",
      );
    if (!prepared.paused) await entry.input.sourceRecovery!.paused(request);
    const current = this.handle({ ...request, operation: "inspect" });
    if (current.kind !== "ready") return current;
    prepared.paused = true;
    return { kind: "recorded" };
  }

  private targetFailure(entry: Entry, binding: string, nativeGoalTransfer = false): Block | null {
    const target = entry.input.targets.find((candidate) => candidate.binding === binding);
    if (!target) return blocked("model_not_allowed", recoveryConstraintMessages.model_not_allowed);
    if (
      entry.input.localAttempts &&
      entry.input.localAttempts.used >= entry.input.localAttempts.limit
    )
      return blocked("budget_exhausted", recoveryConstraintMessages.budget_exhausted);
    if (
      target.nativeGoalRequired &&
      !(nativeGoalTransfer && entry.input.nativeGoal && entry.nativeGoalAcknowledged)
    )
      return blocked("limits_not_checked", recoveryConstraintMessages.limits_not_checked);
    for (const constraints of [entry.input.constraints, entry.input.extraConstraints]) {
      if (!constraints) continue;
      if (
        constraints.independentReview.required &&
        constraints.independentReview.authorClass === "unknown"
      )
        return blocked("review_not_independent", recoveryConstraintMessages.review_not_independent);
      const admission = evaluateRecoveryAdmission(
        constraints,
        {
          binding: target.binding,
          independenceClass:
            target.independenceClass === "unknown" ? null : target.independenceClass,
          goal: true,
          attempts: true,
          deadline: true,
          tokens: false,
          spendMicros: false,
        },
        (entry.input.now ?? Date.now)(),
      );
      if (admission.kind === "blocked")
        return blocked(admission.reason, recoveryConstraintMessages[admission.reason]);
    }
    return null;
  }

  private ready(entry: Entry, nativeGoalTransfer = false): AgentRecoveryOwnerReply {
    const allowedModels: string[] = [];
    let withheld: Block | null = null;
    for (const target of entry.input.targets) {
      const failure = this.targetFailure(entry, target.binding, nativeGoalTransfer);
      if (failure) withheld ??= failure;
      else allowedModels.push(target.binding);
    }
    if (allowedModels.length === 0 && withheld) return withheld;
    return {
      kind: "ready",
      revision: entry.revision,
      allowedModels,
      ...(nativeGoalTransfer && entry.nativeGoalAcknowledged && entry.input.nativeGoal
        ? { nativeGoal: { objective: entry.input.nativeGoal } }
        : {}),
      ...(entry.input.sourceRecovery && entry.nativeGoalAcknowledged && nativeGoalTransfer
        ? { sourcePreparationV1: true as const }
        : {}),
      constraints: structuredClone(entry.input.constraints),
      enforcements: entry.input.targets
        .filter((target) => allowedModels.includes(target.binding))
        .map((target) => ({
          binding: target.binding,
          independenceClass:
            target.independenceClass === "unknown" ? null : target.independenceClass,
          goal: true,
          tokens: false,
          spendMicros: false,
          attempts: true,
          deadline: true,
        })),
    };
  }

  private admit(
    entry: Entry,
    request: Extract<AgentRecoveryOwnerRequest, { operation: "admit" }>,
  ): AgentRecoveryOwnerReply {
    if (request.revision !== entry.revision)
      return blocked("canceled", "Newer station activity replaced recovery admission.");
    if (
      entry.input.sourceRecovery &&
      (!entry.preparedSource?.paused ||
        entry.preparedSource.failureId !== request.failureId ||
        entry.preparedSource.targetModel !== request.targetModel)
    )
      return blocked(
        "owner_not_checked",
        "The source pause journal must be acknowledged before target admission.",
      );
    const previous = entry.admission;
    if (previous) {
      if (
        !previous.settled &&
        previous.failureId === request.failureId &&
        previous.requestId === request.requestId &&
        previous.targetModel === request.targetModel
      )
        return this.ready(entry, request.nativeGoalTransferV1 === true);
      return blocked(
        "owner_not_checked",
        "Another station recovery was already admitted; automatic replay is withheld.",
      );
    }
    const failure = this.targetFailure(
      entry,
      request.targetModel,
      request.nativeGoalTransferV1 === true,
    );
    if (failure) return failure;
    entry.admission = {
      failureId: request.failureId,
      requestId: request.requestId,
      targetModel: request.targetModel,
      settled: false,
    };
    return this.ready(entry, request.nativeGoalTransferV1 === true);
  }

  private settlementFailure(
    entry: Entry,
    request: Extract<AgentRecoveryOwnerRequest, { operation: "settle" }>,
  ): Block | null {
    const admission = entry.admission;
    if (!admission && request.outcome === "blocked") return null;
    if (
      !admission ||
      admission.failureId !== request.failureId ||
      (request.targetModel && admission.targetModel !== request.targetModel)
    )
      return blocked(
        "owner_not_checked",
        "The recovery receipt does not match this station's admission.",
      );
    if (admission.settled && admission.outcome !== request.outcome)
      return blocked(
        "owner_not_checked",
        "A conflicting recovery receipt needs reconciliation; the recorded outcome was preserved.",
      );
    return null;
  }

  private settle(
    entry: Entry,
    request: Extract<AgentRecoveryOwnerRequest, { operation: "settle" }>,
  ): AgentRecoveryOwnerReply {
    const invalid = this.settlementFailure(entry, request);
    if (invalid) return invalid;
    const admission = entry.admission;
    if (!admission) return { kind: "recorded" };
    // A late receipt records the old attempt only; it cannot reactivate a stopped or newer station.
    admission.settled = true;
    admission.outcome = request.outcome;
    return { kind: "recorded" };
  }
}

export const stationRecoveryOwners = new StationRecoveryOwners();

function sameSourceControl(
  a: FactoryRecoverySourceControl,
  b: FactoryRecoverySourceControl,
): boolean {
  return (
    a.goalId === b.goalId &&
    a.generation === b.generation &&
    a.sessionId === b.sessionId &&
    a.expectedRevision === b.expectedRevision &&
    a.commandId === b.commandId &&
    a.recoveryRevision === b.recoveryRevision
  );
}

function sameSourceRetirement(
  a: FactoryRecoverySourceRetirement,
  b: FactoryRecoverySourceRetirement,
): boolean {
  return (
    a.sourceStopped === b.sourceStopped &&
    a.sourceSessionId === b.sourceSessionId &&
    a.sourceGoalRevision === b.sourceGoalRevision &&
    a.agentId === b.agentId &&
    a.targetBinding === b.targetBinding &&
    a.providerGeneration === b.providerGeneration &&
    a.requestId === b.requestId
  );
}
