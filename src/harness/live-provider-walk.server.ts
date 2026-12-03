import type { ProviderModelRef } from "../ids.shared";
import { nextBinding } from "./failover.server";
import type { ProviderCapability } from "./provider-capabilities.server";
import type { ProviderHealthTracker } from "./provider-health.server";

const alwaysEligible: ProviderHealthTracker = {
  observeSuccess() {},
  observeFailure({ binding }) {
    return { binding, token: Symbol(binding) };
  },
  refineQuotaScope() {
    return false;
  },
  isEligible() {
    return true;
  },
  lease(binding, independenceClass) {
    return {
      binding,
      independenceClass,
      state: "unknown",
      observedAt: new Date().toISOString(),
      circuitUntil: null,
      lastFailure: null,
    };
  },
};

export function walkHealth(health?: ProviderHealthTracker): ProviderHealthTracker {
  return health ?? alwaysEligible;
}

export async function walkLiveBindings<T>(input: {
  preferred: ProviderModelRef;
  pool: readonly ProviderModelRef[];
  health?: ProviderHealthTracker;
  capabilities?: ProviderCapability[];
  maxAttempts: number;
  signal?: AbortSignal;
  attempt: (binding: ProviderModelRef) => Promise<"continue" | T>;
}): Promise<T | undefined> {
  const health = walkHealth(input.health);
  const capabilities = input.capabilities ?? [];
  const pool = [...input.pool];
  const attempted: ProviderModelRef[] = [];
  while (attempted.length < input.maxAttempts) {
    input.signal?.throwIfAborted();
    const binding =
      attempted.length === 0 && health.isEligible(input.preferred)
        ? input.preferred
        : nextBinding({
            pool,
            attempted,
            health,
            capabilities,
          });
    if (!binding) {
      return undefined;
    }
    attempted.push(binding);
    const result = await input.attempt(binding);
    input.signal?.throwIfAborted();
    if (result !== "continue") {
      return result;
    }
  }
  input.signal?.throwIfAborted();
  return undefined;
}
