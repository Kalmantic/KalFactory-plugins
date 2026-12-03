import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, open, readFile, realpath, rmdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { resolveGitCommonDir } from "./git-common-dir.server";
import {
  registeredReviewWorkspaceIds,
  type OwnedReviewWorkspaceHost,
} from "./owned-review-workspace.server";

const execFileAsync = promisify(execFile);
const ReservationSchema = z
  .object({
    version: z.literal(1),
    repositoryCwd: z.string().min(1),
    gitCommonDir: z.string().min(1),
    requestId: z.string().min(1),
    prNumber: z.number().int().positive(),
    expectedBaseCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
    projectId: z.string().nullable(),
  })
  .strict();
const ReceiptSchema = z
  .object({ workspaceId: z.string().min(1), cwd: z.string().min(1), name: z.string().min(1) })
  .strict();
type Receipt = z.infer<typeof ReceiptSchema>;

async function syncDir(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return stdout.trim();
}

async function checkedDirectory(dir: string): Promise<void> {
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(dir)) !== dir)
    throw new Error("Unsafe PR checkout reservation directory");
}

async function writeExclusive(file: string, value: unknown): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDir(path.dirname(file));
}

async function readRegular(file: string): Promise<unknown> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid PR checkout reservation");
  return JSON.parse(await readFile(file, "utf8"));
}

export async function prepareReservedPrCheckout(input: {
  repositoryCwd: string;
  requestId: string;
  prNumber: number;
  expectedBaseCommit: string;
  projectId?: string;
  host: OwnedReviewWorkspaceHost;
  create: () => Promise<Receipt>;
}): Promise<Receipt> {
  const source = await realpath(input.repositoryCwd);
  const common = await resolveGitCommonDir(source);
  const reservation = ReservationSchema.parse({
    version: 1,
    repositoryCwd: source,
    gitCommonDir: common,
    requestId: input.requestId,
    prNumber: input.prNumber,
    expectedBaseCommit: input.expectedBaseCommit,
    projectId: input.projectId ?? null,
  });
  const key = createHash("sha256")
    .update(JSON.stringify([common, input.requestId]))
    .digest("hex");
  const root = path.join(common, "openfactory-pr-checkout-reservations");
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await checkedDirectory(root);
  const dir = path.join(root, key);
  let created = false;
  try {
    await mkdir(dir, { mode: 0o700 });
    created = true;
    await syncDir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await checkedDirectory(dir);
  const lock = path.join(dir, "registration.lock");
  try {
    await mkdir(lock, { mode: 0o700 });
    await syncDir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("PR checkout creation is active or needs manual recovery");
    throw error;
  }
  let safeToUnlock = true;
  try {
    if (created) await writeExclusive(path.join(dir, "reservation.json"), reservation);
    else {
      const stored = ReservationSchema.parse(await readRegular(path.join(dir, "reservation.json")));
      if (JSON.stringify(stored) !== JSON.stringify(reservation))
        throw new Error("PR checkout request is bound to different source data");
    }
    let result: Receipt;
    if (created) {
      // A rejected or lost response may still have created a host worktree.
      safeToUnlock = false;
      result = ReceiptSchema.parse(await input.create());
    } else {
      result = ReceiptSchema.parse(await readRegular(path.join(dir, "receipt.json")));
    }
    const cwd = await realpath(result.cwd);
    const [sourceTop, checkoutTop, checkoutCommon, head, listing] = await Promise.all([
      git(source, "rev-parse", "--show-toplevel").then(realpath),
      git(cwd, "rev-parse", "--show-toplevel").then(realpath),
      resolveGitCommonDir(cwd),
      git(cwd, "rev-parse", "--verify", "HEAD^{commit}"),
      git(source, "worktree", "list", "--porcelain", "-z"),
    ]);
    if (
      cwd !== result.cwd ||
      checkoutTop === sourceTop ||
      checkoutCommon !== common ||
      head.toLowerCase() !== reservation.expectedBaseCommit ||
      !listing.split("\0").includes(`worktree ${checkoutTop}`)
    )
      throw new Error("PR checkout does not match the verified source and head");
    const ids = await registeredReviewWorkspaceIds(input.host, cwd, input.projectId);
    if (ids.length !== 1 || ids[0] !== result.workspaceId)
      throw new Error("PR checkout workspace identity is ambiguous or unavailable");
    if (created) {
      await writeExclusive(path.join(dir, "receipt.json"), result);
      safeToUnlock = true;
    }
    return result;
  } finally {
    if (safeToUnlock) {
      await rmdir(lock);
      await syncDir(dir);
    }
  }
}
