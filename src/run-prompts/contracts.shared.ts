import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";

/** Run-level prompts: the Brief planner, the Checker's verification, and the Output handoff. */
export const RUN_PROMPT_KINDS = ["brief", "verification", "handoff"] as const;
export const RunPromptKindSchema = z.enum(RUN_PROMPT_KINDS);
export type RunPromptKind = z.infer<typeof RunPromptKindSchema>;

export const RUN_PROMPT_MAX_LENGTH: Record<RunPromptKind, number> = {
  brief: 1500,
  verification: 4000,
  handoff: 1500,
};

const overrideText = z.string().trim().min(1).max(4000);

/** Stored file: only the prompts a user changed. A missing key means the Factory default. */
export const RunPromptConfigurationSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    overrides: z
      .object({
        brief: overrideText.optional(),
        verification: overrideText.optional(),
        handoff: overrideText.optional(),
      })
      .strict(),
  })
  .strict();
export type RunPromptConfiguration = z.infer<typeof RunPromptConfigurationSchema>;

export const RunPromptEntrySchema = z
  .object({
    kind: RunPromptKindSchema,
    text: z.string(),
    defaultText: z.string(),
    custom: z.boolean(),
    maxLength: z.number().int().positive(),
  })
  .strict();
export const RunPromptsViewSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    prompts: z.array(RunPromptEntrySchema).length(RUN_PROMPT_KINDS.length),
  })
  .strict();
export type RunPromptEntry = z.infer<typeof RunPromptEntrySchema>;
export type RunPromptsView = z.infer<typeof RunPromptsViewSchema>;

export const RunPromptSaveInputSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    kind: RunPromptKindSchema,
    text: z.string(),
  })
  .strict();
export const RunPromptResetInputSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    kind: RunPromptKindSchema,
  })
  .strict();
export type RunPromptSaveInput = z.infer<typeof RunPromptSaveInputSchema>;
export type RunPromptResetInput = z.infer<typeof RunPromptResetInputSchema>;

export const factoryRunPromptsGetRpc = defineRpc({
  name: "factory.run-prompts.get",
  access: "read",
  input: z.object({}).strict(),
  output: RunPromptsViewSchema,
});
export const factoryRunPromptsSaveRpc = defineRpc({
  name: "factory.run-prompts.save",
  input: RunPromptSaveInputSchema,
  output: RunPromptsViewSchema,
});
export const factoryRunPromptsResetRpc = defineRpc({
  name: "factory.run-prompts.reset",
  input: RunPromptResetInputSchema,
  output: RunPromptsViewSchema,
});
