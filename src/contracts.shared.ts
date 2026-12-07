import { z } from "zod";
import { FactoryProviderSelectionPolicyV1Schema } from "./provider-selection.shared";
import { RolePromptSnapshotSchema } from "./role-prompts/contracts.shared";
import { GamePlanPublicationSchema } from "./knowledge/game-plan-publication.shared";
import { StationIdentitySchema } from "./station-identity.shared";
import {
  FactoryIdSchema,
  PackDigestSchema,
  ProviderModelRefSchema,
  StationIdSchema,
  VersionedIdSchema,
} from "./ids.shared";

export const TeamFormationModeSchema = z.enum(["human", "system", "hybrid"]);
export const ProviderPinSchema = z.enum(["preferred", "required"]);
export const FactoryModeSchema = z.enum(["pull_request", "greenfield_product"]);
export const AssuranceModeSchema = z.enum(["auto", "independent_required", "single_path"]);
export const AuthoritySchema = z.enum(["read", "network_read", "write", "verify"]);
export const HostBrowserEvidenceRequirementSchema = z.enum(["required", "none"]);
/** "none" is an explicit author declaration that the product has no browser
 *  surface; absence keeps the existing default (the pack decides). */
export type HostBrowserEvidenceRequirement = z.infer<typeof HostBrowserEvidenceRequirementSchema>;
export const FactoryModelEffortSchema = z.enum(["default", "low", "medium", "high", "xhigh"]);

export const FactoryExecutionStrategySchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("serial"),
      requestedWriterConcurrency: z.literal(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("parallel_modules"),
      requestedWriterConcurrency: z.union([z.literal(2), z.literal(3)]),
    })
    .strict(),
]);

export const EngineFactSchema = z.enum([
  "accepted",
  "queued",
  "started",
  "waiting",
  "completed",
  "failed",
  "canceled",
  "checkpointed",
]);

export const FactoryDeliveryLabelSchema = z.enum([
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
]);

export const FactoryStatusSchema = z.enum([
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
  "failed",
  "archived",
]);

export const FactoryConfigurationHealthSchema = z.enum([
  "valid",
  "absent",
  "incomplete",
  "corrupt",
  "unsupported_version",
]);

const CURRENT_FACTORY_SCHEMA_VERSION = 1;

/** Future persisted JSON that still parses must not be treated as corrupt or absent. */
export function unsupportedPersistedSchemaVersion(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.schemaVersion === "number" &&
    record.schemaVersion !== CURRENT_FACTORY_SCHEMA_VERSION
  ) {
    return record.schemaVersion;
  }
  const assembly = record.assembly;
  if (assembly && typeof assembly === "object") {
    const version = Reflect.get(assembly, "schemaVersion");
    if (typeof version === "number" && version !== CURRENT_FACTORY_SCHEMA_VERSION) {
      return version;
    }
  }
  return null;
}

export const PinnedStationSchema = z
  .object({
    role: z.string().min(1),
    provider: ProviderModelRefSchema.optional(),
    providerPin: ProviderPinSchema.optional(),
    skillIds: z.array(z.string()).optional(),
  })
  .strict();

export const TeamFormationSchema = z
  .object({
    mode: TeamFormationModeSchema,
    pinnedStations: z.array(PinnedStationSchema),
  })
  .strict();

export const FactoryLimitsSchema = z
  .object({
    maxPlanRevisions: z.number().int().positive().nullable(),
    maxGenerationsPerRole: z.number().int().positive().nullable(),
    maxStallCycles: z.number().int().positive().nullable(),
    maxConcurrentStations: z.number().int().positive(),
    maxConcurrentWriters: z.number().int().positive(),
    stationTimeoutMinutes: z.number().int().positive().nullable(),
    maxWallTimeMinutes: z.number().int().positive().nullable(),
  })
  .strict();

