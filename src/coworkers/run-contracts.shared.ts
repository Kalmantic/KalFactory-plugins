import { z } from "zod";
import {
  CoworkerAssetSchema,
  CoworkerConfigurationSchema,
  CoworkerReferenceSchema,
  CoworkerSnapshotSchema,
} from "./contracts.shared";
import { ProviderModelRefSchema } from "../ids.shared";

export const CoworkerRunIdSchema = z.string().regex(/^coworker_run_[a-f0-9]{32}$/);
export const CoworkerLaunchSchema = z
  .object({
    requestId: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-zA-Z0-9_-]+$/),
    originWorkspaceId: z.string().min(1),
    coworkerId: CoworkerConfigurationSchema.shape.id,
    expectedRevision: z.number().int().nonnegative(),
    task: z.string().trim().min(1).max(64_000),
    saveFolder: z.string().trim().min(1).max(4096),
    model: ProviderModelRefSchema,
    additionalReferences: z.array(CoworkerReferenceSchema).max(40).default([]),
  })
  .strict();
export const CoworkerReportedProgressSchema = z
  .object({
    version: z.literal(1),
    status: z.enum(["working", "needs_input", "done"]),
    summary: z.string().max(8000),
    steps: z
      .array(
        z
          .object({
            id: z.string().min(1).max(100),
            status: z.enum(["pending", "working", "done"]),
            note: z.string().max(4000),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
const ProgressSchema = z
  .object({
    state: z.enum(["not_recorded", "recorded", "invalid"]),
    reported: CoworkerReportedProgressSchema.nullable(),
    message: z.string().nullable(),
  })
  .strict();
export const CoworkerOutputSchema = z
  .object({
    id: z.string(),
    filePath: z.string(),
    state: z.enum(["not_checked", "missing", "invalid", "verified"]),
    sizeBytes: z.number().int().nonnegative().nullable(),
    sha256: z.string().nullable(),
    message: z.string().nullable(),
    checkedAt: z.string().datetime().nullable(),
  })
  .strict();
export const CoworkerRunReferenceSchema = z
  .object({
    asset: CoworkerAssetSchema,
    kind: z.enum(["reference", "template"]),
    filePath: z.string(),
    preview: z.enum(["text", "unavailable"]),
    message: z.string().nullable(),
  })
  .strict();
export const CoworkerRunSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: CoworkerRunIdSchema,
    requestId: z.string(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.number().int().nonnegative(),
    originWorkspaceId: z.string(),
    workspaceId: z.string().nullable(),
    snapshot: CoworkerSnapshotSchema,
    task: z.string(),
    model: ProviderModelRefSchema,
    /** Captured model stays immutable; this is a host-acknowledged recovered binding. */
    executionModel: ProviderModelRefSchema.optional(),
    recovery: z
      .object({
        failureId: z.string(),
        requestId: z.string(),
        sourceModel: ProviderModelRefSchema,
        targetModel: ProviderModelRefSchema,
        phase: z.enum(["admitted", "healed", "blocked", "uncertain"]),
        message: z.string(),
        reason: z.string().optional(),
      })
      .strict()
      .optional(),
    saveFolder: z.string(),
    directory: z.string(),
    /** Absent on older runs whose conversation lived in the output workspace. */
    sourceDirectory: z.string().optional(),
    rootIdentity: z
      .object({ realPath: z.string(), device: z.string(), inode: z.string() })
      .strict()
      .nullable(),
    systemPrompt: z.string(),
    phase: z.enum(["preparing", "creating", "observing", "uncertain"]),
    status: z.enum(["working", "needs_input", "completed", "failed", "stopped"]),
    reason: z.string().nullable(),
    failureReason: z.string().nullable(),
    agentId: z.string().nullable(),
    createIntent: z.boolean(),
    workspaceIntent: z.boolean(),
    stopRequested: z.boolean(),
    progress: ProgressSchema,
    references: z.array(CoworkerRunReferenceSchema),
    outputs: z.array(CoworkerOutputSchema),
    observationError: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    completedAt: z.string().datetime().nullable(),
  })
  .strict();
export type CoworkerLaunch = z.output<typeof CoworkerLaunchSchema>;
export type CoworkerRun = z.infer<typeof CoworkerRunSchema>;
export type CoworkerOutput = z.infer<typeof CoworkerOutputSchema>;
export type CoworkerReportedProgress = z.infer<typeof CoworkerReportedProgressSchema>;
export const COWORKER_RUN_LABEL = "openkals.coworker.run-id";
