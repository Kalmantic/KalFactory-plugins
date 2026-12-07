import { z } from "zod";
import {
  AuthoritySchema,
  EngineFactSchema,
  FactoryAssemblySchema,
  FactoryPlanSchema,
} from "../contracts.shared";
import { FactoryIdSchema, ProviderModelRefSchema } from "../ids.shared";
import { ManagedPiAttemptSchema } from "./managed-pi-attempt.shared";
import { FactoryRunContractSchema } from "../execution/run-contract.shared";

export const ResolvedStationBindingSchema = z
  .object({
    provider: ProviderModelRefSchema,
    independenceClass: z.string().min(1),
    agentId: z.string().min(1),
    generation: z.number().int().nonnegative(),
  })
  .strict();

/** Engine-started station-run elapsed time. Host-observed provider waits may be included. */
export const StationTimingSchema = z
  .object({
    activeMs: z.number().finite().nonnegative(),
    activeSince: z.number().int().nonnegative().optional(),
    completedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export type StationTiming = z.infer<typeof StationTimingSchema>;

/** How many station failures each station keeps; the oldest drops first. */
export const STATION_FAILURE_HISTORY_LIMIT = 10;

/** One failed attempt: the structured code the station returned, or its outcome when it gave none. */
export const StationFailureRecordSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/),
    at: z.string().datetime(),
    generation: z.number().int().nonnegative(),
  })
  .strict();

export type StationFailureRecord = z.infer<typeof StationFailureRecordSchema>;

/**
 * What held one station back, kept for the Bottleneck Inspector: the stall watch's actions and
 * its last few failed attempts. A run that started without this map does not record it.
 */
export const StationHistorySchema = z
  .object({
    stalls: z.number().int().nonnegative(),
    failures: z.array(StationFailureRecordSchema).max(STATION_FAILURE_HISTORY_LIMIT),
  })
  .strict();

export type StationHistory = z.infer<typeof StationHistorySchema>;

export const StationRecoveryDeadlineSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("recorded"),
      at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
  z.object({ kind: z.literal("not_recorded") }).strict(),
  z.object({ kind: z.literal("unbounded") }).strict(),
]);
export type StationRecoveryDeadline = z.infer<typeof StationRecoveryDeadlineSchema>;

export const NativeTaskRecordSchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    sourceRole: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    instructions: z.string().min(1).optional(),
    skillId: z.string().min(1),
    provider: z.string().min(1),
    independenceClass: z.string().min(1).optional(),
    providerPin: z.enum(["preferred", "required"]).optional(),
    authority: AuthoritySchema,
    parallelizable: z.boolean(),
    dependsOn: z.array(z.string()),
    status: EngineFactSchema,
    generation: z.number().int().nonnegative(),
    attempts: z.number().int().nonnegative(),
    resumeNote: z.string().optional(),
    lastRawText: z.string().optional(),
    resolvedBinding: ResolvedStationBindingSchema.optional(),
    lastResultGeneration: z.number().int().nonnegative().optional(),
    lastOutcome: z.enum(["completed", "incomplete", "blocked", "quota", "failed"]).optional(),
    freshSession: z.boolean().optional(),
    controlState: z.enum(["pausing", "paused"]).optional(),
    pauseError: z.string().min(1).optional(),
    pausedBy: z.enum(["you", "medic"]).optional(),
    timing: StationTimingSchema.optional(),
    recoveryDeadline: StationRecoveryDeadlineSchema.optional(),
  })
  .strict();

export const NativeCheckpointSchema = z
  .object({
    factoryId: FactoryIdSchema,
    epoch: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative(),
    assembly: FactoryAssemblySchema,
    plan: FactoryPlanSchema,
    goal: z.string(),
    cwd: z.string(),
    recoveryDeadline: StationRecoveryDeadlineSchema.optional(),
    intentDigest: z.string().min(1).optional(),
    runContract: FactoryRunContractSchema.optional(),
    tasks: z.array(NativeTaskRecordSchema),
    managedPiAttempts: z.array(ManagedPiAttemptSchema).optional(),
    commandIds: z.array(z.string()),
    providerSwitchReceipts: z
      .array(
        z
          .object({
            commandId: z.string().min(1),
            requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
            resultingRevision: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .optional(),
    independentReviewRetry: z
      .object({
        commandId: z.string().min(1),
        authorStationId: z.string().min(1),
        authorGeneration: z.number().int().nonnegative(),
        reviewerStationIds: z.array(z.string().min(1)).min(1),
        commit: z.string().regex(/^[a-f0-9]{40,64}$/),
        digest: z.string().regex(/^[a-f0-9]{40,64}$/),
      })
      .strict()
      .optional(),
    engineFacts: z.array(EngineFactSchema),
    stallCycles: z.number().int().nonnegative().optional(),
    /** Per station; absent on checkpoints written before stalls and failures were recorded. */
    stationHistory: z.record(z.string().min(1), StationHistorySchema).optional(),
  })
  .strict()
  .superRefine((checkpoint, ctx) => {
    if (
      checkpoint.managedPiAttempts?.some((attempt) => attempt.factoryId !== checkpoint.factoryId)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Pi attempts must belong to this Factory.",
      });
    }
    const ids = checkpoint.managedPiAttempts?.map((attempt) => attempt.attemptId) ?? [];
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Pi attempt identities must be unique.",
      });
    }
  });

export type NativeCheckpointFile = z.infer<typeof NativeCheckpointSchema>;
