import {
  defineRpc,
  AGENT_RECOVERY_OWNER_RPC,
  AgentRecoveryOwnerRequestSchema,
  AgentRecoveryOwnerReplySchema,
} from "@openkals/plugin/server";
import { z } from "zod";
import { CoworkerFailureSchema } from "./rpc.shared";
import {
  CoworkerLaunchSchema,
  CoworkerRunIdSchema,
  CoworkerRunSchema,
} from "./run-contracts.shared";

export const CoworkerRunResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), run: CoworkerRunSchema }).strict(),
  CoworkerFailureSchema,
]);
const runInput = z.object({ runId: CoworkerRunIdSchema }).strict();
export const agentRecoveryOwnerRpc = defineRpc({
  name: AGENT_RECOVERY_OWNER_RPC,
  input: AgentRecoveryOwnerRequestSchema,
  output: AgentRecoveryOwnerReplySchema,
});
export const coworkerRunLaunchRpc = defineRpc({
  name: "factory.coworkers.runs.launch",
  input: CoworkerLaunchSchema,
  output: CoworkerRunResultSchema,
});
export const coworkerRunGetRpc = defineRpc({
  name: "factory.coworkers.runs.get",
  access: "read",
  input: runInput,
  output: CoworkerRunResultSchema,
});
export const coworkerRunStopRpc = defineRpc({
  name: "factory.coworkers.runs.stop",
  input: runInput,
  output: CoworkerRunResultSchema,
});
export const coworkerRunListRpc = defineRpc({
  name: "factory.coworkers.runs.list",
  access: "read",
  input: z.object({ workspaceId: z.string().min(1) }).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), runs: z.array(CoworkerRunSchema) }).strict(),
    CoworkerFailureSchema,
  ]),
});
export const coworkerModelsRpc = defineRpc({
  name: "factory.coworkers.models.get",
  access: "read",
  input: z.object({ workspaceId: z.string().min(1) }).strict(),
  output: z.discriminatedUnion("ok", [
    z
      .object({ ok: z.literal(true), models: z.array(z.string()), message: z.string().nullable() })
      .strict(),
    CoworkerFailureSchema,
  ]),
});
export const coworkerDocumentReadRpc = defineRpc({
  name: "factory.coworkers.documents.read",
  access: "read",
  input: z.object({ runId: CoworkerRunIdSchema, documentId: z.string().min(1).max(100) }).strict(),
  output: z.discriminatedUnion("ok", [
    z
      .object({
        ok: z.literal(true),
        filename: z.string(),
        format: z.enum(["markdown", "word", "pdf"]),
        sha256: z.string(),
        base64: z.string(),
      })
      .strict(),
    CoworkerFailureSchema,
  ]),
});
export const coworkerOriginalReadRpc = defineRpc({
  name: "factory.coworkers.originals.read",
  access: "read",
  input: z
    .object({
      runId: CoworkerRunIdSchema,
      assetId: z.string().min(1).max(100),
      kind: z.enum(["reference", "template"]),
    })
    .strict(),
  output: z.discriminatedUnion("ok", [
    z
      .object({ ok: z.literal(true), filename: z.string(), sha256: z.string(), base64: z.string() })
      .strict(),
    CoworkerFailureSchema,
  ]),
});

export const coworkerRunContinueRpc = defineRpc({
  name: "factory.coworkers.runs.continue",
  input: z
    .object({
      runId: CoworkerRunIdSchema,
      documents: z
        .array(
          z
            .object({
              fileName: z.string().min(1).max(240),
              sourcePath: z.string().min(1).max(8192),
            })
            .strict(),
        )
        .max(40),
    })
    .strict(),
  output: CoworkerRunResultSchema,
});

export { coworkerExportPlaybookRpc } from "./rpc.shared";
