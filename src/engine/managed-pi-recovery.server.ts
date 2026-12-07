import { executionLimits } from "../execution-limits.shared";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { NativeEngineError } from "./errors.shared";
import { managedPiAttemptId, managedPiCompletionId } from "./managed-pi-attempt.server";
import { ManagedPiAttemptSchema, type ManagedPiAttempt } from "./managed-pi-attempt.shared";
import type { NativeCheckpoint } from "./native-engine.server";
import type { ManagedPiRecoveryRequest } from "../ports.shared";

export function managedPiRecoveryRequired(): NativeEngineError {
  return new NativeEngineError(
    "managed_pi_recovery_required",
    "The saved Pi goal or turn cannot be safely reconciled with its host. Manual recovery is required before this Factory can run again.",
  );
}

/** Validate the entire journal before contacting a host or admitting any station. */
export function planManagedPiRecovery(checkpoint: NativeCheckpoint): ManagedPiRecoveryRequest[] {
  const attempts = checkpoint.managedPiAttempts ?? [];
  if (!attempts.length) return [];
  if (new Set(checkpoint.tasks.map((task) => task.id)).size !== checkpoint.tasks.length)
    throw managedPiRecoveryRequired();
  if (new Set(attempts.map((attempt) => attempt.attemptId)).size !== attempts.length)
    throw managedPiRecoveryRequired();
  const resumeIds = attempts.flatMap((attempt) =>
    attempt.resume ? [attempt.resume.commandId] : [],
  );
  if (
    new Set(resumeIds).size !== resumeIds.length ||
    resumeIds.some((id) => checkpoint.commandIds.includes(id))
  )
    throw managedPiRecoveryRequired();
  const pending = new Set<string>();
  return attempts.map((raw, index) => {
    const parsed = ManagedPiAttemptSchema.safeParse(raw);
    if (!parsed.success) throw managedPiRecoveryRequired();
    const attempt = parsed.data;
    const task = checkpoint.tasks.find((candidate) => candidate.id === attempt.stationId);
    if (
      !task ||
      attempt.factoryId !== checkpoint.factoryId ||
      attempt.attemptId !== managedPiAttemptId(attempt) ||
      !attempt.provider.startsWith("pi/")
    )
      throw managedPiRecoveryRequired();
    if (attempt.handoff) {
      const binding = task.resolvedBinding;
      const continuation =
        attempt.handoff.phase === "confirmed" ? attempt.handoff.continuation : null;
      if (task.status !== "completed") {
        if (
          attempt.phase !== "handed_off" ||
          !continuation ||
          pending.has(task.id) ||
          attempts.slice(index + 1).some((other) => other.stationId === task.id) ||
          task.generation !== attempt.engineGeneration ||
          task.authority !== attempt.authority ||
          !["started", "queued", "waiting"].includes(task.status) ||
          task.controlState === "pausing" ||
          (task.status === "waiting" && task.controlState !== "paused") ||
          task.freshSession ||
          (executionLimits(checkpoint.assembly).maxWallTimeMinutes !== null &&
            checkpoint.recoveryDeadline?.kind !== "recorded") ||
          (executionLimits(checkpoint.assembly).stationTimeoutMinutes !== null &&
            task.recoveryDeadline?.kind !== "recorded")
        )
          throw managedPiRecoveryRequired();
        pending.add(task.id);
        return { attempt, status: "handoff_pending" as const };
      }
      if (
        attempt.phase !== "handed_off" ||
        !continuation ||
        pending.has(task.id) ||
        attempts.slice(index + 1).some((other) => other.stationId === task.id) ||
        task.generation !== attempt.engineGeneration ||
        task.authority !== attempt.authority ||
        (task.provider !== attempt.provider && task.provider !== binding?.provider) ||
        task.status !== "completed" ||
        task.lastOutcome !== "completed" ||
        task.lastResultGeneration !== attempt.engineGeneration ||
        task.controlState ||
        typeof task.lastRawText !== "string" ||
        !binding ||
        binding.agentId !== continuation.agentId ||
        binding.generation < continuation.providerGeneration
      )
        throw managedPiRecoveryRequired();
      pending.add(task.id);
      return { attempt, status: "handoff_completed" as const, binding: structuredClone(binding) };
    }
    if (attempt.phase === "completed") {
      const later = attempts
        .slice(index + 1)
        .some((other) => other.stationId === attempt.stationId);
      if (
        task.generation < attempt.engineGeneration ||
        (!later &&
          task.generation === attempt.engineGeneration &&
          (task.status !== "completed" ||
            typeof task.lastRawText !== "string" ||
            createHash("sha256").update(task.lastRawText, "utf8").digest("hex") !==
              attempt.receiptDigest))
      )
        throw managedPiRecoveryRequired();
      return { attempt, status: "completed" as const };
    }
    if (attempt.phase === "receipt_accepted") {
      const binding = task.resolvedBinding;
      if (
        pending.has(task.id) ||
        attempts.slice(index + 1).some((other) => other.stationId === task.id) ||
        task.generation !== attempt.engineGeneration ||
        task.authority !== attempt.authority ||
        task.provider !== attempt.provider ||
        task.status !== "completed" ||
        task.lastOutcome !== "completed" ||
        task.lastResultGeneration !== attempt.engineGeneration ||
        task.controlState ||
        !binding ||
        binding.provider !== attempt.provider ||
        binding.agentId !== attempt.agentId ||
        binding.generation !== attempt.providerGeneration ||
        !task.independenceClass ||
        binding.independenceClass !== task.independenceClass ||
        typeof task.lastRawText !== "string" ||
        createHash("sha256").update(task.lastRawText, "utf8").digest("hex") !==
          attempt.receiptDigest ||
        attempt.goalRevision === undefined ||
        attempt.goalRevision >= Number.MAX_SAFE_INTEGER ||
        attempt.completionCommandId !==
          managedPiCompletionId(
            attempt,
            attempt.receiptDigest!,
            attempt.artifactCommit,
            attempt.artifactDigest,
          )
      )
        throw managedPiRecoveryRequired();
      pending.add(task.id);
      return { attempt, status: "completion_pending" as const };
    }
    // Unacknowledged or running turns require exact host terminal evidence.
    if (
      attempt.phase !== "active" ||
      pending.has(task.id) ||
      task.generation !== attempt.engineGeneration ||
      task.authority !== attempt.authority ||
      task.provider !== attempt.provider ||
      !["started", "waiting", "queued"].includes(task.status) ||
      (attempt.resume && (task.controlState !== "paused" || task.status !== "waiting")) ||
      task.controlState === "pausing"
    )
      throw managedPiRecoveryRequired();
    pending.add(task.id);
    if (task.status === "waiting" && task.controlState !== "paused")
      throw managedPiRecoveryRequired();
    return {
      attempt,
      status: task.controlState === "paused" ? ("paused" as const) : ("active" as const),
    };
  });
}