export const FactoryAssemblySchema = z
  .object({
    executionPolicyVersion: z.literal(1).optional(),
    schemaVersion: z.literal(1),
    id: VersionedIdSchema,
    mode: FactoryModeSchema,
    pack: VersionedIdSchema,
    packDigest: PackDigestSchema,
    workflow: VersionedIdSchema,
    engine: VersionedIdSchema,
    governor: VersionedIdSchema,
    governorProvider: z.union([z.literal("auto"), ProviderModelRefSchema]),
    verification: VersionedIdSchema,
    knowledge: VersionedIdSchema,
    dependencyPolicy: VersionedIdSchema,
    providerPool: z.array(ProviderModelRefSchema).min(1),
    providerSelection: FactoryProviderSelectionPolicyV1Schema.optional(),
    defaultMakerProvider: ProviderModelRefSchema,
    documentationProvider: ProviderModelRefSchema,
    modelEffort: FactoryModelEffortSchema.optional(),
    resolvedProviderClasses: z.record(z.string(), z.string()),
    formation: TeamFormationSchema,
    assurance: z
      .object({
        mode: AssuranceModeSchema,
        allowSinglePathFallback: z.boolean(),
      })
      .strict(),
    failover: z
      .object({
        automaticWithinProviderPool: z.boolean(),
        maxProviderAttemptsPerStation: z.number().int().positive(),
        providerCooldownSeconds: z.number().int().nonnegative(),
      })
      .strict(),
    recoveryStore: VersionedIdSchema,
    authority: z
      .object({
        governorModeId: z.string().min(1),
        makerModeId: z.string().min(1),
        checkerModeId: z.string().min(1),
      })
      .strict(),
    limits: FactoryLimitsSchema,
  })
  .strict();

export const StationAssignmentSchema = z
  .object({
    stationId: StationIdSchema,
    role: z.string().min(1),
    sourceRole: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    instructions: z.string().min(1).optional(),
    identity: StationIdentitySchema.optional(),
    skillId: z.string().min(1),
    authority: AuthoritySchema,
    provider: ProviderModelRefSchema,
    independenceClass: z.string().min(1),
    providerPin: ProviderPinSchema,
    parallelizable: z.boolean(),
    reviewsOutput: z.string().nullable(),
    dependsOn: z.array(StationIdSchema).optional(),
  })
  .strict();

export const FactoryPlanSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    rolePromptSnapshot: RolePromptSnapshotSchema.optional(),
    // Commissioning source metadata; absent on legacy plans. Never grants authority.
    gamePlanSource: GamePlanPublicationSchema.optional(),
    stations: z.array(StationAssignmentSchema).min(1),
    resolvedAssurance: z.enum(["independent", "single_path", "waiting_for_provider"]),
    hostBrowserEvidence: HostBrowserEvidenceRequirementSchema.optional(),
    executionStrategy: FactoryExecutionStrategySchema.optional(),
    templateOrigin: z
      .object({
        templateId: VersionedIdSchema,
        revision: z.number().int().nonnegative(),
        digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
  })
  .strict();

export const FactoryClaimSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum([
      "observed_fact",
      "agent_claim",
      "control_judgment",
      "policy_decision",
      "user_decision",
    ]),
    sourceId: z.string().min(1),
    statement: z.string().min(1),
    evidenceRefs: z.array(z.string()),
    confidence: z.enum(["low", "medium", "high"]).optional(),
  })
  .strict();

export const DecisionRequestSchema = z
  .object({
    id: z.string().min(1),
    question: z.string().min(1),
    whyNow: z.string().min(1),
    options: z
      .array(
        z
          .object({
            id: z.string().min(1),
            label: z.string().min(1),
            tradeoff: z.string().min(1),
          })
          .strict(),
      )
      .min(1)
      .max(3),
    recommendation: z.string().min(1),
    allowsFreeText: z.literal(true),
  })
  .strict();

export const DecisionReceiptSchema = z
  .object({
    decisionId: z.string().min(1),
    choiceId: z.string().nullable(),
    freeText: z.string().nullable(),
    recordedAt: z.string().min(1),
  })
  .strict();

export const EvidenceDispositionSchema = z.enum(["pass", "accepted_gap", "blocked", "unknown"]);

