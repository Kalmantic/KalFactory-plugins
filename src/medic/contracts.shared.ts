import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { FactoryIdSchema } from "../ids.shared";

// The two Factory RPCs Factory Medic needs (openKals design/factory-medic.md R28, R29). Medic
// runs as its own process and reaches the Factory only through these and the public run
// commands, so these shapes are a contract with another program: add fields, never narrow.

export const FactoryMedicLineSchema = z
  .object({
    line: z.string().min(1).max(400),
    state: z.enum(["healing", "healed", "needs_you"]),
    at: z.string().min(1),
  })
  .strict();

export type FactoryMedicLine = z.infer<typeof FactoryMedicLineSchema>;

/** What Medic saw and did, kept with the run so a diagnostics export shows how it healed. */
export const FactoryMedicDetailSchema = z
  .object({
    rule: z.string().min(1).max(80),
    kind: z.string().min(1).max(120),
    says: z.string().min(1).max(400),
    evidence: z.record(z.string(), z.unknown()).optional(),
    action: z.string().min(1).max(80).optional(),
    outcome: z.string().min(1).max(40).optional(),
    tried: z.array(z.string().min(1).max(200)).max(10).optional(),
    /** How long the symptom held before Medic acted. */
    symptomForMs: z.number().int().nonnegative().optional(),
    /** From Medic's first action to the run moving again. */
    recoveryMs: z.number().int().nonnegative().optional(),
  })
  .strict();

export type FactoryMedicDetail = z.infer<typeof FactoryMedicDetailSchema>;

const StationHealthSchema = z
  .object({
    id: z.string().min(1),
    role: z.string().min(1),
    label: z.string().min(1),
    status: z.string().min(1),
    agentId: z.string().min(1).nullable(),
    agentActivity: z.string().min(1).nullable(),
    controlState: z.string().min(1).nullable(),
    /** Who paused it: "you" or "medic". */
    pausedBy: z.enum(["you", "medic", "interrupted"]).nullable().optional(),
    /** Why a pause did not land; a stuck pause is a failure Medic may heal. */
    pauseError: z.string().min(1).nullable().optional(),
    generation: z.number().int().nonnegative().nullable(),
    provider: z.string().min(1).nullable(),
    startedAt: z.string().min(1).nullable(),
    remainingMinutes: z.number().int().nonnegative().nullable(),
    /** Stations this one waits on; a queued station behind unfinished ones is normal. */
    dependsOn: z.array(z.string().min(1)).optional(),
    /** Working minutes the station has spent so far. */
    spentMinutes: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

export const FactoryRunHealthSchema = z
  .object({
    factoryId: FactoryIdSchema,
    /** The workspace the run is bound to; station controls need it. */
    workspaceId: z.string().min(1).nullable(),
    revision: z.number().int().nonnegative(),
    activityRevision: z.number().int().nonnegative(),
    /** The saved checkpoint's progress revision; a Retry on a stopped run must name it. */
    retryActivityRevision: z.number().int().nonnegative().nullable().optional(),
    status: z.string().min(1),
    engineAttached: z.boolean(),
    decision: z
      .object({ id: z.string().min(1), optionIds: z.array(z.string().min(1)) })
      .strict()
      .nullable(),
    failure: z
      .object({
        stationId: z.string().min(1).nullable(),
        role: z.string().min(1).nullable(),
        code: z.string().min(1).nullable(),
        message: z.string(),
      })
      .strict()
      .nullable(),
    stations: z.array(StationHealthSchema),
    providerOptions: z.array(z.string().min(1)),
    /** "pull_request" or "greenfield_product". */
    mode: z.string().min(1).optional(),
    /** When the run's first station started. */
    startedAt: z.string().min(1).nullable().optional(),
    /** The Floor's rough remaining-work estimate, in minutes. */
    estimateMinutes: z.number().int().nonnegative().nullable().optional(),
    /** When you last pressed Heal on the Floor; Medic acts on it at once. */
    healRequestedAt: z.string().min(1).nullable().optional(),
    observedAt: z.string().min(1),
  })
  .strict();

export type FactoryRunHealth = z.infer<typeof FactoryRunHealthSchema>;

export const factoryRunHealthRpc = defineRpc({
  name: "factory.run.health",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      code: z.string().nullable(),
      message: z.string().nullable(),
      health: FactoryRunHealthSchema.nullable(),
    })
    .strict(),
});

/** The Floor's Heal button: ask Medic to look at this run now. */
export const factoryRunMedicRequestRpc = defineRpc({
  name: "factory.run.medic.request",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: z
    .object({ ok: z.boolean(), code: z.string().nullable(), message: z.string().nullable() })
    .strict(),
});

export const factoryRunMedicRecordRpc = defineRpc({
  name: "factory.run.medic.record",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      factoryId: FactoryIdSchema,
      entry: FactoryMedicLineSchema.extend({
        id: z.string().min(1).max(120),
        detail: FactoryMedicDetailSchema.optional(),
      }).strict(),
    })
    .strict(),
  output: z
    .object({ ok: z.boolean(), code: z.string().nullable(), message: z.string().nullable() })
    .strict(),
});
