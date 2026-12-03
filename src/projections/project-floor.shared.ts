import {
  stationSourceRole,
  type EngineFact,
  type FactoryPlan,
  type FactoryStatus,
} from "../contracts.shared";
import { PROVIDER_LOGIN_STEPS, stationFailedDecision } from "../governor/decisions.shared";
import { compileStationGraph, type CompiledStation } from "../engine/compile-graph.shared";
import { NativeEngineError } from "../engine/errors.shared";
import type { LedgerSnapshot } from "../recovery/ledger-state.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { FloorOverlay } from "./floor-overlay.shared";
import { GOVERNOR_TASK_ID, displayNameForStation } from "./watch-squads.shared";
import { estimateFactoryWork, estimateRemainingBuildWork } from "./factory-estimate.shared";
import { configuredGovernorGoal } from "../templates/role-prompts.shared";

export function projectFloorSnapshot(
  snapshot: LedgerSnapshot,
  overlay: FloorOverlay = {},
  customDependenciesByStation?: Readonly<Record<string, readonly string[]>>,
): FactorySnapshot {
  const plan = snapshot.plan;
  let compiled: CompiledStation[] = [];
  let graphError: string | null = null;
  if (plan) {
    try {
      compiled = compileStationGraph(plan.stations, { customDependenciesByStation });
    } catch (error) {
      if (!(error instanceof NativeEngineError)) {
        throw error;
      }
      graphError = error.message;
    }
  }
  const compiledById = new Map(compiled.map((task) => [task.id, task]));
  const taskStatus = new Map((overlay.tasks ?? []).map((task) => [task.id, task.status]));
  const governorProvider =
    snapshot.assembly.governorProvider === "auto"
      ? snapshot.assembly.defaultMakerProvider
      : snapshot.assembly.governorProvider;
  const stations = plan
    ? plan.stations.map((station) => ({
        id: station.stationId,
        role: stationSourceRole(station),
        label:
          station.identity?.name ??
          plan.rolePromptSnapshot?.profiles.find(
            (profile) => profile.role === stationSourceRole(station),
          )?.name ??
          station.name ??
          displayNameForStation(stationSourceRole(station), station.stationId),
        status: taskStatus.get(station.stationId) ?? "accepted",
        provider: station.provider,
        dependsOn: compiledById.get(station.stationId)?.dependsOn ?? [],
        ...(station.instructions?.trim() ? { instructions: station.instructions.trim() } : {}),
        ...(station.identity ? { identity: station.identity } : {}),
      }))
    : [];
  const nowMs = Date.now();
  // A single conservative capacity prevents split writers from being forecast as
  // more parallel than the engine can dispatch. Reader lanes may finish sooner.
  const estimateParallelism = Math.min(
    snapshot.assembly.limits.maxConcurrentStations,
    snapshot.assembly.limits.maxConcurrentWriters,
    plan?.executionStrategy?.requestedWriterConcurrency ??
      snapshot.assembly.limits.maxConcurrentWriters,
  );
  const workEstimate =
    plan && stations.length > 0
      ? (() => {
          const estimateInput = {
            stations: stations.map((station) => ({
              id: station.id,
              role: station.role,
              dependsOn: station.dependsOn,
            })),
            tasks: stations.map((station) => ({
              id: station.id,
              status: station.status,
              timing: overlay.tasks?.find((task) => task.id === station.id)?.timing,
            })),
            maxConcurrentStations: estimateParallelism,
            nowMs,
          };
          return {
            ...estimateFactoryWork(estimateInput),
            remainingIfResumedMinutes: graphError
              ? null
              : estimateRemainingBuildWork(estimateInput),
            ...(graphError ? { overallMinutes: null } : {}),
            calculatedAt: new Date(nowMs).toISOString(),
          };
        })()
      : undefined;
  return {
    factoryId: snapshot.factoryId,
    revision: snapshot.revision,
    activityRevision: overlay.activityRevision,
    status: snapshot.status,
    plane: overlay.pendingDecision ? "input" : "watch",
    goal: snapshot.goal,
    mode: snapshot.assembly.mode,
    executionWorkspaceId: snapshot.executionWorkspaceId,
    workEstimate,
    ...(graphError ? { estimateGraphInvalid: true } : {}),
    estimateParallelism,
    launchFingerprint: snapshot.launchFingerprint,
    legacyUpgradeVerificationAvailable: snapshot.packId !== "app-maker-checker.v1",
    deliveryLabel: deliveryLabel(snapshot.status),
    ...(snapshot.reviewPromotion && deliveryLabel(snapshot.status)
      ? { reviewBranch: snapshot.reviewPromotion.branch }
      : {}),
    pendingDecision: overlay.pendingDecision ?? null,
    receipts: overlay.receipts,
    runnable: overlay.runnable ?? null,
    previewUrl: overlay.previewUrl ?? null,
    previewAutoStartSuppressed: overlay.previewAutoStartSuppressed ?? false,
    startThread: overlay.startThread,
    error: overlay.error ?? graphError ?? null,
    activeStationId: overlay.activeStationId ?? null,
    steerTarget: overlay.steerTarget ?? null,
    runReport: overlay.runReport,
    linkedFromFactoryId: snapshot.linkedFromFactoryId,
    recoveryTier: snapshot.recoveryTier,
    watch: {
      routing: {
        decidedTeam: plan ? plan.stations.map((station) => station.name ?? station.role) : [],
        why: overlay.error ?? graphError ?? routingWhy(plan),
        ran: overlay.ran ?? [],
      },
      tasks: [
        {
          id: GOVERNOR_TASK_ID,
          role: "governor",
          label: "Governor",
          status: taskStatus.get(GOVERNOR_TASK_ID) ?? governorFact(snapshot.status, overlay),
          provider: governorProvider,
          dependsOn: [],
          instructions: configuredGovernorGoal(plan?.rolePromptSnapshot),
        },
        ...stations,
      ],
      spans: [],
    },
  };
}

