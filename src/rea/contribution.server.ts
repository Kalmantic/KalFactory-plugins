import type { PluginContext, PluginHandlerContext } from "@openkals/plugin";
import {
  reaAvailabilityRpc,
  reaVerifyRpc,
  reaStartRpc,
  reaGetRpc,
  reaCancelRpc,
} from "./contracts.shared";
import { createHostReaService } from "./service.server";
/** One contribution owns one trusted host binding. Metadata replacement closes this
 * instance; a new plugin generation must construct its own contribution. */
export function contributeReaHandlers(plugin: Pick<PluginContext, "handle">) {
  type Service = ReturnType<typeof createHostReaService>;
  let service: Service | undefined, host: PluginHandlerContext["host"];
  let initialized = false,
    closed = false,
    firstDispose: Promise<void> | undefined;
  function dispose(): Promise<void> {
    closed = true;
    if (firstDispose) return firstDispose;
    if (!initialized) {
      initialized = true;
      service = createHostReaService();
    }
    let original: ReturnType<Service["dispose"]>;
    try {
      original = service!.dispose();
    } catch (error) {
      original = Promise.reject(error);
    }
    void original.catch(() => undefined);
    firstDispose = original.then((result) => {
      if (!result.cleaned) throw Error("rea_cleanup_incomplete");
    });
    void firstDispose.catch(() => undefined);
    return firstDispose;
  }
  function owned(context: PluginHandlerContext) {
    if (!initialized) {
      initialized = true;
      host = context.host;
      service = createHostReaService(host);
      if (closed) void dispose();
    } else if (context.host !== host && !closed) void dispose();
    return service!;
  }
  plugin.handle(reaAvailabilityRpc, (_input, context) => owned(context).availability());
  plugin.handle(reaVerifyRpc, (input, context) =>
    owned(context).verify(input, (options) => context.openkals.workspaces.list(options)),
  );
  plugin.handle(reaStartRpc, (input, context) =>
    owned(context).start(input, (options) => context.openkals.workspaces.list(options)),
  );
  plugin.handle(reaGetRpc, (input, context) =>
    owned(context).get(input, (options) => context.openkals.workspaces.list(options)),
  );
  plugin.handle(reaCancelRpc, (input, context) =>
    owned(context).cancel(input, (options) => context.openkals.workspaces.list(options)),
  );
  return dispose;
}
