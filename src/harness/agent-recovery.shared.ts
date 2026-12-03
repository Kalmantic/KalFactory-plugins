/**
 * What a Factory agent does when its model fails, decided in one place for the
 * planner and every station, whatever the provider.
 *
 * It reads the host's state rather than the error alone: which providers are
 * signed in and enabled, which models still have quota, what already failed
 * in this recovery, and whether settings pin the model. Then it retries the
 * same model, switches to the next one that can take the work, waits for
 * quota, or asks the user for the one thing only they can do.
 */
import type { ProviderModelRef } from "../ids.shared";
import {
  eligibleFactoryBindings,
  type HostProviderUsageHint,
  remainingQuotaForBinding,
} from "./provider-quota.shared";

export type RecoveryFailure =
  | "authentication"
  | "quota"
  | "model_unavailable"
  | "service"
  | "timeout"
  | "process_crash"
  | "permission"
  | "unknown";

export interface RecoveryProviderState {
  id: string;
  enabled: boolean;
  ready: boolean;
  authStatus?: string;
}

export interface RecoveryInput {
  /** The binding that failed, `provider/model`. */
  failed: string | null;
  failure: RecoveryFailure;
  /** Bindings that already failed in this recovery, oldest first. */
  attempted: readonly string[];
  /** The models this agent may use, best first: its pool, already ordered. */
  candidates: readonly string[];
  catalogBindings: readonly string[];
  providers: readonly RecoveryProviderState[];
  usage: readonly HostProviderUsageHint[] | null;
  /** How many times this same model was already retried for a transient failure. */
  sameModelRetries: number;
  /** Settings require this model; the agent may not move off it. */
  pinned?: boolean;
}

export type RecoveryDecision =
  | { kind: "retry"; binding: string; why: string }
  | { kind: "switch"; to: string; skipped: string[]; why: string }
  | { kind: "wait"; why: string }
  | {
      kind: "ask";
      action: "sign_in" | "enable_provider" | "pick_model" | "permission";
      providers: string[];
      why: string;
    };

const TRANSIENT: ReadonlySet<RecoveryFailure> = new Set([
  "service",
  "timeout",
  "process_crash",
  "unknown",
]);
const MAX_SAME_MODEL_RETRIES = 1;

const FAILURE_TEXT: Record<RecoveryFailure, string> = {
  authentication: "failed to sign in",
  quota: "reached its usage limit",
  model_unavailable: "is not available on this account",
  service: "did not answer",
  timeout: "timed out",
  process_crash: "stopped unexpectedly",
  permission: "was refused a permission",
  unknown: "failed",
};

/** `pi/zai-coding-cn/glm-5.3-flash` → `pi/zai-coding-cn`: one sign-in, one quota. */
export function bindingAccount(binding: string): string {
  const parts = binding.split("/");
  const provider = parts[0] ?? binding;
  return ["pi", "opencode", "factory-goose"].includes(provider) && parts.length > 2
    ? parts.slice(0, 2).join("/")
    : provider;
}

function providerOf(binding: string): string {
  const slash = binding.indexOf("/");
  return slash === -1 ? binding : binding.slice(0, slash);
}

/** What one failure rules out: the account for sign-in and quota, the model otherwise. */
export function recoverySkips(binding: string, failure: RecoveryFailure): string[] {
  if (failure === "authentication" || failure === "quota") {
    const account = bindingAccount(binding);
    return account === binding ? [binding] : [binding, account];
  }
  return [binding];
}

function skipped(binding: string, skips: readonly string[]): boolean {
  return skips.some((entry) => binding === entry || binding.startsWith(`${entry}/`));
}

