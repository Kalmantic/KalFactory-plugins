import { readFile } from "node:fs/promises";
import path from "node:path";
import { inferStartCommand } from "./infer-runnable.server";
import { loadFloorOverlay, readLatestHostHealth } from "../projections/floor-overlay-io.server";
import {
  FactoryRunReportSchema,
  parseStartCommandFromRunSteps,
  RUN_REPORT_RELATIVE,
} from "../projections/run-report.shared";

export interface ResolvedStartCommand {
  command: string;
  args: string[];
  readyPath: string;
  /**
   * Only inference may opt into the bounded root-path probe. Persisted or
   * configured health paths are evidence and must not be reinterpreted.
   */
  fallbackReadyPath?: "/";
}

export async function resolveStartCommand(cwd: string): Promise<ResolvedStartCommand | null> {
  const overlay = await loadFloorOverlay(cwd);
  const health = await readLatestHostHealth(cwd);
  const recordedPath = recordedReadyPath(overlay?.runnable?.primaryPath, health?.path);

  const inferred = await inferStartCommand(cwd);
  if (inferred) {
    // A persisted path is explicit evidence even if the executable spelling
    // changed (for example node versus process.execPath). Only an entirely
    // fresh inference may try the bounded /health -> / fallback.
    if (recordedPath) return { ...inferred, readyPath: recordedPath };
    return inferred.readyPath === "/health" ? { ...inferred, fallbackReadyPath: "/" } : inferred;
  }
  const fromOverlay = commandFromList(
    overlay?.runnable?.startCommand,
    overlay?.runnable?.primaryPath,
  );
  if (fromOverlay) {
    return fromOverlay;
  }
  const fromHealth = commandFromList(health?.startCommand, health?.path);
  if (fromHealth) {
    return fromHealth;
  }
  const fromSteps = parseStartCommandFromRunSteps(await readRunSteps(cwd));
  if (fromSteps) {
    return fromSteps;
  }
  if (health && !health.crashed && health.ready) {
    return {
      command: "node",
      args: ["server.mjs"],
      readyPath: health.path && health.path.length > 0 ? health.path : "/health",
    };
  }
  return null;
}

function recordedReadyPath(
  overlayPath: string | undefined,
  healthPath: string | undefined,
): string | null {
  for (const candidate of [overlayPath, healthPath]) {
    if (candidate?.startsWith("/")) return candidate;
  }
  return null;
}

export function commandFromList(
  startCommand: readonly string[] | undefined,
  primaryPath?: string | null,
): ResolvedStartCommand | null {
  if (!startCommand || startCommand.length === 0) {
    return null;
  }
  const [bin, ...args] = startCommand;
  if (!bin) {
    return null;
  }
  return {
    command: bin,
    args: [...args],
    readyPath: primaryPath && primaryPath.startsWith("/") ? primaryPath : "/health",
  };
}

async function readRunSteps(cwd: string): Promise<string[]> {
  try {
    const parsed = FactoryRunReportSchema.safeParse(
      JSON.parse(await readFile(path.join(cwd, RUN_REPORT_RELATIVE), "utf8")),
    );
    if (!parsed.success) {
      return [];
    }
    return parsed.data.runSteps;
  } catch {
    return [];
  }
}
