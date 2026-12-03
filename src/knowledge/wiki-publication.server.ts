import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 8192;
const MAX_DEPTH = 32;
const METADATA = ".last-update.json";

export class WikiPublicationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WikiPublicationError";
  }
}

async function regularFile(file: string): Promise<Buffer> {
  const pathBefore = await lstat(file);
  if (!pathBefore.isFile() || pathBefore.isSymbolicLink())
    throw new WikiPublicationError("Wiki contains an unsafe file.");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new WikiPublicationError("A Wiki file changed during publication.");
      throw error;
    },
  );
  try {
    const before = await handle.stat();
    if (
      !before.isFile() ||
      before.size > MAX_FILE_BYTES ||
      before.dev !== pathBefore.dev ||
      before.ino !== pathBefore.ino
    )
      throw new WikiPublicationError("Wiki contains an unsafe or oversized file.");
    const bytes = await handle.readFile();
    const after = await handle.stat();
    const pathAfter = await lstat(file).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new WikiPublicationError("A Wiki file changed during publication.");
      throw error;
    });
    if (
      !pathAfter.isFile() ||
      pathAfter.isSymbolicLink() ||
      pathAfter.dev !== after.dev ||
      pathAfter.ino !== after.ino ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      bytes.length !== before.size
    )
      throw new WikiPublicationError("A Wiki file changed during publication.");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function safeDirectory(directory: string, create: boolean): Promise<void> {
  if (create) {
    try {
      await mkdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)) !== directory)
    throw new WikiPublicationError("Wiki contains an unsafe directory.");
}

async function sourceFiles(wiki: string): Promise<string[]> {
  const files: string[] = [];
  let entriesSeen = 0;
  async function visit(dir: string, relative: string): Promise<void> {
    if (relative.split("/").length > MAX_DEPTH)
      throw new WikiPublicationError("Wiki nesting is too deep.");
    await safeDirectory(dir, false);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++entriesSeen > MAX_ENTRIES) throw new WikiPublicationError("Wiki has too many entries.");
      const item = path.join(dir, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const info = await lstat(item);
      if (info.isSymbolicLink()) throw new WikiPublicationError("Wiki contains a symbolic link.");
      if (info.isDirectory()) await visit(item, name);
      else if (!info.isFile()) throw new WikiPublicationError("Wiki contains an unsafe file.");
      else if (name !== METADATA) {
        files.push(name);
        if (files.length > MAX_FILES) throw new WikiPublicationError("Wiki has too many files.");
      }
    }
  }
  await visit(wiki, "");
  return files.sort();
}

async function destinationFile(file: string): Promise<Buffer | null> {
  try {
    return await regularFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new WikiPublicationError("The destination Wiki contains an unsafe or unreadable file.");
  }
}

/**
 * Publish Maker-authored Wiki pages without replacing project-owned files.
 * Maker worktrees may contain the source project's existing Wiki plus new
 * pages. Missing pages belong to the delivered run; an existing destination
 * page remains project-owned and is never overwritten.
 */
