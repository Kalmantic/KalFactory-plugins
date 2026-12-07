import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import {
  FactoryCommandSchema,
  FactoryConfigurationHealthSchema,
  FactoryModelEffortSchema,
  FactoryStatusSchema,
} from "./contracts.shared";
import { FactoryIdSchema, ProviderModelRefSchema, VersionedIdSchema } from "./ids.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";
import { StationPlanRecordSchema } from "./projections/station-plan.shared";
import { FactoryStartAttachmentSchema } from "./factory-start-attachments.shared";
import { UserProvidedIssueSourceSchema } from "./recovery/review-branch.shared";
import { FactoryBuilderSaveSchema, FactoryBuilderStateSchema } from "./builder/graph.shared";
import {
  FactoryDamagedHistorySummarySchema,
  FactoryQuarantineReceiptSchema,
  FactorySavedRunSummarySchema,
  type FactoryDamagedHistorySummary,
} from "./recovery/ledger-state.shared";
import {
  FactoryTemplateCatalogEntrySchema,
  FactoryTemplateProblemSchema,
  FactoryTemplateV1Schema,
  FactoryTemplateValidationSchema,
} from "./templates/template.shared";

export const FACTORY_WORKSPACE_PANEL_ID = "factory-floor";
export const FACTORY_PR_WORKSPACE_PANEL_ID = "factory-pr";

const FactoryRpcResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    snapshot: FactorySnapshotSchema.nullable(),
    health: FactoryConfigurationHealthSchema.nullable(),
    factoryIds: z.array(FactoryIdSchema),
    unboundFactories: z
      .array(
        z
          .object({
            factoryId: FactoryIdSchema,
            status: FactoryStatusSchema,
            goal: z.string().min(1),
            revision: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .optional(),
    damagedFactories: z.array(FactoryDamagedHistorySummarySchema).optional(),
    cleanupCandidateIds: z.array(FactoryIdSchema).optional(),
    primaryFactoryId: FactoryIdSchema.optional(),
    savedRuns: z.array(FactorySavedRunSummarySchema).optional(),
    quarantinedRuns: z.array(FactoryQuarantineReceiptSchema).optional(),
    resume: z.enum(["exact", "new_linked", "none"]),
  })
  .strict();

// COMPAT(entry-point): added in v1.3.17; remove after 2027-05-17 once legacy
// clients start runs through the Factory intake RPCs. This RPC cannot express
// a reviewed brief, a shaped team or a review worktree, so it refuses the
// runs it cannot complete.
export const factoryStartRpc = defineRpc({
  name: "factory.start",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      goal: z.string().min(1),
      packId: z.string().min(1),
      defaultMakerProvider: ProviderModelRefSchema.optional(),
      defaultCheckerProvider: ProviderModelRefSchema.optional(),
      preferredMakerProviderId: z.string().min(1).optional(),
      providerPool: z.array(ProviderModelRefSchema).min(1).optional(),
      attachments: z.array(FactoryStartAttachmentSchema).optional(),
    })
    .strict(),
  output: FactoryRpcResultSchema,
});

export const factorySnapshotRpc = defineRpc({
  name: "factory.snapshot",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: FactoryRpcResultSchema,
});

const FactoryBuilderResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    snapshot: FactorySnapshotSchema.nullable(),
    editable: z.boolean(),
    state: FactoryBuilderStateSchema.nullable(),
  })
  .strict();

export const factoryBuilderGetRpc = defineRpc({
  name: "factory.builder.get",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: FactoryBuilderResultSchema,
});

export const factoryBuilderSaveRpc = defineRpc({
  name: "factory.builder.save",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
      id: z.string().regex(/^builder_[A-Za-z0-9_-]{1,128}$/),
      expectedRevision: z.number().int().nonnegative(),
      state: FactoryBuilderSaveSchema,
    })
    .strict(),
  output: FactoryBuilderResultSchema,
});

export const factoryCommandRpc = defineRpc({
  name: "factory.command",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
      command: FactoryCommandSchema,
    })
    .strict(),
  output: FactoryRpcResultSchema,
});

export const factoryPreflightRpc = defineRpc({
  name: "factory.preflight",
  access: "read",
  input: z.object({ cwd: z.string().min(1), workspaceId: z.string().min(1).optional() }).strict(),
  output: FactoryRpcResultSchema,
});

