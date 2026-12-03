export const FACTORY_RELOAD_BLOCKED =
  "A Factory is running. Stop it or wait until it finishes, then reload.";

const RELOAD_BLOCKING_STATUSES = new Set([
  "forming",
  "running",
  "needs_attention",
  "waiting_for_provider",
]);

export interface FactoryReloadBlocker {
  factoryId: string;
  name: string;
  status: string;
  workspaceId: string | null;
}

export interface FactoryReloadGuardResult {
  ok: boolean;
  message: string | null;
  blockers?: FactoryReloadBlocker[];
}

export function factoryReloadBlockers(
  factories: readonly FactoryReloadBlocker[],
): FactoryReloadBlocker[] {
  return factories.filter((factory) => RELOAD_BLOCKING_STATUSES.has(factory.status));
}

export function factoryReloadBlockedReason(input: {
  startingCount: number;
  liveSessionCount: number;
  dispatchingCount: number;
  runningLedgerCount: number;
}): string | null {
  if (
    input.startingCount > 0 ||
    input.liveSessionCount > 0 ||
    input.dispatchingCount > 0 ||
    input.runningLedgerCount > 0
  ) {
    return FACTORY_RELOAD_BLOCKED;
  }
  return null;
}
