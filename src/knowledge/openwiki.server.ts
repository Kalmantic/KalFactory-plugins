import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { KnowledgeProvider } from "../ports.shared";
import { BoundExecutorError } from "../execution/bound-executor.server";

const execFileAsync = promisify(execFile);
export const PINNED_OPENWIKI_VERSION = "0.3.3";
const MAX_WIKI_BYTES = 2_000_000;
const FIXTURE_TIMEOUT_MS = 30_000;
const CLI_TIMEOUT_MS = 20 * 60 * 1000;

export interface OpenWikiProviderOptions {
  cliPath?: string;
  expectedVersion?: string;
}

export function createOpenWikiProvider(options: OpenWikiProviderOptions = {}): KnowledgeProvider {
  const expectedVersion = options.expectedVersion ?? PINNED_OPENWIKI_VERSION;

  return {
    async generate(input, signal) {
      const cliPath = await resolveCli(options.cliPath);
      await assertVersion(cliPath, expectedVersion);
      const before = await porcelainPaths(input.cwd);
      await runCli(cliPath, input.cwd, signal);
      await assertWikiTree(input.cwd, before);
      return { revision: "openwiki" };
    },
    async list(input) {
      const files = await readdir(path.join(input.cwd, "openwiki"), { recursive: true });
      return files.map((file) => ({ path: `openwiki/${file}` }));
    },
    async read(input) {
      return { body: await readFile(input.path, "utf8") };
    },
  };
}

export async function resolveCli(cliPath?: string): Promise<string> {
  const configured = cliPath ?? process.env.OPENWIKI_BIN ?? (await findOnPath("openwiki"));
  if (!configured) {
    throw new BoundExecutorError("openwiki_missing", "OpenWiki CLI is not available");
  }
  try {
    await access(configured);
  } catch {
    throw new BoundExecutorError(
      "openwiki_missing",
      `OpenWiki CLI is not executable at ${configured}`,
    );
  }
  return configured;
}

async function findOnPath(name: string): Promise<string | null> {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function isNodeScript(cliPath: string): boolean {
  return /\.[cm]?js$/i.test(cliPath);
}

function isFactoryFixtureCli(cliPath: string): boolean {
  return cliPath.endsWith(".mjs");
}

async function nodeForScript(cliPath: string): Promise<string> {
  if (isFactoryFixtureCli(cliPath)) {
    return process.execPath;
  }
  const configured = process.env.OPENWIKI_NODE;
  if (configured) {
    try {
      await access(configured);
      return configured;
    } catch {
      // Use PATH or the current process next.
    }
  }
  if (process.versions.electron) {
    const fromPath = await findOnPath("node");
    if (fromPath) {
      return fromPath;
    }
  }
  return process.execPath;
}

async function invokeCli(
  cliPath: string,
  args: string[],
  options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {},
) {
  const env = options.env ?? process.env;
  if (isNodeScript(cliPath)) {
    const node = await nodeForScript(cliPath);
    return execFileAsync(node, [cliPath, ...args], { ...options, env });
  }
  return execFileAsync(cliPath, args, { ...options, env });
}

function cliEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CI: "true",
    OPENWIKI_TELEMETRY_DISABLED: "1",
  };
}

