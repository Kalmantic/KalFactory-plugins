import { z } from "zod";

const IdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const CoworkerChecklistItemSchema = z
  .object({
    id: IdSchema,
    text: z.string().min(1).max(2000),
    required: z.boolean(),
  })
  .strict();

export const CoworkerDeliverableSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).max(200),
    filename: z.string().min(1).max(240),
    format: z.enum(["markdown", "word", "pdf"]),
    required: z.boolean(),
  })
  .strict();

export const CoworkerReferenceSchema = z
  .object({
    assetId: IdSchema,
    kind: z.enum(["reference", "template"]),
  })
  .strict();

export const CoworkerConfigurationSchema = z
  .object({
    id: IdSchema,
    name: z.string().min(1).max(120),
    role: z.string().min(1).max(120),
    description: z.string().max(2000),
    instructions: z.string().min(1).max(64_000),
    checklist: z.array(CoworkerChecklistItemSchema).max(100),
    deliverables: z.array(CoworkerDeliverableSchema).max(40),
    references: z.array(CoworkerReferenceSchema).max(40),
    saveFolder: z.string().min(1).max(4096),
    model: z.string().min(1).max(500).nullable(),
    group: z.string().max(100),
    tags: z.array(z.string().min(1).max(80)).max(30),
    icon: z.string().min(1).max(80),
  })
  .strict();

export const CoworkerDraftSchema = CoworkerConfigurationSchema.omit({ id: true }).extend({
  id: IdSchema.optional(),
});

export const CoworkerAssetSchema = z
  .object({
    id: IdSchema,
    originalName: z.string().min(1).max(240),
    filePath: z.string().min(1).max(8192),
    sizeBytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const CoworkerLibrarySchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    coworkers: z.array(CoworkerConfigurationSchema).max(100),
    assets: z.array(CoworkerAssetSchema).max(1000),
  })
  .strict();

export const CoworkerSaveSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    coworker: CoworkerDraftSchema,
  })
  .strict();

export const CoworkerSnapshotSchema = z
  .object({
    sourceRevision: z.number().int().nonnegative(),
    configuration: CoworkerConfigurationSchema,
    assets: z.array(CoworkerAssetSchema),
  })
  .strict();

export type CoworkerConfiguration = z.infer<typeof CoworkerConfigurationSchema>;
export type CoworkerDraft = z.infer<typeof CoworkerDraftSchema>;
export type CoworkerAsset = z.infer<typeof CoworkerAssetSchema>;
export type CoworkerLibrary = z.infer<typeof CoworkerLibrarySchema>;
export type CoworkerSave = z.infer<typeof CoworkerSaveSchema>;
export type CoworkerSnapshot = z.infer<typeof CoworkerSnapshotSchema>;
