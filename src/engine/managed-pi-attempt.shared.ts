import { z } from "zod";
import { FactoryRecoverySourceRetirementSchema as HandoffContinuationSchema } from "@openkals/plugin/server";
import { AuthoritySchema } from "../contracts.shared";
import { FactoryIdSchema, ProviderModelRefSchema, StationIdSchema } from "../ids.shared";

const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const GenerationSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const ObjectIdSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const TurnSchema = z.discriminatedUnion("phase", [
  z
    .object({
      phase: z.literal("pending"),
      dispatchId: z.string().min(1),
      promptDigest: DigestSchema,
    })
    .strict(),
  z
    .object({
      phase: z.literal("running"),
      dispatchId: z.string().min(1),
      promptDigest: DigestSchema,
      turnId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      phase: z.literal("settled"),
      dispatchId: z.string().min(1),
      promptDigest: DigestSchema,
      turnId: z.string().min(1),
    })
    .strict(),
]);

const HandoffIntentSchema = z.object({
  failureId: z.string().min(1).max(256),
  sourceRequestId: z.string().min(1).max(1024),
  sourceDispatchId: z.string().min(1),
  sourceTurnId: z.string().min(1),
  sourceGoalRevision: GenerationSchema,
  targetBinding: ProviderModelRefSchema,
  pauseCommandId: z.string().min(1).max(256).regex(/\S/),
});
const HandoffSchema = z.discriminatedUnion("phase", [
  HandoffIntentSchema.extend({ phase: z.literal("prepared") }).strict(),
  HandoffIntentSchema.extend({ phase: z.literal("paused") }).strict(),
  HandoffIntentSchema.extend({
    phase: z.literal("confirmed"),
    continuation: HandoffContinuationSchema,
  }).strict(),
]);
export interface ManagedPiHandoffFailure {
  version: 1;
  dispatchId: string;
  goalId: string;
  generation: number;
  turnId: string;
  outcome: "completed" | "failed" | "canceled";
}
export type ManagedPiHandoffContinuation = z.infer<typeof HandoffContinuationSchema>;
export type ManagedPiHandoffInput = Pick<
  z.infer<typeof HandoffIntentSchema>,
  "failureId" | "sourceRequestId" | "targetBinding" | "pauseCommandId"
>;

/** Persisted Factory identity and hashes only. Objective and prompt bytes remain user-level data. */
const AttemptFields = z
  .object({
    version: z.literal(1),
    factoryId: FactoryIdSchema,
    stationId: StationIdSchema,
    engineGeneration: GenerationSchema,
    providerGeneration: GenerationSchema,
    provider: ProviderModelRefSchema,
    authority: AuthoritySchema,
    attemptId: z.string().min(1),
    goalId: z.string().min(1),
    objectiveDigest: DigestSchema,
    checkerFinalSource: z
      .object({
        phase1AttemptId: z.string().min(1),
        captureCommit: ObjectIdSchema,
        captureDigest: ObjectIdSchema,
        evidenceDigest: DigestSchema,
      })
      .strict()
      .optional(),
    phase: z.enum([
      "reserved",
      "active",
      "receipt_accepted",
      "completed",
      "handed_off",
      "uncertain",
    ]),
    previousPhase: z.enum(["reserved", "active", "receipt_accepted"]).optional(),
    agentId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    goalRevision: GenerationSchema.optional(),
    resume: z
      .object({ commandId: z.string().min(1).max(256).regex(/\S/), goalRevision: GenerationSchema })
      .strict()
      .optional(),
    handoff: HandoffSchema.optional(),
    turns: z.array(TurnSchema),
    receiptDigest: DigestSchema.optional(),
    artifactCommit: ObjectIdSchema.optional(),
    artifactDigest: ObjectIdSchema.optional(),
    completionCommandId: z.string().min(1).optional(),
  })
  .strict();

