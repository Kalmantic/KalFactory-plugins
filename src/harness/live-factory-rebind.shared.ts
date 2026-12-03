import { bindingIndependenceClass } from "./provider-binding-identity.shared";
import { isDeepStrictEqual } from "node:util";
import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";
import type { ProviderModelRef } from "../ids.shared";
import {
  bindingProvider,
  catalogHasProvider,
  rebaseFactoryPoolToLive,
  rebaseProviderBinding,
  uniqueBindings,
} from "./factory-pool.shared";

type ProviderClasses = Readonly<Record<string, string>>;

export interface RuntimePlanTaskBinding {
  id: string;
  provider?: string;
  independenceClass?: string;
  providerPin?: "preferred" | "required";
  resolvedBinding?: {
    provider: ProviderModelRef;
    independenceClass: string;
  };
}

export function rebindFactoryDispatchToLiveCatalog(input: {
  assembly: FactoryAssemblyV1;
  plan: FactoryPlan;
  catalogBindings: readonly ProviderModelRef[] | null;
  catalogDefaultBindings?: readonly ProviderModelRef[];
}): { assembly: FactoryAssemblyV1; plan: FactoryPlan } {
  if (!input.catalogBindings || input.catalogBindings.length === 0) {
    return { assembly: input.assembly, plan: input.plan };
  }
  const catalogBindings = input.catalogBindings;
  const providerClasses = input.assembly.resolvedProviderClasses;
  if (input.assembly.providerSelection) {
    return rebindSelectedDispatch(
      input.assembly,
      input.plan,
      catalogBindings,
      input.catalogDefaultBindings ?? [],
    );
  }
  const providerPool = rebaseFactoryPoolToLive(input.assembly.providerPool, catalogBindings);
  const defaultMakerProvider = rebaseProviderBinding(
    input.assembly.defaultMakerProvider,
    catalogBindings,
  );
  return {
    assembly: {
      ...input.assembly,
      providerPool,
      defaultMakerProvider,
      documentationProvider: rebaseProviderBinding(
        input.assembly.documentationProvider,
        catalogBindings,
      ),
      // A pinned Governor is an explicit control-plane choice, not a failover
      // hint. Its normal availability path must decide whether the run waits.
      governorProvider: input.assembly.governorProvider,
    },
    plan: {
      ...input.plan,
      stations: rebindStationsToLive(input.plan.stations, catalogBindings, providerClasses),
    },
  };
}

function rebindSelectedDispatch(
  assembly: FactoryAssemblyV1,
  plan: FactoryPlan,
  catalogBindings: readonly ProviderModelRef[],
  catalogDefaults: readonly ProviderModelRef[],
): { assembly: FactoryAssemblyV1; plan: FactoryPlan } {
  const selection = assembly.providerSelection!;
  const explicit = new Set(selection.explicitBindings);
  const automaticProviders = new Set(selection.automaticDefaults.map(bindingProvider));
  const currentAutomatic = catalogDefaults.filter(
    (binding) =>
      automaticProviders.has(bindingProvider(binding)) && catalogBindings.includes(binding),
  );
  const translate = (binding: ProviderModelRef): ProviderModelRef => {
    if (explicit.has(binding)) return binding;
    if (!automaticProviders.has(bindingProvider(binding))) return binding;
    return (
      currentAutomatic.find(
        (candidate) => bindingProvider(candidate) === bindingProvider(binding),
      ) ?? binding
    );
  };
  const translatedPool = uniqueBindings([...currentAutomatic, ...selection.explicitBindings]);
  const retainedAutomaticAuthority = uniqueBindings(
    selection.automaticDefaults.map(
      (approved) =>
        currentAutomatic.find(
          (candidate) => bindingProvider(candidate) === bindingProvider(approved),
        ) ?? approved,
    ),
  );
  const translatedPlan = plan.stations.map((station) => {
    const provider =
      station.providerPin === "required" ? station.provider : translate(station.provider);
    const independenceClass = providerClass(provider, assembly.resolvedProviderClasses);
    return independenceClass ? { ...station, provider, independenceClass } : station;
  });
  return {
    assembly: {
      ...assembly,
      providerPool: translatedPool,
      defaultMakerProvider: translate(assembly.defaultMakerProvider),
      documentationProvider: translate(assembly.documentationProvider),
      providerSelection: {
        ...selection,
        automaticDefaults: retainedAutomaticAuthority,
      },
    },
    plan: { ...plan, stations: translatedPlan },
  };
}

