import { createHash } from "node:crypto";
import { z } from "zod";
import { AuthoritySchema, type FactoryPlan, type StationAssignment } from "../contracts.shared";
import { FactoryIdSchema, ProviderModelRefSchema, StationIdSchema } from "../ids.shared";
import { stableStringify } from "../recovery/checksum.shared";
import { StationIdentitySchema } from "../station-identity.shared";

export const FactoryRunContractSchema = z
  .object({
    schemaVersion: z.literal(1),
    contractId: z.string().regex(/^run_[a-f0-9]{64}$/),
    factoryId: FactoryIdSchema,
    revision: z.number().int().nonnegative(),
    requestId: z.string().min(1),
    briefDigest: z.string().regex(/^[a-f0-9]{64}$/),
    goalDigest: z.string().regex(/^[a-f0-9]{64}$/),
    /** Builder edges sealed with the approval, so dispatch never re-reads them. */
    customDependencies: z.record(z.string(), z.array(StationIdSchema)).optional(),
    stations: z
      .array(
        z
          .object({
            stationId: StationIdSchema,
            role: z.string().min(1),
            sourceRole: z.string().min(1).optional(),
            name: z.string().min(1).optional(),
            identity: StationIdentitySchema.optional(),
            generation: z.number().int().positive(),
            provider: ProviderModelRefSchema,
            model: z.string().min(1),
            independenceClass: z.string().min(1),
            authority: AuthoritySchema,
            requestId: z.string().min(1),
            authorHost: z.string().min(1),
            dependsOn: z.array(StationIdSchema),
            reviewsOutput: z.string().nullable(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export type FactoryRunContract = z.output<typeof FactoryRunContractSchema>;

export function createFactoryRunContract(input: {
  factoryId: string;
  revision: number;
  requestId: string;
  briefDigest: string;
  goal: string;
  stations: readonly StationAssignment[];
  dependenciesByStation?: Readonly<Record<string, readonly string[]>>;
  customDependencies?: Readonly<Record<string, readonly string[]>>;
}): FactoryRunContract {
  const goalDigest = sha256(input.goal);
  const stations = input.stations.map((station) => {
    const separator = station.provider.indexOf("/");
    const providerHost = separator > 0 ? station.provider.slice(0, separator) : station.provider;
    const model = separator > 0 ? station.provider.slice(separator + 1) : station.provider;
    return {
      stationId: station.stationId,
      role: station.role,
      ...(station.sourceRole ? { sourceRole: station.sourceRole } : {}),
      ...(station.name ? { name: station.name } : {}),
      ...(station.identity ? { identity: station.identity } : {}),
      generation: 1,
      provider: station.provider,
      model,
      independenceClass: station.independenceClass,
      authority: station.authority,
      requestId: `${input.requestId}:${station.stationId}`,
      authorHost: providerHost,
      dependsOn: [...(input.dependenciesByStation?.[station.stationId] ?? station.dependsOn ?? [])],
      reviewsOutput: station.reviewsOutput,
    };
  });
  const identity = {
    schemaVersion: 1 as const,
    factoryId: input.factoryId,
    revision: input.revision,
    requestId: input.requestId,
    briefDigest: input.briefDigest,
    goalDigest,
    stations,
    ...(input.customDependencies
      ? { customDependencies: normalizeDependencies(input.customDependencies) }
      : {}),
  };
  const contractId = `run_${sha256(stableStringify(identity))}`;
  return FactoryRunContractSchema.parse({ ...identity, contractId });
}

export function factoryRunContractDigest(contract: FactoryRunContract): string {
  return sha256(stableStringify(FactoryRunContractSchema.parse(contract)));
}

export function runContractStation(
  contract: FactoryRunContract,
  stationId: string,
): FactoryRunContract["stations"][number] | undefined {
  return contract.stations.find((station) => station.stationId === stationId);
}

export function runContractAuthor(
  contract: FactoryRunContract,
  authorStationId: string,
): FactoryRunContract["stations"][number] | undefined {
  return runContractStation(contract, authorStationId);
}

export function assertRunContractMatchesPlan(
  contract: FactoryRunContract,
  plan: FactoryPlan,
): void {
  if (contract.stations.length !== plan.stations.length) {
    throw new Error("The sealed Factory contract does not match the approved station graph.");
  }
  const planById = new Map(plan.stations.map((station) => [station.stationId, station]));
  for (const station of contract.stations) {
    const approved = planById.get(station.stationId);
    if (
      !approved ||
      approved.role !== station.role ||
      approved.sourceRole !== station.sourceRole ||
      approved.provider !== station.provider ||
      approved.independenceClass !== station.independenceClass ||
      approved.authority !== station.authority ||
      approved.reviewsOutput !== station.reviewsOutput ||
      stableStringify(approved.dependsOn ?? []) !== stableStringify(station.dependsOn)
    ) {
      throw new Error("The sealed Factory contract does not match the approved station graph.");
    }
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeDependencies(
  dependencies: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(dependencies)
      .map(([stationId, edges]) => [stationId, [...new Set(edges)].sort()] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}
