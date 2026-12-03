import { checkpointProgressRequiresNewFactory } from "./factory-checkpoint-progress.shared";
import { pickFactoryToDisplay } from "./factory-resume.shared";
import type { FactoryStatus } from "./contracts.shared";

export type FactoryRestorePhase = "preflight" | "snapshot";

export function factoryRestoreCopy(phase: FactoryRestorePhase): string {
  if (phase === "preflight") {
    return "Loading this Factory’s saved Agent Squad…";
  }
  return "Loading the run…";
}

/** Restore is a banner over Watch. Stop stays on that Watch while restoring. */
export function restoringHidesStop(): boolean {
  return false;
}

/** Next-run offer may hide Stop after restore. The restore banner itself never does. */
export function restoreHideStop(input: { restoring: boolean; nextRunOfferShow: boolean }): boolean {
  if (input.restoring || restoringHidesStop()) {
    return false;
  }
  return input.nextRunOfferShow;
}

/** Present the best loaded Floor as soon as one snapshot exists so Stop stays visible. */
export function presentExactRestoreSnapshot<
  T extends { status: FactoryStatus; error?: string | null },
>(loaded: readonly T[]): T | null {
  if (restoringHidesStop() || loaded.length === 0) {
    return null;
  }
  const pick = pickFactoryToDisplay(loaded);
  if (!pick || checkpointProgressRequiresNewFactory({ message: pick.error ?? null })) {
    return null;
  }
  return pick;
}
