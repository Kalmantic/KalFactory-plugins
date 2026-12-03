// There is no Prototype tab: Output opens as soon as a clickable version exists, and its
// Open in browser is how you look at it.
export type FloorStage = "floor" | "brief" | "wiki" | "verification" | "output";

export const FLOOR_STAGES: readonly FloorStage[] = [
  "floor",
  "brief",
  "wiki",
  "verification",
  "output",
];

const STAGE_RANK: Record<FloorStage, number> = {
  floor: 0,
  brief: 1,
  wiki: 2,
  verification: 3,
  output: 4,
};

export interface FloorStageSnapshot {
  status: string;
  plane?: string;
  deliveryLabel: string | null;
  pendingDecision?: { id: string } | null;
  receipts?: { experience?: boolean; runnable?: boolean } | null;
  runnable?: { ready: boolean; crashed: boolean; startCommand?: readonly string[] } | null;
}

export function labelForFloorStage(stage: FloorStage): string {
  switch (stage) {
    case "floor":
      return "Agent Squad";
    case "brief":
      return "Brief";
    case "wiki":
      return "Wiki";
    case "verification":
      return "Verification";
    case "output":
      return "Output";
  }
}

export function prototypeAvailable(snapshot: FloorStageSnapshot | null): boolean {
  if (!snapshot) {
    return false;
  }
  if (snapshot.receipts?.experience || snapshot.receipts?.runnable) {
    return true;
  }
  return Boolean(snapshot.runnable?.ready && !snapshot.runnable?.crashed);
}

export function productIsStartable(snapshot: FloorStageSnapshot | null): boolean {
  if (!snapshot) {
    return false;
  }
  if ((snapshot.runnable?.startCommand?.length ?? 0) > 0) {
    return true;
  }
  if (snapshot.receipts?.runnable) {
    return true;
  }
  return Boolean(snapshot.runnable?.ready && !snapshot.runnable?.crashed);
}

export function deriveFloorStage(snapshot: FloorStageSnapshot | null): FloorStage {
  if (!snapshot) {
    return "floor";
  }
  if (
    snapshot.deliveryLabel ||
    snapshot.status === "verified" ||
    snapshot.status === "verified_with_gaps" ||
    snapshot.status === "delivered_single_path"
  ) {
    return "output";
  }
  if (snapshot.plane === "verification" || snapshot.pendingDecision?.id === "accept_gap") {
    return "verification";
  }
  return "floor";
}

export function stageIsReached(
  derived: FloorStage,
  stage: FloorStage,
  snapshot: FloorStageSnapshot | null = null,
): boolean {
  if (
    (stage === "verification" || stage === "brief" || stage === "wiki") &&
    snapshot &&
    STAGE_RANK[derived] >= STAGE_RANK.floor
  ) {
    return true;
  }
  const outputOpen =
    stage === "output" &&
    (snapshot?.status === "archived" ||
      productIsStartable(snapshot) ||
      prototypeAvailable(snapshot)) &&
    STAGE_RANK[derived] >= STAGE_RANK.floor;
  if (outputOpen) {
    return true;
  }
  return STAGE_RANK[stage] <= STAGE_RANK[derived];
}

export function resolveFloorStage(
  derived: FloorStage,
  picked: FloorStage | null,
  snapshot: FloorStageSnapshot | null = null,
): FloorStage {
  if (picked && stageIsReached(derived, picked, snapshot)) {
    return picked;
  }
  return derived;
}
