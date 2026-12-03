import { z } from "zod";
import {
  ProviderRetryIssueSchema,
  LastStationProviderIssueSchema,
  type ProviderRetryIssue,
  type LastStationProviderIssue,
} from "../provider-retry.shared";
import {
  DecisionRequestSchema,
  EngineFactSchema,
  ReceiptPresenceSchema,
  RunnableHandoffReceiptSchema,
  type EngineFact,
  type ReceiptPresence,
  type DecisionRequestV1,
  type RunnableHandoffReceipt,
} from "../contracts.shared";
import { FactoryIdSchema } from "../ids.shared";
import {
  ResolvedStationBindingSchema,
  StationTimingSchema,
  type StationTiming,
} from "../engine/native-checkpoint.shared";
import { estimateFactoryWork, estimateRemainingBuildWork } from "./factory-estimate.shared";
import type { ResolvedStationBinding } from "../ports.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { FactoryRunReport, PageProof } from "./run-report.shared";
import { displayNameForStation } from "./watch-squads.shared";

export const FLOOR_OVERLAY_RELATIVE = ".openfactory/floor-overlay.json";

export function floorOverlayRelative(factoryId?: string): string {
  if (!factoryId) {
    return FLOOR_OVERLAY_RELATIVE;
  }
  return `.openfactory/floor-overlay.${factoryId}.json`;
}

export const RECEIPT_KEYS = [
  "approach",
  "intent",
  "experience",
  "technical",
  "runnable",
  "dependency",
  "knowledge",
  "integrity",
] as const;

export const PROVEN_PRODUCT_ROLES = [
  "discovery",
  "research",
  "design",
  "approach",
  "approachReview",
  "architecture",
  "architectureReview",
  "implementation",
  "integration",
  "checking",
] as const;

export const FloorOverlaySchema = z
  .object({
    factoryId: FactoryIdSchema.optional(),
    activityRevision: z.number().int().nonnegative().optional(),
    artifactCommit: z.string().min(1).optional(),
    recordedBindings: z.record(z.string(), ResolvedStationBindingSchema).optional(),
    tasks: z
      .array(
        z
          .object({
            id: z.string().min(1),
            status: EngineFactSchema,
            dependsOn: z.array(z.string()).optional(),
            instructions: z.string().min(1).optional(),
            controlState: z.enum(["pausing", "paused"]).optional(),
            timing: StationTimingSchema.optional(),
          })
          .strict(),
      )
      .optional(),
    ran: z.array(z.string()).optional(),
    pendingDecision: DecisionRequestSchema.nullable().optional(),
    receipts: ReceiptPresenceSchema.optional(),
    runnable: RunnableHandoffReceiptSchema.nullable().optional(),
    error: z.string().nullable().optional(),
    providerRetryIssue: ProviderRetryIssueSchema.nullable().optional(),
    lastStationProviderIssue: LastStationProviderIssueSchema.nullable().optional(),
    piGoalNotice: z.string().min(1).nullable().optional(),
    activeStationId: z.string().nullable().optional(),
    previewUrl: z.string().min(1).nullable().optional(),
    previewPort: z.number().int().min(1).max(65_535).optional(),
    previewAutoStartSuppressed: z.boolean().optional(),
    startThread: z.enum(["fresh", "watch"]).optional(),
    productLook: z.enum(["verified", "pending", "failed", "skipped"]).optional(),
  })
  .strip();

export interface FloorOverlay {
  factoryId?: string;
  activityRevision?: number;
  artifactCommit?: string;
  recordedBindings?: Record<string, ResolvedStationBinding>;
  tasks?: Array<{
    id: string;
    status: EngineFact;
    dependsOn?: string[];
    instructions?: string;
    controlState?: "pausing" | "paused";
    timing?: StationTiming;
  }>;
  ran?: string[];
  pendingDecision?: DecisionRequestV1 | null;
  receipts?: ReceiptPresence;
  runnable?: RunnableHandoffReceipt | null;
  error?: string | null;
  providerRetryIssue?: ProviderRetryIssue | null;
  lastStationProviderIssue?: LastStationProviderIssue | null;
  piGoalNotice?: string | null;
  activeStationId?: string | null;
  steerTarget?: { stationId: string; agentId: string } | null;
  runReport?: FactoryRunReport;
  pageProof?: PageProof | null;
  screenshotCaptured?: boolean;
  screenshotPng?: Buffer | null;
  previewUrl?: string | null;
  /** Internal Factory-scoped preview origin; never projected through the RPC snapshot. */
  previewPort?: number;
  previewAutoStartSuppressed?: boolean;
  /** Persist Start a new run so Cmd+R does not restore Watch. */
  startThread?: "fresh" | "watch";
  productLook?: "verified" | "pending" | "failed" | "skipped";
}

function overlayStationRole(stationId: string): string {
  if (stationId.startsWith("station_implementation_")) {
    return "implementation";
  }
  if (stationId.startsWith("station_")) {
    return stationId.slice("station_".length);
  }
  return "station";
}

