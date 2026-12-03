import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";

export type ReviewIndependenceRequirement = "require_different" | "prefer_different";

type AssuranceAssembly = Pick<FactoryAssemblyV1, "assurance">;
type AssurancePlan = Pick<FactoryPlan, "resolvedAssurance">;

export function resolveReviewIndependenceRequirement(
  assembly: AssuranceAssembly,
  plan: AssurancePlan,
): ReviewIndependenceRequirement | null {
  if (plan.resolvedAssurance === "waiting_for_provider") return null;
  if (plan.resolvedAssurance === "independent") return "require_different";
  if (assembly.assurance.mode === "independent_required") return null;
  if (assembly.assurance.mode === "auto" && !assembly.assurance.allowSinglePathFallback) {
    return null;
  }
  return "prefer_different";
}

export function actualReviewAssuranceSatisfiesPlan(
  assembly: AssuranceAssembly,
  plan: AssurancePlan,
  actualIndependent: boolean,
): boolean {
  const requirement = resolveReviewIndependenceRequirement(assembly, plan);
  if (!requirement) return false;
  if (actualIndependent) return true;
  return plan.resolvedAssurance === "single_path" && requirement === "prefer_different";
}
