import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST = "openkals-plugin.json";

export interface PluginRootLookup {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  here?: string | null;
  homedir?: string;
}

export function resolvePluginDirectory(lookup: PluginRootLookup = {}): string {
  const env = lookup.env ?? process.env;
  const cwd = lookup.cwd ?? process.cwd();
  const homedir = lookup.homedir ?? os.homedir();
  const configuredByHost = env.OPENKALS_PLUGIN_DIRECTORY?.trim();
  if (configuredByHost) {
    const directory = path.resolve(configuredByHost);
    if (!hasManifest(directory)) {
      throw new Error(
        `Factory plugin files were not found in the host-configured directory: ${directory}`,
      );
    }
    return directory;
  }
  const fromHost = firstExistingDirectory([env.SOFTWARE_FACTORY_PLUGIN_ROOT]);
  if (fromHost) {
    return fromHost;
  }
  const fromMeta =
    lookup.here === undefined ? directoryFromImportMeta() : directoryFromPath(lookup.here);
  if (fromMeta) {
    return fromMeta;
  }
  const fromDaemon = directoryFromDaemonConfig(env, homedir);
  if (fromDaemon) {
    return fromDaemon;
  }
  const fromCwd = firstExistingDirectory([
    cwd,
    path.join(cwd, "Software-Factory-Plugins"),
    path.join(path.dirname(cwd), "Software-Factory-Plugins"),
  ]);
  if (fromCwd) {
    return fromCwd;
  }
  throw new Error(
    "Factory plugin files were not found. Set SOFTWARE_FACTORY_PLUGIN_ROOT to the plugin directory.",
  );
}

export function pluginSrcRoot(lookup: PluginRootLookup = {}): string {
  return path.join(resolvePluginDirectory(lookup), "src");
}

function hasManifest(directory: string): boolean {
  return existsSync(path.join(directory, MANIFEST));
}

function firstExistingDirectory(candidates: Array<string | undefined>): string | null {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = path.resolve(trimmed);
    if (hasManifest(resolved)) {
      return resolved;
    }
  }
  return null;
}

export function resolveOpenKalsHome(
  lookup: { env?: NodeJS.ProcessEnv; homedir?: string } = {},
): string {
  const env = lookup.env ?? process.env;
  const homedir = lookup.homedir ?? os.homedir();
  const raw = env.OPENKALS_HOME?.trim();
  if (!raw) {
    return path.join(homedir, ".openkals");
  }
  if (raw === "~") {
    return homedir;
  }
  if (raw.startsWith("~/")) {
    return path.resolve(path.join(homedir, raw.slice(2)));
  }
  return path.resolve(raw);
}

function directoryFromDaemonConfig(env: NodeJS.ProcessEnv, homedir: string): string | null {
  const home = resolveOpenKalsHome({ env, homedir });
  try {
    const config = JSON.parse(readFileSync(path.join(home, "config.json"), "utf8")) as {
      plugins?: Record<string, { path?: string }>;
    };
    const configured = config.plugins?.["software-factory"]?.path;
    if (configured && hasManifest(configured)) {
      return path.resolve(configured);
    }
  } catch {
    return null;
  }
  return null;
}

function directoryFromPath(here: string | null): string | null {
  if (!here) {
    return null;
  }
  let dir = path.dirname(here);
  for (let i = 0; i < 6; i += 1) {
    if (hasManifest(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

function directoryFromImportMeta(): string | null {
  try {
    return directoryFromPath(fileURLToPath(import.meta.url));
  } catch {
    return null;
  }
}
