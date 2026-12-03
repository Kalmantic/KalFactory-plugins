import type { ProviderModelRef } from "../ids.shared";

/**
 * The host's preference order for the models each provider offers.
 *
 * The host already ranks its own models — it reports them in order and marks
 * one as its default. A plugin that re-derives that from a table of model name
 * fragments drifts the moment the host adds or renames a model, and the drift
 * is silent: the Factory keeps running on a model the host would not have
 * picked.
 *
 * The order is a host-wide fact, so one registry serves every run on this
 * machine. A model the host has not listed sorts after the ones it has.
 */
const modelOrderByProvider = new Map<string, string[]>();

function splitBinding(binding: ProviderModelRef): { provider: string; model: string } | null {
  const slash = binding.indexOf("/");
  if (slash <= 0) return null;
  return { provider: binding.slice(0, slash), model: binding.slice(slash + 1) };
}

/** Replaces the recorded order for every provider the catalog lists. */
export function applyHostModelOrder(bindings: readonly ProviderModelRef[]): void {
  const byProvider = new Map<string, string[]>();
  for (const binding of bindings) {
    const parts = splitBinding(binding);
    if (!parts) continue;
    const models = byProvider.get(parts.provider) ?? [];
    if (!models.includes(parts.model)) models.push(parts.model);
    byProvider.set(parts.provider, models);
  }
  for (const [provider, models] of byProvider) {
    modelOrderByProvider.set(provider, models);
  }
}

/**
 * The host's position for a binding, or -1 when the host did not list it.
 * A binding the host lists sorts before one it does not.
 */
export function hostModelRank(binding: ProviderModelRef): number {
  const parts = splitBinding(binding);
  if (!parts) return -1;
  const models = modelOrderByProvider.get(parts.provider);
  if (!models) return -1;
  const index = models.indexOf(parts.model);
  return index === -1 ? -1 : index;
}

/** Test seam. A worker's registry starts empty. */
export function clearHostModelOrder(): void {
  modelOrderByProvider.clear();
}
