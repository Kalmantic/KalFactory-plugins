import type { ProviderModelRef } from "../ids.shared";

/**
 * How much a model costs to run, as far as the Factory can tell.
 *
 * Automatic provider recovery uses this so a station on a cheap model never moves to a pricier
 * one without you saying so. A run pinned to Claude Haiku that loses Haiku must not wake up on
 * Opus.
 *
 * The host publishes token prices for OpenCode and Pi models only, the same prices its New chat
 * model setting reads. Every other model falls back to a tier read from its name. A model with
 * neither is treated as the most expensive tier: the Factory never assumes a model is cheap.
 */
export type ModelCostTier = 0 | 1 | 2 | 3;

export interface ModelCost {
  tier: ModelCostTier;
  /** USD per million tokens, weighted like the host: 3 × input + output. Absent when unknown. */
  estimate?: number;
}

/** Haiku 4.5 ($1 / $5) and Sonnet ($3 / $15) list prices, weighted 3 × input + output. */
const SMALL_TIER_CEILING = 3 * 1 + 5;
const MID_TIER_CEILING = 3 * 3 + 15;

// A name token must stand alone: "gemini" is not "mini" and "minimax" is not "mini".
const SMALL_MODEL_NAME = /(?:^|[-_./ :])(?:haiku|flash|mini|nano|lite|small|air)(?:$|[-_./ :])/i;
const MID_MODEL_NAME = /(?:^|[-_./ :])sonnet(?:$|[-_./ :])/i;

/** Host prices are a host-wide fact, so one registry serves every run on this machine. */
const estimateByBinding = new Map<string, number>();

function finitePrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The host's token price for one catalog model, read the way the host's New chat model setting
 * reads it: OpenCode's `metadata.cost` and Pi's normalized `metadata.tokenPricing`. Pi leaves an
 * omitted price at zero, so a zero Pi rate is unknown, not free.
 */
export function hostModelPriceEstimate(
  provider: string,
  model: Record<string, unknown>,
): number | null {
  const metadata = model.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const fields = metadata as Record<string, unknown>;
  let cost: unknown;
  if (provider === "opencode") {
    cost = fields.cost;
  } else if (provider === "pi") {
    const pricing = fields.tokenPricing;
    if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) return null;
    const rates = pricing as Record<string, unknown>;
    if (
      rates.currency !== "USD" ||
      rates.unit !== "per-million-tokens" ||
      rates.source !== "provider-catalog" ||
      rates.tiers !== undefined
    ) {
      return null;
    }
    cost = rates;
  } else {
    return null;
  }
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) return null;
  const { input, output } = cost as Record<string, unknown>;
  if (!finitePrice(input) || !finitePrice(output)) return null;
  if (provider === "pi" && (input === 0 || output === 0)) return null;
  const estimate = 3 * input + output;
  return Number.isFinite(estimate) ? estimate : null;
}

/** Records the host's price for a catalog model. A model without a usable price is forgotten. */
export function recordHostModelPrice(
  binding: ProviderModelRef,
  provider: string,
  model: Record<string, unknown>,
): void {
  const estimate = hostModelPriceEstimate(provider, model);
  if (estimate === null) {
    estimateByBinding.delete(binding);
  } else {
    estimateByBinding.set(binding, estimate);
  }
}

/** Test seam. A worker's registry starts empty. */
export function clearHostModelPrices(): void {
  estimateByBinding.clear();
}

function tierForEstimate(estimate: number): ModelCostTier {
  if (estimate === 0) return 0;
  if (estimate <= SMALL_TIER_CEILING) return 1;
  if (estimate <= MID_TIER_CEILING) return 2;
  return 3;
}

function tierForName(binding: ProviderModelRef): ModelCostTier {
  const model = binding.slice(binding.indexOf("/") + 1);
  if (SMALL_MODEL_NAME.test(model)) return 1;
  if (MID_MODEL_NAME.test(model)) return 2;
  return 3;
}

export function modelCost(binding: ProviderModelRef): ModelCost {
  const estimate = estimateByBinding.get(binding);
  if (estimate !== undefined) {
    return { tier: tierForEstimate(estimate), estimate };
  }
  return { tier: tierForName(binding) };
}

/**
 * Whether `candidate` costs no more than `current`. Two host prices compare exactly; otherwise
 * the tiers compare.
 */
export function costsNoMoreThan(candidate: ModelCost, current: ModelCost): boolean {
  if (candidate.estimate !== undefined && current.estimate !== undefined) {
    return candidate.estimate <= current.estimate;
  }
  return candidate.tier <= current.tier;
}
