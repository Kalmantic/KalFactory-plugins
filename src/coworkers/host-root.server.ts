import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { CoworkerStoreError } from "./store.server";

/** Library and run RPCs must resolve the same daemon, regardless of the plugin process environment. */
export function coworkerHostRoot(context: PluginHandlerContext): string {
  const home = context.host?.home;
  if (!home || !path.isAbsolute(home))
    throw new CoworkerStoreError(
      "missing_host_home",
      "AI CoWorkers require the selected host home.",
    );
  return path.join(home, "plugins", "software-factory", "coworkers");
}
