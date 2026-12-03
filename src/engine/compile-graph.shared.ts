import type { StationAssignment } from "../contracts.shared";
import { NativeEngineError } from "./errors.shared";

export interface CompiledStation {
  id: string;
  role: string;
  sourceRole?: string;
  name?: string;
  instructions?: string;
  skillId: string;
  provider: string;
  providerPin: StationAssignment["providerPin"];
  authority: StationAssignment["authority"];
  parallelizable: boolean;
  dependsOn: string[];
}

export function compileStationGraph(
  stations: StationAssignment[],
  options: { customDependenciesByStation?: Readonly<Record<string, readonly string[]>> } = {},
): CompiledStation[] {
  if (stations.length === 0) {
    throw new NativeEngineError("empty_plan", "A workflow graph needs at least one station");
  }

  const byRole = new Map(stations.map((station) => [station.role, station]));
  const firstParallelIndex = stations.findIndex((station) => station.parallelizable);
  const serialBeforeParallel =
    firstParallelIndex > 0 ? lastWorkSerialBefore(stations, firstParallelIndex) : null;
  const parallelIds = stations
    .filter((station) => station.parallelizable)
    .map((station) => station.stationId);

  const compiled = stations.map((station, index) => {
    const inherited = dependenciesFor(station, index, {
      stations,
      byRole,
      serialBeforeParallel,
      parallelIds,
    });
    return {
      id: station.stationId,
      role: station.role,
      sourceRole: station.sourceRole,
      name: station.name,
      instructions: station.instructions,
      skillId: station.skillId,
      provider: station.provider,
      providerPin: station.providerPin,
      authority: station.authority,
      parallelizable: station.parallelizable,
      // Pack edges are inherited and locked. Builder edges can only add precedence.
      dependsOn: [
        ...new Set([
          ...inherited,
          ...(options.customDependenciesByStation?.[station.stationId] ?? []),
        ]),
      ],
    };
  });

  assertAcyclic(compiled);
  return compiled;
}

function dependenciesFor(
  station: StationAssignment,
  index: number,
  input: {
    stations: StationAssignment[];
    byRole: Map<string, StationAssignment>;
    serialBeforeParallel: StationAssignment | null;
    parallelIds: string[];
  },
): string[] {
  if (station.dependsOn) {
    return [...station.dependsOn];
  }
  if (station.reviewsOutput) {
    return [authorId(station, station.reviewsOutput, input.byRole)];
  }
  if (station.parallelizable) {
    return input.serialBeforeParallel ? [input.serialBeforeParallel.stationId] : [];
  }
  if (index === 0) {
    return [];
  }
  const previous = workPredecessor(input.stations, index);
  if (!previous) {
    return [];
  }
  if (previous.parallelizable) {
    return [...input.parallelIds];
  }
  return [previous.stationId];
}

function authorId(
  station: StationAssignment,
  output: string,
  byRole: Map<string, StationAssignment>,
): string {
  const author = byRole.get(output);
  if (!author) {
    throw new NativeEngineError(
      "missing_dependency",
      `Review station ${station.role} is missing author ${output}`,
    );
  }
  if (author.stationId === station.stationId) {
    throw new NativeEngineError(
      "cyclic_dependency",
      `Station graph contains a cycle at ${station.stationId}`,
    );
  }
  return author.stationId;
}

function lastWorkSerialBefore(
  stations: StationAssignment[],
  firstParallelIndex: number,
): StationAssignment | null {
  for (let i = firstParallelIndex - 1; i >= 0; i -= 1) {
    const candidate = stations[i];
    if (reviewsLaterWork(candidate, stations, firstParallelIndex)) {
      continue;
    }
    return candidate;
  }
  return null;
}

function workPredecessor(stations: StationAssignment[], index: number): StationAssignment | null {
  const current = stations[index];
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = stations[i];
    // Handoff writes README. A missing OpenWiki CLI must not cancel it.
    if (current.role === "handoff" && candidate.role === "documentation") {
      continue;
    }
    if (candidate.reviewsOutput === current.role) {
      continue;
    }
    if (reviewsLaterWork(candidate, stations, index)) {
      continue;
    }
    return candidate;
  }
  return null;
}

function reviewsLaterWork(
  station: StationAssignment,
  stations: StationAssignment[],
  atIndex: number,
): boolean {
  if (!station.reviewsOutput) {
    return false;
  }
  const authorIndex = stations.findIndex((item) => item.role === station.reviewsOutput);
  return authorIndex === -1 || authorIndex >= atIndex;
}

function assertAcyclic(tasks: CompiledStation[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function visit(id: string): void {
    if (visited.has(id)) {
      return;
    }
    if (visiting.has(id)) {
      throw new NativeEngineError("cyclic_dependency", `Station graph contains a cycle at ${id}`);
    }
    const task = byId.get(id);
    if (!task) {
      throw new NativeEngineError(
        "missing_dependency",
        `Station graph references unknown station ${id}`,
      );
    }
    visiting.add(id);
    for (const dependency of task.dependsOn) {
      visit(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  }

  for (const task of tasks) {
    visit(task.id);
  }
}
