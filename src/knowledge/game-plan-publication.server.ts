import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { OPEN_WIKI_BODY_MAX_BYTES } from "../factory-wiki-path.shared";
import {
  FactoryGamePlanPublicationSchema,
  GamePlanPublicationSchema,
  type GamePlanPublication,
} from "./game-plan-publication.shared";

const MAX_BRIEF_BYTES = 512 * 1024;

/** Called only after a reviewed Start (or an already authorized Just build). */
export async function publishApprovedGamePlan(input: {
  cwd: string;
  intakeId: string;
  briefText: string;
}): Promise<GamePlanPublication> {
  const publication = GamePlanPublicationSchema.parse({
    schemaVersion: 1,
    intakeId: input.intakeId,
    approvedBriefDigest: createHash("sha256").update(input.briefText).digest("hex"),
    documentPath: "docs/brief.md",
  });
  if (!input.briefText.trim() || Buffer.byteLength(input.briefText) > MAX_BRIEF_BYTES) {
    throw new Error("The approved Game Plan must be nonempty and smaller than 512 KB.");
  }
  const receipt = `.openfactory/intake/${publication.intakeId}/game-plan-publication.v1.json`;
  await ensureSafeDirectory(input.cwd, path.dirname(receipt));
  const existing = await readReceipt(input.cwd, receipt);
  if (existing) {
    const parsed = GamePlanPublicationSchema.parse(existing);
    assertPublicationPath(parsed);
    if (
      parsed.intakeId !== publication.intakeId ||
      parsed.approvedBriefDigest !== publication.approvedBriefDigest
    ) {
      throw new Error("The saved Game Plan publication belongs to a different approved brief.");
    }
    // Wiki edits are recorded content, not a new approval. Never replace them on retry.
    await assertSafeRegularFile(input.cwd, parsed.documentPath);
    return parsed;
  }
  await ensureSafeDirectory(input.cwd, "docs");
  const candidates = [
    "docs/brief.md",
    ...Array.from(
      { length: 32 },
      (_, index) =>
        `docs/factory-game-plan-${publication.intakeId}${index ? `-${index + 1}` : ""}.md`,
    ),
  ];
  for (const documentPath of candidates) {
    const target = safePath(input.cwd, documentPath);
    try {
      await writeFile(target, input.briefText, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isFile()) continue;
      // An unreadable author document remains owned by its author; use another path.
      const body = await readBoundedText(input.cwd, documentPath, MAX_BRIEF_BYTES).catch(
        () => null,
      );
      if (body !== input.briefText) continue;
      // Recover a crash after document creation but before the receipt was written.
    }
    const recorded = { ...publication, documentPath };
    await atomicCreateReceipt(input.cwd, receipt, recorded);
    return recorded;
  }
  throw new Error(
    "Game Plan publication paths are occupied. Keep existing documents and choose a new intake.",
  );
}

export async function bindGamePlanToFactory(input: {
  cwd: string;
  factoryId: string;
  publication: GamePlanPublication;
}): Promise<void> {
  const record = FactoryGamePlanPublicationSchema.parse({
    ...input.publication,
    factoryId: input.factoryId,
  });
  assertPublicationPath(record);
  const intake = await readIntakeGamePlanPublication(input.cwd, record.intakeId);
  if (
    !intake ||
    intake.documentPath !== record.documentPath ||
    intake.approvedBriefDigest !== record.approvedBriefDigest
  ) {
    throw new Error("The Factory cannot bind an unrecorded Game Plan publication.");
  }
  const relative = `.openfactory/game-plans/${record.factoryId}.json`;
  await ensureSafeDirectory(input.cwd, path.dirname(relative));
  await atomicCreateReceipt(input.cwd, relative, record);
}

export async function readIntakeGamePlanPublication(
  cwd: string,
  intakeId: string,
): Promise<GamePlanPublication | null> {
  if (!/^intake_[a-f0-9]{24}$/.test(intakeId))
    throw new Error("Invalid Game Plan intake identity.");
  const raw = await readReceipt(
    cwd,
    `.openfactory/intake/${intakeId}/game-plan-publication.v1.json`,
  );
  if (!raw) return null;
  const parsed = GamePlanPublicationSchema.parse(raw);
  assertPublicationPath(parsed);
  if (parsed.intakeId !== intakeId) throw new Error("The Game Plan belongs to a different intake.");
  return parsed;
}

