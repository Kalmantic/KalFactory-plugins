import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { factoryRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { FactoryTemplateV1Schema, type FactoryTemplateV1 } from "./template.shared";
import { templateDigest } from "./store.server";

export const TEMPLATE_SNAPSHOT_FILE = "template-snapshot.v1.json";

export const PinnedFactoryTemplateSchema = z
  .object({
    schemaVersion: z.literal(1),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    template: FactoryTemplateV1Schema,
  })
  .strict();

export type PinnedFactoryTemplate = z.infer<typeof PinnedFactoryTemplateSchema>;

/**
 * An exclusive claim on a workspace template that has not yet been attached to
 * a Factory run. Commit only after the immutable Factory snapshot is durable;
 * roll back if forming that first run fails.
 */
export interface PendingFactoryTemplateClaim {
  readonly pinned: PinnedFactoryTemplate;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

export class FactoryTemplateSnapshotError extends Error {
  readonly code = "template_snapshot_corrupt";

  constructor(message: string) {
    super(message);
    this.name = "FactoryTemplateSnapshotError";
  }
}

export async function writePendingFactoryTemplate(
  cwd: string,
  template: FactoryTemplateV1,
): Promise<PinnedFactoryTemplate> {
  const pinned = pinTemplate(template);
  const gitCommonDir = await resolveGitCommonDir(cwd);
  await writeJsonAtomic(pendingTemplatePath(gitCommonDir, cwd), pinned);
  return pinned;
}

export async function loadPendingFactoryTemplate(
  cwd: string,
): Promise<PinnedFactoryTemplate | null> {
  const gitCommonDir = await resolveGitCommonDir(cwd);
  return readPinned(pendingTemplatePath(gitCommonDir, cwd));
}

/**
 * Atomically reserves the one template intended for the next Factory start in
 * this workspace. A second start sees no pending template while the first is
 * forming, so it cannot inherit that template by accident.
 */
export async function claimPendingFactoryTemplate(
  cwd: string,
): Promise<PendingFactoryTemplateClaim | null> {
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const pendingPath = pendingTemplatePath(gitCommonDir, cwd);
  const claimPath = `${pendingPath}.${randomBytes(8).toString("hex")}.claim`;
  try {
    await rename(pendingPath, claimPath);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }

  let pinned: PinnedFactoryTemplate;
  try {
    pinned = await readPinned(claimPath).then((value) => {
      if (!value) {
        throw new FactoryTemplateSnapshotError("Factory template claim disappeared.");
      }
      return value;
    });
  } catch (error) {
    await restoreClaim(claimPath, pendingPath);
    throw error;
  }

  return {
    pinned,
    async commit() {
      try {
        await unlink(claimPath);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    },
    async rollback() {
      await restoreClaim(claimPath, pendingPath);
    },
  };
}

export async function writeFactoryTemplateSnapshot(input: {
  gitCommonDir: string;
  factoryId: string;
  template: FactoryTemplateV1;
}): Promise<PinnedFactoryTemplate> {
  const pinned = pinTemplate(input.template);
  await writeJsonAtomic(
    path.join(factoryRoot(input.gitCommonDir, input.factoryId), TEMPLATE_SNAPSHOT_FILE),
    pinned,
  );
  return pinned;
}

export async function loadFactoryTemplateSnapshot(input: {
  gitCommonDir: string;
  factoryId: string;
}): Promise<PinnedFactoryTemplate | null> {
  return readPinned(
    path.join(factoryRoot(input.gitCommonDir, input.factoryId), TEMPLATE_SNAPSHOT_FILE),
  );
}

export function pinTemplate(template: FactoryTemplateV1): PinnedFactoryTemplate {
  const parsed = FactoryTemplateV1Schema.parse(template);
  return {
    schemaVersion: 1,
    digest: `sha256:${templateDigest(parsed)}`,
    template: parsed,
  };
}

function pendingTemplatePath(gitCommonDir: string, cwd: string): string {
  const workspaceKey = createHash("sha256").update(path.resolve(cwd)).digest("hex");
  return path.join(gitCommonDir, "openkals", "pending-templates", `${workspaceKey}.json`);
}

async function restoreClaim(claimPath: string, pendingPath: string): Promise<void> {
  try {
    // link() is exclusive at the destination, unlike rename(), which would
    // silently replace a template prepared after this claim began.
    await link(claimPath, pendingPath);
    await unlink(claimPath);
  } catch (error) {
    if (isNotFound(error)) return;
    if (!isAlreadyExists(error)) throw error;
    // A newer prepare request owns the pending path. Do not overwrite it with
    // the failed start's older template.
    await unlink(claimPath);
  }
}

async function readPinned(filePath: string): Promise<PinnedFactoryTemplate | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    const pinned = PinnedFactoryTemplateSchema.parse(JSON.parse(raw));
    if (pinned.digest !== `sha256:${templateDigest(pinned.template)}`) {
      throw new FactoryTemplateSnapshotError("Factory template snapshot digest does not match.");
    }
    return pinned;
  } catch (error) {
    if (isNotFound(error)) return null;
    if (error instanceof FactoryTemplateSnapshotError) throw error;
    throw new FactoryTemplateSnapshotError("Factory template snapshot is unreadable.");
  }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, filePath);
  const directory = await open(path.dirname(filePath), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "EEXIST"
  );
}
