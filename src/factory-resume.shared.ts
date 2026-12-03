import type { FactoryCommand, FactoryStatus } from "./contracts.shared";

const DISPLAY_RANK: Record<FactoryStatus, number> = {
  running: 0,
  forming: 1,
  waiting_for_provider: 2,
  needs_attention: 3,
  verified: 4,
  verified_with_gaps: 5,
  delivered_single_path: 6,
  failed: 7,
  archived: 8,
};

// Restoring the view must not restart agents or hide a stopped run's output.
export function pickFactoryToDisplay<
  T extends { status: FactoryStatus; startThread?: "fresh" | "watch" | null },
>(snapshots: readonly T[]): T | null {
  return (
    [...snapshots]
      .filter((snapshot) => snapshot.startThread !== "fresh")
      .sort((left, right) => DISPLAY_RANK[left.status] - DISPLAY_RANK[right.status])[0] ?? null
  );
}

/** Reopening or retrying the same exhausted review must address the same linked run. */
export function repairRunCommand(snapshot: {
  factoryId: string;
  revision: number;
  activityRevision?: number;
  retryActivityRevision?: number;
}): FactoryCommand {
  const activityRevision = snapshot.retryActivityRevision ?? snapshot.activityRevision;
  return {
    id: `cmd_start_repair_${snapshot.factoryId}_${activityRevision ?? snapshot.revision}`,
    kind: "start_repair",
    expectedRevision: snapshot.revision,
    expectedActivityRevision: activityRevision,
  };
}

/** A mismatched or unreadable checkpoint cannot restart; the same parent yields one linked run. */
export function replacementRunCommand(snapshot: {
  factoryId: string;
  revision: number;
}): FactoryCommand {
  return {
    id: `cmd_continue_improving_${snapshot.factoryId}_${snapshot.revision}`,
    kind: "continue_improving",
    expectedRevision: snapshot.revision,
  };
}

/** Restart, Retry, and Start Factory retry the same checkpoint instead of minting a new command. */
export function acceptPlanCommand(snapshot: {
  factoryId: string;
  revision: number;
  activityRevision?: number;
  retryActivityRevision?: number;
}): FactoryCommand {
  const activityRevision = snapshot.retryActivityRevision ?? snapshot.activityRevision;
  return {
    id: `cmd_accept_plan_${snapshot.factoryId}_${snapshot.revision}`,
    kind: "accept_plan",
    expectedRevision: snapshot.revision,
    ...(activityRevision === undefined ? {} : { expectedActivityRevision: activityRevision }),
  };
}

/** Simple apps that predate reviewed intent open one linked review per parent revision. */
export function reviewLegacyIntentCommand(snapshot: {
  factoryId: string;
  revision: number;
}): FactoryCommand {
  return {
    id: `cmd_review_legacy_intent_${snapshot.factoryId}_${snapshot.revision}`,
    kind: "review_legacy_intent",
    expectedRevision: snapshot.revision,
  };
}
