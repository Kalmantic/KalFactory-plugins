import { compareFactoryMakerBindings, selectLiveMaker } from "../harness/factory-pool.shared";
import {
  classifyProviderFailure,
  providerFailureLooksLikeQuota,
} from "../harness/failure-class.shared";
import type { ProviderModelRef } from "../ids.shared";

export function plannerProviderId(binding: string): string {
  const index = binding.indexOf("/");
  return index === -1 ? binding : binding.slice(0, index);
}

/**
 * The planner's binding, `provider/model`. The host lists an agent's provider
 * (`pi`) and model (`zai-coding-cn/glm-5.3-flash`) apart; reading the provider
 * alone made one failed Pi account skip every Pi model.
 */
export function listedPlannerBinding(agent: {
  provider?: unknown;
  model?: unknown;
}): string | null {
  const provider =
    typeof agent.provider === "string" && agent.provider.length > 0 ? agent.provider : null;
  if (!provider) return null;
  const model = typeof agent.model === "string" ? agent.model.trim() : "";
  if (!model || provider.includes("/")) return provider;
  return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}

/** A skip entry is a binding, or a prefix of one: `pi` skips every Pi model, `pi/zai` one account. */
export function plannerSkipKeepsBinding(binding: string, skip: readonly string[]): boolean {
  return !skip.some((entry) => binding === entry || binding.startsWith(`${entry}/`));
}

/**
 * What a failed planner rules out: its model, and for a provider that fronts
 * several accounts (`pi/zai-coding-cn/glm-5.3-flash`) that account too, since a
 * sign-in or quota failure there fails every model on it. Other accounts on the
 * same provider stay available.
 */
export function plannerFailureSkips(binding: string): string[] {
  const parts = binding.split("/");
  return parts.length > 2 ? [binding, parts.slice(0, 2).join("/")] : [binding];
}

/** The planner switches model on its own this many times before it asks you. */
export const PLANNER_AUTO_SWITCH_LIMIT = 4;

export function plannerStatusRequiresReplacement(status: string | null | undefined): boolean {
  return status === "closed" || status === "error";
}

/** Refresh can return null before the new planner is readable; that is still in flight. */
export function plannerStatusIsWorking(status: string | null | undefined): boolean {
  return !status || status === "running" || status === "initializing";
}

export function existingPlannerShouldBeReplaced(input: {
  existingBinding: string | null;
  eligible: readonly string[];
  skipProviders?: readonly string[];
  existingStatus?: string | null;
}): boolean {
  if (plannerStatusRequiresReplacement(input.existingStatus)) {
    return true;
  }
  const skip = input.skipProviders ?? [];
  if (input.existingBinding) {
    if (!plannerSkipKeepsBinding(input.existingBinding, skip)) {
      return true;
    }
    if (input.eligible.length > 0) {
      const existing = existingBindingRef(input.existingBinding, input.eligible);
      const listed =
        input.eligible.includes(input.existingBinding) || input.eligible.includes(existing);
      if (!listed) {
        return true;
      }
    }
  }
  const maker = selectLiveMaker(input.eligible as ProviderModelRef[]);
  if (!maker || !input.existingBinding) {
    return false;
  }
  const existing = existingBindingRef(input.existingBinding, input.eligible);
  if (plannerProviderId(existing) === plannerProviderId(maker)) {
    return false;
  }
  return compareFactoryMakerBindings(maker, existing) < 0;
}

export function canWalkPlannerFailure(input: { code?: string; message?: string }): boolean {
  if (input.code === "intake_build_now_planner_failed" || input.code === "waiting_for_provider") {
    return true;
  }
  const message = input.message ?? "";
  if (providerFailureLooksLikeQuota(message)) {
    return true;
  }
  const category = classifyProviderFailure({
    status: "error",
    error: message,
    source: "turn",
  });
  // A sign-in failure is one account; another provider or account may be signed in.
  return (
    category === "authentication" ||
    category === "quota" ||
    category === "model_unavailable" ||
    category === "service"
  );
}

function existingBindingRef(
  existingBinding: string,
  eligible: readonly string[],
): ProviderModelRef {
  if (existingBinding.includes("/")) {
    return existingBinding as ProviderModelRef;
  }
  const match = eligible.find((row) => plannerProviderId(row) === existingBinding);
  return (match ?? `${existingBinding}/default`) as ProviderModelRef;
}
