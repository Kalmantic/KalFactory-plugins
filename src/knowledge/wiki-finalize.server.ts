import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { link, lstat, open, realpath, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Stamp only an exclusively created file; never follow links or replace existing content. */
export async function finalizeWikiMetadata(cwd: string): Promise<boolean> {
  const root = await realpath(cwd);
  const wikiDir = path.join(root, "openwiki");
  let info;
  try {
    info = await lstat(wikiDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(wikiDir)) !== wikiDir)
    throw new Error("The OpenWiki directory is unsafe; existing files were retained.");
  const head = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
  const target = path.join(wikiDir, ".last-update.json");
  let before;
  try {
    before = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (before) {
    if (!before.isFile() || before.isSymbolicLink() || before.size > 4 * 1024 * 1024)
      throw new Error("Existing OpenWiki metadata is unsafe; it was retained.");
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let contents: string;
    try {
      const opened = await handle.stat();
      if (before.dev !== opened.dev || before.ino !== opened.ino || !opened.isFile())
        throw new Error("OpenWiki metadata changed; it was retained.");
      contents = await handle.readFile("utf8");
      const after = await handle.stat();
      const current = await lstat(target);
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        current.isSymbolicLink() ||
        current.dev !== before.dev ||
        current.ino !== before.ino
      )
        throw new Error("OpenWiki metadata changed; it was retained.");
    } finally {
      await handle.close();
    }
    let savedHead: unknown;
    try {
      savedHead = (JSON.parse(contents) as { gitHead?: unknown }).gitHead;
    } catch {
      throw new Error("Existing OpenWiki metadata is invalid; it was retained.");
    }
    if (savedHead !== head)
      throw new Error(
        "Existing OpenWiki metadata belongs to a different source commit; it was retained.",
      );
    return true;
  }
  const temp = path.join(wikiDir, `.factory-wiki-metadata-${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(
        `${JSON.stringify({ gitHead: head, updatedAt: new Date().toISOString(), command: "init", status: "complete" })}\n`,
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    const after = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
    if (after !== head)
      throw new Error("The OpenWiki source commit changed; metadata was not published.");
    try {
      await link(temp, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error("OpenWiki metadata appeared concurrently; it was retained.");
      throw error;
    }
  } finally {
    await rm(temp, { force: true });
  }
  return true;
}
