import { z } from "zod";
import { AuthoritySchema } from "../contracts.shared";
import { stationIdentityWithLayers } from "../station-identity.shared";
import { ModelChoiceV1Schema, type FactoryTemplateV1 } from "../templates/template.shared";

/**
 * One station's per-run edit. It belongs to this run's contract. It never
 * changes the role library or the saved template the team came from.
 */
export const FactoryStationEditV1Schema = z
  .object({
    stationId: z.string().min(1),
    name: z.string().trim().min(1).max(80).optional(),
    charge: z.string().trim().min(1).max(12_000).optional(),
    authority: AuthoritySchema.optional(),
    modelChoice: ModelChoiceV1Schema.optional(),
  })
  .strict();

export type FactoryStationEditV1 = z.output<typeof FactoryStationEditV1Schema>;

export type StationEditOutcome =
  | { ok: true; template: FactoryTemplateV1 }
  | { ok: false; code: string; message: string };

/** The newest edit for a station replaces that station's earlier edit. */
export function mergeStationEdits(
  existing: readonly FactoryStationEditV1[],
  edit: FactoryStationEditV1,
): FactoryStationEditV1[] {
  const rest = existing.filter((candidate) => candidate.stationId !== edit.stationId);
  const changed =
    edit.name !== undefined ||
    edit.charge !== undefined ||
    edit.authority !== undefined ||
    edit.modelChoice !== undefined;
  return changed ? [...rest, edit] : rest;
}

/**
 * Apply the run's edits to a reviewed template. A charge edit adds a
 * `user_edit` layer on top of the layers below it and wins; the layers below
 * stay readable in the stack.
 */
export function applyStationEdits(
  template: FactoryTemplateV1,
  edits: readonly FactoryStationEditV1[],
): StationEditOutcome {
  if (!edits.length) return { ok: true, template };
  const pending = new Map(edits.map((edit) => [edit.stationId, edit] as const));
  const stations = template.stations.map((station) => {
    const edit = pending.get(station.id);
    if (!edit) return station;
    pending.delete(station.id);
    return applyStationEdit(station, edit);
  });
  if (pending.size) {
    return {
      ok: false,
      code: "intake_station_unknown",
      message: `This team has no station named ${[...pending.keys()].join(", ")}.`,
    };
  }
  return { ok: true, template: { ...template, stations } };
}

function applyStationEdit(
  station: FactoryTemplateV1["stations"][number],
  edit: FactoryStationEditV1,
): FactoryTemplateV1["stations"][number] {
  const baseLayers = station.identity?.charge.layers ?? [
    { origin: "pack_lens" as const, text: station.instructions },
  ];
  const kept = baseLayers.filter((layer) => layer.origin !== "user_edit");
  const layers =
    edit.charge === undefined
      ? kept.length
        ? kept
        : baseLayers
      : [...kept, { origin: "user_edit" as const, text: edit.charge }];
  return {
    ...station,
    name: edit.name ?? station.name,
    instructions: edit.charge ?? station.instructions,
    identity: stationIdentityWithLayers({
      name: edit.name ?? station.identity?.name ?? station.name,
      layers,
    }),
    authority: edit.authority ?? station.authority,
    ...(edit.modelChoice ? { modelChoice: edit.modelChoice } : {}),
  };
}
