import type { ProviderModelRef } from "../ids.shared";
import { hostModelRank } from "./provider-model-order.shared";

export const CORE_FACTORY_POOL: ProviderModelRef[] = ["codex/gpt-5.4", "claude/opus"];
export const CURSOR_BINDING: ProviderModelRef = "cursor/composer-2.5";
export const FACTORY_MAKER_PROVIDER_ORDER = [
  "claude",
  "codex",
  "opencode",
  "pi",
  "factory-goose",
] as const;

export interface LiveProviderHint {
  id: string;
  ready?: boolean;
  enabled?: boolean;
}

export function bindingProvider(ref: ProviderModelRef): string {
  return ref.slice(0, ref.indexOf("/"));
}

export function selectLiveMaker(bindings: readonly ProviderModelRef[]): ProviderModelRef | null {
  for (const provider of FACTORY_MAKER_PROVIDER_ORDER) {
    const candidates = bindings.filter((binding) => bindingProvider(binding) === provider);
    if (candidates.length === 0) continue;
    if (provider === "opencode") {
      return candidates.slice().sort(compareOpencodeMakerBindings)[0] ?? null;
    }
    return candidates.slice().sort(compareHostOrderedBindings)[0] ?? null;
  }
  return null;
}

/**
 * Orders two bindings of the same provider by the host's own model order. A
 * binding the host has not listed sorts after the ones it has.
 *
 * When the host has not told us its order — an offline pool, a synthetic
 * fixture — the static fallback below applies. The host's order always wins
 * where it is known.
 */
export function compareHostOrderedBindings(
  left: ProviderModelRef,
  right: ProviderModelRef,
): number {
  const leftRank = hostModelRank(left);
  const rightRank = hostModelRank(right);
  if (leftRank === -1 || rightRank === -1) {
    return compareFallbackModelRank(left, right) || left.localeCompare(right);
  }
  if (leftRank !== rightRank) return leftRank - rightRank;
  return left.localeCompare(right);
}

/**
 * The offline fallback. It is a policy order, not the host's order, and it is
 * only reached when no catalog has been read.
 */
const FALLBACK_MODEL_RANK: Record<string, readonly string[]> = {
  claude: [
    "opus-5",
    "opus-4-8",
    "opus-4-7",
    "opus-4-6",
    "opus",
    "sonnet-5",
    "sonnet",
    "haiku",
    "fable",
  ],
  codex: ["gpt-6.1", "gpt-6", "gpt-5.6", "gpt-5.5", "gpt-5.4", "gpt-5.3"],
  pi: ["minimax/minimax-m3", "minimax/minimax-m2.7", "zai-coding-cn", "zai/glm-5.3", "zai/glm"],
  "factory-goose": ["zai_coding_plan/glm-5.3"],
};

function compareFallbackModelRank(left: ProviderModelRef, right: ProviderModelRef): number {
  const tokens = FALLBACK_MODEL_RANK[bindingProvider(left)];
  if (!tokens) return 0;
  const rank = (binding: ProviderModelRef) => {
    const model = binding.slice(binding.indexOf("/") + 1).toLowerCase();
    const index = tokens.findIndex((token) => model.includes(token));
    return index === -1 ? tokens.length : index;
  };
  return rank(left) - rank(right);
}

export function compareFactoryMakerBindings(
  left: ProviderModelRef,
  right: ProviderModelRef,
): number {
  const leftProvider = bindingProvider(left);
  const rightProvider = bindingProvider(right);
  const order = FACTORY_MAKER_PROVIDER_ORDER as readonly string[];
  const leftRank = order.includes(leftProvider) ? order.indexOf(leftProvider) : order.length;
  const rightRank = order.includes(rightProvider) ? order.indexOf(rightProvider) : order.length;
  if (leftRank !== rightRank) return leftRank - rightRank;
  if (leftProvider === "opencode") return compareOpencodeMakerBindings(left, right);
  return compareHostOrderedBindings(left, right);
}

function compareOpencodeMakerBindings(left: ProviderModelRef, right: ProviderModelRef): number {
  const rank = (binding: ProviderModelRef) => {
    const rest = binding.slice(binding.indexOf("/") + 1);
    if (!rest.startsWith("opencode/")) {
      return 2;
    }
    const model = rest.slice("opencode/".length).toLowerCase();
    if (
      model.includes("claude") ||
      model.includes("sonnet") ||
      model.includes("opus") ||
      model.includes("haiku") ||
      model.includes("fable") ||
      model.includes("big-pickle") ||
      model.startsWith("gpt-") ||
      model.includes("/gpt-") ||
      model.includes("gemini")
    ) {
      return 1;
    }
    return 0;
  };
  return rank(left) - rank(right) || left.localeCompare(right);
}