export function rebindCheckpointTasksToLive<
  T extends {
    provider: string;
    independenceClass?: string;
    providerPin?: "preferred" | "required";
  },
>(
  tasks: readonly T[],
  catalogBindings: readonly ProviderModelRef[] | null,
  providerClasses: ProviderClasses,
): T[] {
  if (!catalogBindings || catalogBindings.length === 0) {
    return [...tasks];
  }
  const liveFirst = tasks.map((task) => {
    if (!catalogHasProvider(catalogBindings, task.provider as ProviderModelRef)) {
      return task;
    }
    return withLiveProvider(task, rebindRuntimeProvider(task, catalogBindings), providerClasses);
  });
  return liveFirst.map((task, index) => {
    const frozen = tasks[index]!.provider as ProviderModelRef;
    if (catalogHasProvider(catalogBindings, frozen)) {
      return task;
    }
    const avoidProviders = liveFirst
      .filter((_, other) => other !== index)
      .filter((other) => catalogHasProvider(catalogBindings, other.provider as ProviderModelRef))
      .map((other) => bindingProvider(other.provider as ProviderModelRef));
    return withLiveProvider(
      task,
      rebindRuntimeProvider(task, catalogBindings, avoidProviders),
      providerClasses,
    );
  });
}

function rebindStationsToLive<
  T extends {
    provider: ProviderModelRef;
    independenceClass: string;
    providerPin: "preferred" | "required";
    role: string;
    reviewsOutput: string | null;
  },
>(
  stations: readonly T[],
  catalogBindings: readonly ProviderModelRef[],
  providerClasses: ProviderClasses,
): T[] {
  const liveFirst = stations.map((station) => {
    if (!catalogHasProvider(catalogBindings, station.provider)) {
      return station;
    }
    return withLiveStation(
      station,
      rebindRuntimeProvider(station, catalogBindings),
      providerClasses,
    );
  });
  return liveFirst.map((station, index) => {
    const frozen = stations[index]!;
    if (catalogHasProvider(catalogBindings, frozen.provider)) {
      return station;
    }
    const counterparts = liveFirst.filter((candidate) =>
      frozen.reviewsOutput
        ? candidate.role === frozen.reviewsOutput
        : candidate.reviewsOutput === frozen.role,
    );
    const avoidProviders = counterparts
      .filter((candidate) => catalogHasProvider(catalogBindings, candidate.provider))
      .map((candidate) => bindingProvider(candidate.provider));
    return withLiveStation(
      station,
      rebindRuntimeProvider(frozen, catalogBindings, avoidProviders),
      providerClasses,
    );
  });
}

function withLiveStation<T extends { provider: ProviderModelRef; independenceClass: string }>(
  station: T,
  provider: ProviderModelRef,
  providerClasses: ProviderClasses,
): T {
  const independenceClass = providerClass(provider, providerClasses);
  if (!independenceClass) {
    return station;
  }
  return {
    ...station,
    provider,
    independenceClass,
  };
}

function withLiveProvider<T extends { provider: string; independenceClass?: string }>(
  task: T,
  provider: ProviderModelRef,
  providerClasses: ProviderClasses,
): T {
  const independenceClass = providerClass(provider, providerClasses);
  if (!independenceClass) {
    return task;
  }
  return { ...task, provider, independenceClass };
}

function rebindRuntimeProvider(
  binding: { provider: string; providerPin?: "preferred" | "required" },
  catalogBindings: readonly ProviderModelRef[],
  avoidProviders: readonly string[] = [],
): ProviderModelRef {
  const frozen = binding.provider as ProviderModelRef;
  // A missing catalog row does not authorize replacing a model the user pinned.
  if (binding.providerPin === "required") return frozen;
  return rebaseProviderBinding(frozen, catalogBindings, { avoidProviders });
}