/** Validate invariants even when loading an untrusted or interrupted checkpoint. */
export const ManagedPiAttemptSchema = AttemptFields.superRefine((attempt, ctx) => {
  const phase = attempt.phase === "uncertain" ? attempt.previousPhase : attempt.phase;
  const invalid = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (!phase || (attempt.phase !== "uncertain" && attempt.previousPhase !== undefined)) {
    invalid("Invalid uncertain attempt origin.");
    return;
  }
  const created = phase !== "reserved";
  const accepted = phase === "receipt_accepted" || phase === "completed";
  if (
    [attempt.agentId, attempt.sessionId, attempt.goalRevision].some(
      (v) => (v !== undefined) !== created,
    )
  ) {
    invalid("Agent, session and goal revision must accompany a created attempt.");
  }
  if (
    attempt.resume &&
    (attempt.phase !== "active" ||
      attempt.turns.some((turn) => turn.phase !== "settled") ||
      attempt.goalRevision !== attempt.resume.goalRevision ||
      attempt.resume.goalRevision >= Number.MAX_SAFE_INTEGER)
  )
    invalid(
      "A resume intent requires an active attempt with no unresolved turn at its saved goal revision.",
    );
  const handoff = attempt.handoff;
  if (attempt.phase === "handed_off" && handoff?.phase !== "confirmed")
    invalid("A handed-off Pi attempt requires an acknowledged continuation.");
  if (handoff) {
    const last = attempt.turns.at(-1);
    if (
      !["active", "handed_off"].includes(phase) ||
      attempt.resume ||
      !last ||
      last.phase !== "settled" ||
      last.dispatchId !== handoff.sourceDispatchId ||
      last.turnId !== handoff.sourceTurnId ||
      handoff.sourceGoalRevision >= Number.MAX_SAFE_INTEGER ||
      attempt.goalRevision !==
        handoff.sourceGoalRevision + (handoff.phase === "prepared" ? 0 : 1) ||
      (handoff.phase === "confirmed") !== (attempt.phase === "handed_off")
    )
      invalid("The Pi handoff does not match its settled source and goal revision.");
    if (handoff.phase === "confirmed") {
      const next = handoff.continuation;
      if (
        next.sourceSessionId !== attempt.sessionId ||
        next.agentId !== attempt.agentId ||
        next.sourceGoalRevision !== attempt.goalRevision ||
        next.targetBinding !== handoff.targetBinding ||
        next.providerGeneration !== attempt.providerGeneration + 1 ||
        next.requestId === handoff.sourceRequestId
      )
        invalid("The continuation does not acknowledge this exact Pi source retirement.");
    }
  }
  if (!created && attempt.turns.length) invalid("A reserved attempt cannot contain turns.");
  if (new Set(attempt.turns.map((turn) => turn.dispatchId)).size !== attempt.turns.length) {
    invalid("Dispatch identities must be unique within an attempt.");
  }
  const turnIds = attempt.turns.flatMap((turn) => (turn.phase === "pending" ? [] : [turn.turnId]));
  if (new Set(turnIds).size !== turnIds.length) invalid("Host turn identities must be unique.");
  if (attempt.turns.slice(0, -1).some((turn) => turn.phase !== "settled")) {
    invalid("A new turn cannot begin before the previous turn settles.");
  }
  if (accepted && (!attempt.turns.length || attempt.turns.at(-1)?.phase !== "settled")) {
    invalid("An accepted receipt requires a settled turn.");
  }
  if (
    [attempt.receiptDigest, attempt.completionCommandId].some((v) => (v !== undefined) !== accepted)
  ) {
    invalid("Receipt and completion command must accompany an accepted result.");
  }
  if (
    Boolean(attempt.artifactCommit) !== Boolean(attempt.artifactDigest) ||
    (!accepted && (attempt.artifactCommit !== undefined || attempt.artifactDigest !== undefined)) ||
    (accepted &&
      attempt.authority === "write" &&
      (!attempt.artifactCommit || !attempt.artifactDigest))
  ) {
    invalid("Accepted write receipts require a captured artifact commit and digest.");
  }
});