export const RunnableHandoffReceiptSchema = z
  .object({
    startCommand: z.array(z.string()).min(1),
    cwd: z.string().min(1),
    crashed: z.boolean(),
    ready: z.boolean(),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    httpStatus: z.number().int().nullable(),
    primaryPath: z.string().min(1),
  })
  .strict();

export const RequiredReceiptKindSchema = z.enum([
  "approach",
  "intent",
  "experience",
  "technical",
  "runnable",
  "dependency",
  "knowledge",
  "integrity",
]);

export const ReceiptPresenceSchema = z
  .object({
    approach: z.boolean(),
    intent: z.boolean(),
    experience: z.boolean(),
    technical: z.boolean(),
    runnable: z.boolean(),
    dependency: z.boolean(),
    knowledge: z.boolean(),
    integrity: z.boolean(),
  })
  .strict();

export const DeliveryDecisionSchema = z
  .object({
    outcome: z.enum([
      "repair",
      "ask_user",
      "verified",
      "verified_with_gaps",
      "delivered_single_path",
      "stop",
    ]),
    confidence: z.enum(["low", "medium", "high"]),
    rationale: z.string().min(1),
    blockingFindings: z.array(z.string()),
    acceptedGaps: z.array(
      z
        .object({
          findingId: z.string().min(1),
          impact: z.string().min(1),
          reasonToProceed: z.string().min(1),
          acceptedBy: z.enum(["factory_policy", "user"]),
          backlogId: z.string().min(1),
        })
        .strict(),
    ),
  })
  .strict();

export const FactoryCommandSchema = z
  .object({
    id: z.string().min(1),
    expectedRevision: z.number().int().nonnegative(),
    expectedActivityRevision: z.number().int().nonnegative().optional(),
    kind: z.enum([
      "start",
      "steer",
      "interrupt",
      "pause",
      "resume",
      "recover",
      "accept_plan",
      "confirm_recovery",
      "archive",
      "start_new_run",
      "accept_gap",
      "continue_improving",
      "start_repair",
      "review_legacy_intent",
      "upgrade_verification",
    ]),
    text: z.string().optional(),
    createNewFactory: z.boolean().optional(),
    gap: z.enum(["knowledge"]).optional(),
  })
  .strict();

