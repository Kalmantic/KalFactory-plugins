import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function resolveGitCommonDir(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--git-common-dir"], { cwd });
  const resolved = stdout.trim();
  return realpath(path.resolve(cwd, resolved));
}

export function factoryRoot(gitCommonDir: string, factoryId: string): string {
  return path.join(gitCommonDir, "openkals", "factories", factoryId);
}

export function factoriesRoot(gitCommonDir: string): string {
  return path.join(gitCommonDir, "openkals", "factories");
}

export function quarantineRoot(gitCommonDir: string): string {
  return path.join(gitCommonDir, "openkals", "quarantine");
}