export function validateRuntimePlanTranslation(
  approved: FactoryPlan,
  persisted: FactoryPlan,
  providerClasses: ProviderClasses,
  tasks?: readonly RuntimePlanTaskBinding[],
  /**
   * Stations whose model you changed through a recorded user switch. Automatic catalog
   * translation keeps required pins exact. Your switch still preserves independent review.
   */
  stationsYouSwitched?: ReadonlySet<string>,
): boolean {
  // The ledger owns the reviewed workflow contract. A checkpoint may carry a
  // live provider translation, but it may not rewrite any other plan field.
  if (!isDeepStrictEqual(immutablePlanProjection(approved), immutablePlanProjection(persisted))) {
    return false;
  }
  const approvedById = new Map(
    approved.stations.map((station) => [station.stationId, station] as const),
  );
  for (const station of persisted.stations) {
    const approvedStation = approvedById.get(station.stationId);
    if (!approvedStation) {
      return false;
    }
    const approvedClass = canonicalStationClass(approvedStation, providerClasses);
    const persistedClass = canonicalStationClass(station, providerClasses);
    if (!approvedClass || !persistedClass) {
      return false;
    }
    if (
      approvedStation.providerPin === "required" &&
      station.provider !== approvedStation.provider
    ) {
      return false;
    }
  }
  if (!independentPlanBindingsRemainSeparate(persisted, providerClasses)) {
    return false;
  }
  if (!tasks) {
    return true;
  }
  const tasksById = new Map(tasks.map((task) => [task.id, task] as const));
  const effectiveClasses = new Map<string, string>();
  for (const station of persisted.stations) {
    const approvedStation = approvedById.get(station.stationId);
    const task = tasksById.get(station.stationId);
    if (!approvedStation || !task) {
      return false;
    }
    const effective = effectiveTaskBinding(station, task, providerClasses);
    const approvedClass = canonicalStationClass(approvedStation, providerClasses);
    if (!effective || !approvedClass) {
      return false;
    }
    if (
      task.providerPin === "required" &&
      effective.provider !== (task.provider ?? station.provider)
    ) {
      return false;
    }
    if (
      approvedStation.providerPin === "required" &&
      effective.provider !== approvedStation.provider &&
      !stationsYouSwitched?.has(station.stationId)
    ) {
      return false;
    }
    effectiveClasses.set(station.stationId, effective.independenceClass);
  }
  return independentEdgesRemainSeparate(persisted, (stationId) => effectiveClasses.get(stationId));
}

function immutablePlanProjection(plan: FactoryPlan): unknown {
  return {
    ...plan,
    stations: plan.stations.map((station) => {
      const {
        provider: _provider,
        independenceClass: _independenceClass,
        ...immutableStation
      } = station;
      return immutableStation;
    }),
  };
}

function providerClass(provider: string, providerClasses: ProviderClasses): string | undefined {
  return bindingIndependenceClass(provider, providerClasses) ?? undefined;
}

function canonicalStationClass(
  station: Pick<FactoryPlan["stations"][number], "provider" | "independenceClass">,
  providerClasses: ProviderClasses,
): string | null {
  const canonical = providerClass(station.provider, providerClasses);
  return canonical && canonical === station.independenceClass ? canonical : null;
}

function independentPlanBindingsRemainSeparate(
  plan: FactoryPlan,
  providerClasses: ProviderClasses,
): boolean {
  const classes = new Map<string, string>();
  for (const station of plan.stations) {
    const independenceClass = canonicalStationClass(station, providerClasses);
    if (!independenceClass) {
      return false;
    }
    classes.set(station.stationId, independenceClass);
  }
  return independentEdgesRemainSeparate(plan, (stationId) => classes.get(stationId));
}

function independentEdgesRemainSeparate(
  plan: FactoryPlan,
  classForStation: (stationId: string) => string | undefined,
): boolean {
  if (plan.resolvedAssurance !== "independent") {
    return true;
  }
  for (const reviewer of plan.stations) {
    if (!reviewer.reviewsOutput) {
      continue;
    }
    const authors = plan.stations.filter((station) => station.role === reviewer.reviewsOutput);
    const reviewerClass = classForStation(reviewer.stationId);
    if (!reviewerClass || authors.length === 0) {
      return false;
    }
    for (const author of authors) {
      const authorClass = classForStation(author.stationId);
      if (!authorClass || authorClass === reviewerClass) {
        return false;
      }
    }
  }
  return true;
}

function effectiveTaskBinding(
  station: FactoryPlan["stations"][number],
  task: RuntimePlanTaskBinding,
  providerClasses: ProviderClasses,
): { provider: string; independenceClass: string } | null {
  const provider = task.resolvedBinding?.provider ?? task.provider ?? station.provider;
  const independenceClass =
    task.resolvedBinding?.independenceClass ??
    task.independenceClass ??
    (provider === station.provider
      ? station.independenceClass
      : providerClass(provider, providerClasses));
  const canonical = providerClass(provider, providerClasses);
  if (!canonical || !independenceClass || independenceClass !== canonical) {
    return null;
  }
  return { provider, independenceClass };
}
