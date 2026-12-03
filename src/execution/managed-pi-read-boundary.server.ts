import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { z } from "zod";

const git = promisify(execFile);
const RecordSchema = z
  .object({
    version: z.literal(1),
    factoryId: z.string().min(1),
    stationId: z.string().min(1),
    generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    root: z.string().min(1),
    phase: z.enum(["captured", "restored"]),
  })
  .strict();
export interface ManagedPiReadBoundaryInput {
  repoRoot: string;
  factoryId: string;
  stationId: string;
  generation: number;
}

async function location(input: ManagedPiReadBoundaryInput, create: boolean) {
  const root = await realpath(input.repoRoot);
  const common = await git("git", ["rev-parse", "--git-common-dir"], { cwd: root });
  const commonDir = await realpath(path.resolve(root, common.stdout.trim()));
  const directory = path.join(commonDir, "openkals-read-seat-boundaries");
  if (create) {
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const parent = await open(commonDir, "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)) !== directory)
    throw Error("Read-station boundary storage is unsafe.");
  const identity = {
    version: 1 as const,
    factoryId: input.factoryId,
    stationId: input.stationId,
    generation: input.generation,
    root,
  };
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { identity, directory, file: path.join(directory, `${key}.json`) };
}
async function read(file: string) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 64 * 1024)
    throw Error("Read-station boundary evidence is unsafe.");
  return RecordSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

/** A saved model reply does not prove that its read-authority cleanup finished. */
export async function managedPiReadBoundaryRestored(
  input: ManagedPiReadBoundaryInput,
): Promise<boolean> {
  try {
    const target = await location(input, false),
      saved = await read(target.file);
    const { phase, ...identity } = saved;
    if (!isDeepStrictEqual(identity, target.identity))
      throw Error("Read-station boundary identity changed.");
    return phase === "restored";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function recordManagedPiReadBoundary(
  input: ManagedPiReadBoundaryInput,
  phase: "captured" | "restored",
): Promise<void> {
  const target = await location(input, true);
  let prior: z.infer<typeof RecordSchema> | undefined;
  try {
    prior = await read(target.file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (prior) {
    const { phase: _phase, ...identity } = prior;
    if (!isDeepStrictEqual(identity, target.identity))
      throw Error("Read-station boundary identity changed.");
  }
  if (!prior && phase === "restored") throw Error("Read-station cleanup intent is not recorded.");
  const stage = path.join(target.directory, `.boundary-${randomUUID()}.tmp`);
  try {
    const file = await open(stage, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify({ ...target.identity, phase })}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(stage, target.file);
    const folder = await open(target.directory, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  } finally {
    await rm(stage, { force: true });
  }
}
