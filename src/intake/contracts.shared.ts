import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { FactoryProviderSelectionSnapshotV1Schema } from "../provider-selection.shared";
import { FactoryLaunchProjectSchema, FactoryLaunchResultSchema } from "../factory-rpc.shared";
import { FactoryTemplateV1Schema } from "../templates/template.shared";
import { IntentContractV1Schema } from "../execution/station-contracts.shared";
import {
  FactoryModelEffortSchema,
  HostBrowserEvidenceRequirementSchema,
} from "../contracts.shared";
import { RolePromptSnapshotSchema } from "../role-prompts/contracts.shared";
import { UserProvidedIssueSourceSchema } from "../recovery/review-branch.shared";
import { OwnedReviewWorkspaceOwnershipSchema } from "../recovery/owned-review-workspace.shared";
import {
  FactoryExecutionStrategyV1Schema,
  FactoryReadyTeamRecommendationV1Schema,
  FactoryTeamRecommendationV1Schema,
} from "./team-recommendation.shared";
import { FactoryStationEditV1Schema } from "./station-edit.shared";
import { ProviderModelRefSchema } from "../ids.shared";

export const FactoryIntakeIdSchema = z.string().regex(/^intake_[a-f0-9]{24}$/);

export const FactoryIntakeDocumentSchema = z
  .object({
    id: z.string().regex(/^document_[a-f0-9]{24}$/),
    fileName: z.string().min(1).max(200),
    relativePath: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z.number().int().nonnegative(),
  })
  .strict();

const FactoryIntakeApprovalV1Schema = z
  .object({
    sourceRevision: z.number().int().nonnegative(),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    approvedGoal: z.string().min(1),
    launchRequestId: z.string().min(1),
  })
  .strict();

export const FactoryIntakeStateV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    rolePromptSnapshot: RolePromptSnapshotSchema.optional(),
    id: FactoryIntakeIdSchema,
    requestId: z.string().min(1).max(128),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(["preparing", "planning", "reviewed", "starting", "started"]),
    revision: z.number().int().nonnegative(),
    workspaceId: z.string().min(1),
    ownership: OwnedReviewWorkspaceOwnershipSchema.optional(),
    cwd: z.string().min(1),
    name: z.string().min(1),
    plannerAgentId: z.string().min(1).nullable(),
    template: FactoryTemplateV1Schema,
    project: FactoryLaunchProjectSchema,
    title: z.string().min(1).nullable(),
    initialGoal: z.string().min(1),
    briefPath: z.string().min(1),
    briefText: z.string().nullable(),
    briefDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    stagedDocuments: z.array(FactoryIntakeDocumentSchema),
    approval: FactoryIntakeApprovalV1Schema.nullable(),
    factoryId: z.string().nullable(),
    preferredPlannerProvider: z.string().min(1).optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const FactoryIntakeProjectSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("new"),
      name: z.string().trim().min(1).max(120),
      parentDirectory: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("existing"),
      cwd: z.string().min(1),
      projectId: z.string().min(1).optional(),
      issue: UserProvidedIssueSourceSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("pull_request"),
      cwd: z.string().min(1),
      projectId: z.string().min(1),
      pullRequest: z
        .object({
          number: z.number().int().positive(),
          url: z.string().url(),
          title: z.string().min(1),
        })
        .strict(),
    })
    .strict(),
]);

export const FactoryIntakePrSourceSchema = z
  .object({
    headOid: z.string().regex(/^[a-f0-9]{40}$/i),
    baseOid: z.string().regex(/^[a-f0-9]{40}$/i),
    remoteDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sourcePath: z.string().min(1),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const FactoryIntakeTemplateSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recommended") }).strict(),
  z
    .object({
      kind: z.literal("catalog"),
      templateId: z.string().min(1),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
]);

const templateSelectionReceipt = {
  requestId: z.string().min(1).max(128),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  appliedRevision: z.number().int().nonnegative(),
};

const FactoryIntakeTemplateSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recommended"), ...templateSelectionReceipt }).strict(),
  z
    .object({
      kind: z.literal("catalog"),
      template: FactoryTemplateV1Schema,
      templateDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      ...templateSelectionReceipt,
    })
    .strict(),
]);