/** The manifest owns source identity; editable document bytes do not imply approval. */
export async function readFactoryGamePlan(
  cwd: string,
  factoryId: string | null,
): Promise<{
  path: string;
  body: string;
} | null> {
  if (!factoryId || !/^factory_[a-z0-9]+$/.test(factoryId)) return null;
  try {
    const raw = await readReceipt(cwd, `.openfactory/game-plans/${factoryId}.json`);
    const record = FactoryGamePlanPublicationSchema.parse(raw);
    assertPublicationPath(record);
    if (record.factoryId !== factoryId) return null;
    const intake = GamePlanPublicationSchema.parse(
      await readReceipt(
        cwd,
        `.openfactory/intake/${record.intakeId}/game-plan-publication.v1.json`,
      ),
    );
    if (
      intake.documentPath !== record.documentPath ||
      intake.approvedBriefDigest !== record.approvedBriefDigest ||
      intake.intakeId !== record.intakeId
    )
      return null;
    // Wiki edits have the existing Wiki write limit; commissioning remains capped at 512 KiB.
    const body = await readBoundedText(cwd, record.documentPath, OPEN_WIKI_BODY_MAX_BYTES);
    return body?.trim() ? { path: record.documentPath, body } : null;
  } catch {
    return null;
  }
}

/** Bound reads before allocation and refuse symlink/non-regular source paths. */
export async function readBoundedText(
  cwd: string,
  relative: string,
  maxBytes: number,
): Promise<string | null> {
  await assertSafeAncestors(cwd, path.dirname(relative));
  const handle = await open(
    safePath(cwd, relative),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return null;
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    return total > maxBytes
      ? null
      : new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total));
  } finally {
    await handle.close();
  }
}

async function readReceipt(cwd: string, relative: string): Promise<unknown | null> {
  try {
    const raw = await readBoundedText(cwd, relative, 16 * 1024);
    if (raw === null) throw new Error("The Game Plan publication receipt is unreadable.");
    return JSON.parse(raw) as unknown;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function atomicCreateReceipt(cwd: string, relative: string, record: unknown): Promise<void> {
  const target = safePath(cwd, relative);
  const body = `${JSON.stringify(record)}\n`;
  const existing = await readReceipt(cwd, relative);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(record))
      throw new Error("Conflicting Game Plan publication receipt.");
    return;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, body, { encoding: "utf8", flag: "wx" });
  try {
    // Atomic, create-only publication: never rename over a conflicting receipt.
    await link(temporary, target);
  } catch (error) {
    if (
      !hasCode(error, "EEXIST") ||
      JSON.stringify(await readReceipt(cwd, relative)) !== JSON.stringify(record)
    )
      throw error;
  } finally {
    await unlink(temporary);
  }
}

async function assertSafeRegularFile(cwd: string, relative: string): Promise<void> {
  await assertSafeAncestors(cwd, path.dirname(relative));
  const info = await lstat(safePath(cwd, relative));
  if (info.isSymbolicLink() || !info.isFile())
    throw new Error("Game Plan storage contains an unsafe document path.");
}

async function assertSafeAncestors(cwd: string, relative: string): Promise<void> {
  let current = path.resolve(cwd);
  for (const part of path
    .relative(current, safePath(cwd, relative))
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Game Plan storage contains an unsafe directory.");
  }
}

async function ensureSafeDirectory(cwd: string, relative: string): Promise<void> {
  let current = path.resolve(cwd);
  for (const part of path
    .relative(current, safePath(cwd, relative))
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    try {
      await mkdir(current);
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Game Plan storage contains an unsafe directory.");
  }
}

function safePath(cwd: string, relative: string): string {
  const root = path.resolve(cwd);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(`${root}${path.sep}`))
    throw new Error("Game Plan path leaves the project.");
  return target;
}

function assertPublicationPath(publication: GamePlanPublication): void {
  const fallback = `docs/factory-game-plan-${publication.intakeId}`;
  const allowed =
    publication.documentPath === "docs/brief.md" ||
    publication.documentPath === `${fallback}.md` ||
    Array.from({ length: 31 }, (_, index) => `${fallback}-${index + 2}.md`).includes(
      publication.documentPath,
    );
  if (!allowed) throw new Error("The Game Plan publication path does not belong to this intake.");
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
