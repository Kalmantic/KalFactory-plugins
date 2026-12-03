import { z } from "zod";
import {
  FactoryAssemblySchema,
  FactoryConfigurationHealthSchema,
  FactoryPlanSchema,
  FactoryStatusSchema,
} from "../contracts.shared";
import { FactoryIdSchema } from "../ids.shared";
import { FactoryReviewBranchSchema } from "./review-branch.shared";
import { OwnedReviewWorkspaceOwnershipSchema } from "./owned-review-workspace.shared";

export const FACTORY_LABEL_FACTORY_ID = "openkals.factory.id";
export const FACTORY_LABEL_STATION_ID = "openkals.factory.station";
export const FACTORY_LABEL_GENERATION = "openkals.factory.generation";

export const LinkedReviewReservationSchema = z
  .object({
    parentFactoryId: FactoryIdSchema,
    commandId: z.string().min(1),
    commandDigest: z.string().regex(/^[a-f0-9]{64}$/),
    expectedRevision: z.number().int().nonnegative(),
    childFactoryId: FactoryIdSchema,
    requestId: z.string().min(1),
    projectId: z.string().min(1),
    branch: z.string().min(1),
    commit: z.string().regex(/^[a-f0-9]{40,64}$/),
    goalDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type LinkedReviewReservation = z.infer<typeof LinkedReviewReservationSchema>;
export const FACTORY_LABEL_ROLE = "openkals.factory.role";
export const FACTORY_LABEL_CLASS = "openkals.factory.class";

export const FactoryLeaseSchema = z
  .object({
    holderId: z.string().min(1),
    epoch: z.number().int().positive(),
    acquiredAt: z.string().min(1),
  })
  .strict();

export const LedgerSnapshotSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    factoryId: FactoryIdSchema,
    epoch: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative(),
    status: FactoryStatusSchema,
    goal: z.string().min(1),
    launchFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    /** Immutable local review branch chosen from verified intake identity. */
    reviewBranch: FactoryReviewBranchSchema.optional(),
    reviewWorkspaceOwnership: OwnedReviewWorkspaceOwnershipSchema.optional(),
    reviewPromotion: z
      .object({ branch: z.string().min(1), commit: z.string().regex(/^[a-f0-9]{40,64}$/) })
      .strict()
      .optional(),
    linkedReviewReservations: z.array(LinkedReviewReservationSchema).optional(),
    cwd: z.string().min(1),
    gitCommonDir: z.string().min(1),
    packId: z.string().min(1),
    packDigest: z.string().min(1),
    assembly: FactoryAssemblySchema,
    plan: FactoryPlanSchema.nullable(),
    runContract: z
      .object({
        contractId: z.string().regex(/^run_[a-f0-9]{64}$/),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    commandIds: z.array(z.string()),
    sourceWorkspaceId: z.string().nullable(),
    executionWorkspaceId: z.string().nullable(),
    linkedFromFactoryId: FactoryIdSchema.nullable(),
    recoveryTier: z.enum(["local_only", "device_loss_ready"]),
  })
  .strict();

export const PreflightResultSchema = z
  .object({
    health: FactoryConfigurationHealthSchema,
    factoryIds: z.array(FactoryIdSchema),
    resume: z.enum(["exact", "new_linked", "none"]),
    quarantinePath: z.string().nullable(),
  })
  .strict();

export const FactoryDamagedHistorySummarySchema = z
  .object({
    factoryId: FactoryIdSchema,
    health: z.enum(["corrupt", "incomplete", "unsupported_version"]),
    ownership: z.literal("unknown"),
  })
  .strict();

export const FactoryRunMetadataSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: FactoryIdSchema,
    createdAt: z.string().datetime(),
  })
  .strict();

export const FactorySavedRunSummarySchema = z
  .object({
    factoryId: FactoryIdSchema,
    status: FactoryStatusSchema,
    goal: z.string().min(1),
    revision: z.number().int().nonnegative(),
    createdAt: z.string().datetime().nullable(),
    chronology: z.enum(["recorded", "legacy_unknown"]),
  })
  .strict();

export const FactoryQuarantineReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: FactoryIdSchema,
    quarantineId: z.string().regex(/^quarantine_[0-9a-f-]+$/),
    reason: z.enum(["damaged", "saved_run_cleanup"]),
    quarantinedAt: z.string().datetime(),
    workspaceId: z.string().min(1).nullable(),
    revision: z.number().int().nonnegative().nullable(),
    status: FactoryStatusSchema.nullable(),
    goal: z.string().min(1).nullable(),
  })
  .strict();

export type FactoryLease = z.infer<typeof FactoryLeaseSchema>;
export type LedgerSnapshot = z.infer<typeof LedgerSnapshotSchema>;
export type PreflightResult = z.infer<typeof PreflightResultSchema>;
export type FactoryDamagedHistorySummary = z.infer<typeof FactoryDamagedHistorySummarySchema>;
export type FactoryRunMetadata = z.infer<typeof FactoryRunMetadataSchema>;
export type FactorySavedRunSummary = z.infer<typeof FactorySavedRunSummarySchema>;
export type FactoryQuarantineReceipt = z.infer<typeof FactoryQuarantineReceiptSchema>;