export async function publishMissingWikiPages(input: {
  sourceCwd: string;
  destinationCwd: string;
}): Promise<{ files: string[] }> {
  const sourceRoot = await realpath(input.sourceCwd);
  const destinationRoot = await realpath(input.destinationCwd);
  const sourceWiki = path.join(sourceRoot, "openwiki");
  const destinationWiki = path.join(destinationRoot, "openwiki");
  let sourceInfo;
  try {
    sourceInfo = await lstat(sourceWiki);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { files: [] };
    }
    throw error;
  }
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
    throw new WikiPublicationError("Wiki source is unsafe; existing files were retained.");
  }
  const files = await sourceFiles(sourceWiki);
  const published: string[] = [];
  for (const name of files) {
    const source = await regularFile(path.join(sourceWiki, name));
    const existing = await destinationFile(path.join(destinationWiki, name));
    if (existing) {
      if (!existing.equals(source)) continue;
      published.push(name);
      continue;
    }
    const target = path.join(destinationWiki, name);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = path.join(path.dirname(target), `.factory-wiki-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, source, { flag: "wx", mode: 0o600 });
      await link(temp, target);
      published.push(name);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
        const concurrent = await destinationFile(target);
        if (!concurrent || !concurrent.equals(source)) continue;
        published.push(name);
      } else {
        throw error;
      }
    } finally {
      await rm(temp, { force: true });
    }
  }
  return { files: published };
}

/** Publish without replacing user files. Metadata is installed only after all pages are present. */
export async function publishGeneratedWiki(input: {
  sourceCwd: string;
  destinationCwd: string;
}): Promise<{ files: string[]; gitHead: string }> {
  const sourceRoot = await realpath(input.sourceCwd);
  const destinationRoot = await realpath(input.destinationCwd);
  const sourceWiki = path.join(sourceRoot, "openwiki");
  const destinationWiki = path.join(destinationRoot, "openwiki");
  const files = await sourceFiles(sourceWiki);
  if (!files.length) throw new WikiPublicationError("The generated Wiki contains no files.");
  const source = new Map<string, Buffer>();
  let totalBytes = 0;
  for (const name of [...files, METADATA]) {
    const bytes = await regularFile(path.join(sourceWiki, name));
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_BYTES)
      throw new WikiPublicationError("The generated Wiki is too large.");
    source.set(name, bytes);
  }
  let gitHead: unknown;
  try {
    gitHead = (JSON.parse(source.get(METADATA)!.toString("utf8")) as { gitHead?: unknown }).gitHead;
  } catch {
    throw new WikiPublicationError("The generated Wiki metadata is invalid.");
  }
  const head = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: sourceRoot })
  ).stdout.trim();
  if (typeof gitHead !== "string" || gitHead !== head)
    throw new WikiPublicationError("Wiki metadata does not match its source commit.");
  if (sourceRoot === destinationRoot) return { files, gitHead };
  await safeDirectory(destinationWiki, true);
  const directories = new Set(
    files.flatMap((name) => {
      const parts = name.split("/").slice(0, -1);
      return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    }),
  );
  for (const relative of [...directories].sort(
    (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b),
  ))
    await safeDirectory(path.join(destinationWiki, relative), true);
  const existing = new Map<string, Buffer | null>();
  for (const name of [...files, METADATA]) {
    const bytes = await destinationFile(path.join(destinationWiki, name));
    if (bytes && !bytes.equals(source.get(name)!))
      throw new WikiPublicationError(`Wiki destination already contains a different ${name}.`);
    existing.set(name, bytes);
  }
  if (existing.get(METADATA) && files.some((name) => !existing.get(name)))
    throw new WikiPublicationError("Wiki metadata already exists before all pages are published.");
  async function publish(name: string): Promise<void> {
    if (existing.get(name)) return;
    const target = path.join(destinationWiki, name);
    const temp = path.join(path.dirname(target), `.factory-wiki-${randomUUID()}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(source.get(name)!);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temp, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new WikiPublicationError(`Wiki destination changed during publication: ${name}.`);
        throw error;
      }
    } finally {
      await rm(temp, { force: true });
    }
  }
  for (const page of files) await publish(page);
  for (const page of files) {
    const current = await destinationFile(path.join(destinationWiki, page));
    if (!current || !current.equals(source.get(page)!))
      throw new WikiPublicationError(`Wiki destination changed during publication: ${page}.`);
  }
  for (const name of [...files, METADATA]) {
    if (!(await regularFile(path.join(sourceWiki, name))).equals(source.get(name)!))
      throw new WikiPublicationError(`Wiki source changed during publication: ${name}.`);
  }
  const after = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: sourceRoot })
  ).stdout.trim();
  if (after !== gitHead)
    throw new WikiPublicationError("The Wiki source commit changed during publication.");
  await publish(METADATA);
  const savedMetadata = await destinationFile(path.join(destinationWiki, METADATA));
  if (!savedMetadata || !savedMetadata.equals(source.get(METADATA)!))
    throw new WikiPublicationError("Wiki metadata changed during publication.");
  return { files, gitHead };
}