export const ArchitectureModuleSchema = z
  .object({
    id: z.string().min(1),
    responsibility: z.string().min(1),
    writeScopes: z.array(z.string().min(1)).min(1),
    dependsOn: z.array(z.string()),
    interfaces: z.array(z.string()),
    acceptanceChecks: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const SharedContractSchema = z
  .object({
    id: z.string().min(1),
    schemaOrPath: z.string().min(1),
    consumers: z.array(z.string()),
    contractTests: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const ArchitectureContractSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    intentDigest: z.string().min(1),
    modules: z.array(ArchitectureModuleSchema).min(1),
    sharedContracts: z.array(z.union([SharedContractSchema, z.string().min(1)])),
    integrationOrder: z.array(z.string().min(1)).min(1),
    integrationChecks: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const IntentContractSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    digest: z.string().min(1),
    originalGoal: z.string().min(1),
    outcomes: z.array(
      z
        .object({
          id: z.string().min(1),
          statement: z.string().min(1),
          observableEvidence: z.string().min(1),
        })
        .strict(),
    ),
    constraints: z.array(z.string()),
    nonGoals: z.array(z.string()),
    unresolvedQuestions: z.array(z.string()),
  })
  .strict();

export const ProviderFailureCategorySchema = z.enum([
  "authentication",
  "quota",
  "model_unavailable",
  "service",
  "unavailable",
  "process_crash",
  "timeout",
  "protocol",
  "permission",
  "unknown",
]);

export const StationResumePackageSchema = z
  .object({
    factoryId: FactoryIdSchema,
    planRevision: z.number().int().nonnegative(),
    stationId: StationIdSchema,
    nextGeneration: z.number().int().nonnegative(),
    goal: z.string().min(1),
    intent: IntentContractSchema,
    decisionRefs: z.array(z.string()),
    pack: z
      .object({
        id: VersionedIdSchema,
        digest: PackDigestSchema,
        skillIds: z.array(z.string()),
      })
      .strict(),
    remainingWork: z.array(z.string()),
    attemptedBindings: z.array(ProviderModelRefSchema),
    absoluteDeadline: z.string().min(1),
  })
  .strict();

export const RecoveryAnalysisConsentSchema = z
  .object({
    recommendedBindings: z.array(ProviderModelRefSchema),
    evidenceThatWouldLeaveMachine: z.array(z.string()),
    smallestRoster: z.array(z.string()),
  })
  .strict();

export const GoalRecoveryProposalSchema = z
  .object({
    health: FactoryConfigurationHealthSchema,
    proposedGoal: z.string().min(1),
    proposedMode: FactoryModeSchema,
    proposedPack: VersionedIdSchema,
    confidence: z.enum(["low", "medium", "high"]),
    evidenceRefs: z.array(z.string()),
    singlePath: z.boolean(),
  })
  .strict();

export const GoalRecoveryDecisionSchema = z
  .object({
    confirmed: z.boolean(),
    goal: z.string().min(1),
    createNewFactory: z.boolean(),
  })
  .strict();

export const FactoryEventSchema = z
  .object({
    sequence: z.number().int().nonnegative(),
    factoryId: FactoryIdSchema,
    epoch: z.number().int().nonnegative(),
    schemaVersion: z.literal(1),
    idempotencyKey: z.string().min(1),
    checksum: z.string().min(1),
    kind: z.string().min(1),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type FactoryAssemblyV1 = z.infer<typeof FactoryAssemblySchema>;
export type FactoryModelEffort = z.infer<typeof FactoryModelEffortSchema>;
export type FactoryPlan = z.infer<typeof FactoryPlanSchema>;
export type StationAssignment = z.infer<typeof StationAssignmentSchema>;
export type FactoryClaimV1 = z.infer<typeof FactoryClaimSchema>;
export type FactoryStatus = z.infer<typeof FactoryStatusSchema>;
export type FactoryDeliveryLabel = z.infer<typeof FactoryDeliveryLabelSchema>;
export type EngineFact = z.infer<typeof EngineFactSchema>;
export type FactoryCommand = z.infer<typeof FactoryCommandSchema>;
export type RunnableHandoffReceipt = z.infer<typeof RunnableHandoffReceiptSchema>;
export type ReceiptPresence = z.infer<typeof ReceiptPresenceSchema>;
export type DeliveryDecisionV1 = z.infer<typeof DeliveryDecisionSchema>;
export type FactoryEvent = z.infer<typeof FactoryEventSchema>;
export type FactoryConfigurationHealth = z.infer<typeof FactoryConfigurationHealthSchema>;
export type GoalRecoveryProposal = z.infer<typeof GoalRecoveryProposalSchema>;
export type GoalRecoveryDecision = z.infer<typeof GoalRecoveryDecisionSchema>;
export type RecoveryAnalysisConsent = z.infer<typeof RecoveryAnalysisConsentSchema>;
export type DecisionRequestV1 = z.infer<typeof DecisionRequestSchema>;
export type ArchitectureContractV1 = z.infer<typeof ArchitectureContractSchema>;
export type IntentContractV1 = z.infer<typeof IntentContractSchema>;
export type StationResumePackageV1 = z.infer<typeof StationResumePackageSchema>;
export type ProviderFailureCategory = z.infer<typeof ProviderFailureCategorySchema>;
export type RequiredReceiptKind = z.infer<typeof RequiredReceiptKindSchema>;
export type TeamFormationMode = z.infer<typeof TeamFormationModeSchema>;
export type FactoryMode = z.infer<typeof FactoryModeSchema>;
export type StationAuthority = z.infer<typeof AuthoritySchema>;
export type FactoryExecutionStrategy = z.infer<typeof FactoryExecutionStrategySchema>;

export function stationSourceRole(station: Pick<StationAssignment, "role" | "sourceRole">): string {
  return station.sourceRole ?? station.role;
}