export function applyOverlay(snapshot: FactorySnapshot, overlay: FloorOverlay): FactorySnapshot {
  const overlayTasks = overlay.tasks ?? [];
  const overlayTasksById = new Map(overlayTasks.map((task) => [task.id, task]));
  const keepLedger =
    overlayTasks.length === 0
      ? snapshot.watch.tasks
      : snapshot.watch.tasks.filter(
          (task) => task.role === "governor" || overlayTasks.some((item) => item.id === task.id),
        );
  const next: FactorySnapshot = {
    ...snapshot,
    activityRevision: overlay.activityRevision ?? snapshot.activityRevision,
    plane: overlay.pendingDecision ? "input" : snapshot.plane,
    pendingDecision: overlay.pendingDecision ?? snapshot.pendingDecision ?? null,
    receipts: overlay.receipts ?? snapshot.receipts,
    runnable: overlay.runnable !== undefined ? overlay.runnable : (snapshot.runnable ?? null),
    error: overlay.error !== undefined ? overlay.error : (snapshot.error ?? null),
    piGoalNotice: overlay.piGoalNotice !== undefined ? overlay.piGoalNotice : snapshot.piGoalNotice,
    providerRetryIssue:
      overlay.providerRetryIssue !== undefined
        ? overlay.providerRetryIssue
        : snapshot.providerRetryIssue,
    lastStationProviderIssue:
      overlay.lastStationProviderIssue !== undefined
        ? overlay.lastStationProviderIssue
        : snapshot.lastStationProviderIssue,
    activeStationId:
      overlay.activeStationId !== undefined
        ? overlay.activeStationId
        : (snapshot.activeStationId ?? null),
    steerTarget:
      overlay.steerTarget !== undefined ? overlay.steerTarget : (snapshot.steerTarget ?? null),
    runReport: overlay.runReport ?? snapshot.runReport,
    previewUrl:
      overlay.previewUrl !== undefined ? overlay.previewUrl : (snapshot.previewUrl ?? null),
    previewAutoStartSuppressed:
      overlay.previewAutoStartSuppressed !== undefined
        ? overlay.previewAutoStartSuppressed
        : (snapshot.previewAutoStartSuppressed ?? false),
    startThread: overlay.startThread !== undefined ? overlay.startThread : snapshot.startThread,
    watch: {
      ...snapshot.watch,
      routing: {
        ...snapshot.watch.routing,
        why:
          overlay.error !== undefined && overlay.error ? overlay.error : snapshot.watch.routing.why,
        ran: overlay.ran ?? snapshot.watch.routing.ran,
      },
      tasks: [
        ...keepLedger.map((task) => {
          const overlayTask = overlayTasksById.get(task.id);
          const status = overlayTask?.status ?? task.status;
          const recorded = status === "completed" ? overlay.recordedBindings?.[task.id] : undefined;
          return {
            ...task,
            status,
            dependsOn: overlayTask?.dependsOn ?? task.dependsOn,
            ...(overlayTask?.instructions ? { instructions: overlayTask.instructions } : {}),
            ...(recorded
              ? {
                  agentId: recorded.agentId,
                  provider: recorded.provider,
                  agentActivity: "missing" as const,
                  attentionReason: undefined,
                }
              : {}),
            ...(status === "completed" && overlay.recordedBindings !== undefined && !recorded
              ? {
                  agentId: undefined,
                  provider: undefined,
                  agentActivity: "missing" as const,
                  attentionReason: undefined,
                }
              : {}),
          };
        }),
        ...overlayTasks
          .filter((task) => !keepLedger.some((known) => known.id === task.id))
          .map((task) => {
            const role = overlayStationRole(task.id);
            const recorded =
              task.status === "completed" ? overlay.recordedBindings?.[task.id] : undefined;
            return {
              id: task.id,
              role,
              label: displayNameForStation(role, task.id),
              status: task.status,
              dependsOn: task.dependsOn ?? [],
              ...(task.instructions ? { instructions: task.instructions } : {}),
              ...(recorded
                ? {
                    agentId: recorded.agentId,
                    provider: recorded.provider,
                    agentActivity: "missing" as const,
                  }
                : {}),
            };
          }),
      ],
    },
  };
  if (next.watch.tasks.some((task) => task.role !== "governor")) {
    const nowMs = Date.now();
    const estimateInput = {
      stations: next.watch.tasks
        .filter((task) => task.role !== "governor")
        .map((task) => ({
          id: task.id,
          role: task.role,
          dependsOn: task.dependsOn,
        })),
      tasks: next.watch.tasks
        .filter((task) => task.role !== "governor")
        .map((task) => ({
          id: task.id,
          status: task.status,
          timing: overlayTasksById.get(task.id)?.timing,
        })),
      maxConcurrentStations: next.estimateParallelism ?? (next.mode === "pull_request" ? 1 : 3),
      nowMs,
    };
    const estimated = estimateFactoryWork(estimateInput);
    next.workEstimate = {
      ...estimated,
      remainingIfResumedMinutes: next.estimateGraphInvalid
        ? null
        : estimateRemainingBuildWork(estimateInput),
      ...(next.estimateGraphInvalid ? { overallMinutes: null } : {}),
      calculatedAt: new Date(nowMs).toISOString(),
    };
  } else {
    next.workEstimate = undefined;
  }
  return next;
}

