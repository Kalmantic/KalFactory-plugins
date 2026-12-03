import type { ArchitectureContractV1, FactoryPlan, StationAssignment } from "../contracts.shared";
import type { StationId } from "../ids.shared";
import {
  authorizeParallelWriteScope,
  assertPolicy,
  FactoryPolicyError,
} from "../policy/factory-policy.shared";

export function splitParallelWriters(
  plan: FactoryPlan,
  architecture: ArchitectureContractV1,
): FactoryPlan {
  const implementation = plan.stations.find(
    (station) => station.role === "implementation" && station.parallelizable,
  );
  if (!implementation || architecture.modules.length < 2) {
    return plan;
  }
  const stationIds = architecture.modules.map(
    (module) => `station_implementation_${sanitizeModuleId(module.id)}`,
  );
  if (new Set(stationIds).size !== stationIds.length) {
    throw new FactoryPolicyError(
      "module_station_collision",
      "Architecture module ids must remain unique after station id normalization",
    );
  }
  const writers: StationAssignment[] = architecture.modules.map((module) => ({
    ...implementation,
    stationId: `station_implementation_${sanitizeModuleId(module.id)}` as StationId,
    name: `${implementation.name ?? "Maker"} · ${module.id}`,
    instructions: [implementation.instructions, `Module responsibility: ${module.responsibility}`]
      .filter(Boolean)
      .join("\n\n"),
    parallelizable: true,
  }));
  const next: FactoryPlan = {
    ...plan,
    stations: plan.stations.flatMap((station) => {
      if (station.stationId === implementation.stationId) return writers;
      if (!station.dependsOn?.includes(implementation.stationId)) return [station];
      return [
        {
          ...station,
          dependsOn: station.dependsOn.flatMap((dependency) =>
            dependency === implementation.stationId
              ? writers.map((writer) => writer.stationId)
              : [dependency],
          ),
        },
      ];
    }),
  };
  assertPolicy(authorizeParallelWriteScope({ plan: next, architecture }));
  return next;
}

export function sanitizeModuleId(id: string): string {
  return id.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "module";
}