export const factorySavedRunsQuarantineRpc = defineRpc({
  name: "factory.saved_runs.quarantine",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      runs: z
        .array(
          z
            .object({
              factoryId: FactoryIdSchema,
              expectedRevision: z.number().int().nonnegative(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      receipts: z.array(
        FactoryQuarantineReceiptSchema.extend({ reason: z.literal("saved_run_cleanup") }).strict(),
      ),
    })
    .strict(),
});

export const factorySavedRunsRestoreRpc = defineRpc({
  name: "factory.saved_runs.restore",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      quarantineId: FactoryQuarantineReceiptSchema.shape.quarantineId,
      expectedRevision: z.number().int().nonnegative(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      receipt: FactoryQuarantineReceiptSchema.nullable(),
    })
    .strict(),
});

export const factoryWorkspaceAdoptRpc = defineRpc({
  name: "factory.workspace.adopt",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      factoryId: FactoryIdSchema,
      expectedRevision: z.number().int().nonnegative(),
    })
    .strict(),
  output: FactoryRpcResultSchema,
});

export const factoryPendingTemplateRpc = defineRpc({
  name: "factory.template.pending.get",
  access: "read",
  input: z.object({ cwd: z.string().min(1) }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      pendingPackId: z
        .enum([
          "app-maker-checker.v1",
          "software-application.v1",
          "pull-request.v1",
          "pull-request-shaped.v1",
        ])
        .nullable(),
    })
    .strict(),
});

export const factoryAgentOpenRpc = defineRpc({
  name: "factory.agent.open",
  input: z
    .object({
      cwd: z.string().min(1),
      projectId: z.string().min(1).optional(),
      title: z.string().min(1).optional(),
      requestId: z.string().min(1).optional(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      workspaceId: z.string().nullable(),
      cwd: z.string().nullable(),
      name: z.string().nullable(),
    })
    .strict(),
});

export const factoryPrepareRpc = defineRpc({
  name: "factory.prepare",
  input: z
    .object({
      title: z.string().min(1).optional(),
      prUrl: z.string().min(1).optional(),
      targetCwd: z.string().min(1).optional(),
      template: FactoryTemplateV1Schema.optional(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      workspaceId: z.string().nullable(),
      cwd: z.string().nullable(),
      name: z.string().nullable(),
    })
    .strict(),
});

export const FactoryLaunchProjectSchema = z.discriminatedUnion("kind", [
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

export const FactoryLaunchResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    workspaceId: z.string().nullable(),
    cwd: z.string().nullable(),
    name: z.string().nullable(),
    snapshot: FactorySnapshotSchema.nullable(),
  })
  .strict();

// COMPAT(entry-point): added in v1.3.17; remove after 2027-05-17 once legacy
// clients start runs through the Factory intake RPCs. The intake owns the
// reviewed brief, the shaped team and the review worktree.
export const factoryLaunchRpc = defineRpc({
  name: "factory.launch",
  input: z
    .object({
      requestId: z.string().min(1).max(128),
      title: z.string().trim().min(1).optional(),
      goal: z.string().trim().min(1),
      project: FactoryLaunchProjectSchema,
      template: FactoryTemplateV1Schema,
      modelEffort: FactoryModelEffortSchema.optional(),
    })
    .strict(),
  output: FactoryLaunchResultSchema,
});

const FactoryTemplateMutationResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    template: FactoryTemplateV1Schema.nullable(),
  })
  .strict();

export const factoryTemplateListRpc = defineRpc({
  name: "factory.template.list",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      templates: z.array(FactoryTemplateCatalogEntrySchema),
    })
    .strict(),
});

export const factoryTemplateProblemsRpc = defineRpc({
  name: "factory.template.problems.list",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      problems: z.array(FactoryTemplateProblemSchema),
    })
    .strict(),
});

export const factoryTemplateValidateRpc = defineRpc({
  name: "factory.template.validate",
  input: z
    .object({
      template: FactoryTemplateV1Schema,
      availableProviders: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      validation: FactoryTemplateValidationSchema,
    })
    .strict(),
});

export const factoryTemplateSaveRpc = defineRpc({
  name: "factory.template.save",
  input: z.object({ template: FactoryTemplateV1Schema }).strict(),
  output: FactoryTemplateMutationResultSchema,
});

export const factoryTemplateCloneRpc = defineRpc({
  name: "factory.template.clone",
  input: z.object({ templateId: VersionedIdSchema, name: z.string().min(1).optional() }).strict(),
  output: FactoryTemplateMutationResultSchema,
});

