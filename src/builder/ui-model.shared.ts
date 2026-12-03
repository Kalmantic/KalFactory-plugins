import type { FactoryBuilderEdge, FactoryBuilderNode } from "./graph.shared";

export interface BuilderEdgeToggleResult {
  customEdges: FactoryBuilderEdge[];
  error: string | null;
}

export function builderEdgeKey(edge: FactoryBuilderEdge): string {
  return `${edge.from}\u0000${edge.to}`;
}

export function builderDependenciesFor(
  stationId: string,
  systemEdges: readonly FactoryBuilderEdge[],
  customEdges: readonly FactoryBuilderEdge[],
): { system: string[]; custom: string[] } {
  return {
    system: systemEdges.filter((edge) => edge.to === stationId).map((edge) => edge.from),
    custom: customEdges.filter((edge) => edge.to === stationId).map((edge) => edge.from),
  };
}

export function builderRanks(
  nodes: readonly FactoryBuilderNode[],
  systemEdges: readonly FactoryBuilderEdge[],
  customEdges: readonly FactoryBuilderEdge[],
): FactoryBuilderNode[][] {
  const rankById = new Map(nodes.map((node) => [node.id, 0]));
  const remaining = new Map(nodes.map((node) => [node.id, node]));
  const dependencies = new Map(
    nodes.map((node) => [
      node.id,
      new Set(
        [...systemEdges, ...customEdges]
          .filter((edge) => edge.to === node.id)
          .map((edge) => edge.from),
      ),
    ]),
  );

  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((node) => [...(dependencies.get(node.id) ?? [])].every((id) => !remaining.has(id)))
      .sort((left, right) => left.id.localeCompare(right.id));
    if (ready.length === 0) {
      return [];
    }
    for (const node of ready) {
      const parents = [...(dependencies.get(node.id) ?? [])];
      const rank = parents.reduce(
        (highest, id) => Math.max(highest, (rankById.get(id) ?? -1) + 1),
        0,
      );
      rankById.set(node.id, rank);
      remaining.delete(node.id);
    }
  }

  const ranks: FactoryBuilderNode[][] = [];
  for (const node of nodes) {
    const rank = rankById.get(node.id) ?? 0;
    const group = ranks[rank] ?? [];
    group.push(node);
    ranks[rank] = group;
  }
  return ranks.map((rank) => [...rank].sort((left, right) => left.id.localeCompare(right.id)));
}

export function toggleBuilderDependency(input: {
  from: string;
  to: string;
  nodes: readonly FactoryBuilderNode[];
  systemEdges: readonly FactoryBuilderEdge[];
  customEdges: readonly FactoryBuilderEdge[];
}): BuilderEdgeToggleResult {
  const candidate = { from: input.from, to: input.to };
  const key = builderEdgeKey(candidate);
  const existing = new Set(input.customEdges.map(builderEdgeKey));
  if (existing.has(key)) {
    return {
      customEdges: input.customEdges.filter((edge) => builderEdgeKey(edge) !== key),
      error: null,
    };
  }
  if (input.systemEdges.some((edge) => builderEdgeKey(edge) === key)) {
    return {
      customEdges: [...input.customEdges],
      error: "Required dependencies cannot be changed.",
    };
  }
  if (input.from === input.to) {
    return { customEdges: [...input.customEdges], error: "A station cannot depend on itself." };
  }
  const nodeIds = new Set(input.nodes.map((node) => node.id));
  if (!nodeIds.has(input.from) || !nodeIds.has(input.to)) {
    return { customEdges: [...input.customEdges], error: "That station is no longer in the plan." };
  }

  const next = [...input.customEdges, candidate];
  if (hasBuilderCycle(input.nodes, [...input.systemEdges, ...next])) {
    return {
      customEdges: [...input.customEdges],
      error: "That dependency would create a loop in the Factory.",
    };
  }
  return { customEdges: next, error: null };
}

function hasBuilderCycle(
  nodes: readonly FactoryBuilderNode[],
  edges: readonly FactoryBuilderEdge[],
): boolean {
  const incoming = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of edges) {
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }
  const ready = [...incoming.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  let visited = 0;
  while (ready.length > 0) {
    const id = ready.pop();
    if (!id) {
      continue;
    }
    visited += 1;
    for (const child of outgoing.get(id) ?? []) {
      const count = (incoming.get(child) ?? 0) - 1;
      incoming.set(child, count);
      if (count === 0) {
        ready.push(child);
      }
    }
  }
  return visited !== nodes.length;
}
