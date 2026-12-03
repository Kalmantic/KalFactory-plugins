import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  OwnedReviewWorkspaceOwnershipSchema,
  type OwnedReviewWorkspaceOwnership,
} from "./owned-review-workspace.shared";

const execFileAsync = promisify(execFile);
type Prepared = {
  workspaceId: string;
  cwd: string;
  name: string;
  ownership: OwnedReviewWorkspaceOwnership;
};
const inFlight = new Map<
  string,
  { fingerprint: string; host: OwnedReviewWorkspaceHost; operation: Promise<Prepared> }
>();

export interface OwnedReviewWorkspaceHost {
  workspaces: {
    create(input: {
      title: string;
      source: { kind: "directory"; path: string; projectId?: string };
      requestId?: string;
    }): Promise<{ id: string; directory?: string | null }>;
    list(options?: { page?: { limit?: number; cursor?: string } }): Promise<{
      entries: Array<{
        id: string;
        projectId?: string;
        workspaceDirectory?: string;
        directory?: string | null;
        status?: string;
        archivingAt?: string | null;
      }>;
      pageInfo?: { hasMore: boolean; nextCursor: string | null };
    }>;
  };
}

export interface PrepareOwnedReviewWorkspaceInput {
  sourceCwd: string;
  requestId: string;
  host: OwnedReviewWorkspaceHost;
  title: string;
  projectId?: string;
  expectedBaseCommit?: string;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return stdout.trim();
}

function keyFor(common: string, requestId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([common, requestId]))
    .digest("hex");
}

function contains(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

async function realDirectory(value: string): Promise<string> {
  const canonical = await realpath(value);
  if (!(await lstat(canonical)).isDirectory()) throw new Error("Expected a directory");
  return canonical;
}

async function ensureChild(parent: string, name: string): Promise<string> {
  const child = path.join(parent, name);
  try {
    await mkdir(child, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(child);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(child)) !== child)
    throw new Error("Unsafe Factory ownership directory");
  return child;
}

async function commonDir(cwd: string): Promise<string> {
  return realDirectory(path.resolve(cwd, await git(cwd, ["rev-parse", "--git-common-dir"])));
}

async function ensureAbsoluteDirectory(directory: string, create: boolean): Promise<string> {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (create) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Unsafe Factory workspace ancestor");
  }
  if ((await realpath(absolute)) !== absolute) throw new Error("Unsafe Factory workspace path");
  return absolute;
}

async function locations(common: string, requestId: string, create: boolean, sourceRoot: string) {
  const key = keyFor(common, requestId);
  const factoryParent = path.resolve(
    process.env.OPENFACTORY_PARENT?.trim() || path.join(os.homedir(), "Factories"),
  );
  if (contains(sourceRoot, factoryParent))
    throw new Error("Factory workspace parent cannot be inside the source checkout");
  await ensureAbsoluteDirectory(factoryParent, create);
  const ownerBase = path.join(factoryParent, "owned-review-workspaces");
  const markerBase = path.join(common, "openfactory-owned-review-workspaces");
  if (create) {
    await ensureChild(factoryParent, "owned-review-workspaces");
    await ensureChild(common, "openfactory-owned-review-workspaces");
  } else {
    for (const dir of [ownerBase, markerBase]) {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(dir)) !== dir)
        throw new Error("Unsafe Factory ownership directory");
    }
  }
  const ownerDir = path.join(ownerBase, key);
  return {
    key,
    ownerDir,
    worktreeRoot: path.join(ownerDir, "tree"),
    markerDir: path.join(markerBase, key),
  };
}

async function markerFile(markerDir: string): Promise<OwnedReviewWorkspaceOwnership> {
  const info = await lstat(markerDir);
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(markerDir)) !== markerDir)
    throw new Error("Unsafe Factory ownership marker directory");
  const file = path.join(markerDir, "ownership.json");
  const fileInfo = await lstat(file);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink())
    throw new Error("Invalid Factory ownership marker");
  return OwnedReviewWorkspaceOwnershipSchema.parse(JSON.parse(await readFile(file, "utf8")));
}

