import type { ProviderModelRef } from "../ids.shared";
import type { ProviderCapability } from "./provider-capabilities.server";
import type { ProviderHealthTracker } from "./provider-health.server";
import { compareFactoryMakerBindings } from "./factory-pool.shared";

export function providerId(ref: ProviderModelRef): string {
  return ref.slice(0, ref.indexOf("/"));
}

export function capabilityFor(
  ref: ProviderModelRef,
  capabilities: ProviderCapability[],
): ProviderCapability | null {
  return (
    capabilities.find((capability) => capability.id === ref) ??
    (providerId(ref) === "pi" || providerId(ref) === "factory-goose"
      ? null
      : (capabilities.find((capability) => capability.id === providerId(ref)) ?? null))
  );
}

export function nextBinding(input: {
  pool: ProviderModelRef[];
  attempted: ProviderModelRef[];
  health: ProviderHealthTracker;
  capabilities: ProviderCapability[];
  preferDifferentClassFrom?: string | null;
}): ProviderModelRef | null {
  const unattempted = input.pool.filter((binding) => !input.attempted.includes(binding));
  const eligible = unattempted.filter((binding) => input.health.isEligible(binding));
  if (input.preferDifferentClassFrom) {
    const differentEligible = eligible.filter((binding) => {
      const capability = capabilityFor(binding, input.capabilities);
      return capability !== null && capability.independenceClass !== input.preferDifferentClassFrom;
    });
    const ranked = rankedBinding(differentEligible);
    if (ranked) {
      return ranked;
    }
  }
  if (eligible.length > 0) {
    return rankedBinding(eligible);
  }
  return null;
}

function rankedBinding(bindings: readonly ProviderModelRef[]): ProviderModelRef | null {
  return bindings.slice().sort(compareFactoryMakerBindings)[0] ?? null;
}