const FactoryIntakeExecutionStrategySelectionSchema = z
  .object({
    strategy: FactoryExecutionStrategyV1Schema,
    ...templateSelectionReceipt,
  })
  .strict();

const FactoryIntakeReviewV2Schema = z
  .object({
    sourceRevision: z.number().int().nonnegative(),
    briefText: z.string().min(1),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    recommendation: FactoryReadyTeamRecommendationV1Schema,
    recommendationDigest: z.string().regex(/^[a-f0-9]{64}$/),
    intent: IntentContractV1Schema.optional(),
    intentDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    template: FactoryTemplateV1Schema,
    templateDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    templateSource: FactoryIntakeTemplateSourceSchema.optional(),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
    providerSelection: FactoryProviderSelectionSnapshotV1Schema.optional(),
  })
  .strict();

const FactoryIntakeApprovalV2Schema = z
  .object({
    sourceRevision: z.number().int().nonnegative(),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    recommendationDigest: z.string().regex(/^[a-f0-9]{64}$/),
    intentDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    templateDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    modelEffort: FactoryModelEffortSchema.optional(),
    launchRequestId: z.string().min(1),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
    providerSelectionDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

const FactoryIntakeBuildNowSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sourceRevision: z.number().int().nonnegative(),
    phase: z.enum(["finalizing", "starting", "started", "failed"]),
    message: z.string().min(1).nullable(),
    code: z.string().min(1).nullable(),
    nonce: z.string().min(1),
  })
  .strict();

export const FactoryIntakeStateV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    rolePromptSnapshot: RolePromptSnapshotSchema.optional(),
    id: FactoryIntakeIdSchema,
    requestId: z.string().min(1).max(128),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(["preparing", "planning", "reviewed", "starting", "started"]),
    revision: z.number().int().nonnegative(),
    workspaceId: z.string().min(1),
    ownership: OwnedReviewWorkspaceOwnershipSchema.optional(),
    cwd: z.string().min(1),
    name: z.string().min(1),
    plannerAgentId: z.string().min(1).nullable(),
    project: FactoryIntakeProjectSchema,
    prSource: FactoryIntakePrSourceSchema.optional(),
    title: z.string().min(1).nullable(),
    shortGoal: z.string().trim().min(1).optional(),
    prGuidance: z.string().trim().min(1).optional(),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
    briefPath: z.string().min(1),
    recommendationPath: z.string().min(1),
    templateSelection: FactoryIntakeTemplateSelectionSchema.optional(),
    executionStrategySelection: FactoryIntakeExecutionStrategySelectionSchema.optional(),
    stagedDocuments: z.array(FactoryIntakeDocumentSchema),
    /** Per-run station edits. They belong to this run's contract only. */
    stationEdits: z.array(FactoryStationEditV1Schema).optional(),
    review: FactoryIntakeReviewV2Schema.nullable(),
    approval: FactoryIntakeApprovalV2Schema.nullable(),
    buildNow: FactoryIntakeBuildNowSchema.nullable().optional(),
    factoryId: z.string().nullable(),
    preferredPlannerProvider: z.string().min(1).optional(),
    /** Models the planner left on its own after they failed, oldest first. */
    plannerSwitches: z
      .array(
        z
          .object({
            from: z.string().min(1),
            to: z.string().min(1).nullable(),
            at: z.string().datetime(),
          })
          .strict(),
      )
      .optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const FactoryIntakeStateSchema = z.discriminatedUnion("schemaVersion", [
  FactoryIntakeStateV1Schema,
  FactoryIntakeStateV2Schema,
]);

export const FactoryIntakeReadinessSchema = z.discriminatedUnion("phase", [
  z
    .object({
      phase: z.literal("working"),
      question: z.null(),
      message: z.null(),
    })
    .strict(),
  z
    .object({
      phase: z.literal("needs_input"),
      question: z.string().trim().min(1),
      message: z.null(),
    })
    .strict(),
  z
    .object({
      phase: z.literal("ready_for_review"),
      question: z.null(),
      message: z.null(),
    })
    .strict(),
  z
    .object({
      phase: z.literal("unavailable"),
      question: z.null(),
      message: z.string().trim().min(1),
    })
    .strict(),
]);

