import { z } from "zod";
import type { FactoryPlan } from "../contracts.shared";
import { AuthoritySchema } from "../contracts.shared";
import { FactoryIdSchema } from "../ids.shared";

const BuilderCommandIdSchema = z.string().regex(/^builder_[A-Za-z0-9_-]{1,128}$/);

export const FactoryBuilderEdgeSchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .strict();

export const FactoryBuilderNodeSchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    provider: z.string().min(1),
    authority: AuthoritySchema,
  })
  .strict();

export const FactoryBuilderStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: FactoryIdSchema,
    planFingerprint: z.string().min(1),
    nodes: z.array(FactoryBuilderNodeSchema),
    systemEdges: z.array(FactoryBuilderEdgeSchema),
    customEdges: z.array(FactoryBuilderEdgeSchema),
  })
  .strict();

export const FactoryBuilderGraphSchema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: FactoryIdSchema,
    commandId: BuilderCommandIdSchema,
    planFingerprint: z.string().min(1),
    customEdges: z.array(FactoryBuilderEdgeSchema),
  })
  .strict();

export const FactoryBuilderSaveSchema = z
  .object({
    planFingerprint: z.string().min(1),
    customEdges: z.array(FactoryBuilderEdgeSchema),
  })
  .strict();

export type FactoryBuilderEdge = z.infer<typeof FactoryBuilderEdgeSchema>;
export type FactoryBuilderNode = z.infer<typeof FactoryBuilderNodeSchema>;
export type FactoryBuilderState = z.infer<typeof FactoryBuilderStateSchema>;
export type FactoryBuilderGraph = z.infer<typeof FactoryBuilderGraphSchema>;

export function isBuilderCommandId(value: string): boolean {
  return BuilderCommandIdSchema.safeParse(value).success;
}

export function planFingerprint(packDigest: string, plan: FactoryPlan): string {
  const stations = plan.stations
    .map((station) => ({
      stationId: station.stationId,
      role: station.role,
      sourceRole: station.sourceRole,
      name: station.name,
      instructions: station.instructions,
      skillId: station.skillId,
      authority: station.authority,
      parallelizable: station.parallelizable,
      reviewsOutput: station.reviewsOutput,
      dependsOn: station.dependsOn,
    }))
    .sort((left, right) => left.stationId.localeCompare(right.stationId));
  return JSON.stringify({ schemaVersion: 1, packDigest, stations });
}

export function builderNodes(plan: FactoryPlan): FactoryBuilderNode[] {
  return plan.stations.map((station) => ({
    id: station.stationId,
    role: station.role,
    provider: station.provider,
    authority: station.authority,
  }));
}

export function customDependenciesByStation(
  customEdges: readonly FactoryBuilderEdge[],
): Record<string, string[]> {
  const dependencies: Record<string, string[]> = {};
  for (const edge of customEdges) {
    const current = dependencies[edge.to] ?? [];
    if (!current.includes(edge.from)) {
      dependencies[edge.to] = [...current, edge.from];
    }
  }
  return dependencies;
}

export function normalizeCustomEdges(
  nodes: readonly FactoryBuilderNode[],
  customEdges: readonly FactoryBuilderEdge[],
): FactoryBuilderEdge[] {
  const known = new Set(nodes.map((node) => node.id));
  const seen = new Set<string>();
  const normalized: FactoryBuilderEdge[] = [];
  for (const candidate of customEdges) {
    const edge = FactoryBuilderEdgeSchema.parse(candidate);
    if (!known.has(edge.from) || !known.has(edge.to)) {
      throw new Error(`Workflow edge references an unknown station: ${edge.from} → ${edge.to}`);
    }
    if (edge.from === edge.to) {
      throw new Error(`Workflow edge cannot depend on itself: ${edge.from}`);
    }
    const key = `${edge.from}\u0000${edge.to}`;
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(edge);
    }
  }
  return normalized;
}

export function withoutSystemEdges(
  customEdges: readonly FactoryBuilderEdge[],
  systemEdges: readonly FactoryBuilderEdge[],
): FactoryBuilderEdge[] {
  const inherited = new Set(systemEdges.map((edge) => `${edge.from}\u0000${edge.to}`));
  return customEdges.filter((edge) => !inherited.has(`${edge.from}\u0000${edge.to}`));
}

export function graphFromState(input: {
  factoryId: string;
  commandId: string;
  planFingerprint: string;
  customEdges: readonly FactoryBuilderEdge[];
}): FactoryBuilderGraph {
  return FactoryBuilderGraphSchema.parse({
    schemaVersion: 1,
    factoryId: input.factoryId,
    commandId: input.commandId,
    planFingerprint: input.planFingerprint,
    customEdges: input.customEdges,
  });
}
