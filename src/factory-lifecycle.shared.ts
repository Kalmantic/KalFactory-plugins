import { isFloorActionStrip } from "./factory-stopped-strip.shared";
import { diagnoseFloorRecover, type FloorRecoverAction } from "./factory-recover.shared";
import { stationControlPresentation } from "./factory-station-controls-view.shared";
import type { FactoryStationControlState } from "./factory-station-control.shared";

export interface FactoryRunControls {
  canStop: boolean;
  canPause: boolean;
  canResume: boolean;
  canRecover: boolean;
  resumeRestarts: boolean;
  stopLabel: string;
  pauseLabel: string;
  resumeLabel: string;
  recoverLabel: string;
  recoverAction: FloorRecoverAction;
  considerNewRun: boolean;
  detachedLead: string | null;
  recoverLead: string | null;
}

export function snapshotRestoresEngine(): boolean {
  return false;
}

export function factoryRunControls(input: {
  status: string | null | undefined;
  hideStop?: boolean;
  engineAttached?: boolean;
  activityRevision: number | undefined;
  controls: readonly FactoryStationControlState[];
  pendingDecisionId?: string | null;
  error?: string | null;
  gitPresent?: boolean | null;
  providerCategory?: string | null;
  checkpointRequiresNewFactory?: boolean;
  quotaExhausted?: boolean;
}): FactoryRunControls {
  const status = input.status ?? null;
  const archived = status === "archived";
  const presentations = input.controls.map((control) =>
    stationControlPresentation(control, input.activityRevision),
  );
  const canPause = presentations.some((item) => item.canPause);
  const canResumeStations = presentations.some((item) => item.canResume);
  const detachedRunning = status === "running" && input.engineAttached === false;
  const resumeRestarts = archived;
  // FloorActionStrip owns the primary pathway actions — do not duplicate Resume /
  // Recover / Stop on the Watch toolbar for A (archived_restart) or B
  // (waiting_for_provider).
  const stripOwnsActions = isFloorActionStrip(input.pendingDecisionId);
  const recover = diagnoseFloorRecover({
    status,
    engineAttached: input.engineAttached,
    pendingDecisionId: input.pendingDecisionId,
    error: input.error,
    gitPresent: input.gitPresent,
    providerCategory: input.providerCategory,
    checkpointRequiresNewFactory: input.checkpointRequiresNewFactory,
    quotaExhausted: input.quotaExhausted,
  });
  return {
    canStop: Boolean(status) && !archived && input.hideStop !== true && !stripOwnsActions,
    canPause,
    canResume: !stripOwnsActions && (canResumeStations || detachedRunning || resumeRestarts),
    canRecover: recover.canRecover && !detachedRunning && !stripOwnsActions,
    resumeRestarts,
    stopLabel: "Stop Factory",
    pauseLabel: "Pause Factory",
    resumeLabel: "Resume Factory",
    recoverLabel: recover.recoverLabel,
    recoverAction: recover.action,
    considerNewRun: recover.considerNewRun,
    detachedLead: detachedRunning
      ? "Workers are not attached. Resume to continue this Factory, or Stop to release it."
      : null,
    recoverLead: detachedRunning || stripOwnsActions ? null : recover.lead,
  };
}
