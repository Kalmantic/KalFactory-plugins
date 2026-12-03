export interface HostCheckEligibilitySnapshot {
  status: string;
  runnable?: { ready: boolean; crashed: boolean } | null;
  receipts?: { runnable?: boolean } | null;
  error?: string | null;
}

export const MISSING_RUNNABLE_RECEIPT = "Delivery requires the runnable receipt";

// The host-check RPC remains responsible for deciding whether this Factory has
// a supported, sealed target. This only decides whether Output should offer
// that existing recovery control for a failed delivery.
export function shouldShowFactoryHostCheck(
  snapshot: HostCheckEligibilitySnapshot | null | undefined,
  factoryId: string | null,
): boolean {
  if (!factoryId || snapshot?.status !== "needs_attention" || !snapshot.runnable) {
    return false;
  }

  return (
    snapshot.runnable.crashed ||
    !snapshot.runnable.ready ||
    snapshot.receipts?.runnable === false ||
    snapshot.error === MISSING_RUNNABLE_RECEIPT
  );
}
