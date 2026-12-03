import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isShapeWikiPath } from "../factory-wiki-path.shared";

const execFileAsync = promisify(execFile);

const READ_SEAT_PROTECTED_ROOTS = [".openfactory", "docs", "openwiki"] as const;

export interface ReadSeatWriteBoundary {
  restore(): Promise<void>;
}

export async function assertSafeReadSeatProtectedRoots(repoRoot: string): Promise<void> {
  for (const root of READ_SEAT_PROTECTED_ROOTS) {
    let info;
    try {
      info = await lstat(path.join(repoRoot, root));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`Read-seat protected root must be a safe directory: ${root}`);
    }
  }
}

export async function captureReadSeatWriteBoundary(input: {
  repoRoot: string;
  ownedPaths: readonly string[];
}): Promise<ReadSeatWriteBoundary> {
  const ownedPaths = input.ownedPaths.map((relative) => normalizedProtectedPath(relative));
  const snapshotRoot = await mkdtemp(path.join(tmpdir(), "factory-read-seat-baseline-"));
  const baselineRoot = path.join(snapshotRoot, "baseline");
  const ownedRoot = path.join(snapshotRoot, "owned");
  await mkdir(baselineRoot, { recursive: true });
  try {
    await assertSafeReadSeatProtectedRoots(input.repoRoot);
    for (const root of READ_SEAT_PROTECTED_ROOTS) {
      await copyIfPresent(path.join(input.repoRoot, root), path.join(baselineRoot, root));
    }
  } catch (error) {
    await rm(snapshotRoot, { recursive: true, force: true });
    throw error;
  }

  let active = true;
  return {
    async restore() {
      if (!active) return;
      active = false;
      try {
        const ownedPresent = new Set<string>();
        let unsafeOwnedPath: Error | null = null;
        for (const relative of ownedPaths) {
          try {
            if (await copySafeOwnedFileIfPresent(input.repoRoot, ownedRoot, relative)) {
              ownedPresent.add(relative);
            }
          } catch (error) {
            unsafeOwnedPath ??=
              error instanceof Error ? error : new Error("Read-seat owned path is unsafe");
          }
        }
        for (const root of READ_SEAT_PROTECTED_ROOTS) {
          await rm(path.join(input.repoRoot, root), { recursive: true, force: true });
          await copyIfPresent(path.join(baselineRoot, root), path.join(input.repoRoot, root));
        }
        for (const relative of ownedPaths) {
          const target = path.join(input.repoRoot, relative);
          await rm(target, { recursive: true, force: true });
          if (ownedPresent.has(relative)) {
            await copyIfPresent(path.join(ownedRoot, relative), target);
          }
        }
        if (unsafeOwnedPath) throw unsafeOwnedPath;
      } finally {
        await rm(snapshotRoot, { recursive: true, force: true });
      }
    },
  };
}

async function copySafeOwnedFileIfPresent(
  repoRoot: string,
  ownedRoot: string,
  relative: string,
): Promise<boolean> {
  const segments = relative.split("/");
  let ancestor = repoRoot;
  for (const segment of segments.slice(0, -1)) {
    ancestor = path.join(ancestor, segment);
    let info;
    try {
      info = await lstat(ancestor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`Read-seat owned path has an unsafe parent: ${relative}`);
    }
  }
  const source = path.join(repoRoot, relative);
  let info;
  try {
    info = await lstat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error(`Read-seat owned path must be a safe regular file: ${relative}`);
  }
  return copyIfPresent(source, path.join(ownedRoot, relative));
}

function normalizedProtectedPath(relative: string): string {
  const normalized = relative.replaceAll("\\", "/");
  if (
    normalized !== path.posix.normalize(normalized) ||
    path.posix.isAbsolute(normalized) ||
    normalized.startsWith("../") ||
    !READ_SEAT_PROTECTED_ROOTS.some(
      (root) => normalized === root || normalized.startsWith(`${root}/`),
    )
  ) {
    throw new Error(`Read-seat owned path is outside protected roots: ${relative}`);
  }
  return normalized;
}

async function copyIfPresent(source: string, destination: string): Promise<boolean> {
  try {
    await lstat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, {
    recursive: true,
    force: true,
    errorOnExist: false,
    verbatimSymlinks: true,
  });
  return true;
}

function isOpenFactoryPath(file: string): boolean {
  return file === ".openfactory" || file.startsWith(".openfactory/");
}

function isKeptPath(file: string): boolean {
  return isOpenFactoryPath(file) || isShapeWikiPath(file);
}

/** Read/verify seats keep `.openfactory/` contracts, owned wiki pages, and the tracked tree. Product files they drop are discarded. */
export async function revertUnauthorizedRepoWrites(repoRoot: string): Promise<void> {
  const { stdout } = await execFileAsync("git", ["diff", "--name-only", "HEAD"], { cwd: repoRoot });
  const modified = stdout.split("\n").filter((file) => file && !isKeptPath(file));
  if (modified.length > 0) {
    await execFileAsync("git", ["checkout", "--", ...modified], { cwd: repoRoot });
  }
  await execFileAsync(
    "git",
    ["clean", "-fdx", "-e", ".openfactory", "-e", "openwiki", "-e", "docs"],
    {
      cwd: repoRoot,
    },
  );
}
