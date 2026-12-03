import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OwnedReviewWorkspaceOwnership } from "./recovery/owned-review-workspace.shared";
import { promisify } from "node:util";
import {
  ensureFactoryGitRepository,
  ensureRepositoryHead,
  FACTORY_BOOTSTRAP_GITIGNORE,
  GitArtifactError,
} from "./execution/git-artifact.server";
import { FactoryServiceError } from "./factory-service.server";

const execFileAsync = promisify(execFile);
const FACTORY_LAUNCH_MARKER = "openfactory-launch-v1";
export const FACTORY_REQUIREMENT_GITIGNORE = FACTORY_BOOTSTRAP_GITIGNORE;

export interface PreparedWorkspaceEntry {
  id: string;
  projectRootPath?: string;
  workspaceDirectory?: string;
  directory?: string | null;
  status?: string;
}

export interface PrepareFactoryHost {
  workspaces: {
    create(input: {
      title: string;
      source: { kind: "directory"; path: string; projectId?: string };
      requestId?: string;
    }): Promise<{ id: string }>;
    list?(): Promise<{ entries: PreparedWorkspaceEntry[] }>;
  };
}

export interface PreparedFactoryWorkspace {
  workspaceId: string;
  cwd: string;
  name: string;
  ownership?: OwnedReviewWorkspaceOwnership;
}

let prepareChain: Promise<unknown> = Promise.resolve();

export function defaultFactoryParentDir(): string {
  const override = process.env.OPENFACTORY_PARENT?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), "Factories");
}

export function factoryDirectoryName(now: Date, entropy: string): string {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  const hour = String(now.getUTCHours()).padStart(2, "0");
  const minute = String(now.getUTCMinutes()).padStart(2, "0");
  return `factory-${year}${month}${day}-${hour}${minute}-${entropy}`;
}

export async function initEmptyGitDirectory(cwd: string): Promise<void> {
  const entries = await readdir(cwd);
  if (entries.length > 0) {
    throw new FactoryServiceError(
      "non_empty_target",
      "Factory needs a new or empty directory. Pick an empty folder or use New Factory.",
    );
  }
  await execFileAsync("git", ["init", "-b", "main"], { cwd });
  await ensureRepositoryHead(cwd);
}

export async function prepareFactoryWorkspace(input: {
  openkals: PrepareFactoryHost;
  parentDir?: string;
  now?: Date;
  entropy?: string;
  title?: string;
}): Promise<PreparedFactoryWorkspace> {
  const run = () => prepareFactoryWorkspaceUnlocked(input);
  const pending = prepareChain.then(run, run);
  prepareChain = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}