export const factoryTemplateRestoreRpc = defineRpc({
  name: "factory.template.restore",
  input: z.object({ templateId: VersionedIdSchema }).strict(),
  output: FactoryTemplateMutationResultSchema,
});

export const factoryTemplateDeleteRpc = defineRpc({
  name: "factory.template.delete",
  input: z.object({ templateId: VersionedIdSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
    })
    .strict(),
});

const FactoryCwdIdInputSchema = z
  .object({
    cwd: z.string().min(1),
    workspaceId: z.string().min(1).optional(),
    factoryId: FactoryIdSchema,
  })
  .strict();

export const FactoryPreviewPatchSchema = z
  .object({
    factoryId: FactoryIdSchema,
    previewUrl: z.string().min(1).nullable(),
    previewAutoStartSuppressed: z.boolean(),
  })
  .strict();
export type FactoryPreviewPatch = z.infer<typeof FactoryPreviewPatchSchema>;

const FactoryPreviewStopInputSchema = z
  .object({
    cwd: z.string().min(1),
    workspaceId: z.string().min(1),
    factoryId: FactoryIdSchema,
  })
  .strict();

export type { FactoryDamagedHistorySummary };

export const factorySeatsRpc = defineRpc({
  name: "factory.seats",
  access: "read",
  input: FactoryCwdIdInputSchema,
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      factoryId: FactoryIdSchema,
      seats: z.array(
        z
          .object({
            role: z.enum(["governor", "design", "architecture"]),
            label: z.string().min(1),
            doing: z.string().min(1),
            agentId: z.string().min(1).nullable(),
            block: z.string().min(1).nullable(),
          })
          .strict(),
      ),
    })
    .strict(),
});

/** Each station's plan as the station recorded it; a station with none is absent. */
export const factoryStationPlansRpc = defineRpc({
  name: "factory.station.plans.get",
  access: "read",
  input: FactoryCwdIdInputSchema,
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      factoryId: FactoryIdSchema,
      plans: z.array(StationPlanRecordSchema),
    })
    .strict(),
});

/** The host Skills library's enabled skills, by name; the Bottleneck Inspector lists them. */
export const factorySkillsListRpc = defineRpc({
  name: "factory.skills.list.request",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      skills: z.array(z.object({ name: z.string().min(1), description: z.string() }).strict()),
    })
    .strict(),
});

export const factoryRunRpc = defineRpc({
  name: "factory.run",
  input: FactoryCwdIdInputSchema,
  output: FactoryRpcResultSchema,
});

export const factoryPreviewStopRpc = defineRpc({
  name: "factory.preview.stop",
  input: FactoryPreviewStopInputSchema,
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      patch: FactoryPreviewPatchSchema.nullable(),
    })
    .strict(),
});

export const factoryWikiWriteRpc = defineRpc({
  name: "factory.wiki.write",
  input: z
    .object({
      cwd: z.string().min(1),
      path: z.string().min(1),
      body: z.string(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
    })
    .strict(),
});

const FactoryAutomationResultSchema = z
  .object({
    ok: z.boolean(),
    skipped: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    workspaceId: z.string().nullable(),
    cwd: z.string().nullable(),
    factoryId: z.string().nullable(),
    prUrl: z.string().nullable(),
  })
  .strict();

const FactoryPrProjectSchema = z
  .object({
    cwd: z.string().min(1),
    projectId: z.string().min(1).optional(),
    owner: z.string().min(1),
    repo: z.string().min(1),
  })
  .strict();

const FactoryPullRequestSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    url: z.string().min(1),
    isDraft: z.boolean(),
  })
  .strict();

export const factoryPrProjectsRpc = defineRpc({
  name: "factory.pr_projects",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      projects: z.array(FactoryPrProjectSchema),
    })
    .strict(),
});

const FactoryPrSelectedProjectSchema = z
  .object({
    projectId: z.string().min(1),
    cwd: z.string().min(1),
  })
  .strict();

export const factoryPrProjectResolveRpc = defineRpc({
  name: "factory.pr.project.resolve",
  input: z.object({ project: FactoryPrSelectedProjectSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      project: z
        .object({
          projectId: z.string().min(1),
          cwd: z.string().min(1),
          owner: z.string().min(1),
          repo: z.string().min(1),
          displayName: z.string().min(1),
        })
        .strict()
        .nullable(),
    })
    .strict(),
});

