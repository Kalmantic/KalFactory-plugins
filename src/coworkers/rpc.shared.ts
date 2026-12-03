import { defineRpc } from "@openkals/plugin/server";
import { PlaybookV1Schema } from "../playbooks.shared";
import { z } from "zod";
import {
  CoworkerAssetSchema,
  CoworkerConfigurationSchema,
  CoworkerLibrarySchema,
  CoworkerSaveSchema,
} from "./contracts.shared";

export const COWORKER_SETTINGS_SURFACE = "coworkers-settings";
export const COWORKER_PANEL_ID = "ai-coworker";
const IdSchema = CoworkerConfigurationSchema.shape.id;
export const CoworkerFailureSchema = z
  .object({
    ok: z.literal(false),
    code: z.string(),
    message: z.string(),
    field: z.string().nullable(),
  })
  .strict();
export const CoworkerSaveResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), library: CoworkerLibrarySchema }).strict(),
  CoworkerFailureSchema,
]);
export type CoworkerSaveResult = z.infer<typeof CoworkerSaveResultSchema>;

export const coworkerLibraryGetRpc = defineRpc({
  name: "factory.coworkers.library.get",
  access: "read",
  input: z.object({}).strict(),
  output: CoworkerLibrarySchema,
});
export const coworkerSaveRpc = defineRpc({
  name: "factory.coworkers.library.save",
  input: CoworkerSaveSchema,
  output: CoworkerSaveResultSchema,
});
export const coworkerDuplicateRpc = defineRpc({
  name: "factory.coworkers.library.duplicate",
  input: z
    .object({
      id: IdSchema,
      expectedRevision: z.number().int().nonnegative(),
      name: z.string().min(1).max(120).optional(),
    })
    .strict(),
  output: CoworkerSaveResultSchema,
});

export const coworkerAssetPutRpc = defineRpc({
  name: "factory.coworkers.assets.put",
  input: z
    .object({
      expectedRevision: z.number().int().nonnegative(),
      saveFolder: z.string().min(1).max(4096),
      originalName: z.string().min(1).max(240),
      kind: z.enum(["reference", "template"]),
      base64: z.string().max(11_184_812),
    })
    .strict(),
  output: z.discriminatedUnion("ok", [
    z
      .object({ ok: z.literal(true), asset: CoworkerAssetSchema, library: CoworkerLibrarySchema })
      .strict(),
    CoworkerFailureSchema,
  ]),
});
export const coworkerAssetReadRpc = defineRpc({
  name: "factory.coworkers.assets.read",
  access: "read",
  input: z.object({ id: IdSchema }).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), asset: CoworkerAssetSchema, base64: z.string() }).strict(),
    CoworkerFailureSchema,
  ]),
});

export const coworkerExportPlaybookRpc = defineRpc({
  name: "factory.coworkers.export.playbook",
  access: "read",
  input: z
    .object({
      id: IdSchema,
    })
    .strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), playbook: PlaybookV1Schema }).strict(),
    z
      .object({
        ok: z.literal(false),
        code: z.string(),
        message: z.string(),
        field: z.string().nullable(),
      })
      .strict(),
  ]),
});