export const FactoryIntakeExecutionStrategyCapabilitySchema = z
  .object({
    supported: z.boolean(),
    code: z.enum(["supported", "runtime_not_supported", "template_ineligible"]),
    message: z.string().min(1).nullable(),
    maxWriterConcurrency: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
  .strict();

export const FactoryIntakeResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    workspaceId: z.string().nullable(),
    cwd: z.string().nullable(),
    name: z.string().nullable(),
    intake: FactoryIntakeStateSchema.nullable(),
    readiness: FactoryIntakeReadinessSchema.optional(),
    executionStrategyCapability: FactoryIntakeExecutionStrategyCapabilitySchema.optional(),
    buildNowActive: z.boolean().optional(),
  })
  .strict();

const FactoryIntakePrepareV1InputSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    title: z.string().trim().min(1).optional(),
    goal: z.string().trim().min(1),
    project: FactoryLaunchProjectSchema,
    template: FactoryTemplateV1Schema,
    preferredPlannerProvider: z.string().min(1).optional(),
  })
  .strict();

export const FactoryIntakePrepareV2InputSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    title: z.string().trim().min(1).optional(),
    shortGoal: z.string().trim().min(1).optional(),
    workflow: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("recommended") }).strict(),
        z
          .object({
            kind: z.literal("catalog"),
            templateId: z.string().min(1),
            revision: z.number().int().nonnegative(),
          })
          .strict(),
      ])
      .optional(),
    project: FactoryIntakeProjectSchema,
    preferredPlannerProvider: z.string().min(1).optional(),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
  })
  .strict();

export const factoryIntakePrepareRpc = defineRpc({
  name: "factory.intake.prepare",
  input: z.union([FactoryIntakePrepareV1InputSchema, FactoryIntakePrepareV2InputSchema]),
  output: FactoryIntakeResultSchema,
});

const FactoryIntakePrepareJobResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      status: z.enum(["pending", "complete", "failed"]),
      result: FactoryIntakeResultSchema.nullable(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      status: z.literal("missing"),
      result: z.null(),
      message: z.string().min(1),
    })
    .strict(),
]);

export const factoryIntakePrepareStartRpc = defineRpc({
  name: "factory.intake.prepare_start",
  // A pull request and an existing project can both be prepared in the
  // background. A new project cannot: it has no folder yet.
  input: FactoryIntakePrepareV2InputSchema.refine((input) => input.project.kind !== "new"),
  output: FactoryIntakePrepareJobResultSchema,
});

export const factoryIntakePrepareStatusRpc = defineRpc({
  name: "factory.intake.prepare_status",
  access: "read",
  input: z.object({ cwd: z.string().min(1), requestId: z.string().min(1).max(128) }).strict(),
  output: FactoryIntakePrepareJobResultSchema,
});

const FactoryIntakeBuildNowInitialInputSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    project: FactoryIntakeProjectSchema,
    title: z.string().trim().min(1).optional(),
    shortGoal: z.string().trim().min(1),
    workflow: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("recommended") }).strict(),
        z
          .object({
            kind: z.literal("catalog"),
            templateId: z.string().min(1),
            revision: z.number().int().nonnegative(),
          })
          .strict(),
      ])
      .optional(),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
  })
  .strict();

const FactoryIntakeBuildNowExistingInputSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    cwd: z.string().min(1),
    intakeId: FactoryIntakeIdSchema,
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();

export const factoryIntakeBuildNowRpc = defineRpc({
  name: "factory.intake.build_now",
  input: z.union([
    FactoryIntakeBuildNowInitialInputSchema,
    FactoryIntakeBuildNowExistingInputSchema,
  ]),
  output: FactoryIntakeResultSchema,
});

