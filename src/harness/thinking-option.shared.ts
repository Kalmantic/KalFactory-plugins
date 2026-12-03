import type { FactoryModelEffort } from "../contracts.shared";
import type { FactoryThinkingDefault } from "./machine-instances.shared";

/** The provider thinking ids each machine default asks for, best first. */
const MACHINE_THINKING_IDS: Record<FactoryThinkingDefault, readonly string[]> = {
  medium: ["medium"],
  high: ["high"],
  max: ["max", "xhigh", "high"],
};

export const ULTRACODE_THINKING_OPTION_ID = "ultracode";

export interface CatalogThinkingModel {
  id: string;
  aliases?: readonly string[];
  isDefault?: boolean;
  thinkingOptions?: ReadonlyArray<{ id: string }>;
}

export function stationWantsProductThinking(role: string | undefined): boolean {
  return role === "architecture" || role === "implementation" || role === "integration";
}

export function thinkingOptionForBinding(input: {
  binding: string;
  role?: string;
  models: readonly CatalogThinkingModel[];
  effort?: FactoryModelEffort;
  /** Settings → Factory → Thinking; applies when the run did not pick its own effort. */
  machine?: FactoryThinkingDefault;
}): string | undefined {
  const slash = input.binding.indexOf("/");
  if (slash <= 0 || slash === input.binding.length - 1) {
    return undefined;
  }
  const vendor = input.binding.slice(0, slash);
  const model = input.binding.slice(slash + 1);
  const matched = matchCatalogModel(input.models, model);
  const effort = input.effort ?? "default";
  if (effort !== "default") {
    return matched?.thinkingOptions?.some((option) => option.id === effort) ? effort : undefined;
  }
  if (input.machine) {
    const offered = new Set(matched?.thinkingOptions?.map((option) => option.id) ?? []);
    const chosen = MACHINE_THINKING_IDS[input.machine].find((id) => offered.has(id));
    if (chosen) return chosen;
  }
  if (!stationWantsProductThinking(input.role) || vendor !== "claude") {
    return undefined;
  }
  if (!matched?.thinkingOptions?.some((option) => option.id === ULTRACODE_THINKING_OPTION_ID)) {
    return undefined;
  }
  return ULTRACODE_THINKING_OPTION_ID;
}

function matchCatalogModel(
  models: readonly CatalogThinkingModel[],
  requested: string,
): CatalogThinkingModel | undefined {
  const exact = models.find(
    (model) => model.id === requested || model.aliases?.includes(requested),
  );
  if (exact) {
    return exact;
  }
  const family = models.filter(
    (model) =>
      modelIdMatchesFamily(model.id, requested) ||
      model.aliases?.some((alias) => modelIdMatchesFamily(alias, requested)),
  );
  if (family.length === 0) {
    return undefined;
  }
  return family.find((model) => model.isDefault) ?? family[0];
}

function modelIdMatchesFamily(id: string, family: string): boolean {
  const hay = id.toLowerCase();
  const needle = family.toLowerCase();
  return (
    hay === needle ||
    hay.includes(`-${needle}-`) ||
    hay.endsWith(`-${needle}`) ||
    hay.includes(`${needle}[`)
  );
}
