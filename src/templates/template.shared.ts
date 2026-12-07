import { z } from "zod";
import { ProviderModelRefSchema, VersionedIdSchema } from "../ids.shared";
import { RolePromptSnapshotSchema } from "../role-prompts/contracts.shared";
import { StationIdentitySchema } from "../station-identity.shared";

export const ModelChoiceV1Schema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z
    .object({
      mode: z.literal("prefer"),
      binding: ProviderModelRefSchema,
    })
    .strict(),
  z
    .object({
      mode: z.literal("require"),
      binding: ProviderModelRefSchema,
    })
    .strict(),
]);

export const FactoryTemplateStationBindingV1Schema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("pack_role"),
      role: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("general") }).strict(),
]);

export const FactoryTemplateStationV1Schema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    name: z.string().trim().min(1).max(80),
    role: z.enum(["maker", "checker"]),
    instructions: z.string().trim().min(1).max(12_000),
    identity: StationIdentitySchema.optional(),
    authority: z.enum(["read", "network_read", "write", "verify"]),
    binding: FactoryTemplateStationBindingV1Schema,
    checks: z.array(z.string().min(1)),
    modelChoice: ModelChoiceV1Schema.optional(),
  })
  .strict();

export const FactoryDependencyV1Schema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
    condition: z.literal("success"),
  })
  .strict();

export const FactoryTemplateLayoutSchema = z.record(
  z.string(),
  z
    .object({
      column: z.number().int().nonnegative(),
      order: z.number().int().nonnegative(),
    })
    .strict(),
);

export const FactoryTemplateCitationSchema = z
  .object({
    hostId: z.string().min(1),
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
    title: z.string().min(1).max(500),
    sequenceStart: z.number().int().nonnegative(),
    sequenceEnd: z.number().int().nonnegative(),
    timestamp: z.string().min(1),
    excerptSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const FactoryTemplateV1Schema = z
  .object({
    executionPolicyVersion: z.literal(1).optional(),
    schemaVersion: z.literal(1),
    id: VersionedIdSchema,
    rolePromptSnapshot: RolePromptSnapshotSchema.optional(),
    revision: z.number().int().nonnegative(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    projectScope: z
      .object({ projectId: z.string().min(1) })
      .strict()
      .optional(),
    roleCitations: z
      .record(z.string().min(1), z.array(FactoryTemplateCitationSchema).max(20))
      .optional(),
    origin: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("builtin") }).strict(),
      z
        .object({
          kind: z.literal("user"),
          basedOn: VersionedIdSchema.optional(),
        })
        .strict(),
    ]),
    executionProfile: z.enum(["software-delivery.v1", "app-maker-checker.v1", "general.v1"]),
    target: z.enum(["new_workspace", "existing_workspace", "pull_request"]),
    defaultModelChoice: ModelChoiceV1Schema,
    // Structural parsing stays permissive so older damaged drafts remain editable.
    // validateFactoryTemplate owns the Maker, Checker, and review-path invariants.
    stations: z.array(FactoryTemplateStationV1Schema).max(64),
    dependencies: z.array(FactoryDependencyV1Schema).max(256),
    layout: FactoryTemplateLayoutSchema,
    limits: z
      .object({
        maxConcurrentStations: z.number().int().positive().max(32),
        stationTimeoutMinutes: z
          .number()
          .int()
          .positive()
          .max(24 * 60)
          .nullable(),
      })
      .strict(),
  })
  .strict();

export const TemplateValidationIssueSchema = z
  .object({
    severity: z.enum(["error", "warning"]),
    code: z.string().min(1),
    message: z.string().min(1),
    stationId: z.string().min(1).optional(),
    dependency: FactoryDependencyV1Schema.optional(),
  })
  .strict();

export const FactoryTemplateValidationSchema = z
  .object({
    valid: z.boolean(),
    runnable: z.boolean(),
    resolvedPackId: VersionedIdSchema.nullable(),
    issues: z.array(TemplateValidationIssueSchema),
  })
  .strict();

export const FactoryTemplateCatalogEntrySchema = z
  .object({
    template: FactoryTemplateV1Schema,
    readonly: z.boolean(),
    runnable: z.boolean(),
    previewReason: z.string().nullable(),
  })
  .strict();

export const FactoryTemplateProblemSchema = z
  .object({
    templateId: VersionedIdSchema,
    displayName: z.string().min(1).nullable(),
    health: z.enum(["recoverable", "incompatible", "corrupt"]),
    message: z.string().min(1),
    recoverableRevision: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type ModelChoiceV1 = z.infer<typeof ModelChoiceV1Schema>;
export type FactoryTemplateStationBindingV1 = z.infer<typeof FactoryTemplateStationBindingV1Schema>;
export type FactoryTemplateStationV1 = z.infer<typeof FactoryTemplateStationV1Schema>;
export type FactoryDependencyV1 = z.infer<typeof FactoryDependencyV1Schema>;
export type FactoryTemplateV1 = z.infer<typeof FactoryTemplateV1Schema>;
export type TemplateValidationIssue = z.infer<typeof TemplateValidationIssueSchema>;
export type FactoryTemplateValidation = z.infer<typeof FactoryTemplateValidationSchema>;
export type FactoryTemplateCatalogEntry = z.infer<typeof FactoryTemplateCatalogEntrySchema>;
export type FactoryTemplateProblem = z.infer<typeof FactoryTemplateProblemSchema>;