export type ManagedPiAttempt = z.infer<typeof ManagedPiAttemptSchema>;
export type ManagedPiAttemptReservation = Pick<
  ManagedPiAttempt,
  | "version"
  | "factoryId"
  | "stationId"
  | "engineGeneration"
  | "providerGeneration"
  | "provider"
  | "authority"
  | "attemptId"
  | "goalId"
  | "objectiveDigest"
  | "checkerFinalSource"
>;

export interface ManagedPiGoalState {
  version: 1;
  goalId: string;
  generation: number;
  objectiveDigest: string;
  sessionId: string;
  status: "active" | "paused" | "blocked" | "completed";
  revision: number;
  visibility: "branch-visible";
}

function requirePhase(attempt: ManagedPiAttempt, expected: ManagedPiAttempt["phase"]): void {
  ManagedPiAttemptSchema.parse(attempt);
  if (expected === "active" && attempt.handoff)
    throw new Error("A quota handoff owns this Pi attempt.");
  if (attempt.phase !== expected)
    throw new Error(`Managed Pi attempt is ${attempt.phase}; expected ${expected}.`);
}

export function assertManagedPiGoalIdentity(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): void {
  if (
    state.version !== 1 ||
    state.visibility !== "branch-visible" ||
    state.goalId !== attempt.goalId ||
    state.generation !== attempt.providerGeneration ||
    state.objectiveDigest !== attempt.objectiveDigest ||
    !state.sessionId ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 0 ||
    (attempt.sessionId && state.sessionId !== attempt.sessionId)
  ) {
    throw new Error("Managed Pi goal acknowledgement does not match its Factory reservation.");
  }
}

/** A matching idle host goal is required in addition to the durable Factory journal. */
export function assertRecoveredManagedPiGoal(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
  status: ManagedPiGoalState["status"] | "completion_pending",
): void {
  ManagedPiAttemptSchema.parse(attempt);
  assertManagedPiGoalIdentity(attempt, state);
  if (attempt.handoff)
    throw new Error("A Pi quota handoff cannot resume through ordinary goal recovery.");
  if (status === "completion_pending") {
    assertManagedPiCompletionObservation(attempt, state);
    return;
  }
  if (attempt.resume) {
    if (status !== "paused")
      throw new Error("Pending Pi activation must be reconciled before dispatch.");
    assertManagedPiResumeObservation(attempt, state);
    return;
  }
  if (
    state.status !== status ||
    state.revision !== attempt.goalRevision ||
    !["active", "completed"].includes(attempt.phase) ||
    (attempt.phase === "active" && attempt.turns.some((turn) => turn.phase === "pending"))
  ) {
    throw new Error("The saved Pi goal cannot be safely resumed from this journal.");
  }
}

/** Persist the user-authorized intent before changing the native goal. Reuse an unknown outcome. */
export function prepareManagedPiResume(
  attempt: ManagedPiAttempt,
  commandId: string,
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  if (
    attempt.turns.some((turn) => turn.phase !== "settled") ||
    attempt.goalRevision === undefined ||
    attempt.goalRevision >= Number.MAX_SAFE_INTEGER
  )
    throw new Error("Only a Pi attempt with no unresolved turn can resume its saved goal.");
  return attempt.resume
    ? attempt
    : ManagedPiAttemptSchema.parse({
        ...attempt,
        resume: { commandId, goalRevision: attempt.goalRevision },
      });
}

/** This observation is provisional: replay the saved command to acknowledge an already-active goal. */
export function assertManagedPiResumeObservation(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): void {
  requirePhase(attempt, "active");
  assertManagedPiGoalIdentity(attempt, state);
  if (
    !attempt.resume ||
    !(
      (state.status === "paused" && state.revision === attempt.resume.goalRevision) ||
      (state.status === "active" && state.revision === attempt.resume.goalRevision + 1)
    )
  )
    throw new Error("The native Pi goal does not match the pending resume.");
}

export function acknowledgeManagedPiResume(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  assertManagedPiGoalIdentity(attempt, state);
  if (
    !attempt.resume ||
    state.status !== "active" ||
    state.revision !== attempt.resume.goalRevision + 1
  )
    throw new Error("Pi activation has not been acknowledged at the expected revision.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    goalRevision: state.revision,
    resume: undefined,
  });
}

