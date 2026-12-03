import type { FloorOverlay } from "./projections/floor-overlay.shared";
import { stationFailedDecision } from "./governor/decisions.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

const SUPPORT_ROLES = new Set(["documentation", "handoff", "governor"]);

/**
 * When a writer station failed but delivery never sealed a Retry decision
 * (Factory4-class desync), Floor self-heals on present: station_failed +
 * needs_attention instead of leaving status=running with a dead overlay.
 * A sealed waiting_for_provider decision stays a provider stall, even if
 * Checker is the failed station.
 */
export function healFailedStationPresentation(input: {
  overlay: FloorOverlay;
  status: FactorySnapshot["status"];
}): {
  overlay: FloorOverlay;
  status: FactorySnapshot["status"];
  healed: boolean;
} {
  // Quota/auth stalls keep the provider Floor even when the Checker task is
  // failed. Rewriting those to needs_attention hid Retry/Recover.
  if (input.overlay.pendingDecision?.id === "waiting_for_provider") {
    if (input.status === "waiting_for_provider") {
      return { overlay: input.overlay, status: input.status, healed: false };
    }
    return {
      overlay: input.overlay,
      status: "waiting_for_provider",
      healed: true,
    };
  }
  const failed = failedProductStationIds(input.overlay);
  if (failed.length === 0) {
    return { overlay: input.overlay, status: input.status, healed: false };
  }
  if (input.overlay.pendingDecision) {
    if (input.status === "running" || input.status === "forming") {
      return {
        overlay: input.overlay,
        status: "needs_attention",
        healed: true,
      };
    }
    return { overlay: input.overlay, status: input.status, healed: false };
  }
  const detail =
    typeof input.overlay.error === "string" && input.overlay.error.trim().length > 0
      ? input.overlay.error.trim()
      : `Station failed: ${failed[0]}`;
  return {
    overlay: {
      ...input.overlay,
      error: detail,
      pendingDecision: stationFailedDecision(detail),
    },
    status: "needs_attention",
    healed: true,
  };
}

export function failedProductStationIds(overlay: FloorOverlay): string[] {
  const tasks = overlay.tasks ?? [];
  return tasks
    .filter((task) => task.status === "failed")
    .map((task) => task.id)
    .filter((id) => !isSupportStationId(id));
}

function isSupportStationId(stationId: string): boolean {
  const role = stationId.startsWith("station_")
    ? (stationId.slice("station_".length).split("_")[0] ?? "")
    : stationId;
  return SUPPORT_ROLES.has(role) || stationId.includes("documentation");
}
