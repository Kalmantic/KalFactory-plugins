import type { FactoryDependencyV1, FactoryTemplateV1 } from "./template.shared";

export interface TemplateAuthoringInvariants {
  makerCount: number;
  checkerCount: number;
  hasValidReviewRelation: boolean;
}

/**
 * Semantic authoring invariants stay outside the persistence schema so older,
 * repairable drafts remain loadable.
 */
export function templateAuthoringInvariants(
  template: FactoryTemplateV1,
): TemplateAuthoringInvariants {
  const byId = new Map(template.stations.map((station) => [station.id, station]));
  const outgoing = authoringAdjacency(
    template.stations.map((station) => station.id),
    template.dependencies.filter(
      (dependency) =>
        dependency.from !== dependency.to && byId.has(dependency.from) && byId.has(dependency.to),
    ),
  );
  const makerCount = template.stations.filter((station) => station.role === "maker").length;
  const checkerCount = template.stations.length - makerCount;
  const hasValidReviewRelation = template.stations.some(
    (checker) =>
      checker.role === "checker" &&
      checker.authority === "verify" &&
      checker.checks.some((targetId) => {
        const target = byId.get(targetId);
        return target?.role === "maker" && hasAuthoringPath(outgoing, targetId, checker.id);
      }),
  );

  return { makerCount, checkerCount, hasValidReviewRelation };
}

function authoringAdjacency(
  ids: readonly string[],
  dependencies: readonly FactoryDependencyV1[],
): Map<string, string[]> {
  const graph = new Map(ids.map((id) => [id, [] as string[]]));
  for (const dependency of dependencies) {
    graph.get(dependency.from)?.push(dependency.to);
  }
  return graph;
}

function hasAuthoringPath(
  graph: ReadonlyMap<string, readonly string[]>,
  start: string,
  target: string,
): boolean {
  const queue = [start];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) continue;
    if (current === target) return true;
    seen.add(current);
    queue.push(...(graph.get(current) ?? []));
  }
  return false;
}