export function applyDeliveryReviewIntegrity(snapshot: FactorySnapshot): FactorySnapshot {
  if (!deliveryLabel(snapshot.status) || !snapshot.runReport) {
    return snapshot;
  }
  const markerless = snapshot.runReport.chains.filter(
    (chain) => chain.bindingEvidence !== "resolved",
  );
  const runReport =
    markerless.length === 0
      ? snapshot.runReport
      : {
          ...snapshot.runReport,
          chains: snapshot.runReport.chains.map((chain) =>
            chain.bindingEvidence === "resolved"
              ? chain
              : {
                  ...chain,
                  makerProvider: "not recorded",
                  checkerProvider: "not recorded",
                  independence: "single_path" as const,
                },
          ),
          verified: snapshot.runReport.verified.filter(
            (label) => !markerless.some((chain) => chain.label === label),
          ),
          notVerified: [
            ...new Set([
              ...(snapshot.runReport.notVerified ?? []),
              ...markerless.map((chain) => chain.label),
            ]),
          ],
          humanCounterfactual:
            "Provider identities were not recorded for this historical run. Refresh verification before relying on an independence claim.",
        };
  const blocked = runReport.chains.find((chain) => chain.verdict !== "accept");
  if (!blocked) {
    if (markerless.length === 0) {
      return runReport === snapshot.runReport ? snapshot : { ...snapshot, runReport };
    }
    if (snapshot.status !== "verified") {
      return runReport === snapshot.runReport ? snapshot : { ...snapshot, runReport };
    }
    return {
      ...snapshot,
      runReport,
      status: "verified_with_gaps",
      deliveryLabel: "verified_with_gaps",
      pendingDecision: null,
      error: null,
    };
  }
  const detail = `Independent verification was not completed: ${blocked.checkerName} reported ${blocked.verdict}. Retry verification against the preserved Maker output.`;
  return needsVerification(snapshot, runReport, detail);
}

function needsVerification(
  snapshot: FactorySnapshot,
  runReport: FactorySnapshot["runReport"],
  detail: string,
): FactorySnapshot {
  return {
    ...snapshot,
    runReport,
    status: "needs_attention",
    deliveryLabel: null,
    plane: "input",
    pendingDecision: stationFailedDecision(detail),
    error: detail,
    watch: {
      ...snapshot.watch,
      tasks: snapshot.watch.tasks.map((task) =>
        task.id === GOVERNOR_TASK_ID ? { ...task, status: "waiting" } : task,
      ),
    },
  };
}

function governorFact(status: FactoryStatus, overlay: FloorOverlay): EngineFact {
  if (status === "archived") {
    return "canceled";
  }
  if (status === "failed") {
    return "failed";
  }
  if (
    status === "verified" ||
    status === "verified_with_gaps" ||
    status === "delivered_single_path"
  ) {
    return "completed";
  }
  if (
    overlay.pendingDecision ||
    status === "needs_attention" ||
    status === "waiting_for_provider"
  ) {
    return "waiting";
  }
  if (status === "running") {
    return "started";
  }
  return "accepted";
}

function routingWhy(plan: FactoryPlan | null): string {
  if (!plan) {
    return "No accepted plan yet";
  }
  if (plan.resolvedAssurance === "waiting_for_provider") {
    return PROVIDER_LOGIN_STEPS;
  }
  return `Formation ${plan.resolvedAssurance}`;
}

function deliveryLabel(status: FactoryStatus): FactorySnapshot["deliveryLabel"] {
  if (
    status === "verified" ||
    status === "verified_with_gaps" ||
    status === "delivered_single_path"
  ) {
    return status;
  }
  return null;
}