export function reserveManagedPiAttempt(input: ManagedPiAttemptReservation): ManagedPiAttempt {
  return ManagedPiAttemptSchema.parse({ ...input, phase: "reserved", turns: [] });
}

export function acknowledgeManagedPiCreation(
  attempt: ManagedPiAttempt,
  agentId: string,
  state: ManagedPiGoalState,
): ManagedPiAttempt {
  requirePhase(attempt, "reserved");
  assertManagedPiGoalIdentity(attempt, state);
  if (state.status !== "active") throw new Error("A newly created managed Pi goal must be active.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    phase: "active",
    agentId,
    sessionId: state.sessionId,
    goalRevision: state.revision,
  });
}

/** Persist before host admission; any unknown outcome must not be retried. */
export function prepareManagedPiDispatch(
  attempt: ManagedPiAttempt,
  dispatchId: string,
  promptDigest: string,
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    turns: [...attempt.turns, { phase: "pending", dispatchId, promptDigest }],
  });
}

export function acknowledgeManagedPiDispatch(
  attempt: ManagedPiAttempt,
  dispatchId: string,
  turnId: string,
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  const turn = attempt.turns.at(-1);
  if (
    turn &&
    turn.phase !== "pending" &&
    turn.dispatchId === dispatchId &&
    turn.turnId === turnId
  ) {
    return attempt;
  }
  if (!turn || turn.phase !== "pending" || turn.dispatchId !== dispatchId)
    throw new Error("Pi dispatch acknowledgement does not match the pending turn.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    turns: [...attempt.turns.slice(0, -1), { ...turn, phase: "running", turnId }],
  });
}

/** A settled turn permits another turn; it does not prove the process tree is stopped. */
export function settleManagedPiTurn(
  attempt: ManagedPiAttempt,
  dispatchId: string,
  turnId: string,
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  const turn = attempt.turns.at(-1);
  if (turn?.phase === "settled" && turn.dispatchId === dispatchId && turn.turnId === turnId) {
    return attempt;
  }
  if (!turn || turn.phase !== "running" || turn.dispatchId !== dispatchId || turn.turnId !== turnId)
    throw new Error("Pi turn settlement does not match the running turn.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    turns: [...attempt.turns.slice(0, -1), { ...turn, phase: "settled" }],
  });
}

/** Call only after receipt and artifact validation; persist atomically with the engine result. */
export function acceptManagedPiReceipt(
  attempt: ManagedPiAttempt,
  input: {
    receiptDigest: string;
    artifactCommit?: string;
    artifactDigest?: string;
    completionCommandId: string;
  },
): ManagedPiAttempt {
  requirePhase(attempt, "active");
  return ManagedPiAttemptSchema.parse({ ...attempt, ...input, phase: "receipt_accepted" });
}

/** An already-completed read is provisional until the original command is acknowledged again. */
export function assertManagedPiCompletionObservation(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): void {
  requirePhase(attempt, "receipt_accepted");
  assertManagedPiGoalIdentity(attempt, state);
  if (
    attempt.goalRevision === undefined ||
    attempt.goalRevision >= Number.MAX_SAFE_INTEGER ||
    !(
      (state.status === "active" && state.revision === attempt.goalRevision) ||
      (state.status === "completed" && state.revision === attempt.goalRevision + 1)
    )
  )
    throw new Error("The native Pi goal does not match its saved completion request.");
}

export function acknowledgeManagedPiCompletion(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): ManagedPiAttempt {
  requirePhase(attempt, "receipt_accepted");
  assertManagedPiGoalIdentity(attempt, state);
  if (
    state.status !== "completed" ||
    attempt.goalRevision === undefined ||
    state.revision !== attempt.goalRevision + 1
  )
    throw new Error("Managed Pi completion has not been acknowledged at the expected revision.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    phase: "completed",
    goalRevision: state.revision,
  });
}