async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const fd = await open(dir, "r");
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

export async function registeredReviewWorkspaceIds(
  host: OwnedReviewWorkspaceHost,
  cwd: string,
  projectId?: string,
): Promise<string[]> {
  return (await registeredReviewWorkspaces(host, cwd, projectId)).map((entry) => entry.id);
}

async function registeredReviewWorkspaces(
  host: OwnedReviewWorkspaceHost,
  cwd: string,
  projectId?: string,
): Promise<Array<{ id: string; projectId?: string }>> {
  const entries: Array<{ id: string; projectId?: string }> = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 10_000; page++) {
    const result = await host.workspaces.list({
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    if (!result.pageInfo || !Array.isArray(result.entries))
      throw new Error("Factory could not verify the complete workspace inventory");
    for (const entry of result.entries) {
      const directory = entry.workspaceDirectory ?? entry.directory;
      if (!directory) throw new Error("Factory could not verify a workspace inventory path");
      const resolved = await realpath(directory).catch(() => null);
      if (resolved !== cwd) continue;
      if (
        !entry.id ||
        entry.status === "archived" ||
        entry.archivingAt ||
        (projectId && entry.projectId !== projectId)
      )
        throw new Error("Factory workspace identity does not match its project");
      entries.push({ id: entry.id, ...(entry.projectId ? { projectId: entry.projectId } : {}) });
    }
    if (!result.pageInfo.hasMore) return entries;
    const next = result.pageInfo.nextCursor;
    if (!next || seen.has(next))
      throw new Error("Factory workspace inventory pagination is invalid");
    seen.add(next);
    cursor = next;
  }
  throw new Error("Factory workspace inventory is too large to verify");
}

/** Resolve a linked child's project from the verified parent registration. */
export async function resolveOwnedReviewWorkspaceProject(input: {
  cwd: string;
  ownership: OwnedReviewWorkspaceOwnership;
  workspaceId: string;
  host: OwnedReviewWorkspaceHost;
}): Promise<string> {
  await verifyOwnedReviewWorkspace({ cwd: input.cwd, ownership: input.ownership });
  const proof = OwnedReviewWorkspaceOwnershipSchema.parse(input.ownership);
  const loc = await locations(proof.gitCommonDir, proof.requestId, false, proof.sourceRepoRoot);
  const lock = path.join(loc.markerDir, "workspace-registration.lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Parent Factory workspace registration needs recovery");
    }
    throw error;
  }
  await syncDirectory(loc.markerDir);
  try {
    const receipt = await registrationReceipt(loc.markerDir);
    if (
      !receipt ||
      !receipt.projectId ||
      receipt.id !== input.workspaceId ||
      receipt.cwd !== proof.worktreeCwd
    ) {
      throw new Error("Parent Factory workspace registration is missing or changed");
    }
    const matches = await registeredReviewWorkspaces(input.host, proof.worktreeCwd);
    const match = matches[0];
    if (
      matches.length !== 1 ||
      !match ||
      match.id !== receipt.id ||
      !match.projectId ||
      receipt.projectId !== match.projectId
    ) {
      throw new Error("Parent Factory project identity is unavailable or ambiguous");
    }
    await verifyOwnedReviewWorkspace({ cwd: input.cwd, ownership: proof });
    return match.projectId;
  } finally {
    await rmdir(lock);
    await syncDirectory(loc.markerDir);
  }
}

async function registrationReceipt(
  markerDir: string,
): Promise<{ id: string; cwd: string; projectId: string | null } | null> {
  const file = path.join(markerDir, "workspace-registration.json");
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("Factory workspace registration is invalid");
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("id" in parsed) ||
    typeof parsed.id !== "string" ||
    !parsed.id ||
    !("cwd" in parsed) ||
    typeof parsed.cwd !== "string" ||
    !("projectId" in parsed) ||
    !(typeof parsed.projectId === "string" || parsed.projectId === null)
  )
    throw new Error("Factory workspace registration is invalid");
  return parsed as { id: string; cwd: string; projectId: string | null };
}

