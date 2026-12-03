import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readSafeRegularFile } from "./context-handoffs.server";

const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const WorkspaceSchema = z
  .object({
    version: z.literal(1),
    factoryId: z.string().min(1),
    stationId: z.string().min(1),
    generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    comparison: z.object({ commit: objectId, digest: objectId }).strict(),
  })
  .strict();
const WORKSPACE_FILE = ".openfactory/station-workspace.v1.json";
export type StationWorkspaceRecord = z.output<typeof WorkspaceSchema>;

export async function readStationWorkspace(cwd: string): Promise<StationWorkspaceRecord | null> {
  const bytes = await readSafeRegularFile(cwd, WORKSPACE_FILE);
  if (!bytes) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  const parsed = WorkspaceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Keep the pre-turn comparison even when an agent commits its output before a crash. */
export async function writeStationWorkspace(
  cwd: string,
  input: StationWorkspaceRecord,
): Promise<void> {
  const record = WorkspaceSchema.parse(input),
    target = path.join(cwd, WORKSPACE_FILE),
    directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const stage = path.join(directory, `.station-workspace-${randomUUID()}.tmp`);
  try {
    const file = await open(stage, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(record)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(stage, target);
    const folder = await open(directory, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  } finally {
    await rm(stage, { force: true });
  }
}
