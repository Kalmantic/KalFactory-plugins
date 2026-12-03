import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { EngineFactSchema } from "./contracts.shared";
import {
  STATION_FAILURE_HISTORY_LIMIT,
  StationFailureRecordSchema,
} from "./engine/native-checkpoint.shared";
import { FactoryIdSchema, ProviderModelRefSchema } from "./ids.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";

const CommandBaseSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    stationId: z.string().trim().min(1).max(160),
    expectedGeneration: z.number().int().nonnegative(),
    expectedActivityRevision: z.number().int().nonnegative(),
  })
  .strict();

export const FactoryStationControlCommandSchema = z.discriminatedUnion("kind", [
  CommandBaseSchema.extend({ kind: z.literal("pause") }).strict(),
  CommandBaseSchema.extend({ kind: z.literal("resume") }).strict(),
  CommandBaseSchema.extend({
    kind: z.literal("steer"),
    text: z.string().trim().min(1).max(8_000),
  }).strict(),
  CommandBaseSchema.extend({
    kind: z.literal("switch_provider"),
    provider: ProviderModelRefSchema,
  }).strict(),
]);

export type FactoryStationControlCommand = z.output<typeof FactoryStationControlCommandSchema>;

export const FactoryStationControlStateSchema = z
  .object({
    stationId: z.string().min(1),
    generation: z.number().int().nonnegative(),
    status: EngineFactSchema,
    controlState: z.enum(["pausing", "paused"]).nullable(),
    pauseError: z.string().min(1).nullable(),
    /** Who paused it; Factory Medic restarts only its own pauses and pauses that failed. */
    pausedBy: z.enum(["you", "medic", "interrupted"]).nullable().optional(),
    provider: ProviderModelRefSchema,
    /** Times the stall watch nudged the station or moved it on; absent on runs that predate it. */
    stalls: z.number().int().nonnegative().optional(),
    /** The station's last failed attempts, oldest first; absent on runs that predate it. */
    failures: z.array(StationFailureRecordSchema).max(STATION_FAILURE_HISTORY_LIMIT).optional(),
  })
  .strict();

export type FactoryStationControlState = z.output<typeof FactoryStationControlStateSchema>;

export const FactoryStationControlResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    snapshot: FactorySnapshotSchema.nullable(),
    controls: z.array(FactoryStationControlStateSchema),
    providerOptions: z.array(ProviderModelRefSchema),
  })
  .strict();

export const factoryStationControlRpc = defineRpc({
  name: "factory.station.control",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      factoryId: FactoryIdSchema,
      command: FactoryStationControlCommandSchema,
    })
    .strict(),
  output: FactoryStationControlResultSchema,
});

export const factoryStationControlsRpc = defineRpc({
  name: "factory.station.controls.get",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: FactoryStationControlResultSchema,
});
