import { z } from "zod";
import type { RolePromptSnapshot } from "./role-prompts/contracts.shared";

export const StationChargeLayerOriginSchema = z.enum([
  "pack_lens",
  "role_library",
  "goal_responsibility",
  "user_edit",
]);

export const StationChargeLayerSchema = z
  .object({
    origin: StationChargeLayerOriginSchema,
    text: z.string().trim().min(1).max(12_000),
  })
  .strict();

export const StationChargeSchema = z
  .object({
    layers: z.array(StationChargeLayerSchema).min(1).max(8),
    merged: z.string().trim().min(1).max(12_000),
  })
  .strict();

export const StationIdentitySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    charge: StationChargeSchema,
  })
  .strict();

export type StationChargeLayer = z.output<typeof StationChargeLayerSchema>;
export type StationCharge = z.output<typeof StationChargeSchema>;
export type StationIdentity = z.output<typeof StationIdentitySchema>;

/**
 * Each layer stores the complete charge after that layer was applied. The last
 * layer therefore wins without reparsing prose or guessing which layer owns a
 * sentence.
 */
export function mergeStationChargeLayers(layers: readonly StationChargeLayer[]): string {
  const last = layers.at(-1);
  if (!last) throw new Error("A station charge needs at least one layer.");
  return last.text.trim();
}

export function stationIdentityWithLayers(input: {
  name?: string | null;
  layers: readonly StationChargeLayer[];
}): StationIdentity {
  const layers = input.layers.map((layer) => StationChargeLayerSchema.parse(layer));
  return StationIdentitySchema.parse({
    ...(input.name?.trim() ? { name: input.name.trim() } : {}),
    charge: {
      layers,
      merged: mergeStationChargeLayers(layers),
    },
  });
}

export function roleProfileName(
  snapshot: RolePromptSnapshot | undefined,
  role: string,
): string | undefined {
  return snapshot?.profiles.find((profile) => profile.role === role)?.name.trim() || undefined;
}
