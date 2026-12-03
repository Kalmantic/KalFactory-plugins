import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { VersionedIdSchema } from "../ids.shared";
import { FactoryTemplateV1Schema } from "../templates/template.shared";

export const SQUAD_PREVIEW_PANEL_ID = "factory-squad-preview";
export const squadPreviewRpc = defineRpc({
  name: "factory.squad.preview",
  input: z.object({ workspaceId: z.string().min(1), templateId: VersionedIdSchema }).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), template: FactoryTemplateV1Schema }).strict(),
    z.object({ ok: z.literal(false), message: z.string() }).strict(),
  ]),
});
