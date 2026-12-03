import { stationRecoveryOwners } from "../execution/station-recovery-owner.server";
import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import type { z } from "zod";
import { result } from "./handlers.server";
import { CoworkerStore } from "./store.server";
import { coworkerHostRoot } from "./host-root.server";
import { CoworkerRunStore } from "./run-store.server";
import { CoworkerRunService } from "./run-service.server";
import { coworkerRunHost } from "./run-host.server";
import { recoverCoworkerRun } from "./run-recovery.server";
import type { AgentRecoveryOwnerRequest, AgentRecoveryOwnerReply } from "@openkals/plugin/server";
import {
  coworkerRunLaunchRpc,
  coworkerRunGetRpc,
  coworkerRunListRpc,
  coworkerRunStopRpc,
  coworkerRunContinueRpc,
  coworkerModelsRpc,
  coworkerDocumentReadRpc,
  coworkerOriginalReadRpc,
} from "./run-rpc.shared";

const scopes = new Map<string, CoworkerRunService>();
export async function handleAgentRecoveryOwner(
  input: AgentRecoveryOwnerRequest,
  context: PluginHandlerContext,
): Promise<AgentRecoveryOwnerReply> {
  if (context.caller !== null)
    return {
      kind: "blocked",
      reason: "owner_not_checked",
      message: "Automatic recovery requires admission by the connected daemon.",
    };
  if (input.scope === "factory") return stationRecoveryOwners.handleAsync(input);
  return recoverCoworkerRun(scope(context), input);
}
function scope(context: PluginHandlerContext) {
  const root = coworkerHostRoot(context);
  let service = scopes.get(root);
  if (!service) {
    service = new CoworkerRunService(
      new CoworkerStore(root),
      new CoworkerRunStore(path.join(root, "runs")),
      coworkerRunHost(context.openkals),
    );
    scopes.set(root, service);
  }
  return service;
}
export const handleCoworkerRunLaunch = (
  input: z.output<typeof coworkerRunLaunchRpc.input>,
  context: PluginHandlerContext,
) => result(async () => ({ run: await scope(context).launch(input) }));
export const handleCoworkerRunGet = (
  input: z.output<typeof coworkerRunGetRpc.input>,
  context: PluginHandlerContext,
) => result(async () => ({ run: await scope(context).get(input.runId) }));
export const handleCoworkerRunList = (
  input: z.output<typeof coworkerRunListRpc.input>,
  context: PluginHandlerContext,
) => result(async () => ({ runs: await scope(context).list(input.workspaceId) }));
export const handleCoworkerRunStop = (
  input: z.output<typeof coworkerRunStopRpc.input>,
  context: PluginHandlerContext,
) => result(async () => ({ run: await scope(context).stop(input.runId) }));
export const handleCoworkerModels = (
  input: z.output<typeof coworkerModelsRpc.input>,
  context: PluginHandlerContext,
) => result(async () => scope(context).catalog(input.workspaceId));
export const handleCoworkerDocumentRead = (
  input: z.output<typeof coworkerDocumentReadRpc.input>,
  context: PluginHandlerContext,
) => result(async () => scope(context).document(input.runId, input.documentId));
export const handleCoworkerOriginalRead = (
  input: z.output<typeof coworkerOriginalReadRpc.input>,
  context: PluginHandlerContext,
) => result(async () => scope(context).original(input.runId, input.assetId, input.kind));

export const handleCoworkerRunContinue = (
  input: z.output<typeof coworkerRunContinueRpc.input>,
  context: PluginHandlerContext,
) => result(async () => ({ run: await scope(context).continue(input.runId, input.documents) }));

export { handleCoworkerExportPlaybook } from "./handlers.server";
