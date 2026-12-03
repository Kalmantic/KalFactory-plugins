import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function isExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

/** A live process owns its lease regardless of elapsed time. Only a provably
 * dead owner may be recovered. An incomplete owner file fails closed. */
export async function tryPrepareLease(dir: string): Promise<(() => Promise<void>) | null> {
  const token = randomUUID();
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if (!isExists(error)) throw error;
    await recoverDeadLease(dir);
    return null;
  }
  // No side effect has started. A partially established lease fails closed.
  await writeFile(`${dir}/owner.json`, JSON.stringify({ pid: process.pid, token }), {
    mode: 0o600,
    flag: "wx",
  });
  return async () => {
    for (let i = 0; i < 30; i++) {
      try {
        // Release and stale recovery share the same exclusive guard. Move the
        // whole directory while holding it so there is never an ownerless lock.
        await mkdir(`${dir}/reaper`, { mode: 0o700 });
      } catch (error) {
        if (isExists(error)) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          continue;
        }
        throw new Error("Factory preparation ownership changed.");
      }
      const owner = await readOwner(dir);
      if (!owner || owner.pid !== process.pid || owner.token !== token) {
        await rmdir(`${dir}/reaper`).catch(() => undefined);
        throw new Error("Factory preparation ownership changed.");
      }
      const tombstone = `${dir}.released-${randomUUID()}`;
      await rename(dir, tombstone);
      await rm(tombstone, { recursive: true, force: true });
      return;
    }
    throw new Error("Factory preparation ownership could not be released safely.");
  };
}

async function readOwner(dir: string): Promise<{ pid: number; token: string } | null> {
  try {
    const value: unknown = JSON.parse(await readFile(`${dir}/owner.json`, "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      !("pid" in value) ||
      !("token" in value) ||
      typeof value.pid !== "number" ||
      !Number.isInteger(value.pid) ||
      value.pid <= 1 ||
      typeof value.token !== "string"
    )
      return null;
    return { pid: value.pid, token: value.token };
  } catch {
    return null;
  }
}

async function recoverDeadLease(dir: string): Promise<void> {
  const reaper = `${dir}/reaper`;
  let moved = false;
  try {
    await mkdir(reaper, { mode: 0o700 });
  } catch (error) {
    if (isMissing(error)) return;
    if (isExists(error)) {
      const owner = await readOwner(dir);
      if (owner && alive(owner.pid)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
      const info = await lstat(reaper).catch(() => null);
      const currentOwner = await readOwner(dir);
      if (currentOwner && alive(currentOwner.pid)) return;
      if (info)
        throw new Error(
          "A previous Factory preparation was interrupted during recovery. Keep its worktree and contact support before retrying.",
        );
      return;
    }
    throw error;
  }
  try {
    let owner = await readOwner(dir);
    if (!owner) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      owner = await readOwner(dir);
      if (!owner)
        throw new Error(
          "A previous Factory preparation has incomplete ownership. Keep its worktree and contact support before retrying.",
        );
    }
    if (alive(owner.pid)) return;
    // The reaper child serializes stale recovery. A live owner never permits
    // takeover merely because it is slow or suspended.
    const tombstone = `${dir}.reaped-${randomUUID()}`;
    await rename(dir, tombstone);
    moved = true;
    await rm(tombstone, { recursive: true, force: true });
  } finally {
    if (!moved) {
      await rmdir(reaper).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
    }
  }
}
