import { createHash } from "node:crypto";
import type { ManagedPiAttempt, ManagedPiAttemptReservation } from "./managed-pi-attempt.shared";

/** The host and Factory bind this identity to the immutable creation request. */
export function managedPiAttemptId(
  input: Pick<
    ManagedPiAttemptReservation,
    "factoryId" | "stationId" | "engineGeneration" | "providerGeneration" | "goalId"
  >,
): string {
  const bytes = JSON.stringify([
    "factory-pi-attempt-v1",
    input.factoryId,
    input.stationId,
    input.engineGeneration,
    input.providerGeneration,
    input.goalId,
  ]);
  return `factory-attempt-${createHash("sha256").update(bytes, "utf8").digest("hex")}`;
}

export function managedPiCompletionId(
  attempt: ManagedPiAttempt,
  receiptDigest: string,
  artifactCommit?: string,
  artifactDigest?: string,
): string {
  return `factory-pi-complete-${createHash("sha256")
    .update(
      JSON.stringify([
        attempt.attemptId,
        attempt.goalId,
        attempt.providerGeneration,
        attempt.goalRevision,
        receiptDigest,
        artifactCommit ?? null,
        artifactDigest ?? null,
      ]),
    )
    .digest("hex")}`;
}
