import type { ProviderFailureCategory } from "../contracts.shared";
import type { ProviderModelRef } from "../ids.shared";
import { bindingAccount } from "./agent-recovery.shared";

export interface ProviderHealthFailureReceipt {
  readonly binding: ProviderModelRef;
  readonly token: symbol;
}

export interface ProviderHealthLease {
  binding: ProviderModelRef;
  independenceClass: string;
  state: "healthy" | "cooldown" | "unavailable" | "unknown";
  observedAt: string;
  circuitUntil: string | null;
  lastFailure: {
    category: ProviderFailureCategory;
    source: "snapshot" | "launch" | "turn" | "diagnostic";
    evidenceRef: string;
    quotaScope?: "model" | "provider";
  } | null;
}

export interface ProviderHealthTracker {
  observeSuccess(binding: ProviderModelRef, independenceClass: string): void;
  observeFailure(input: {
    binding: ProviderModelRef;
    independenceClass: string;
    category: ProviderFailureCategory;
    source: "snapshot" | "launch" | "turn" | "diagnostic";
    evidenceRef: string;
    quotaScope?: "model" | "provider";
  }): ProviderHealthFailureReceipt;
  refineQuotaScope(receipt: ProviderHealthFailureReceipt, scope: "model" | "provider"): boolean;
  isEligible(binding: ProviderModelRef): boolean;
  lease(binding: ProviderModelRef, independenceClass: string): ProviderHealthLease;
}

export function createProviderHealthTracker(input: {
  cooldownMs: number;
  now?: () => number;
}): ProviderHealthTracker {
  const now = input.now ?? Date.now;
  const leases = new Map<ProviderModelRef, ProviderHealthLease>();
  const failureCounts = new Map<ProviderModelRef, number>();
  const receipts = new Map<ProviderModelRef, ProviderHealthFailureReceipt>();

  function activeCooldown(binding: ProviderModelRef): ProviderHealthLease | null {
    const provider = binding.split("/")[0];
    const account = bindingAccount(binding);
    let blocked: ProviderHealthLease | null = null;
    const timestamp = now();
    for (const lease of leases.values()) {
      if (!lease.circuitUntil || Date.parse(lease.circuitUntil) <= timestamp) continue;
      if (lease.binding !== binding) {
        const category = lease.lastFailure?.category;
        if (category !== "quota" && category !== "authentication") continue;
        // COMPAT(quotaScopeEvidence): added in v2.6.27; remove after 2027-05-19 once older unscoped failure receipts are retired.
        // Missing scope retains the recorded account-wide cooldown.
        if (category === "quota" && lease.lastFailure?.quotaScope === "model") continue;
        if (lease.binding.split("/")[0] !== provider) continue;
        const failedAccount = bindingAccount(lease.binding);
        // A bare aggregator model has no recorded credential boundary.
        if (failedAccount !== account && failedAccount !== provider && account !== provider)
          continue;
      }
      if (!blocked || Date.parse(lease.circuitUntil) > Date.parse(blocked.circuitUntil!))
        blocked = lease;
    }
    return blocked;
  }

  function current(binding: ProviderModelRef, independenceClass: string): ProviderHealthLease {
    const cooldown = activeCooldown(binding);
    if (cooldown) return { ...cooldown, binding, independenceClass, state: "cooldown" };
    const existing = leases.get(binding);
    if (!existing) {
      return {
        binding,
        independenceClass,
        state: "unknown",
        observedAt: new Date(now()).toISOString(),
        circuitUntil: null,
        lastFailure: null,
      };
    }
    if (existing.circuitUntil && Date.parse(existing.circuitUntil) > now()) {
      return { ...existing, state: "cooldown" };
    }
    if (existing.circuitUntil && Date.parse(existing.circuitUntil) <= now()) {
      return {
        ...existing,
        state: existing.lastFailure ? "unknown" : "healthy",
        circuitUntil: null,
      };
    }
    return existing;
  }

  return {
    observeSuccess(binding, independenceClass) {
      failureCounts.set(binding, 0);
      receipts.delete(binding);
      leases.set(binding, {
        binding,
        independenceClass,
        state: "healthy",
        observedAt: new Date(now()).toISOString(),
        circuitUntil: null,
        lastFailure: null,
      });
    },
    observeFailure(failure) {
      const receipt = { binding: failure.binding, token: Symbol(failure.binding) };
      receipts.set(failure.binding, receipt);
      const count = (failureCounts.get(failure.binding) ?? 0) + 1;
      failureCounts.set(failure.binding, count);
      const openCircuit =
        failure.category === "authentication" ||
        failure.category === "quota" ||
        failure.category === "model_unavailable" ||
        failure.category === "service" ||
        failure.category === "unavailable" ||
        count >= 2;
      leases.set(failure.binding, {
        binding: failure.binding,
        independenceClass: failure.independenceClass,
        state: openCircuit ? "cooldown" : "unknown",
        observedAt: new Date(now()).toISOString(),
        circuitUntil: openCircuit ? new Date(now() + input.cooldownMs).toISOString() : null,
        lastFailure: {
          category: failure.category,
          source: failure.source,
          evidenceRef: failure.evidenceRef,
          ...(failure.quotaScope ? { quotaScope: failure.quotaScope } : {}),
        },
      });
      return receipt;
    },
    refineQuotaScope(receipt, scope) {
      const current = leases.get(receipt.binding);
      if (receipts.get(receipt.binding) !== receipt || current?.lastFailure?.category !== "quota")
        return false;
      leases.set(receipt.binding, {
        ...current,
        lastFailure: { ...current.lastFailure, quotaScope: scope },
      });
      return true;
    },
    isEligible(binding) {
      if (activeCooldown(binding)) return false;
      const lease = leases.get(binding);
      if (!lease) {
        return true;
      }
      if (lease.circuitUntil && Date.parse(lease.circuitUntil) > now()) {
        return false;
      }
      return lease.state !== "unavailable";
    },
    lease(binding, independenceClass) {
      return current(binding, independenceClass);
    },
  };
}