export const factoryPrListRpc = defineRpc({
  name: "factory.pr_list",
  access: "read",
  input: z.object({ project: FactoryPrSelectedProjectSchema }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      pullRequests: z.array(FactoryPullRequestSchema),
    })
    .strict(),
});

export const factoryAutoPrRpc = defineRpc({
  name: "factory.auto_pr",
  input: z
    .object({
      cwd: z.string().min(1),
      goal: z.string().min(1).optional(),
      defaultMakerProvider: ProviderModelRefSchema.optional(),
      priorityPrUrls: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  output: FactoryAutomationResultSchema,
});

export const factoryAutoFactoryRpc = defineRpc({
  name: "factory.auto_factory",
  input: z
    .object({
      cwd: z.string().min(1),
      goal: z.string().min(1),
      defaultMakerProvider: ProviderModelRefSchema.optional(),
    })
    .strict(),
  output: FactoryAutomationResultSchema,
});

const FactoryReloadBlockerSchema = z
  .object({
    factoryId: z.string().min(1),
    name: z.string().min(1),
    status: z.string().min(1),
    workspaceId: z.string().min(1).nullable(),
  })
  .strict();

export const pluginReloadGuardRpc = defineRpc({
  name: "plugin.reload.guard",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      message: z.string().nullable(),
      blockers: z.array(FactoryReloadBlockerSchema).optional(),
    })
    .strict(),
});

const FactoryStorageRecordSchema = z
  .object({
    factoryId: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(["delivered", "stopped", "needs_attention", "running", "damaged"]),
    selectable: z.boolean(),
    selected: z.boolean(),
    cwd: z.string().nullable(),
    agentCount: z.number().int().nonnegative().nullable(),
    workspaceCount: z.number().int().nonnegative().nullable(),
    estimatedBytes: z.number().int().nonnegative().nullable(),
    archived: z.boolean(),
  })
  .strict();

export const factoryStorageScanRpc = defineRpc({
  name: "factory.storage.scan",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      ok: z.boolean(),
      message: z.string().nullable(),
      suggested: z.array(FactoryStorageRecordSchema),
      keep: z.array(FactoryStorageRecordSchema),
    })
    .strict(),
});

const FactoryDiskUsageSchema = z
  .object({
    factoryId: z.string().min(1),
    state: z.enum(["ready", "unavailable", "cancelled", "incomplete"]),
    estimate: z.boolean(),
    productBytes: z.number().int().nonnegative().nullable(),
    worktreeBytes: z.number().int().nonnegative().nullable(),
    evidenceBytes: z.number().int().nonnegative().nullable(),
    otherBytes: z.number().int().nonnegative().nullable(),
    totalBytes: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const factoryStorageUsageRpc = defineRpc({
  name: "factory.storage.usage",
  access: "read",
  input: z.object({ factoryId: z.string().min(1) }).strict(),
  output: FactoryDiskUsageSchema,
});

export const factoryStorageArchiveRpc = defineRpc({
  name: "factory.storage.archive",
  input: z.object({ factoryIds: z.array(z.string().min(1)).max(100) }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      completed: z.array(z.string().min(1)),
      untouched: z.array(
        z
          .object({
            factoryId: z.string().min(1),
            reason: z.enum(["not_selectable", "unknown", "unchanged"]),
          })
          .strict(),
      ),
    })
    .strict(),
});

export const factoryStorageDeleteRpc = defineRpc({
  name: "factory.storage.delete",
  input: z.object({ factoryIds: z.array(z.string().min(1)).max(100) }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      completed: z.array(z.string().min(1)),
      untouched: z.array(
        z
          .object({
            factoryId: z.string().min(1),
            reason: z.enum([
              "not_archived",
              "outside_root",
              "active_reference",
              "missing_path",
              "failed",
            ]),
          })
          .strict(),
      ),
    })
    .strict(),
});

export const factoryStorageUsageCancelRpc = defineRpc({
  name: "factory.storage.usage.cancel",
  input: z.object({ factoryId: z.string().min(1) }).strict(),
  output: z.object({ ok: z.boolean() }).strict(),
});

const FactorySlotSchema = z
  .object({
    makerProvider: ProviderModelRefSchema.nullable(),
    checkerProvider: ProviderModelRefSchema.nullable(),
  })
  .strict();

const FactoryAgentAccessSchema = z.enum(["full", "scoped"]);
const FactoryThinkingDefaultSchema = z.enum(["medium", "high", "max"]);