export function emptyReceipts(): ReceiptPresence {
  return {
    approach: false,
    intent: false,
    experience: false,
    technical: false,
    runnable: false,
    dependency: false,
    knowledge: false,
    integrity: false,
  };
}

export function receiptsFromCompletedRoles(
  roles: string[],
  overlay: ReceiptPresence = emptyReceipts(),
): ReceiptPresence {
  const completed = new Set(roles);
  return {
    ...overlay,
    intent: overlay.intent || completed.has("discovery"),
    experience: overlay.experience || completed.has("design"),
    approach: overlay.approach || completed.has("approachReview") || completed.has("approach"),
    technical:
      overlay.technical ||
      completed.has("architectureReview") ||
      completed.has("architecture") ||
      completed.has("implementation"),
    knowledge: overlay.knowledge || completed.has("documentation"),
    integrity: overlay.integrity || completed.has("checking"),
    dependency: overlay.dependency || completed.has("research") || completed.has("implementation"),
  };
}

export function mergeReceipts(
  ...parts: Array<Partial<ReceiptPresence> | undefined>
): ReceiptPresence {
  const merged = emptyReceipts();
  for (const part of parts) {
    if (!part) {
      continue;
    }
    for (const key of RECEIPT_KEYS) {
      if (part[key]) {
        merged[key] = true;
      }
    }
  }
  return merged;
}

export function mergeFloorOverlays(...parts: Array<FloorOverlay | undefined>): FloorOverlay {
  let merged: FloorOverlay = {};
  for (const part of parts) {
    if (!part) {
      continue;
    }
    merged = {
      ...merged,
      ...part,
      receipts: mergeReceipts(merged.receipts, part.receipts),
      runnable: part.runnable ?? merged.runnable,
      tasks: part.tasks ?? merged.tasks,
      ran: part.ran ?? merged.ran,
      pendingDecision:
        part.pendingDecision !== undefined ? part.pendingDecision : merged.pendingDecision,
      previewUrl: part.previewUrl !== undefined ? part.previewUrl : merged.previewUrl,
      previewPort: part.previewPort !== undefined ? part.previewPort : merged.previewPort,
      previewAutoStartSuppressed:
        part.previewAutoStartSuppressed !== undefined
          ? part.previewAutoStartSuppressed
          : merged.previewAutoStartSuppressed,
      startThread: part.startThread !== undefined ? part.startThread : merged.startThread,
      productLook: part.productLook ?? merged.productLook,
    };
  }
  return merged;
}

export function overlayWithSalvagedRunnable(
  disk: FloorOverlay,
  reconstructed: FloorOverlay,
): FloorOverlay {
  if (disk.runnable || !reconstructed.runnable) {
    return disk;
  }
  const patch: FloorOverlay = { runnable: reconstructed.runnable };
  if (reconstructed.receipts?.runnable) {
    patch.receipts = { ...emptyReceipts(), runnable: true };
  }
  const merged = mergeFloorOverlays(disk, patch);
  if (disk.error === "No start command was found on the captured artifact") {
    return { ...merged, error: null };
  }
  return merged;
}

export function overlayAfterAcceptPlan(prior: FloorOverlay): FloorOverlay {
  return {
    ...prior,
    pendingDecision: null,
    error: null,
    providerRetryIssue: null,
    startThread: "watch",
  };
}

export function overlayForLiveRun(overlay: FloorOverlay, status: string): FloorOverlay {
  if (status !== "running") {
    return overlay;
  }
  if (overlay.pendingDecision?.id !== "waiting_for_provider") {
    return overlay;
  }
  return {
    ...overlay,
    pendingDecision: null,
    error: null,
    providerRetryIssue: null,
  };
}

export function persistableOverlay(overlay: FloorOverlay): FloorOverlay {
  return {
    factoryId: overlay.factoryId,
    activityRevision: overlay.activityRevision,
    artifactCommit: overlay.artifactCommit,
    recordedBindings: overlay.recordedBindings,
    receipts: overlay.receipts,
    runnable: overlay.runnable ?? null,
    tasks: overlay.tasks,
    ran: overlay.ran,
    pendingDecision: overlay.pendingDecision ?? null,
    error: overlay.error ?? null,
    providerRetryIssue: overlay.providerRetryIssue ?? null,
    lastStationProviderIssue: overlay.lastStationProviderIssue ?? null,
    activeStationId: overlay.activeStationId ?? null,
    previewUrl: overlay.previewUrl ?? null,
    previewPort: overlay.previewPort,
    previewAutoStartSuppressed: overlay.previewAutoStartSuppressed,
    startThread: overlay.startThread,
    productLook: overlay.productLook,
  };
}

export function salvageChangedDisk(disk: FloorOverlay | undefined, overlay: FloorOverlay): boolean {
  if (!disk) {
    return overlay.runnable != null || overlay.error !== undefined;
  }
  return JSON.stringify(persistableOverlay(disk)) !== JSON.stringify(persistableOverlay(overlay));
}
