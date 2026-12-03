import { readFile } from "node:fs/promises";
import path from "node:path";
import { findingPath } from "./findings.shared";

const PERMISSIVE = /^(mit|isc|bsd|apache|0bsd|unlicense|cc0)/i;

export async function scanDependencies(cwd: string): Promise<{
  paidOrNonMit: boolean;
  names: string[];
}> {
  let parsed: { dependencies?: Record<string, string>; license?: string };
  try {
    parsed = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      license?: string;
    };
  } catch {
    return { paidOrNonMit: false, names: [] };
  }
  const names = Object.keys(parsed.dependencies ?? {});
  const license = parsed.license ?? "";
  const paidOrNonMit = Boolean(license) && !PERMISSIVE.test(license.trim());
  return { paidOrNonMit, names };
}

export function dependencyFinding(paidOrNonMit: boolean): ReturnType<typeof findingPath> {
  return findingPath({
    blocking: paidOrNonMit,
    needsUser: paidOrNonMit,
    stallCycles: 0,
    maxStallCycles: 2,
    paidOrNonMit,
  });
}
