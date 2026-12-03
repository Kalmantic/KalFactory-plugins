import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginHandlerContext } from "@openkals/plugin/server";

const observation = new AsyncLocalStorage<boolean>();

export function withFactoryRequestAccess<T>(
  context: Pick<PluginHandlerContext, "caller"> | undefined,
  operation: () => T,
): T {
  // COMPAT(pluginRpcCaller): older hosts grant every paired client control. Remove after 2027-05-18 once host floor >= 2.6.24.
  return observation.run(context?.caller?.canSteer === false, operation);
}

export function isFactoryObserver(): boolean {
  return observation.getStore() === true;
}

/** Keep plugin.handle at the entry point so the host compiler removes server calls from the client. */
export function withFactoryRequestAccessHandler<Input, Output>(
  handler: (input: Input, context: PluginHandlerContext) => Output,
): (input: Input, context: PluginHandlerContext) => Output {
  return (input, context) => withFactoryRequestAccess(context, () => handler(input, context));
}