export async function prepareExistingFactoryWorkspace(input: {
  openkals: PrepareFactoryHost;
  cwd: string;
  projectId?: string;
  title?: string;
  requestId?: string;
}): Promise<PreparedFactoryWorkspace> {
  const cwd = path.resolve(input.cwd);
  await ensureFactoryGitForExistingFolder(cwd);
  const title = input.title?.trim() || path.basename(cwd);
  const existing = await existingWorkspaceForCwd(input.openkals, cwd);
  if (existing) {
    return { workspaceId: existing.id, cwd, name: title };
  }
  const workspace = await input.openkals.workspaces.create({
    title,
    source: {
      kind: "directory",
      path: cwd,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
  return { workspaceId: workspace.id, cwd, name: title };
}

export async function prepareRequirementPrWorkspace(input: {
  openkals: PrepareFactoryHost;
  cwd: string;
  projectId?: string;
  title?: string;
  requestId?: string;
}): Promise<PreparedFactoryWorkspace> {
  return prepareExistingFactoryWorkspace(input);
}

export async function prepareAgentWorkspace(input: {
  openkals: PrepareFactoryHost;
  cwd: string;
  projectId?: string;
  title?: string;
  requestId?: string;
}): Promise<PreparedFactoryWorkspace> {
  const cwd = path.resolve(input.cwd);
  const target = await stat(cwd).catch(() => null);
  if (!target?.isDirectory()) {
    throw new FactoryServiceError("invalid_execution_target", "Choose an existing project folder.");
  }
  const title = input.title?.trim() || path.basename(cwd);
  const existing = await existingWorkspaceForCwd(input.openkals, cwd);
  if (existing) {
    return { workspaceId: existing.id, cwd, name: title };
  }
  const workspace = await input.openkals.workspaces.create({
    title,
    source: {
      kind: "directory",
      path: cwd,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
  return { workspaceId: workspace.id, cwd, name: title };
}

/** Open Git on an existing project folder (init and a first commit when there is none). */
export async function ensureFactoryGitForExistingFolder(cwd: string): Promise<void> {
  try {
    await ensureFactoryGitRepository(cwd);
  } catch (error) {
    if (error instanceof GitArtifactError) {
      throw new FactoryServiceError(error.code, error.message);
    }
    throw error;
  }
}

export async function prepareNamedFactoryWorkspace(input: {
  openkals: PrepareFactoryHost;
  parentDirectory: string;
  name: string;
  title?: string;
  requestId: string;
}): Promise<PreparedFactoryWorkspace> {
  const parentDirectory = resolveUserDirectory(input.parentDirectory);
  const name = input.name.trim();
  assertSafeDirectoryName(name);
  await mkdir(parentDirectory, { recursive: true });
  const cwd = path.join(parentDirectory, name);
  const marker = path.join(cwd, ".git", "openfactory-launch-request");
  let created = false;
  try {
    await mkdir(cwd);
    created = true;
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    const markerValue = await readFile(marker, "utf8").catch(() => null);
    if (markerValue?.trim() !== FACTORY_LAUNCH_MARKER) {
      throw new FactoryServiceError(
        "target_exists",
        `A directory named ${name} already exists in that location.`,
      );
    }
  }
  try {
    if (created) {
      await initEmptyGitDirectory(cwd);
      await writeFile(marker, `${FACTORY_LAUNCH_MARKER}\n`, "utf8");
    }
    const title = input.title?.trim() || name;
    const existing = await existingWorkspaceForCwd(input.openkals, cwd);
    if (existing) return { workspaceId: existing.id, cwd, name: title };
    const workspace = await input.openkals.workspaces.create({
      title,
      source: { kind: "directory", path: cwd },
      requestId: `${input.requestId}:workspace`,
    });
    return { workspaceId: workspace.id, cwd, name: title };
  } catch (error) {
    if (created) await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}

function resolveUserDirectory(directory: string): string {
  const trimmed = directory.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

async function prepareFactoryWorkspaceUnlocked(input: {
  openkals: PrepareFactoryHost;
  parentDir?: string;
  now?: Date;
  entropy?: string;
  title?: string;
}): Promise<PreparedFactoryWorkspace> {
  const parentDir = input.parentDir ?? defaultFactoryParentDir();
  await mkdir(parentDir, { recursive: true });
  const name = factoryDirectoryName(input.now ?? new Date(), input.entropy ?? randomEntropy());
  const title = input.title?.trim() || name;
  const cwd = path.join(parentDir, name);
  try {
    await mkdir(cwd);
  } catch (error) {
    if (isAlreadyExists(error)) {
      const existing = await existingWorkspaceForCwd(input.openkals, cwd);
      if (existing) {
        return { workspaceId: existing.id, cwd, name: title };
      }
      throw new FactoryServiceError(
        "non_empty_target",
        "Factory needs a new or empty directory. Try New Factory again.",
      );
    }
    throw error;
  }
  try {
    await initEmptyGitDirectory(cwd);
    const existing = await existingWorkspaceForCwd(input.openkals, cwd);
    if (existing) {
      return { workspaceId: existing.id, cwd, name: title };
    }
    const workspace = await input.openkals.workspaces.create({
      title,
      source: { kind: "directory", path: cwd },
    });
    return { workspaceId: workspace.id, cwd, name: title };
  } catch (error) {
    await rm(cwd, { recursive: true, force: true });
    throw error;
  }
}

async function existingWorkspaceForCwd(
  openkals: PrepareFactoryHost,
  cwd: string,
): Promise<{ id: string } | null> {
  if (!openkals.workspaces.list) {
    return null;
  }
  const listed = await openkals.workspaces.list();
  const resolved = path.resolve(cwd);
  const match = listed.entries.find((entry) => {
    if (entry.status === "archived") {
      return false;
    }
    const directory = entry.workspaceDirectory ?? entry.directory ?? entry.projectRootPath;
    return typeof directory === "string" && path.resolve(directory) === resolved;
  });
  return match ? { id: match.id } : null;
}

function randomEntropy(): string {
  return randomBytes(2).toString("hex");
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

function assertSafeDirectoryName(name: string): void {
  if (!name || name === "." || name === ".." || /[\\/]/.test(name) || name.includes("\0")) {
    throw new FactoryServiceError(
      "invalid_project_name",
      "Project name must be one folder name without slashes.",
    );
  }
}
