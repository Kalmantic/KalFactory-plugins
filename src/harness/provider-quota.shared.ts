import type { ProviderModelRef } from "../ids.shared";
import { bindingProvider } from "./factory-pool.shared";

export interface HostProviderUsageHint {
  providerId: string;
  status: "available" | "unavailable" | "error";
  windows?: ReadonlyArray<{
    id?: string;
    remainingPct?: number | null;
    usedPct?: number | null;
  }>;
  balances?: ReadonlyArray<{ remaining?: number | null }>;
}

export type QuotaAvailability = "remaining" | "exhausted" | "unknown";

function isModelSpecificWindow(id: string | undefined): boolean {
  return Boolean(id && /(^|_)model[_-]/.test(id));
}

function modelTokenFromWindow(id: string): string | null {
  const match = id.match(/model[_-]([a-z0-9_-]+)$/i);
  return match ? match[1].toLowerCase() : null;
}

function windowAppliesToBinding(windowId: string | undefined, binding: ProviderModelRef): boolean {
  if (!windowId || !isModelSpecificWindow(windowId)) return false;
  const token = modelTokenFromWindow(windowId);
  if (!token) return false;
  const model = binding.slice(binding.indexOf("/") + 1).toLowerCase();
  return model.includes(token);
}

function windowExhausted(window: {
  remainingPct?: number | null;
  usedPct?: number | null;
}): boolean {
  return window.remainingPct === 0 || window.usedPct === 100;
}

function windowHasRemaining(window: {
  remainingPct?: number | null;
  usedPct?: number | null;
}): boolean {
  return (
    (window.remainingPct != null && window.remainingPct > 0) ||
    (window.usedPct != null && window.usedPct < 100)
  );
}

export function remainingQuota(usage: HostProviderUsageHint | undefined): QuotaAvailability {
  // The host reports "unavailable" when it cannot read a provider's usage at
  // all (no windows, no error). That says nothing about quota: Claude, Copilot
  // and Cursor report it while signed in and working. Only a window or balance
  // at zero is exhaustion.
  if (!usage || usage.status !== "available") return "unknown";
  const general = (usage.windows ?? []).filter((window) => !isModelSpecificWindow(window.id));
  if (general.some(windowHasRemaining)) return "remaining";
  if (general.some(windowExhausted)) return "exhausted";
  for (const balance of usage.balances ?? []) {
    if (balance.remaining === 0) return "exhausted";
  }
  return "remaining";
}

export function remainingQuotaForBinding(
  binding: ProviderModelRef,
  usage: HostProviderUsageHint | undefined,
): QuotaAvailability {
  // The host reports "unavailable" when it cannot read a provider's usage at
  // all (no windows, no error). That says nothing about quota: Claude, Copilot
  // and Cursor report it while signed in and working. Only a window or balance
  // at zero is exhaustion.
  if (!usage || usage.status !== "available") return "unknown";
  const modelWindows = (usage.windows ?? []).filter((window) =>
    windowAppliesToBinding(window.id, binding),
  );
  if (modelWindows.some(windowExhausted) && !modelWindows.some(windowHasRemaining)) {
    return "exhausted";
  }
  return remainingQuota(usage);
}

export function observedCatalogBindings(
  catalog: { bindings: readonly ProviderModelRef[] } | null | undefined,
): readonly ProviderModelRef[] | null {
  if (!catalog || catalog.bindings.length === 0) return null;
  return catalog.bindings;
}

export function eligibleFactoryBindings(input: {
  pool: readonly ProviderModelRef[];
  catalogBindings: readonly ProviderModelRef[] | null;
  usage: readonly HostProviderUsageHint[] | null;
}): { bindings: ProviderModelRef[]; quotaExhausted: boolean } {
  if (input.catalogBindings === null) {
    return { bindings: [], quotaExhausted: false };
  }
  const usageByProvider = new Map((input.usage ?? []).map((entry) => [entry.providerId, entry]));
  const catalog = new Set(input.catalogBindings);
  const bindings: ProviderModelRef[] = [];
  let sawExhausted = false;
  for (const binding of input.pool) {
    if (!catalog.has(binding)) continue;
    const quota = remainingQuotaForBinding(binding, usageByProvider.get(bindingProvider(binding)));
    if (quota === "exhausted") {
      sawExhausted = true;
      continue;
    }
    if (quota === "remaining" || quota === "unknown") {
      bindings.push(binding);
    }
  }
  return { bindings, quotaExhausted: bindings.length === 0 && sawExhausted };
}
