import { z } from "zod";
import { FactoryMedicLineSchema } from "../medic/contracts.shared";
import { ProviderRetryIssueSchema, LastStationProviderIssueSchema } from "../provider-retry.shared";
import {
  DecisionRequestSchema,
  EngineFactSchema,
  FactoryDeliveryLabelSchema,
  FactoryStatusSchema,
  ReceiptPresenceSchema,
  RunnableHandoffReceiptSchema,
} from "../contracts.shared";
import { FactoryIdSchema, ProviderModelRefSchema, StationIdSchema } from "../ids.shared";
import { FactoryKnowledgeSchema } from "./factory-knowledge.shared";
import { FactoryRunReportSchema } from "./run-report.shared";
import { StationIdentitySchema } from "../station-identity.shared";
import { FactoryRecoveryEvidenceSchema } from "./factory-recovery.shared";

export const FloorPlaneSchemaLocal = z.enum([
  "brief",
  "input",
  "wiki",
  "watch",
  "verification",
  "output",
]);

export const WatchTaskSchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    label: z.string().min(1),
    instructions: z.string().min(1).optional(),
    identity: StationIdentitySchema.optional(),
    status: EngineFactSchema,
    provider: ProviderModelRefSchema.optional(),
    dependsOn: z.array(z.string()),
    agentId: z.string().min(1).optional(),
    agentActivity: z
      .enum([
        "running",
        "initializing",
        "permission",
        "idle",
        "finished",
        "error",
        "closed",
        "missing",
        "unavailable",
      ])
      .optional(),
    attentionReason: z.literal("permission").optional(),
  })
  .strict();

export const WatchSpanSchema = z
  .object({
    id: z.string().min(1),
    stationId: StationIdSchema,
    label: z.string().min(1),
    startedAt: z.string().min(1),
    endedAt: z.string().nullable(),
  })
  .strict();

export const WatchRoutingSchema = z
  .object({
    decidedTeam: z.array(z.string()),
    why: z.string().min(1),
    ran: z.array(z.string()),
  })
  .strict();

export const ContextHandoffReceiptSchema = z
  .object({
    sourceStationId: StationIdSchema,
    targetStationId: StationIdSchema,
    sourceGeneration: z.number().int().positive(),
    targetGeneration: z.number().int().positive(),
    sourceKind: z.enum(["capture", "contract"]),
    sourcePath: z.string().min(1).max(240),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    targetAgentId: z.string().min(1),
    targetProvider: ProviderModelRefSchema,
    targetAgentGeneration: z.number().int().positive(),
    targetMessageId: z.string().min(1),
    acceptedAt: z.string().datetime(),
    summary: z.string().min(1).max(240),
    runContractId: z
      .string()
      .regex(/^run_[a-f0-9]{64}$/)
      .optional(),
    sourceAuthorHost: z.string().min(1).optional(),
  })
  .strict();

export const WatchProjectionSchema = z
  .object({
    tasks: z.array(WatchTaskSchema),
    spans: z.array(WatchSpanSchema),
    routing: WatchRoutingSchema,
    /** Initial target prompt accepted with named, staged source bytes; not proof of model use. */
    handoffs: z.array(ContextHandoffReceiptSchema).optional(),
  })
  .strict();

export const FactoryWorkEstimateSchema = z
  .object({
    overallMinutes: z.number().int().nonnegative().nullable(),
    /** Conditional station-run work after a blocked run is resumed; not a finish deadline. */
    remainingIfResumedMinutes: z.number().int().nonnegative().nullable().optional(),
    stations: z.array(
      z
        .object({
          id: z.string().min(1),
          remainingMinutes: z.number().int().nonnegative().nullable(),
          /** Working time the station has spent; a finished Floor shows what it took. */
          spentMinutes: z.number().int().nonnegative().optional(),
        })
        .strict(),
    ),
    basis: z.enum(["heuristic", "observed"]),
    calculatedAt: z.string().min(1),
  })
  .strict();

export const FactorySnapshotSchema = z
  .object({
    factoryId: FactoryIdSchema,
    revision: z.number().int().nonnegative(),
    activityRevision: z.number().int().nonnegative().optional(),
    retryActivityRevision: z.number().int().nonnegative().optional(),
    status: FactoryStatusSchema,
    plane: FloorPlaneSchemaLocal,
    goal: z.string().min(1),
    mode: z.enum(["pull_request", "greenfield_product"]),
    executionWorkspaceId: z.string().min(1).nullable().optional(),
    launchFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    legacyUpgradeVerificationAvailable: z.boolean().optional(),
    watch: WatchProjectionSchema,
    /** Rough remaining station-run duration, not a calendar completion deadline. */
    workEstimate: FactoryWorkEstimateSchema.optional(),
    /** A persisted plan failed graph compilation; overlays cannot make its overall ETA valid. */
    estimateGraphInvalid: z.boolean().optional(),
    estimateParallelism: z.number().int().positive().optional(),
    deliveryLabel: FactoryDeliveryLabelSchema.nullable(),
    /** Local review branch after verified promotion. */
    reviewBranch: z.string().min(1).optional(),
    pendingDecision: DecisionRequestSchema.nullable().optional(),
    receipts: ReceiptPresenceSchema.optional(),
    runnable: RunnableHandoffReceiptSchema.nullable().optional(),
    previewUrl: z.string().min(1).nullable().optional(),
    /** A user stopped this local preview; do not recreate it until Run is explicitly chosen. */
    previewAutoStartSuppressed: z.boolean().optional(),
    startThread: z.enum(["fresh", "watch"]).optional(),
    error: z.string().nullable().optional(),
    providerRetryIssue: ProviderRetryIssueSchema.nullable().optional(),
    lastStationProviderIssue: LastStationProviderIssueSchema.nullable().optional(),
    piGoalNotice: z.string().min(1).nullable().optional(),
    activeStationId: z.string().nullable().optional(),
    steerTarget: z
      .object({
        stationId: z.string().min(1),
        agentId: z.string().min(1),
      })
      .nullable()
      .optional(),
    runReport: FactoryRunReportSchema.optional(),
    /** Bounded recorded harness evidence; never a claim that AIDA caused a recovery. */
    recoveryEvidence: FactoryRecoveryEvidenceSchema.optional(),
    linkedFromFactoryId: FactoryIdSchema.nullable().optional(),
    recoveryTier: z.enum(["local_only", "device_loss_ready"]).optional(),
    knowledge: FactoryKnowledgeSchema.optional(),
    /** Live native engine session. Snapshot never creates one. */
    engineAttached: z.boolean().optional(),
    /** Factory Medic's latest line for this run (R24); absent when Medic has nothing to say. */
    medic: FactoryMedicLineSchema.optional(),
  })
  .strict();

export const FLOOR_PLANES = FloorPlaneSchemaLocal.options;

export type FactorySnapshot = z.infer<typeof FactorySnapshotSchema>;
export type WatchProjection = z.infer<typeof WatchProjectionSchema>;
export type ContextHandoffReceipt = z.infer<typeof ContextHandoffReceiptSchema>;
export type FloorPlane = z.infer<typeof FloorPlaneSchemaLocal>;