/** Host proof can settle the last admitted turn; it cannot rewrite any identity or history. */
export function reconcileManagedPiRecovery(
  requests: readonly ManagedPiRecoveryRequest[],
  verified: readonly ManagedPiAttempt[] | void,
): Map<string, ManagedPiAttempt> {
  if (
    (!verified &&
      requests.some(
        (request) => request.status === "handoff_completed" || request.status === "handoff_pending",
      )) ||
    (verified && verified.length !== requests.length)
  )
    throw managedPiRecoveryRequired();
  const changes = new Map<string, ManagedPiAttempt>();
  for (const [index, { attempt }] of requests.entries()) {
    const candidate = verified?.[index] ?? attempt;
    const parsed = ManagedPiAttemptSchema.safeParse(candidate);
    if (!parsed.success) throw managedPiRecoveryRequired();
    const expected =
      attempt.phase === "active"
        ? {
            ...attempt,
            turns: attempt.turns.map((turn, turnIndex) => {
              if (turn.phase === "pending") {
                const observed = parsed.data.turns[turnIndex];
                if (!observed || observed.phase !== "settled") throw managedPiRecoveryRequired();
                return { ...turn, phase: "settled" as const, turnId: observed.turnId };
              }
              return turn.phase === "running" ? { ...turn, phase: "settled" as const } : turn;
            }),
          }
        : attempt;
    if (!isDeepStrictEqual(parsed.data, expected)) throw managedPiRecoveryRequired();
    if (!isDeepStrictEqual(parsed.data, attempt)) changes.set(attempt.attemptId, parsed.data);
  }
  return changes;
}
