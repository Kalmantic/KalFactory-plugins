import { bindingIndependenceClass } from "../harness/provider-binding-identity.shared";
import type {
  FactoryAssemblyV1,
  FactoryExecutionStrategy,
  FactoryPlan,
  StationAssignment,
  TeamFormationMode,
} from "../contracts.shared";
import type { FactoryPack } from "../packs/pack.shared";
import { packEntryAppliesToExecutionStrategy, packRoleReviewsOutput } from "../packs/pack.shared";
import type { ProviderModelRef } from "../ids.shared";
import { compareFactoryMakerBindings, selectLiveMaker } from "../harness/factory-pool.shared";

export interface HealthyBinding {
  provider: ProviderModelRef;
  independenceClass: string;
  healthy: boolean;
}

export interface FormationGap {
  code: string;
  message: string;
}

export interface FormationResult {
  mode: TeamFormationMode;
  plan: FactoryPlan;
  gaps: FormationGap[];
}

function stationIdForRole(role: string): `station_${string}` {
  const slug = role
    .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    .replace(/^_/, "")
    .replace(/[^a-z0-9_]/g, "_");
  return `station_${slug}`;
}

function classFor(
  ref: ProviderModelRef,
  assembly: FactoryAssemblyV1,
  bindings: HealthyBinding[],
): string | null {
  const fromBinding = bindings.find((binding) => binding.provider === ref && binding.healthy);
  if (fromBinding) {
    return fromBinding.independenceClass;
  }
  return bindingIndependenceClass(ref, assembly.resolvedProviderClasses);
}

function otherClassBinding(authorClass: string, bindings: HealthyBinding[]): HealthyBinding | null {
  const candidates = bindings.filter(
    (binding) => binding.healthy && binding.independenceClass !== authorClass,
  );
  if (candidates.length === 0) return null;
  return (
    candidates
      .slice()
      .sort((left, right) => compareFactoryMakerBindings(left.provider, right.provider))[0] ?? null
  );
}

function defaultBinding(
  assembly: FactoryAssemblyV1,
  bindings: HealthyBinding[],
): HealthyBinding | null {
  const preferred = bindings.find(
    (binding) => binding.healthy && binding.provider === assembly.defaultMakerProvider,
  );
  if (preferred) {
    return preferred;
  }
  const selected = selectLiveMaker(
    bindings.filter((binding) => binding.healthy).map((binding) => binding.provider),
  );
  return bindings.find((binding) => binding.healthy && binding.provider === selected) ?? null;
}

function assignment(input: {
  pack: FactoryPack;
  role: string;
  binding: HealthyBinding;
  pin: "preferred" | "required";
  executionStrategy: "serial" | "parallel_modules";
}): StationAssignment {
  const role = input.pack.roles[input.role];
  return {
    stationId: stationIdForRole(input.role),
    role: input.role,
    skillId: role.skill,
    authority: role.authority,
    provider: input.binding.provider,
    independenceClass: input.binding.independenceClass,
    providerPin: input.pin,
    parallelizable: role.parallelizable === true,
    reviewsOutput: packRoleReviewsOutput(role, input.executionStrategy) ?? null,
  };
}

function resolveAssurance(bindings: HealthyBinding[]): FactoryPlan["resolvedAssurance"] {
  const classes = new Set(
    bindings.filter((binding) => binding.healthy).map((binding) => binding.independenceClass),
  );
  if (classes.size >= 2) {
    return "independent";
  }
  if (classes.size === 1) {
    return "single_path";
  }
  return "waiting_for_provider";
}

export function formTeam(input: {
  pack: FactoryPack;
  assembly: FactoryAssemblyV1;
  bindings: HealthyBinding[];
  executionStrategy?: FactoryExecutionStrategy;
  preferredCheckerProvider?: ProviderModelRef;
}): FormationResult {
  const healthy = input.bindings.filter((binding) => binding.healthy);
  const gaps: FormationGap[] = [];
  const mode = input.assembly.formation.mode;
  const executionStrategy = input.executionStrategy?.kind ?? "serial";
  const maker = defaultBinding(input.assembly, healthy);
  if (!maker) {
    return {
      mode,
      plan: {
        revision: 0,
        stations: [
          assignment({
            pack: input.pack,
            role: Object.keys(input.pack.roles)[0],
            binding: {
              provider: input.assembly.defaultMakerProvider,
              independenceClass: "unknown",
              healthy: false,
            },
            pin: "preferred",
            executionStrategy,
          }),
        ],
        resolvedAssurance: "waiting_for_provider",
      },
      gaps: [{ code: "no_provider", message: "No healthy provider binding is available" }],
    };
  }

  const pins = new Map(
    input.assembly.formation.pinnedStations.map((pin) => [pin.role, pin] as const),
  );
  const stations: StationAssignment[] = [];

  for (const roleName of Object.keys(input.pack.roles)) {
    if (!packEntryAppliesToExecutionStrategy(input.pack.roles[roleName], executionStrategy)) {
      continue;
    }
    const pin = pins.get(roleName);
    if (mode === "human" && !pin) {
      gaps.push({ code: "unpinned_role", message: `Human formation did not pin ${roleName}` });
      continue;
    }
    if (mode === "system" && pin) {
      // System ignores pins and proposes the smallest valid roster from the pack.
    }
    const usePin = mode !== "system" && pin ? pin : undefined;
    const requestedProvider = usePin?.provider;
    let binding = requestedProvider
      ? (healthy.find((item) => item.provider === requestedProvider) ?? null)
      : maker;
    const role = input.pack.roles[roleName];
    const reviewsOutput = packRoleReviewsOutput(role, executionStrategy);
    if (reviewsOutput) {
      const authorName = reviewsOutput;
      const author = stations.find((station) => station.role === authorName);
      const authorClass = author?.independenceClass ?? maker.independenceClass;
      const preferred = input.preferredCheckerProvider
        ? healthy.find((item) => item.provider === input.preferredCheckerProvider)
        : null;
      const reviewer =
        preferred && preferred.independenceClass !== authorClass
          ? preferred
          : otherClassBinding(authorClass, healthy);
      if (reviewer) {
        binding = reviewer;
      } else if (input.assembly.assurance.mode === "independent_required") {
        gaps.push({
          code: "waiting_for_reviewer_class",
          message: `Independent review of ${reviewsOutput} needs a second provider class`,
        });
      }
    }
    if (!binding) {
      binding = maker;
    }
    const independenceClass = classFor(binding.provider, input.assembly, healthy);
    stations.push(
      assignment({
        pack: input.pack,
        role: roleName,
        binding: {
          provider: binding.provider,
          independenceClass: independenceClass ?? binding.independenceClass,
          healthy: true,
        },
        pin: usePin?.providerPin ?? "preferred",
        executionStrategy,
      }),
    );
  }

  let resolvedAssurance = resolveAssurance(healthy);
  if (
    resolvedAssurance === "single_path" &&
    input.assembly.assurance.mode === "independent_required"
  ) {
    resolvedAssurance = "waiting_for_provider";
    gaps.push({
      code: "independent_required",
      message: "Independent assurance is required and only one class is healthy",
    });
  }
  if (
    resolvedAssurance === "waiting_for_provider" &&
    input.assembly.assurance.allowSinglePathFallback &&
    input.assembly.assurance.mode !== "independent_required" &&
    healthy.length > 0
  ) {
    resolvedAssurance = "single_path";
  }

  return {
    mode,
    plan: {
      revision: 1,
      stations,
      resolvedAssurance,
      ...(input.executionStrategy ? { executionStrategy: input.executionStrategy } : {}),
    },
    gaps,
  };
}
