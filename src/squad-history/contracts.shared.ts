import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";

const citation = z
  .object({
    hostId: z.string().min(1),
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
    title: z.string().min(1),
    sequenceStart: z.number().int().nonnegative(),
    sequenceEnd: z.number().int().nonnegative(),
    timestamp: z.string().min(1),
    excerptSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

/** Invoked by the selection UI after an explicit user gesture; never exposed as an agent tool. */
export const squadHistoryReadRpc = defineRpc({
  name: "factory.squad.history.read",
  input: z
    .object({
      workspaceId: z.string().min(1),
      selected: z
        .array(z.object({ agentId: z.string().min(1), workspaceId: z.string().min(1) }).strict())
        .min(1)
        .max(20),
    })
    .strict(),
  output: z
    .object({
      excerpts: z.array(
        z
          .object({ citation, speaker: z.enum(["user", "assistant"]), text: z.string().min(1) })
          .strict(),
      ),
      incompleteAgentIds: z.array(z.string()),
    })
    .strict(),
});
