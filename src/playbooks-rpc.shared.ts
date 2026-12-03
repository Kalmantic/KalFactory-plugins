import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { PlaybookV1Schema } from "./playbooks.shared";
import { FactoryTemplateV1Schema } from "./templates/template.shared";

export const PlaybookValidateResultSchema = z
  .object({
    ok: z.boolean(),
    issues: z.array(z.string()),
    playbook: PlaybookV1Schema.nullable(),
  })
  .strict();

export const playbookValidateRpc = defineRpc({
  name: "playbook.validate",
  access: "read",
  input: z
    .object({
      yamlText: z.string().min(1),
    })
    .strict(),
  output: PlaybookValidateResultSchema,
});

export const playbookSaveRpc = defineRpc({
  name: "playbook.save",
  input: z
    .object({
      cwd: z.string().min(1),
      yamlText: z.string().min(1),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      issues: z.array(z.string()),
      playbook: PlaybookV1Schema.nullable(),
      relativePath: z.string().nullable(),
    })
    .strict(),
});

export const playbookListRpc = defineRpc({
  name: "playbook.list",
  access: "read",
  input: z.object({ cwd: z.string().min(1) }).strict(),
  output: z
    .object({
      ok: z.boolean(),
      playbooks: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            description: z.string().optional(),
            stepCount: z.number().int().nonnegative(),
          })
          .strict(),
      ),
    })
    .strict(),
});

export const playbookGetRpc = defineRpc({
  name: "playbook.get",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      id: z.string().min(1),
    })
    .strict(),
  output: z
    .object({
      ok: z.boolean(),
      playbook: PlaybookV1Schema.nullable(),
    })
    .strict(),
});

export const playbookStartRpc = defineRpc({
  name: "playbook.start",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
      yamlText: z.string().min(1).optional(),
    })
    .strict()
    .refine((input) => Boolean(input.id ?? input.yamlText), {
      message: "Provide a stored playbook id or inline yamlText.",
    }),
  output: z
    .object({
      ok: z.boolean(),
      issues: z.array(z.string()),
      template: FactoryTemplateV1Schema.nullable(),
      unsupportedSteps: z.array(
        z.object({ id: z.string(), kind: z.string(), reason: z.string() }).strict(),
      ),
      // The playbook's browser-evidence declaration; pass it through as the
      // intake's hostBrowserEvidence so the run matches the author's intent.
      browserEvidence: z.enum(["required", "none"]).nullable(),
    })
    .strict(),
});