async function assertVersion(cliPath: string, expectedVersion: string): Promise<void> {
  if (isFactoryFixtureCli(cliPath)) {
    let stdout: string;
    try {
      stdout = (await invokeCli(cliPath, ["--version"], { timeout: 5_000 })).stdout.trim();
    } catch {
      throw new BoundExecutorError("openwiki_version", "OpenWiki CLI did not report a version");
    }
    if (!stdout.includes(expectedVersion)) {
      throw new BoundExecutorError(
        "openwiki_version",
        `OpenWiki CLI version ${stdout} does not match pinned ${expectedVersion}`,
      );
    }
    return;
  }
  const packaged = await readNearbyPackageVersion(cliPath);
  if (packaged?.includes(expectedVersion)) {
    return;
  }
  let stdout = "";
  try {
    stdout = (
      await invokeCli(cliPath, ["--version"], { timeout: 5_000, env: cliEnv() })
    ).stdout.trim();
  } catch {
    throw new BoundExecutorError(
      "openwiki_version",
      packaged
        ? `OpenWiki package ${packaged} does not match pinned ${expectedVersion}`
        : "OpenWiki CLI did not report a version",
    );
  }
  if (!stdout.includes(expectedVersion)) {
    throw new BoundExecutorError(
      "openwiki_version",
      `OpenWiki CLI version ${stdout} does not match pinned ${expectedVersion}`,
    );
  }
}

async function readNearbyPackageVersion(cliPath: string): Promise<string | null> {
  let dir = path.dirname(cliPath);
  for (let i = 0; i < 6; i += 1) {
    const packagePath = path.join(dir, "package.json");
    try {
      const pkg = JSON.parse(await readFile(packagePath, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (pkg.name === "openwiki" && typeof pkg.version === "string") {
        return pkg.version;
      }
    } catch {
      // Walk toward the filesystem root.
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

async function runCli(cliPath: string, cwd: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw new BoundExecutorError("openwiki_failed", "OpenWiki generation was canceled");
  }
  const timeout = isFactoryFixtureCli(cliPath) ? FIXTURE_TIMEOUT_MS : CLI_TIMEOUT_MS;
  if (isFactoryFixtureCli(cliPath)) {
    await invokeCli(cliPath, ["generate", cwd], { cwd, timeout, env: cliEnv() });
    return;
  }
  const args = existsSync(path.join(cwd, "openwiki"))
    ? ["--print", "--update"]
    : ["--print", "--init"];
  try {
    await invokeCli(cliPath, args, { cwd, timeout, env: cliEnv() });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "OpenWiki generation failed";
    throw new BoundExecutorError("openwiki_failed", detail);
  }
}

async function assertWikiTree(cwd: string, before: ReadonlySet<string>): Promise<void> {
  const lastUpdatePath = path.join(cwd, "openwiki", ".last-update.json");
  let lastUpdate: { gitHead?: string };
  try {
    lastUpdate = JSON.parse(await readFile(lastUpdatePath, "utf8")) as { gitHead?: string };
  } catch {
    throw new BoundExecutorError(
      "openwiki_incomplete",
      "OpenWiki .last-update.json is missing or incomplete",
    );
  }
  const head = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
  if (!lastUpdate.gitHead || lastUpdate.gitHead !== head) {
    throw new BoundExecutorError(
      "openwiki_stale",
      "OpenWiki gitHead does not match the source commit",
    );
  }
  const extras = await unexpectedWrites(cwd, before);
  if (extras.length > 0) {
    throw new BoundExecutorError(
      "openwiki_escaped",
      `OpenWiki wrote outside openwiki/: ${extras.join(", ")}`,
    );
  }
  const bytes = Buffer.byteLength(await readFile(lastUpdatePath));
  if (bytes > MAX_WIKI_BYTES) {
    throw new BoundExecutorError("openwiki_oversized", "OpenWiki update exceeded the size bound");
  }
}

async function porcelainPaths(cwd: string): Promise<Set<string>> {
  const changed = (await execFileAsync("git", ["status", "--porcelain"], { cwd })).stdout
    .split("\n")
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
  return new Set(changed);
}

async function unexpectedWrites(cwd: string, before: ReadonlySet<string>): Promise<string[]> {
  const changed = [...(await porcelainPaths(cwd))];
  const allowed = new Set(["openwiki", "AGENTS.md", "CLAUDE.md"]);
  return changed.filter((file) => {
    if (before.has(file)) {
      return false;
    }
    const top = file.split("/")[0];
    return !allowed.has(top) && !file.startsWith("openwiki/");
  });
}