async function saveRegistration(
  markerDir: string,
  receipt: { id: string; cwd: string; projectId: string | null },
): Promise<void> {
  const fd = await open(path.join(markerDir, "workspace-registration.json"), "wx", 0o600);
  try {
    await fd.writeFile(`${JSON.stringify(receipt)}\n`);
    await fd.sync();
  } finally {
    await fd.close();
  }
  await syncDirectory(markerDir);
}

export async function verifyOwnedReviewWorkspace(input: {
  cwd: string;
  ownership: OwnedReviewWorkspaceOwnership;
}): Promise<void> {
  const proof = OwnedReviewWorkspaceOwnershipSchema.parse(input.ownership);
  const expected = await locations(
    proof.gitCommonDir,
    proof.requestId,
    false,
    proof.sourceRepoRoot,
  );
  if (
    proof.worktreeRoot !== expected.worktreeRoot ||
    (await realpath(expected.ownerDir)) !== expected.ownerDir
  )
    throw new Error("Factory worktree location is not owned");
  const stored = await markerFile(expected.markerDir);
  if (JSON.stringify(stored) !== JSON.stringify(proof))
    throw new Error("Factory worktree ownership marker does not match");
  const [source, sourceRoot, root, cwd, actualCwd, common] = await Promise.all([
    realDirectory(proof.sourceCwd),
    realDirectory(proof.sourceRepoRoot),
    realDirectory(proof.worktreeRoot),
    realDirectory(proof.worktreeCwd),
    realDirectory(input.cwd),
    commonDir(proof.worktreeRoot),
  ]);
  if (
    source !== proof.sourceCwd ||
    sourceRoot !== proof.sourceRepoRoot ||
    root !== proof.worktreeRoot ||
    cwd !== proof.worktreeCwd ||
    actualCwd !== cwd ||
    common !== proof.gitCommonDir ||
    (await commonDir(source)) !== common ||
    !contains(sourceRoot, source) ||
    !contains(root, cwd) ||
    contains(sourceRoot, root) ||
    contains(root, sourceRoot) ||
    path.relative(sourceRoot, source) !== path.relative(root, cwd)
  )
    throw new Error("Factory worktree identity does not match");
  const [sourceTop, treeTop, head, branch, listing] = await Promise.all([
    git(source, ["rev-parse", "--show-toplevel"]),
    git(root, ["rev-parse", "--show-toplevel"]),
    git(root, ["rev-parse", "HEAD"]),
    git(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(source, ["worktree", "list", "--porcelain", "-z"]),
  ]);
  if (
    (await realpath(sourceTop)) !== sourceRoot ||
    (await realpath(treeTop)) !== root ||
    head !== proof.baseCommit ||
    branch !== "HEAD" ||
    !listing.split("\0").includes(`worktree ${root}`)
  )
    throw new Error("Factory worktree registration or pinned base changed");
}

export function prepareOwnedReviewWorkspace(
  input: PrepareOwnedReviewWorkspaceInput,
): Promise<Prepared> {
  return prepareOwnedReviewWorkspaceInternal(input);
}

/** Create a linked review from the exact previously promoted local branch. */
export async function prepareOwnedReviewWorkspaceFromPromotion(input: {
  parentCwd: string;
  parentOwnership: OwnedReviewWorkspaceOwnership;
  promotion: { branch: string; commit: string };
  requestId: string;
  host: OwnedReviewWorkspaceHost;
  title: string;
  projectId?: string;
}): Promise<Prepared> {
  await verifyOwnedReviewWorkspace({ cwd: input.parentCwd, ownership: input.parentOwnership });
  await verifyDirectPromotion(input.parentCwd, input.promotion);
  const result = await prepareOwnedReviewWorkspaceInternal(
    {
      sourceCwd: input.parentCwd,
      requestId: input.requestId,
      host: input.host,
      title: input.title,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
    input.promotion.commit,
  );
  await verifyOwnedReviewWorkspace({ cwd: input.parentCwd, ownership: input.parentOwnership });
  await verifyDirectPromotion(input.parentCwd, input.promotion);
  if (result.ownership.baseCommit !== input.promotion.commit) {
    throw new Error("Linked review workspace is not based on the promoted commit");
  }
  return result;
}

export async function verifyDirectPromotion(
  cwd: string,
  promotion: { branch: string; commit: string },
): Promise<void> {
  if (!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(promotion.commit)) {
    throw new Error("Invalid promoted commit");
  }
  await git(cwd, ["check-ref-format", "--branch", promotion.branch]);
  const ref = `refs/heads/${promotion.branch}`;
  try {
    await git(cwd, ["symbolic-ref", "--quiet", ref]);
    throw new Error("A linked review requires a direct local branch");
  } catch (error) {
    // Exit 1 means the ref is not symbolic; other failures are ambiguous.
    if ((error as { code?: unknown }).code !== 1) throw error;
  }
  const actual = await git(cwd, ["show-ref", "--verify", "--hash", ref]);
  if (actual !== promotion.commit) throw new Error("The promoted branch has changed");
  await git(cwd, ["cat-file", "-e", `${promotion.commit}^{commit}`]);
}

function prepareOwnedReviewWorkspaceInternal(
  input: PrepareOwnedReviewWorkspaceInput,
  trustedBaseCommit?: string,
): Promise<Prepared> {
  const lock = JSON.stringify([input.sourceCwd, input.requestId]);
  const fingerprint = JSON.stringify([
    input.expectedBaseCommit ?? null,
    trustedBaseCommit ?? null,
    input.projectId ?? null,
    input.title,
  ]);
  const running = inFlight.get(lock);
  if (running) {
    if (running.fingerprint !== fingerprint || running.host !== input.host)
      return Promise.reject(
        new Error("Factory request identity is already being prepared with different inputs"),
      );
    return running.operation;
  }
  const operation = prepare(input, trustedBaseCommit).finally(() => {
    if (inFlight.get(lock)?.operation === operation) inFlight.delete(lock);
  });
  inFlight.set(lock, { fingerprint, host: input.host, operation });
  return operation;
}

async function prepare(
  input: PrepareOwnedReviewWorkspaceInput,
  trustedBaseCommit?: string,
): Promise<Prepared> {
  if (!input.requestId || input.requestId.length > 512)
    throw new Error("A valid Factory request identity is required");
  if (input.expectedBaseCommit && !/^[a-f0-9]{40,64}$/.test(input.expectedBaseCommit))
    throw new Error("Invalid expected Factory base commit");
  const source = await realDirectory(input.sourceCwd);
  const sourceRoot = await realDirectory(await git(source, ["rev-parse", "--show-toplevel"]));
  const common = await commonDir(source);
  const loc = await locations(common, input.requestId, true, sourceRoot);
  const existingMarkerDirectory = await lstat(loc.markerDir).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  // Validate ordinary rejection paths before reserving a persistent identity.
  const initialHead = existingMarkerDirectory
    ? undefined
    : (trustedBaseCommit ??
      (await git(source, ["rev-parse", "--verify", "HEAD^{commit}"])).toLowerCase());
  if (initialHead && input.expectedBaseCommit && input.expectedBaseCommit !== initialHead)
    throw new Error("The source HEAD no longer matches the reviewed base commit");
  let ownership: OwnedReviewWorkspaceOwnership;
  let created = false;
  try {
    await mkdir(loc.markerDir, { mode: 0o700 });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (created) {
    const head =
      initialHead ?? (await git(source, ["rev-parse", "--verify", "HEAD^{commit}"])).toLowerCase();
    if (input.expectedBaseCommit && input.expectedBaseCommit !== head)
      throw new Error("The source HEAD no longer matches the reviewed base commit");
    await mkdir(loc.ownerDir, { mode: 0o700 });
    const hooks = path.join(loc.ownerDir, "hooks");
    await mkdir(hooks, { mode: 0o700 });
    ownership = OwnedReviewWorkspaceOwnershipSchema.parse({
      version: 1,
      kind: "factory_owned_review_worktree",
      sourceCwd: source,
      sourceRepoRoot: sourceRoot,
      worktreeCwd: path.join(loc.worktreeRoot, path.relative(sourceRoot, source)),
      worktreeRoot: loc.worktreeRoot,
      gitCommonDir: common,
      baseCommit: head,
      requestId: input.requestId,
    });
    const file = await open(path.join(loc.markerDir, "ownership.json"), "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(ownership)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await syncDirectory(loc.markerDir);
    await git(source, [
      "-c",
      `core.hooksPath=${hooks}`,
      "worktree",
      "add",
      "--detach",
      loc.worktreeRoot,
      head,
    ]);
  } else {
    ownership = await markerFile(loc.markerDir);
    if (
      ownership.sourceCwd !== source ||
      ownership.sourceRepoRoot !== sourceRoot ||
      ownership.gitCommonDir !== common ||
      ownership.requestId !== input.requestId ||
      (trustedBaseCommit && ownership.baseCommit !== trustedBaseCommit) ||
      (input.expectedBaseCommit && ownership.baseCommit !== input.expectedBaseCommit)
    )
      throw new Error("Factory request identity is already bound to different source data");
  }
  await verifyOwnedReviewWorkspace({ cwd: ownership.worktreeCwd, ownership });
  const name = input.title.trim() || path.basename(source);
  const lock = path.join(loc.markerDir, "workspace-registration.lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Factory workspace registration is already active or needs manual recovery");
    throw error;
  }
  await syncDirectory(loc.markerDir);
  let safeToUnlock = true;
  try {
    let receipt = await registrationReceipt(loc.markerDir);
    if (
      receipt &&
      (receipt.cwd !== ownership.worktreeCwd ||
        !receipt.projectId ||
        (input.projectId !== undefined && receipt.projectId !== input.projectId))
    )
      throw new Error("Factory workspace registration does not match this request");
    let matches = await registeredReviewWorkspaces(
      input.host,
      ownership.worktreeCwd,
      input.projectId,
    );
    if (matches.length > 1)
      throw new Error("Factory found multiple workspaces for its owned checkout");
    if (receipt) {
      if (
        matches.length !== 1 ||
        matches[0]?.id !== receipt.id ||
        matches[0]?.projectId !== receipt.projectId
      )
        throw new Error("The registered Factory workspace is unavailable or changed");
    } else if (matches.length === 1) {
      if (!matches[0]?.projectId)
        throw new Error("Factory workspace project identity is unavailable");
      receipt = { id: matches[0].id, cwd: ownership.worktreeCwd, projectId: matches[0].projectId };
      await saveRegistration(loc.markerDir, receipt);
    } else {
      // A failed request can still have created a workspace. Retain the lock
      // on any uncertain outcome rather than issuing another create.
      safeToUnlock = false;
      const workspace = await input.host.workspaces.create({
        title: name,
        source: {
          kind: "directory",
          path: ownership.worktreeCwd,
          ...(input.projectId ? { projectId: input.projectId } : {}),
        },
        requestId: `owned-review-${loc.key}`,
      });
      if (
        !workspace.id ||
        !workspace.directory ||
        (await realpath(workspace.directory)) !== ownership.worktreeCwd
      )
        throw new Error("Factory host did not confirm the owned workspace directory");
      matches = await registeredReviewWorkspaces(
        input.host,
        ownership.worktreeCwd,
        input.projectId,
      );
      if (matches.length !== 1 || matches[0]?.id !== workspace.id || !matches[0]?.projectId)
        throw new Error("Factory could not confirm the created workspace in its inventory");
      receipt = { id: workspace.id, cwd: ownership.worktreeCwd, projectId: matches[0].projectId };
      await saveRegistration(loc.markerDir, receipt);
      safeToUnlock = true;
    }
    await verifyOwnedReviewWorkspace({ cwd: ownership.worktreeCwd, ownership });
    return { workspaceId: receipt.id, cwd: ownership.worktreeCwd, name, ownership };
  } finally {
    if (safeToUnlock) {
      await rmdir(lock);
      await syncDirectory(loc.markerDir);
    }
  }
}