const MachineSettingsWireSchema = z
  .object({
    maxParallelInstances: z.number().int().min(1).max(4),
    slots: z.array(FactorySlotSchema),
    agentAccess: FactoryAgentAccessSchema.optional(),
    thinking: FactoryThinkingDefaultSchema.optional(),
    accessNoticeSeen: z.boolean().optional(),
  })
  .strict();

const FactoryLiveProviderSchema = z
  .object({
    provider: ProviderModelRefSchema,
    independenceClass: z.string().min(1),
  })
  .strict();

const OccupyingFactoryWireSchema = z
  .object({
    factoryId: FactoryIdSchema,
    workspaceId: z.string().min(1).nullable(),
    cwd: z.string().min(1),
    status: FactoryStatusSchema,
    name: z.string().min(1),
    occupiesSlot: z.boolean().optional(),
  })
  .strict();

const FactorySettingsResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    settings: MachineSettingsWireSchema.nullable(),
    liveProviders: z.array(FactoryLiveProviderSchema),
    activeFactoryCount: z.number().int().nonnegative(),
    occupying: z.array(OccupyingFactoryWireSchema),
  })
  .strict();

export const factorySettingsGetRpc = defineRpc({
  name: "factory.settings.get",
  access: "read",
  input: z.object({}).strict(),
  output: FactorySettingsResultSchema,
});

export const factorySidebarSummaryRpc = defineRpc({
  name: "factory.sidebar.summary",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      schemaVersion: z.literal(1),
      coverage: z.enum(["complete", "partial", "unavailable"]),
      observedAt: z.string().datetime(),
      rows: z.array(
        z
          .object({
            factoryId: FactoryIdSchema,
            workspaceId: z.string().min(1).nullable(),
            cwd: z.string().min(1),
            name: z.string().min(1),
            revision: z.number().int().nonnegative(),
            status: FactoryStatusSchema,
            mode: z.enum(["pull_request", "greenfield_product"]).nullable(),
            engineAttached: z.boolean(),
            occupiesSlot: z.boolean().nullable(),
            pendingDecisionId: z.string().min(1).nullable(),
            pendingDecisionQuestion: z.string().min(1).nullable(),
            stageLabel: z.string().min(1).nullable(),
            lastActivityAt: z.string().datetime().nullable(),
            runUntilComplete: z.boolean().optional(),
            attentionAgents: z
              .array(
                z
                  .object({
                    agentId: z.string().min(1),
                    stationId: z.string().min(1),
                    stationLabel: z.string().min(1),
                  })
                  .strict(),
              )
              .default([]),
          })
          .strict(),
      ),
      errors: z.array(
        z
          .object({
            cwd: z.string().min(1).nullable(),
            factoryId: FactoryIdSchema.nullable(),
            code: z.enum([
              "workspace_list_failed",
              "git_unavailable",
              "factory_list_failed",
              "ledger_unavailable",
              "overlay_unavailable",
              "snapshot_repo_mismatch",
              "scan_limit",
              "live_state_unavailable",
              "agent_attention_unavailable",
              "ledger_too_large",
            ]),
            message: z.string().min(1),
          })
          .strict(),
      ),
    })
    .strict(),
});

export const factorySettingsSetRpc = defineRpc({
  name: "factory.settings.set",
  input: z
    .object({
      maxParallelInstances: z.number().int().min(1).max(4),
      slots: z.array(FactorySlotSchema).optional(),
      agentAccess: FactoryAgentAccessSchema.optional(),
      thinking: FactoryThinkingDefaultSchema.optional(),
      accessNoticeSeen: z.boolean().optional(),
    })
    .strict(),
  output: FactorySettingsResultSchema,
});

export const factoryArtifactReadRpc = defineRpc({
  name: "factory.artifact.read",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      path: z.string().min(1),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      uri: z.string().nullable(),
    })
    .strict(),
});

export const factoryDiagnosticsExportRpc = defineRpc({
  name: "factory.diagnostics.export",
  input: z
    .object({
      cwd: z.string().min(1),
      // Without a Factory, the package describes planning (the brief and its planner).
      factoryId: FactoryIdSchema.optional(),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      zipPath: z.string().nullable(),
      downloadPath: z.string().nullable(),
      fileName: z.string().nullable(),
      zipBase64: z.string().nullable(),
      entries: z.array(z.string()),
    })
    .strict(),
});