export function markManagedPiUncertain(attempt: ManagedPiAttempt): ManagedPiAttempt {
  ManagedPiAttemptSchema.parse(attempt);
  if (attempt.phase === "completed" || attempt.phase === "handed_off")
    throw new Error("A terminal managed Pi attempt cannot become uncertain.");
  if (attempt.phase === "uncertain") return attempt;
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    previousPhase: attempt.phase,
    phase: "uncertain",
  });
}

/** A restarted host cannot prove the old process tree is quiescent. */
export function managedPiRecovery(attempt: ManagedPiAttempt): "settled" | "needs_attention" {
  ManagedPiAttemptSchema.parse(attempt);
  return "needs_attention";
}

/** Persist only after the trusted host terminal receipt matches this last settled turn. */
export function prepareManagedPiHandoff(
  attempt: ManagedPiAttempt,
  input: ManagedPiHandoffInput,
  failed: ManagedPiHandoffFailure,
): ManagedPiAttempt {
  ManagedPiAttemptSchema.parse(attempt);
  const last = attempt.turns.at(-1);
  if (
    attempt.phase !== "active" ||
    attempt.resume ||
    !last ||
    last.phase !== "settled" ||
    failed.version !== 1 ||
    failed.outcome !== "failed" ||
    failed.dispatchId !== last.dispatchId ||
    failed.turnId !== last.turnId ||
    failed.goalId !== attempt.goalId ||
    failed.generation !== attempt.providerGeneration ||
    attempt.goalRevision === undefined ||
    attempt.providerGeneration >= Number.MAX_SAFE_INTEGER
  )
    throw new Error("Quota recovery requires the exact failed and settled Pi turn.");
  const intent = HandoffIntentSchema.parse({
    ...input,
    sourceDispatchId: last.dispatchId,
    sourceTurnId: last.turnId,
    sourceGoalRevision: attempt.handoff?.sourceGoalRevision ?? attempt.goalRevision,
  });
  if (attempt.handoff) {
    const prior = attempt.handoff;
    if (JSON.stringify(HandoffIntentSchema.parse(prior)) !== JSON.stringify(intent))
      throw new Error("A different Pi quota handoff already owns this source.");
    return attempt;
  }
  return ManagedPiAttemptSchema.parse({ ...attempt, handoff: { ...intent, phase: "prepared" } });
}

/** Accept only the journaled pause command's acknowledged reply, never a bare goal read. */
export function acknowledgeManagedPiHandoffPause(
  attempt: ManagedPiAttempt,
  state: ManagedPiGoalState,
): ManagedPiAttempt {
  ManagedPiAttemptSchema.parse(attempt);
  assertManagedPiGoalIdentity(attempt, state);
  const intent = attempt.handoff;
  if (
    attempt.phase !== "active" ||
    !intent ||
    intent.phase === "confirmed" ||
    state.status !== "paused" ||
    state.revision !== intent.sourceGoalRevision + 1
  )
    throw new Error("The quota handoff's Pi pause has not been acknowledged.");
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    goalRevision: state.revision,
    handoff: { ...intent, phase: "paused" },
  });
}

/** Host shutdown and target-start ACKs retire a provider attempt, never complete the product goal. */
export function confirmManagedPiHandoff(
  attempt: ManagedPiAttempt,
  raw: ManagedPiHandoffContinuation,
): ManagedPiAttempt {
  ManagedPiAttemptSchema.parse(attempt);
  const continuation = HandoffContinuationSchema.parse(raw);
  const intent = attempt.handoff;
  if (!intent || intent.phase === "prepared" || !["active", "handed_off"].includes(attempt.phase))
    throw new Error("The source Pi goal must acknowledge its handoff pause first.");
  if (intent.phase === "confirmed") {
    if (JSON.stringify(intent.continuation) !== JSON.stringify(continuation))
      throw new Error("The recorded Pi continuation cannot be replaced.");
    return attempt;
  }
  return ManagedPiAttemptSchema.parse({
    ...attempt,
    phase: "handed_off",
    handoff: { ...intent, phase: "confirmed", continuation },
  });
}