export const factoryIntakeGetRpc = defineRpc({
  name: "factory.intake.get",
  access: "read",
  input: z.object({ cwd: z.string().min(1) }).strict(),
  output: FactoryIntakeResultSchema,
});

export const factoryIntakeCaptureRpc = defineRpc({
  name: "factory.intake.capture",
  input: z
    .object({
      cwd: z.string().min(1),
      intakeId: FactoryIntakeIdSchema,
      documents: z
        .array(
          z
            .object({
              fileName: z.string().min(1).max(200),
              sourcePath: z.string().min(1).optional(),
              body: z
                .string()
                .max(10 * 1024 * 1024)
                .optional(),
            })
            .strict()
            .refine(
              (document) => Boolean(document.sourcePath) !== (document.body !== undefined),
              "A document needs a source path or an inline body.",
            ),
        )
        .max(20),
    })
    .strict(),
  output: FactoryIntakeResultSchema,
});

export const factoryIntakeReviewRpc = defineRpc({
  name: "factory.intake.review",
  input: z.object({ cwd: z.string().min(1), intakeId: FactoryIntakeIdSchema }).strict(),
  output: FactoryIntakeResultSchema,
});

const ReviewProviderFindingSchema = z
  .object({
    providerId: z.string().min(1),
    state: z.enum(["ready", "checking", "needs_attention", "unavailable"]),
    action: z.enum(["none", "sign_in", "choose_provider", "setup"]),
    blocking: z.boolean(),
    detail: z.string().nullable(),
  })
  .strict();

export const factoryIntakeProviderReadinessRpc = defineRpc({
  name: "factory.intake.provider_readiness",
  input: z.object({ cwd: z.string().min(1), intakeId: FactoryIntakeIdSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      message: z.string().nullable(),
      startBlocked: z.boolean(),
      fallbackProviderId: z.string().nullable(),
      findings: z.array(ReviewProviderFindingSchema),
    })
    .strict(),
});

export const factoryIntakeProviderPoolRpc = defineRpc({
  name: "factory.intake.provider_pool",
  input: z.object({ cwd: z.string().min(1), intakeId: FactoryIntakeIdSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      message: z.string().nullable(),
      bindings: z.array(
        z
          .object({
            provider: ProviderModelRefSchema,
            independenceClass: z.string().min(1).nullable(),
            isDefault: z.boolean(),
            signedOut: z.boolean(),
          })
          .strict(),
      ),
      signedOutProviders: z.array(z.string().min(1)),
    })
    .strict(),
});

export const factoryIntakeStationEditRpc = defineRpc({
  name: "factory.intake.station.edit",
  input: z
    .object({
      cwd: z.string().min(1),
      intakeId: FactoryIntakeIdSchema,
      expectedRevision: z.number().int().nonnegative(),
      edit: FactoryStationEditV1Schema,
    })
    .strict(),
  output: FactoryIntakeResultSchema,
});

export const factoryIntakeTeamSaveRpc = defineRpc({
  name: "factory.intake.team.save",
  input: z
    .object({
      cwd: z.string().min(1),
      intakeId: FactoryIntakeIdSchema,
      expectedRevision: z.number().int().nonnegative(),
      name: z.string().trim().min(1).max(80).optional(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      template: FactoryTemplateV1Schema.nullable(),
    })
    .strict(),
});

export const factoryIntakeStandardsRpc = defineRpc({
  name: "factory.intake.standards",
  input: z.object({ cwd: z.string().min(1), intakeId: FactoryIntakeIdSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      message: z.string().nullable(),
      links: z.array(
        z
          .object({
            kind: z.enum(["designSystem", "brand", "guidelines", "artifacts"]),
            path: z.string().min(1),
          })
          .strict(),
      ),
    })
    .strict(),
});

export const factoryIntakeTemplateSelectRpc = defineRpc({
  name: "factory.intake.template.select",
  input: z
    .object({
      requestId: z.string().min(1).max(128),
      cwd: z.string().min(1),
      intakeId: FactoryIntakeIdSchema,
      expectedRevision: z.number().int().nonnegative(),
      selection: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("recommended") }).strict(),
        z.object({ kind: z.literal("catalog"), template: FactoryTemplateV1Schema }).strict(),
      ]),
    })
    .strict(),
  output: FactoryIntakeResultSchema,
});

