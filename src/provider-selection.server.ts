import { createHash } from "node:crypto";
import type { ProviderModelRef } from "./ids.shared";
import type { FactoryProviderSelectionSnapshotV1 } from "./provider-selection.shared";
import { bindingIndependenceClass } from "./harness/provider-binding-identity.shared";

export function factoryProviderSelectionSnapshot(input: {
  automaticDefaults: readonly ProviderModelRef[];
  explicitBindings: readonly ProviderModelRef[];
  resolvedProviderClasses: Readonly<Record<string, string>>;
}): FactoryProviderSelectionSnapshotV1 {
  const automaticDefaults = [...new Set(input.automaticDefaults)].sort();
  const explicitBindings = [...new Set(input.explicitBindings)].sort();
  const bindings = [...new Set([...automaticDefaults, ...explicitBindings])].sort();
  const canonical = {
    schemaVersion: 1 as const,
    automaticDefaults,
    explicitBindings,
    resolvedClasses: bindings.map((binding) => ({
      binding,
      independenceClass: bindingIndependenceClass(binding, input.resolvedProviderClasses),
    })),
  };
  return {
    schemaVersion: 1,
    automaticDefaults,
    explicitBindings,
    digest: `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`,
  };
}
