import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const HOST_CHECKOUT_NAME = "Software-Factory-Core";
export const PLUGIN_CHECKOUT_NAME = "Software-Factory-Plugins";
export const PARKED_OVERLAY_BRANCH_PATTERN = /^local-dirty-overlay/;

export interface CheckoutLookup {
  exists?: (root: string) => boolean;
  currentBranch?: (root: string) => string | null;
}

export function isParkedOverlayBranch(branch: string | null): boolean {
  return branch !== null && PARKED_OVERLAY_BRANCH_PATTERN.test(branch);
}

export function openkalsHostCheckoutCandidates(pluginRoot: string): string[] {
  const parent = path.dirname(pluginRoot);
  const pluginName = path.basename(pluginRoot);
  const canonical = path.join(parent, HOST_CHECKOUT_NAME);
  if (!pluginName.startsWith(PLUGIN_CHECKOUT_NAME)) {
    return [canonical];
  }
  const suffix = pluginName.slice(PLUGIN_CHECKOUT_NAME.length);
  const paired = path.join(parent, `${HOST_CHECKOUT_NAME}${suffix}`);
  return [...new Set([paired, canonical])];
}

function defaultHostExists(hostRoot: string): boolean {
  return existsSync(path.join(hostRoot, "packages", "plugin", "src"));
}

export function currentGitBranch(cwd: string): string | null {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    return null;
  }
  const branch = result.stdout.trim();
  return branch.length > 0 ? branch : null;
}

export function resolveOpenkalsHostCheckout(
  pluginRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  lookup: CheckoutLookup = {},
): string {
  const fromEnv = env.OPENKALS_ROOT?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const exists = lookup.exists ?? defaultHostExists;
  const currentBranch = lookup.currentBranch ?? currentGitBranch;
  const candidates = openkalsHostCheckoutCandidates(pluginRoot);
  for (const candidate of candidates) {
    if (!exists(candidate)) {
      continue;
    }
    if (isParkedOverlayBranch(currentBranch(candidate))) {
      continue;
    }
    return candidate;
  }
  for (const candidate of candidates) {
    if (!isParkedOverlayBranch(currentBranch(candidate))) {
      return candidate;
    }
  }
  return "";
}