export const factoryIntakeExecutionStrategySelectRpc = defineRpc({
  name: "factory.intake.execution_strategy.select",
  input: z
    .object({
      requestId: z.string().min(1).max(128),
      cwd: z.string().min(1),
      intakeId: FactoryIntakeIdSchema,
      expectedRevision: z.number().int().nonnegative(),
      strategy: FactoryExecutionStrategyV1Schema,
    })
    .strict(),
  output: FactoryIntakeResultSchema,
});

const FactoryIntakeApproveV1InputSchema = z
  .object({
    cwd: z.string().min(1),
    intakeId: FactoryIntakeIdSchema,
    expectedRevision: z.number().int().nonnegative(),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    approvedGoal: z.string().trim().min(1),
  })
  .strict();

export const FactoryIntakeApproveV2InputSchema = z
  .object({
    schemaVersion: z.literal(2),
    cwd: z.string().min(1),
    intakeId: FactoryIntakeIdSchema,
    expectedRevision: z.number().int().nonnegative(),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    recommendationDigest: z.string().regex(/^[a-f0-9]{64}$/),
    templateDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    modelEffort: FactoryModelEffortSchema.optional(),
  })
  .strict();

export const factoryIntakeApproveRpc = defineRpc({
  name: "factory.intake.approve",
  input: z.union([FactoryIntakeApproveV1InputSchema, FactoryIntakeApproveV2InputSchema]),
  output: FactoryLaunchResultSchema,
});

export type FactoryIntakeState = z.output<typeof FactoryIntakeStateSchema>;
export type FactoryIntakeStationEditInput = z.output<typeof factoryIntakeStationEditRpc.input>;
export type FactoryIntakeTeamSaveInput = z.output<typeof factoryIntakeTeamSaveRpc.input>;
export type FactoryIntakeTeamSaveResult = z.output<typeof factoryIntakeTeamSaveRpc.output>;
export type FactoryIntakeStandardsResult = z.output<typeof factoryIntakeStandardsRpc.output>;
export type FactoryIntakeProviderPoolResult = z.output<typeof factoryIntakeProviderPoolRpc.output>;
export type FactoryIntakeStateV1 = z.output<typeof FactoryIntakeStateV1Schema>;
export type FactoryIntakeStateV2 = z.output<typeof FactoryIntakeStateV2Schema>;
export type FactoryIntakeReadiness = z.output<typeof FactoryIntakeReadinessSchema>;
export type FactoryIntakePrepareInput = z.output<typeof factoryIntakePrepareRpc.input>;
export type FactoryIntakeBuildNowInput = z.output<typeof factoryIntakeBuildNowRpc.input>;
export type FactoryIntakePrepareV2Input = z.output<typeof FactoryIntakePrepareV2InputSchema>;
export type FactoryIntakeCaptureInput = z.output<typeof factoryIntakeCaptureRpc.input>;
export type FactoryIntakeTemplateSelectInput = z.output<
  typeof factoryIntakeTemplateSelectRpc.input
>;
export type FactoryIntakeExecutionStrategySelectInput = z.output<
  typeof factoryIntakeExecutionStrategySelectRpc.input
>;
export type FactoryIntakeApproveInput = z.output<typeof factoryIntakeApproveRpc.input>;
export type FactoryIntakeApproveV2Input = z.output<typeof FactoryIntakeApproveV2InputSchema>;
export type FactoryIntakeResult = z.output<typeof FactoryIntakeResultSchema>;
export type FactoryIntakeReviewV2 = z.output<typeof FactoryIntakeReviewV2Schema>;
export type FactoryIntakeProject = z.output<typeof FactoryIntakeProjectSchema>;
export type FactoryIntakeExecutionStrategyCapability = z.output<
  typeof FactoryIntakeExecutionStrategyCapabilitySchema
>;
export { FactoryTeamRecommendationV1Schema };
