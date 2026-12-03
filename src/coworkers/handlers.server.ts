import type { z } from "zod";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { coworkerHostRoot } from "./host-root.server";
import { CoworkerStore, CoworkerStoreError } from "./store.server";
import {
  coworkerAssetPutRpc,
  coworkerAssetReadRpc,
  coworkerDuplicateRpc,
  coworkerExportPlaybookRpc,
  coworkerSaveRpc,
} from "./rpc.shared";
import { coworkerToPlaybook } from "./playbook-export.shared";

export async function result<T>(
  operation: () => Promise<T>,
): Promise<
  ({ ok: true } & T) | { ok: false; code: string; message: string; field: string | null }
> {
  try {
    return { ok: true, ...(await operation()) };
  } catch (error) {
    if (!(error instanceof CoworkerStoreError)) throw error;
    return { ok: false, code: error.code, message: error.message, field: error.field ?? null };
  }
}

export function createCoworkerLibraryHandlers(store: CoworkerStore) {
  return {
    get: async () => store.load(),
    save: (input: z.output<typeof coworkerSaveRpc.input>) =>
      result(async () => ({ library: await store.save(input) })),
    duplicate: (input: z.output<typeof coworkerDuplicateRpc.input>) =>
      result(async () => ({
        library: await store.duplicate(input.id, input.expectedRevision, input.name),
      })),
    put: (input: z.output<typeof coworkerAssetPutRpc.input>) =>
      result(async () => {
        const bytes = Buffer.from(input.base64, "base64");
        if (bytes.toString("base64") !== input.base64)
          throw new CoworkerStoreError(
            "invalid_asset",
            "The original upload could not be decoded. Choose the file again.",
            "references",
          );
        return await store.addAsset({ ...input, bytes });
      }),
    exportPlaybook: (input: z.output<typeof coworkerExportPlaybookRpc.input>) =>
      result(async () => {
        const coworker = (await store.load()).coworkers.find((entry) => entry.id === input.id);
        if (!coworker)
          throw new CoworkerStoreError("unknown_coworker", "That coworker is not recorded.");
        return { playbook: coworkerToPlaybook(coworker) };
      }),
    read: (input: z.output<typeof coworkerAssetReadRpc.input>) =>
      result(async () => {
        const asset = (await store.load()).assets.find((entry) => entry.id === input.id);
        if (!asset)
          throw new CoworkerStoreError(
            "unknown_asset",
            "That original file is not recorded.",
            "references",
          );
        const bytes = await store.readAsset(input.id);
        return { asset, base64: Buffer.from(bytes).toString("base64") };
      }),
  };
}

const scopes = new Map<string, ReturnType<typeof createCoworkerLibraryHandlers>>();
function current(context: PluginHandlerContext) {
  const root = coworkerHostRoot(context);
  let handlers = scopes.get(root);
  if (!handlers) {
    handlers = createCoworkerLibraryHandlers(new CoworkerStore(root));
    scopes.set(root, handlers);
  }
  return handlers;
}
export const handleCoworkerLibraryGet = (_input: unknown, context: PluginHandlerContext) =>
  current(context).get();
export const handleCoworkerSave = (
  input: z.output<typeof coworkerSaveRpc.input>,
  context: PluginHandlerContext,
) => current(context).save(input);
export const handleCoworkerDuplicate = (
  input: z.output<typeof coworkerDuplicateRpc.input>,
  context: PluginHandlerContext,
) => current(context).duplicate(input);
export const handleCoworkerAssetPut = (
  input: z.output<typeof coworkerAssetPutRpc.input>,
  context: PluginHandlerContext,
) => current(context).put(input);
export const handleCoworkerAssetRead = (
  input: z.output<typeof coworkerAssetReadRpc.input>,
  context: PluginHandlerContext,
) => current(context).read(input);
export const handleCoworkerExportPlaybook = (
  input: z.output<typeof coworkerExportPlaybookRpc.input>,
  context: PluginHandlerContext,
) => current(context).exportPlaybook(input);