export function catalogHasProvider(
  catalogBindings: readonly ProviderModelRef[],
  binding: ProviderModelRef,
): boolean {
  const provider = bindingProvider(binding);
  return catalogBindings.some((row) => bindingProvider(row) === provider);
}

export function independenceClassForFactoryProvider(providerId: string): string | undefined {
  switch (providerId) {
    case "claude":
      return "anthropic-claude";
    case "codex":
      return "openai-codex";
    case "cursor":
      return "cursor-agent";
    case "opencode":
      return "opencode-agent";
    default:
      return undefined;
  }
}

export function factoryProviderPool(
  live: readonly LiveProviderHint[] = [],
  liveBindings?: readonly ProviderModelRef[],
): ProviderModelRef[] {
  if (liveBindings !== undefined) {
    const cursorReady =
      liveBindings.some((binding) => bindingProvider(binding) === "cursor") ||
      live.some(
        (provider) =>
          provider.id === "cursor" && provider.ready !== false && provider.enabled !== false,
      );
    const allowed = new Set<string>(FACTORY_MAKER_PROVIDER_ORDER);
    if (cursorReady) allowed.add("cursor");
    return uniqueBindings(liveBindings.filter((binding) => allowed.has(bindingProvider(binding))));
  }
  const pool = [...CORE_FACTORY_POOL];
  const cursor = live.find(
    (provider) =>
      provider.id === "cursor" && provider.ready !== false && provider.enabled !== false,
  );
  if (cursor) {
    pool.push(CURSOR_BINDING);
  }
  return pool;
}

export function rebaseProviderBinding(
  frozen: ProviderModelRef,
  catalogBindings: readonly ProviderModelRef[] | null,
  options?: { avoidProviders?: readonly string[] },
): ProviderModelRef {
  if (!catalogBindings || catalogBindings.length === 0) {
    return frozen;
  }
  if (catalogBindings.includes(frozen)) {
    return frozen;
  }
  const sameProvider = catalogBindings.filter(
    (binding) =>
      bindingProvider(binding) === bindingProvider(frozen) &&
      (!(frozen.startsWith("pi/") || frozen.startsWith("factory-goose/")) ||
        binding.split("/")[1] === frozen.split("/")[1]),
  );
  if (sameProvider.length > 0) {
    return sameProvider.slice().sort(compareFactoryMakerBindings)[0] ?? frozen;
  }
  const avoid = new Set(options?.avoidProviders ?? []);
  const liveMakers = factoryProviderPool([], catalogBindings).filter(
    (binding) => !avoid.has(bindingProvider(binding)),
  );
  return (
    liveMakers.slice().sort(compareFactoryMakerBindings)[0] ??
    selectLiveMaker(catalogBindings) ??
    frozen
  );
}

export function rebaseFactoryPoolToLive(
  frozenPool: readonly ProviderModelRef[],
  catalogBindings: readonly ProviderModelRef[] | null,
  live: readonly LiveProviderHint[] = [],
): ProviderModelRef[] {
  if (!catalogBindings || catalogBindings.length === 0) {
    return uniqueBindings([...frozenPool]);
  }
  const extraProviders: string[] = [...FACTORY_MAKER_PROVIDER_ORDER];
  if (
    live.some(
      (provider) =>
        provider.id === "cursor" && provider.ready !== false && provider.enabled !== false,
    ) ||
    catalogBindings.some((binding) => bindingProvider(binding) === "cursor")
  ) {
    extraProviders.push("cursor");
  }
  const providerOrder: string[] = [];
  for (const binding of frozenPool) {
    const provider = bindingProvider(binding);
    if (!catalogHasProvider(catalogBindings, binding) || providerOrder.includes(provider)) {
      continue;
    }
    providerOrder.push(provider);
  }
  for (const provider of extraProviders) {
    if (providerOrder.includes(provider)) {
      continue;
    }
    if (!catalogBindings.some((binding) => bindingProvider(binding) === provider)) {
      continue;
    }
    providerOrder.push(provider);
  }
  const expanded: ProviderModelRef[] = [];
  for (const provider of providerOrder) {
    const ranked = catalogBindings
      .filter((binding) => bindingProvider(binding) === provider)
      .slice()
      .sort(compareFactoryMakerBindings);
    expanded.push(...ranked);
  }
  return uniqueBindings(expanded);
}

export function uniqueBindings(refs: readonly ProviderModelRef[]): ProviderModelRef[] {
  const seen = new Set<string>();
  const out: ProviderModelRef[] = [];
  for (const ref of refs) {
    if (seen.has(ref)) {
      continue;
    }
    seen.add(ref);
    out.push(ref);
  }
  return out;
}
