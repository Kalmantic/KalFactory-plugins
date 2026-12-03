import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { inferStartCommand } from "../execution/infer-runnable.server";
import {
  FactoryRunReportSchema,
  parseStartCommandFromRunSteps,
  RUN_REPORT_RELATIVE,
  runReportRelative,
  type FactoryRunReport,
} from "./run-report.shared";
import {
  FLOOR_OVERLAY_RELATIVE,
  floorOverlayRelative,
  FloorOverlaySchema,
  persistableOverlay,
  type FloorOverlay,
} from "./floor-overlay.shared";

interface HostHealth {
  path?: string;
  httpStatus?: number | null;
  crashed: boolean;
  ready: boolean;
  startCommand?: string[];
}

export async function loadFloorOverlay(
  cwd: string,
  factoryId?: string,
): Promise<FloorOverlay | undefined> {
  if (factoryId) {
    const named = await readOverlayFile(path.join(cwd, floorOverlayRelative(factoryId)));
    if (named) {
      return !named.factoryId || named.factoryId === factoryId ? named : undefined;
    }
  }
  const legacy = await readOverlayFile(path.join(cwd, FLOOR_OVERLAY_RELATIVE));
  if (factoryId && legacy?.factoryId !== factoryId) {
    return undefined;
  }
  return legacy;
}

async function readOverlayFile(filePath: string): Promise<FloorOverlay | undefined> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = FloorOverlaySchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return undefined;
    }
    return parsed.data;
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    return undefined;
  }
}

export async function writeFloorOverlay(
  cwd: string,
  overlay: FloorOverlay,
  factoryId?: string,
): Promise<void> {
  const id = factoryId ?? overlay.factoryId;
  const payload = persistableOverlay({ ...overlay, factoryId: id ?? overlay.factoryId });
  if (id) {
    await writeOverlayFile(path.join(cwd, floorOverlayRelative(id)), payload);
  }
  await writeOverlayFile(path.join(cwd, FLOOR_OVERLAY_RELATIVE), payload);
}

export async function writeFactoryRunReport(
  cwd: string,
  report: FactoryRunReport,
  factoryId: string,
): Promise<void> {
  const body = `${JSON.stringify(FactoryRunReportSchema.parse(report), null, 2)}\n`;
  const nonce = randomUUID();
  const targets = [
    path.join(cwd, runReportRelative(factoryId)),
    path.join(cwd, RUN_REPORT_RELATIVE),
  ];
  const temporaryTargets = targets.map((target) => `${target}.${nonce}.tmp`);
  try {
    await Promise.all(
      temporaryTargets.map(async (target) => {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, body, { flag: "wx" });
      }),
    );
    for (let index = 0; index < targets.length; index += 1) {
      await rename(temporaryTargets[index]!, targets[index]!);
    }
  } finally {
    await Promise.all(temporaryTargets.map((target) => unlinkIfExists(target)));
  }
}

