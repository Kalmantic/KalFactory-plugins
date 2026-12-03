import { bindingIndependenceClass } from "../harness/provider-binding-identity.shared";
import type { ProviderModelRef } from "../ids.shared";
import type { HostProviderCatalog } from "../templates/providers.server";

export interface ProviderPoolEntry {
  provider: ProviderModelRef;
  independenceClass: string | null;
  isDefault: boolean;
  signedOut: boolean;
}

/**
 * The live pool in the host's own order. The host already knows which model it
 * prefers and in what order, so the pool is read, never re-ranked here.
 */
export function providerPoolEntries(input: {
  catalog: HostProviderCatalog;
  classes: Readonly<Record<string, string>>;
}): ProviderPoolEntry[] {
  const order = input.catalog.modelOrder?.length
    ? input.catalog.modelOrder
    : input.catalog.bindings;
  const defaults = new Set(input.catalog.defaultBindings);
  const signedOut = new Set(
    input.catalog.providers
      .filter((provider) => provider.authStatus === "unauthenticated")
      .map((provider) => provider.id),
  );
  const excluded = new Set(input.catalog.excludedBindings ?? []);
  const seen = new Set<string>();
  const entries: ProviderPoolEntry[] = [];
  for (const binding of order) {
    if (seen.has(binding) || excluded.has(binding)) continue;
    seen.add(binding);
    entries.push({
      provider: binding,
      independenceClass: bindingIndependenceClass(binding, input.classes),
      isDefault: defaults.has(binding),
      signedOut: signedOut.has(binding.split("/")[0]!),
    });
  }
  return entries;
}

export function signedOutProviderIds(catalog: HostProviderCatalog): string[] {
  return catalog.providers
    .filter((provider) => provider.authStatus === "unauthenticated")
    .map((provider) => provider.id)
    .sort();
}