export function resolveRecovery(input: RecoveryInput): RecoveryDecision {
  const failedLabel = input.failed ?? "The model";
  if (input.failure === "permission") {
    return {
      kind: "ask",
      action: "permission",
      providers: input.failed ? [providerOf(input.failed)] : [],
      why: `${failedLabel} was refused a permission it needs. Allow it, or widen Factory agent access in Settings.`,
    };
  }
  if (
    input.failed &&
    TRANSIENT.has(input.failure) &&
    input.sameModelRetries < MAX_SAME_MODEL_RETRIES
  ) {
    return {
      kind: "retry",
      binding: input.failed,
      why: `${failedLabel} ${FAILURE_TEXT[input.failure]}; trying it once more.`,
    };
  }

  const skips = [
    ...input.attempted.flatMap((binding) => recoverySkips(binding, "authentication")),
    ...(input.failed ? recoverySkips(input.failed, input.failure) : []),
  ];
  const providerById = new Map(input.providers.map((provider) => [provider.id, provider]));
  const usable = (binding: string) => {
    const provider = providerById.get(providerOf(binding));
    return !provider || (provider.enabled && provider.authStatus !== "unauthenticated");
  };

  if (input.pinned && input.failed) {
    if (input.failure === "quota") {
      return {
        kind: "wait",
        why: `${failedLabel} ${FAILURE_TEXT.quota}. Settings require this model, so the Factory waits for it.`,
      };
    }
    return {
      kind: "ask",
      action: input.failure === "authentication" ? "sign_in" : "pick_model",
      providers: [providerOf(input.failed)],
      why: `${failedLabel} ${FAILURE_TEXT[input.failure]}, and settings require this model.`,
    };
  }

  const eligible = eligibleFactoryBindings({
    pool: input.candidates as ProviderModelRef[],
    catalogBindings: input.catalogBindings as ProviderModelRef[],
    usage: input.usage,
  }).bindings.filter((binding) => !skipped(binding, skips) && usable(binding));
  const next = eligible[0];
  if (next) {
    return {
      kind: "switch",
      to: next,
      skipped: skips,
      why: input.failed
        ? `${failedLabel} ${FAILURE_TEXT[input.failure]}; moved to ${next}.`
        : `Starting on ${next}.`,
    };
  }

  // Nothing can take the work. Say exactly why, and what would fix it.
  const remaining = input.candidates.filter((binding) => !skipped(binding, skips));
  const usageById = new Map((input.usage ?? []).map((entry) => [entry.providerId, entry]));
  const signedOut = new Set<string>();
  const disabled = new Set<string>();
  let exhausted = 0;
  for (const binding of remaining) {
    const provider = providerById.get(providerOf(binding));
    if (provider && !provider.enabled) disabled.add(provider.id);
    else if (provider?.authStatus === "unauthenticated") signedOut.add(provider.id);
    else if (remainingQuotaForBinding(binding, usageById.get(providerOf(binding))) === "exhausted")
      exhausted += 1;
  }
  const failedAccount =
    input.failed && input.failure === "authentication" ? bindingAccount(input.failed) : null;
  if (exhausted > 0 && signedOut.size === 0) {
    return {
      kind: "wait",
      why: `${input.failed ? `${failedLabel} ${FAILURE_TEXT[input.failure]}. ` : ""}Every other model that can take this has reached its usage limit; the Factory retries when one resets.`,
    };
  }
  if (signedOut.size > 0 || failedAccount) {
    const providers = [...signedOut, ...(failedAccount ? [failedAccount] : [])];
    return {
      kind: "ask",
      action: "sign_in",
      providers,
      why: `${input.failed ? `${failedLabel} ${FAILURE_TEXT[input.failure]}. ` : ""}No other signed-in model can take this. Sign in to ${providers.join(" or ")}, then retry.`,
    };
  }
  if (disabled.size > 0) {
    return {
      kind: "ask",
      action: "enable_provider",
      providers: [...disabled],
      why: `${input.failed ? `${failedLabel} ${FAILURE_TEXT[input.failure]}. ` : ""}The models left are on providers turned off in Settings: ${[...disabled].join(", ")}.`,
    };
  }
  return {
    kind: "ask",
    action: "pick_model",
    providers: [],
    why: `${input.failed ? `${failedLabel} ${FAILURE_TEXT[input.failure]}. ` : ""}No other model on this machine can take this. Sign in to another provider, or pick a model.`,
  };
}