async function writeOverlayFile(target: string, overlay: FloorOverlay): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(overlay, null, 2)}\n`, { flag: "wx" });
    await rename(temp, target);
  } finally {
    await unlinkIfExists(temp);
  }
}

export async function deleteFloorOverlay(cwd: string, factoryId?: string): Promise<void> {
  if (factoryId) {
    await unlinkIfExists(path.join(cwd, floorOverlayRelative(factoryId)));
  }
  const legacy = await readOverlayFile(path.join(cwd, FLOOR_OVERLAY_RELATIVE));
  if (!factoryId || !legacy?.factoryId || legacy.factoryId === factoryId) {
    await unlinkIfExists(path.join(cwd, FLOOR_OVERLAY_RELATIVE));
  }
}

async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
}

export async function reconstructFloorOverlay(cwd: string): Promise<FloorOverlay> {
  const health = await readLatestHostHealth(cwd);
  const start = await resolveStartCommand(cwd, health);
  if (!start) {
    return {};
  }
  return {
    // Repository-wide health and run-report artifacts can recover launch instructions,
    // but they are not bound to the Factory being presented. Only a named overlay,
    // the current engine, or explicit reproof can attest readiness and receipts.
    runnable: inferredRunnable(cwd, start),
  };
}

interface InferredStart {
  command: string;
  args: string[];
  readyPath: string;
}

function inferredRunnable(cwd: string, start: InferredStart) {
  return {
    startCommand: [start.command, ...start.args],
    cwd,
    crashed: false,
    ready: false,
    exitCode: null,
    signal: null,
    httpStatus: null,
    primaryPath: start.readyPath,
  };
}

async function resolveStartCommand(
  cwd: string,
  health: HostHealth | null,
): Promise<InferredStart | null> {
  const inferred = await inferStartCommand(cwd);
  if (inferred) {
    return inferred;
  }
  if (health && !health.crashed && health.ready) {
    return commandFromHealth(health) ?? (await startFromRunReport(cwd)) ?? defaultNodeStart(health);
  }
  return startFromRunReport(cwd);
}

export async function readFactoryRunReport(
  cwd: string,
  factoryId?: string | null,
): Promise<FactoryRunReport | null> {
  const candidates = factoryId
    ? [path.join(cwd, runReportRelative(factoryId)), path.join(cwd, RUN_REPORT_RELATIVE)]
    : [path.join(cwd, RUN_REPORT_RELATIVE)];
  for (const reportPath of candidates) {
    try {
      const parsed = FactoryRunReportSchema.safeParse(
        JSON.parse(await readFile(reportPath, "utf8")),
      );
      if (parsed.success) {
        return parsed.data;
      }
    } catch (error) {
      if (!isNotFound(error)) {
        return null;
      }
    }
  }
  return null;
}

export async function readLatestHostHealth(cwd: string): Promise<HostHealth | null> {
  const artifactsRoot = path.join(cwd, ".openfactory", "artifacts");
  let entries: Array<{ name: string; mtimeMs: number }>;
  try {
    const dirents = await readdir(artifactsRoot, { withFileTypes: true });
    entries = [];
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) {
        continue;
      }
      const info = await stat(path.join(artifactsRoot, dirent.name));
      entries.push({ name: dirent.name, mtimeMs: info.mtimeMs });
    }
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
  entries.sort((left, right) => right.mtimeMs - left.mtimeMs);
  for (const entry of entries) {
    const health = await readHostHealth(path.join(artifactsRoot, entry.name, "host-health.json"));
    if (health) {
      return health;
    }
  }
  return null;
}

async function readHostHealth(filePath: string): Promise<HostHealth | null> {
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object") {
      return null;
    }
    if (!("crashed" in raw) || !("ready" in raw)) {
      return null;
    }
    if (typeof raw.crashed !== "boolean" || typeof raw.ready !== "boolean") {
      return null;
    }
    const httpStatus =
      "httpStatus" in raw && typeof raw.httpStatus === "number" ? raw.httpStatus : null;
    const healthPath = "path" in raw && typeof raw.path === "string" ? raw.path : undefined;
    const startCommand = startCommandFromUnknown(raw);
    return {
      crashed: raw.crashed,
      ready: raw.ready,
      httpStatus,
      path: healthPath,
      startCommand,
    };
  } catch {
    return null;
  }
}

function commandFromHealth(
  health: HostHealth,
): { command: string; args: string[]; readyPath: string } | null {
  const startCommand = health.startCommand;
  if (!startCommand || startCommand.length === 0) {
    return null;
  }
  const [bin, ...args] = startCommand;
  if (!bin) {
    return null;
  }
  return {
    command: bin,
    args,
    readyPath: health.path && health.path.length > 0 ? health.path : "/health",
  };
}

function startCommandFromUnknown(raw: object): string[] | undefined {
  if (!("startCommand" in raw) || !Array.isArray(raw.startCommand)) {
    return undefined;
  }
  const parts: unknown[] = raw.startCommand;
  if (parts.length === 0) {
    return undefined;
  }
  const command: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string") {
      return undefined;
    }
    command.push(part);
  }
  return command;
}

function defaultNodeStart(health: HostHealth): {
  command: string;
  args: string[];
  readyPath: string;
} {
  return {
    command: "node",
    args: ["server.mjs"],
    readyPath: health.path && health.path.length > 0 ? health.path : "/health",
  };
}

async function startFromRunReport(
  cwd: string,
): Promise<{ command: string; args: string[]; readyPath: string } | null> {
  try {
    const parsed = FactoryRunReportSchema.safeParse(
      JSON.parse(await readFile(path.join(cwd, RUN_REPORT_RELATIVE), "utf8")),
    );
    if (!parsed.success) {
      return null;
    }
    return parseStartCommandFromRunSteps(parsed.data.runSteps);
  } catch {
    return null;
  }
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
