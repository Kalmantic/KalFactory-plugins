import { createHash } from "node:crypto";
import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { FactoryServiceError } from "../factory-service.server";
import { createFactoryTemplateStore } from "./store.server";

const defaultTemplateStore = createFactoryTemplateStore();
const templateStoresByHome = new Map<string, ReturnType<typeof createFactoryTemplateStore>>();

export interface HostTemplateStoreScope {
  home: string;
  ownerDigest: string;
  store: ReturnType<typeof createFactoryTemplateStore>;
}

export function hostTemplateStoreScope(context: PluginHandlerContext): HostTemplateStoreScope {
  const home = context.host?.home?.trim();
  if (!home)
    throw new FactoryServiceError(
      "missing_host_home",
      "Template access requires the selected host home.",
    );
  const normalized = path.resolve(home);
  let store = templateStoresByHome.get(normalized);
  if (!store) {
    store = createFactoryTemplateStore(
      path.join(normalized, "plugins", "software-factory", "templates"),
    );
    templateStoresByHome.set(normalized, store);
  }
  return {
    home: normalized,
    ownerDigest: createHash("sha256").update(`software-factory\0${normalized}`).digest("hex"),
    store,
  };
}

export function templateStoreForContext(context?: PluginHandlerContext) {
  return context ? hostTemplateStoreScope(context).store : defaultTemplateStore;
}
