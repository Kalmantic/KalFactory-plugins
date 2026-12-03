import { createHash } from "node:crypto";
import type { ManagedPiAttempt } from "../engine/managed-pi-attempt.shared";
import type { ResolvedStationBinding } from "../ports.shared";
import type { HostedAgent } from "./agent-host.shared";
import { ManagedPiUncertainError } from "./managed-pi-agent.server";

type Evidence = Awaited<ReturnType<NonNullable<HostedAgent["inspectRecoveryHandoff"]>>>;
type Receipt = Extract<Evidence, { kind: "recorded" }>["receipts"][number];

function matchesSource(receipt: Receipt, attempt: ManagedPiAttempt): boolean {
  const handoff = attempt.handoff;
  if (!handoff) return false;
  const source = receipt.source,
    pause = source.factoryGoal;
  return (
    source.nativeProvider === "pi" &&
    source.binding === attempt.provider &&
    source.nativeSessionId === attempt.sessionId &&
    source.requestId === handoff.sourceRequestId &&
    source.turnId === handoff.sourceTurnId &&
    source.generation === attempt.providerGeneration &&
    source.nativeIntegrationPolicy === "explicit-only" &&
    pause?.goalId === attempt.goalId &&
    pause.generation === attempt.providerGeneration &&
    pause.pausedRevision === attempt.goalRevision &&
    pause.pausedRevision === handoff.sourceGoalRevision + 1 &&
    pause.pauseCommandId === handoff.pauseCommandId &&
    receipt.goal?.objectiveDigest === attempt.objectiveDigest
  );
}
function matchesOwner(receipt: Receipt, attempt: ManagedPiAttempt, workspaceId: string): boolean {
  const owner = receipt.owner;
  return (
    owner?.kind === "factory" &&
    owner.pluginId === "software-factory" &&
    owner.ownerId ===
      createHash("sha256")
        .update(JSON.stringify([attempt.factoryId, attempt.stationId]))
        .digest("hex") &&
    owner.factoryId === attempt.factoryId &&
    owner.stationId === attempt.stationId &&
    receipt.agentId === attempt.agentId &&
    receipt.workspaceId === workspaceId &&
    receipt.scopeKey === `factory:${attempt.factoryId}:${attempt.stationId}` &&
    receipt.failureId === attempt.handoff?.failureId
  );
}
/** Host seals the chain. The owner binds it to the accepted station, never to new work. */
export function recoveredHandoffDirectory(
  attempt: ManagedPiAttempt,
  binding: ResolvedStationBinding,
  evidence: Evidence,
  workspaceId: string,
): string {
  const handoff = attempt.handoff;
  if (
    attempt.phase !== "handed_off" ||
    handoff?.phase !== "confirmed" ||
    evidence.kind !== "recorded"
  )
    throw new ManagedPiUncertainError();
  const first = evidence.receipts[0],
    last = evidence.receipts.at(-1);
  if (
    !first ||
    !last ||
    !matchesOwner(first, attempt, workspaceId) ||
    !matchesSource(first, attempt) ||
    first.requestId !== handoff.continuation.requestId ||
    first.target.binding !== handoff.continuation.targetBinding ||
    first.target.generation !== handoff.continuation.providerGeneration ||
    first.target.nativeIntegrationPolicy !== "explicit-only" ||
    last.agentId !== binding.agentId ||
    last.target.binding !== binding.provider ||
    last.target.generation !== binding.generation ||
    last.target.independenceClass !== binding.independenceClass
  )
    throw new ManagedPiUncertainError();
  return first.cwd;
}

export type RetainedRecoveryTurn = Extract<
  Awaited<ReturnType<NonNullable<HostedAgent["inspectRetainedRecoveryTurn"]>>>,
  { kind: "retained" }
>;
export type PendingRecoveryGoal = Extract<
  Awaited<ReturnType<NonNullable<HostedAgent["inspectRecoveryGoalSettlement"]>>>,
  { kind: "settlement_pending" }
>;
export interface RecoveredHandoff {
  attempt: ManagedPiAttempt;
  binding: ResolvedStationBinding;
  retained: RetainedRecoveryTurn | PendingRecoveryGoal;
}
export function recoveredHandoffTurn(
  attempt: ManagedPiAttempt,
  evidence: Evidence,
  retained:
    | Awaited<ReturnType<NonNullable<HostedAgent["inspectRetainedRecoveryTurn"]>>>
    | Awaited<ReturnType<NonNullable<HostedAgent["inspectRecoveryGoalSettlement"]>>>,
  workspaceId: string,
): RecoveredHandoff {
  if (
    evidence.kind !== "recorded" ||
    (retained.kind !== "retained" && retained.kind !== "settlement_pending") ||
    (retained.goal.kind !== "completed" && retained.goal.kind !== "paused")
  )
    throw new ManagedPiUncertainError();
  const last = evidence.receipts.at(-1)!;
  if (last.target.generation === undefined || !last.target.independenceClass)
    throw new ManagedPiUncertainError();
  const binding = {
    provider: last.target.binding,
    independenceClass: last.target.independenceClass,
    agentId: last.agentId,
    generation: last.target.generation,
  };
  const cwd = recoveredHandoffDirectory(attempt, binding, evidence, workspaceId);
  if (
    retained.receipt.requestId !== last.requestId ||
    retained.receipt.agentId !== binding.agentId ||
    retained.receipt.nativeProvider !== last.target.nativeProvider ||
    retained.receipt.nativeSessionId !== last.target.nativeSessionId ||
    retained.receipt.turnId !== last.target.turnId ||
    retained.binding !== binding.provider ||
    retained.generation !== binding.generation ||
    retained.independenceClass !== binding.independenceClass ||
    retained.cwd !== cwd ||
    retained.workspaceId !== workspaceId ||
    retained.goal.id !== last.goal?.id ||
    retained.goal.revision !== last.goal?.revision ||
    retained.goal.objectiveDigest !== attempt.objectiveDigest
  )
    throw new ManagedPiUncertainError();
  return { attempt, binding, retained };
}

/** A closed, already-completed turn supplies data to the normal parser, with no runtime mutation. */
export function retainedResultAgent(agent: HostedAgent): HostedAgent {
  const deny = async (): Promise<never> => {
    throw new ManagedPiUncertainError(
      "The retained result needs further work. Its native goal is complete; no prompt or goal was replayed.",
    );
  };
  return {
    ...agent,
    refresh: () => agent.refresh(),
    current: () => agent.current(),
    send: deny,
    cancel: deny,
    archive: deny,
    waitForFinish: deny,
    recoverQuota: deny,
    retire: deny,
    managedPi: undefined,
    completeRecoveryGoal: deny,
    reconcileRecoveryResult: deny,
    nativeCodexGoal: agent.nativeCodexGoal ? { start: deny, complete: deny } : undefined,
  };
}
