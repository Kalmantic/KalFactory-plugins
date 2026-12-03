import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { launchPrepArgv } from "../projections/run-report.shared";

const execFileAsync = promisify(execFile);

export async function runLaunchPrep(
  cwd: string,
  startCommand: readonly string[],
  runSteps: readonly string[] = [],
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  const argvList = launchPrepArgv(startCommand, runSteps);
  if (argvList.length === 0) {
    return;
  }
  try {
    await access(path.join(cwd, "package.json"));
  } catch {
    return;
  }
  for (const argv of argvList) {
    const bin = argv[0];
    if (!bin) {
      continue;
    }
    try {
      await execFileAsync(bin, argv.slice(1), {
        cwd,
        timeout: 120_000,
        env: { ...process.env, ...options.env },
      });
    } catch (error) {
      if (argv[0] === "npm" && argv[1] === "rebuild") {
        continue;
      }
      throw error;
    }
  }
}
