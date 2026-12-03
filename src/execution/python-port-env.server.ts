import path from "node:path";
import { pluginSrcRoot } from "../plugin-root.server";

export function envForStartCommand(
  command: string,
  env: Record<string, string>,
): Record<string, string> {
  if (!isPythonCommand(command)) {
    return env;
  }
  const shim = path.join(pluginSrcRoot(), "execution", "python-port-shim");
  const current = env.PYTHONPATH ?? process.env.PYTHONPATH ?? "";
  return {
    ...env,
    PYTHONPATH: current ? `${shim}${path.delimiter}${current}` : shim,
  };
}

function isPythonCommand(command: string): boolean {
  const base = command.split(/[/\\]/).pop() ?? command;
  return base === "python3" || base === "python";
}
