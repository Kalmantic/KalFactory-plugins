import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { SHAPE_WIKI_PAGE_PATHS } from "../factory-wiki-path.shared";
import type { GitArtifactStore } from "../ports.shared";
import { quarantineRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { STATION_CONTRACT_RELATIVES } from "./station-contracts.shared";
import { INTEGRATION_INPUTS_FILE } from "./integration-recovery.server";

const execFileAsync = promisify(execFile);

export class GitArtifactError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GitArtifactError";
    this.code = code;
  }
}

/** Verify identical snapshots on both sides of the captured tree before publishing its ref. */
export async function stableCapturedTree(snapshot: () => Promise<string>): Promise<string> {
  const before = await snapshot();
  const captured = await snapshot();
  const after = await snapshot();
  if (before !== captured || captured !== after) {
    throw new GitArtifactError(
      "unstable_worktree",
      "The Pi writer workspace changed during capture. Its work was retained for manual recovery.",
    );
  }
  return captured;
}

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: "openkals-factory",
  GIT_AUTHOR_EMAIL: "factory@openkals.local",
  GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "openkals-factory",
  GIT_COMMITTER_EMAIL: "factory@openkals.local",
  GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
};

export const FACTORY_BOOTSTRAP_GITIGNORE = `node_modules/
dist/
build/
.next/
.DS_Store
.env
.env.*
coverage/
*.log
`;

const WORKING_TREE_QUARANTINE_KIND = "working_tree_product_files";
const WORKING_TREE_QUARANTINE_MANIFEST = "manifest.v1.json";

interface DivergentProductEntry {
  relativePath: string;
  sourcePath: string;
  type: "regular_file" | "symlink";
  mode: number;
}

interface WorkingTreeQuarantineEntry {
  relativePath: string;
  type: DivergentProductEntry["type"];
  mode: number;
  payloadPath: string;
  displacedPath: string | null;
  size: number | null;
  sha256: string | null;
  status: "planned" | "displaced" | "preserved";
}

interface WorkingTreeQuarantineManifest {
  schemaVersion: 1;
  kind: typeof WORKING_TREE_QUARANTINE_KIND;
  quarantineId: string;
  sourceRoot: string;
  sealedCommit: string;
  sourceIndexTree: string;
  createdAt: string;
  status: "planned" | "partial" | "complete";
  stagedIndex: WorkingTreeQuarantineStagedIndex | null;
  entries: WorkingTreeQuarantineEntry[];
}

interface WorkingTreeQuarantineStagedIndex {
  baseCommit: string;
  format: "git_binary_full_index_patch";
  paths: string[];
  payloadPath: string;
  size: number | null;
  sha256: string | null;
  status: "planned" | "preserved";
}

interface WorkingTreeQuarantineResult {
  initialDivergentPaths: string[];
  sourceIndexTree: string;
  manifestPath: string | null;
}

async function resolveGitRoot(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd });
    const root = stdout.trim();
    return root ? path.resolve(root) : null;
  } catch {
    return null;
  }
}

async function isSymbolicGitRef(cwd: string, ref: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["for-each-ref", "--format=%(symref)", "--count=1", ref],
      { cwd },
    );
    return stdout.trim().length > 0;
  } catch (error) {
    throw gitFailed(error);
  }
}

export async function ensureFactoryGitRepository(cwd: string): Promise<void> {
  const target = await stat(cwd).catch(() => null);
  if (!target?.isDirectory()) {
    throw new GitArtifactError("invalid_execution_target", "Choose an existing project folder.");
  }
  const gitRoot = await resolveGitRoot(cwd);
  if (gitRoot) {
    const [selectedRoot, repositoryRoot] = await Promise.all([realpath(cwd), realpath(gitRoot)]);
    if (selectedRoot !== repositoryRoot) {
      throw new GitArtifactError(
        "invalid_execution_target",
        "This folder is inside a Git repository. Choose the repository's top-level folder.",
      );
    }
    await ensureRepositoryHead(cwd);
    return;
  }
  await execFileAsync("git", ["init", "-b", "main"], { cwd });
  const ignorePath = path.join(cwd, ".gitignore");
  if (!(await stat(ignorePath).catch(() => null))) {
    await writeFile(ignorePath, FACTORY_BOOTSTRAP_GITIGNORE);
  }
  await execFileAsync("git", ["add", "-A"], { cwd });
  await ensureRepositoryHead(cwd);
}

export async function ensureRepositoryHead(cwd: string): Promise<void> {
  try {
    await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd });
  } catch {
    await execFileAsync(
      "git",
      [
        "-c",
        "user.email=factory@openkals.local",
        "-c",
        "user.name=openkals-factory",
        "commit",
        "--allow-empty",
        "-m",
        "factory init",
      ],
      { cwd, env: { ...process.env, ...AUTHOR_ENV } },
    );
  }
}

async function gitPathList(cwd: string, args: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
      cwd,
    });
    return stdout.split("\0").filter(Boolean);
  } catch (error) {
    throw gitFailed(error);
  }
}

async function currentTrackedProductPaths(cwd: string): Promise<string[]> {
  return (await gitPathList(cwd, ["ls-files", "-z"]))
    .filter((relative) => isSealedMakerProductTreeEntry(relative))
    .sort();
}

async function sealedProductPaths(cwd: string, commit: string): Promise<string[]> {
  return (await gitPathList(cwd, ["ls-tree", "-r", "--name-only", "-z", commit]))
    .filter((relative) => isSealedMakerProductTreeEntry(relative))
    .sort();
}

async function divergentProductPaths(cwd: string, commit: string): Promise<string[]> {
  const [working, staged, untracked] = await Promise.all([
    gitPathList(cwd, ["diff", "--name-only", "-z", commit, "--"]),
    gitPathList(cwd, ["diff", "--cached", "--name-only", "-z", commit, "--"]),
    gitPathList(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...new Set([...working, ...staged, ...untracked])]
    .filter((relative) => isSealedMakerProductTreeEntry(relative))
    .sort();
}

async function stagedProductPaths(cwd: string, baseCommit: string): Promise<string[]> {
  return (await gitPathList(cwd, ["diff", "--cached", "--name-only", "-z", baseCommit, "--"]))
    .filter((relative) => isSealedMakerProductTreeEntry(relative))
    .sort();
}

async function currentHeadCommit(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd });
    return stdout.trim();
  } catch (error) {
    throw gitFailed(error);
  }
}

async function currentIndexTree(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["write-tree"], { cwd });
    return stdout.trim();
  } catch (error) {
    throw gitFailed(error);
  }
}

async function existingProductEntries(
  cwd: string,
  relativePaths: string[],
): Promise<DivergentProductEntry[]> {
  const sourceRoot = await realpath(cwd);
  const entries: DivergentProductEntry[] = [];
  for (const relativePath of relativePaths) {
    const sourcePath = containedProductPath(sourceRoot, relativePath);
    const info = await lstat(sourcePath).catch((error) => {
      if (isNotFound(error)) return null;
      throw error;
    });
    if (!info) continue;
    await assertSafeProductParents(sourceRoot, sourcePath, relativePath);
    if (!info.isFile() && !info.isSymbolicLink()) {
      throw new GitArtifactError(
        "unsafe_divergent_product",
        `${relativePath} must be a regular file or symbolic link before Factory can preserve it`,
      );
    }
    entries.push({
      relativePath,
      sourcePath,
      type: info.isSymbolicLink() ? "symlink" : "regular_file",
      mode: info.mode & 0o7777,
    });
  }
  return entries;
}

async function quarantineDivergentProductTree(input: {
  cwd: string;
  sealedCommit: string;
}): Promise<WorkingTreeQuarantineResult> {
  const sourceRoot = await realpath(input.cwd);
  const sourceIndexTree = await currentIndexTree(sourceRoot);
  const initialDivergentPaths = await divergentProductPaths(sourceRoot, input.sealedCommit);
  const divergent = await existingProductEntries(sourceRoot, initialDivergentPaths);
  const indexBaseCommit = await currentHeadCommit(sourceRoot);
  const divergentPathSet = new Set(initialDivergentPaths);
  const stagedPaths = (await stagedProductPaths(sourceRoot, indexBaseCommit)).filter((relative) =>
    divergentPathSet.has(relative),
  );
  if (divergent.length === 0 && stagedPaths.length === 0) {
    return { initialDivergentPaths, sourceIndexTree, manifestPath: null };
  }
  const gitCommonDir = await resolveGitCommonDir(sourceRoot);
  const root = await ensureWorkingTreeQuarantineRoot(gitCommonDir);
  const quarantineId = `quarantine_${randomUUID()}`;
  const recoveryRoot = path.join(root, quarantineId);
  const payloadRoot = path.join(recoveryRoot, "payloads");
  await mkdir(recoveryRoot, { mode: 0o700 });
  await mkdir(payloadRoot, { mode: 0o700 });
  await fsyncPath(root);
  const manifestPath = path.join(recoveryRoot, WORKING_TREE_QUARANTINE_MANIFEST);
  const manifest: WorkingTreeQuarantineManifest = {
    schemaVersion: 1,
    kind: WORKING_TREE_QUARANTINE_KIND,
    quarantineId,
    sourceRoot,
    sealedCommit: input.sealedCommit,
    sourceIndexTree,
    createdAt: new Date().toISOString(),
    status: "planned",
    stagedIndex:
      stagedPaths.length > 0
        ? {
            baseCommit: indexBaseCommit,
            format: "git_binary_full_index_patch",
            paths: stagedPaths,
            payloadPath: "payloads/staged-index.patch",
            size: null,
            sha256: null,
            status: "planned",
          }
        : null,
    entries: divergent.map((entry, index) => ({
      relativePath: entry.relativePath,
      type: entry.type,
      mode: entry.mode,
      payloadPath: `payloads/${String(index).padStart(6, "0")}.bin`,
      displacedPath:
        entry.type === "symlink" ? `payloads/${String(index).padStart(6, "0")}.symlink` : null,
      size: null,
      sha256: null,
      status: "planned",
    })),
  };
  await writeWorkingTreeQuarantineManifest(manifestPath, manifest);

  if (manifest.stagedIndex) {
    const stagedPatchPath = path.join(recoveryRoot, manifest.stagedIndex.payloadPath);
    await writeStagedIndexPatch({
      cwd: sourceRoot,
      baseCommit: manifest.stagedIndex.baseCommit,
      paths: manifest.stagedIndex.paths,
      outputPath: stagedPatchPath,
    });
    const digest = await streamedFileDigest(stagedPatchPath);
    manifest.stagedIndex.size = digest.size;
    manifest.stagedIndex.sha256 = digest.sha256;
    manifest.stagedIndex.status = "preserved";
    await fsyncPath(payloadRoot);
    await writeWorkingTreeQuarantineManifest(manifestPath, manifest);
  }
  if ((await currentIndexTree(sourceRoot)) !== sourceIndexTree) {
    throw new GitArtifactError(
      "working_tree_changed_during_sync",
      "Factory stopped before displacement because the staged product index changed",
    );
  }
  console.warn(`Factory preserved divergent product files at ${manifestPath}`);

  for (const [index, source] of divergent.entries()) {
    const entry = manifest.entries[index]!;
    const payloadPath = path.join(recoveryRoot, entry.payloadPath);
    const displacedPath = entry.displacedPath
      ? path.join(recoveryRoot, entry.displacedPath)
      : payloadPath;
    await assertProductEntryStillSafe(sourceRoot, source);
    await rename(source.sourcePath, displacedPath);
    manifest.status = "partial";
    entry.status = "displaced";
    await fsyncPath(payloadRoot);
    await writeWorkingTreeQuarantineManifest(manifestPath, manifest);

    if (source.type === "symlink") {
      const moved = await lstat(displacedPath);
      if (!moved.isSymbolicLink()) {
        throw new GitArtifactError(
          "unsafe_divergent_product",
          `${source.relativePath} changed type while Factory preserved it`,
        );
      }
      const target = await readlink(displacedPath, { encoding: "buffer" });
      await writeFile(payloadPath, target, { flag: "wx", mode: 0o600 });
      await fsyncPath(payloadPath);
    } else {
      const moved = await lstat(payloadPath);
      if (!moved.isFile() || moved.isSymbolicLink() || (moved.mode & 0o7777) !== source.mode) {
        throw new GitArtifactError(
          "unsafe_divergent_product",
          `${source.relativePath} changed type or mode while Factory preserved it`,
        );
      }
      await fsyncPath(payloadPath);
    }
    const digest = await streamedFileDigest(payloadPath);
    entry.size = digest.size;
    entry.sha256 = digest.sha256;
    entry.status = "preserved";
    await fsyncPath(payloadRoot);
    await writeWorkingTreeQuarantineManifest(manifestPath, manifest);
    if (source.type === "symlink") {
      await rm(displacedPath, { force: false });
      await fsyncPath(payloadRoot);
    }
  }
  manifest.status = "complete";
  await writeWorkingTreeQuarantineManifest(manifestPath, manifest);
  return { initialDivergentPaths, sourceIndexTree, manifestPath };
}

async function assertProductEntryStillSafe(
  sourceRoot: string,
  expected: DivergentProductEntry,
): Promise<void> {
  const sourcePath = await safeProductPath(sourceRoot, expected.relativePath);
  const current = await lstat(sourcePath);
  const type = current.isSymbolicLink() ? "symlink" : current.isFile() ? "regular_file" : null;
  if (sourcePath !== expected.sourcePath || type !== expected.type) {
    throw new GitArtifactError(
      "unsafe_divergent_product",
      `${expected.relativePath} changed type while Factory preserved it`,
    );
  }
}

async function safeProductPath(sourceRoot: string, relativePath: string): Promise<string> {
  const target = containedProductPath(sourceRoot, relativePath);
  await assertSafeProductParents(sourceRoot, target, relativePath);
  return target;
}

function containedProductPath(sourceRoot: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes("\0")) {
    throw new GitArtifactError(
      "unsafe_divergent_product",
      "Factory cannot preserve an invalid product path",
    );
  }
  const target = path.resolve(sourceRoot, relativePath);
  if (!target.startsWith(`${sourceRoot}${path.sep}`)) {
    throw new GitArtifactError(
      "unsafe_divergent_product",
      `${relativePath} escapes the Factory product tree`,
    );
  }
  return target;
}

async function assertSafeProductParents(
  sourceRoot: string,
  target: string,
  relativePath: string,
): Promise<void> {
  const parentRelative = path.relative(sourceRoot, path.dirname(target));
  let current = sourceRoot;
  for (const segment of parentRelative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new GitArtifactError(
        "unsafe_divergent_product",
        `${relativePath} has an unsafe parent directory`,
      );
    }
  }
}

async function ensureWorkingTreeQuarantineRoot(gitCommonDir: string): Promise<string> {
  let current = gitCommonDir;
  const desired = quarantineRoot(gitCommonDir);
  for (const segment of path.relative(gitCommonDir, desired).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      await mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (!isAlreadyExists(error)) {
        throw error;
      }
    }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new GitArtifactError(
        "unsafe_quarantine_root",
        `${current} must be a real directory before Factory can preserve product files`,
      );
    }
  }
  current = path.join(current, "working-tree");
  try {
    await mkdir(current, { mode: 0o700 });
  } catch (error) {
    if (!isAlreadyExists(error)) {
      throw error;
    }
  }
  const info = await lstat(current);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new GitArtifactError(
      "unsafe_quarantine_root",
      `${current} must be a real directory before Factory can preserve product files`,
    );
  }
  return current;
}

async function writeWorkingTreeQuarantineManifest(
  manifestPath: string,
  manifest: WorkingTreeQuarantineManifest,
): Promise<void> {
  const temporary = path.join(
    path.dirname(manifestPath),
    `.${WORKING_TREE_QUARANTINE_MANIFEST}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, `${JSON.stringify(manifest)}\n`, { flag: "wx", mode: 0o600 });
    await fsyncPath(temporary);
    await rename(temporary, manifestPath);
    await fsyncPath(path.dirname(manifestPath));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeStagedIndexPatch(input: {
  cwd: string;
  baseCommit: string;
  paths: string[];
  outputPath: string;
}): Promise<void> {
  const output = await open(input.outputPath, "wx", 0o600);
  try {
    for (const relativePath of input.paths) {
      await appendStagedPathPatch({
        cwd: input.cwd,
        baseCommit: input.baseCommit,
        relativePath,
        outputFd: output.fd,
      });
    }
    await output.sync();
  } finally {
    await output.close();
  }
  const patch = await stat(input.outputPath);
  if (!patch.isFile() || patch.size === 0) {
    throw new GitArtifactError(
      "git_failed",
      "Factory could not preserve the staged product index as a recovery patch",
    );
  }
}

async function appendStagedPathPatch(input: {
  cwd: string;
  baseCommit: string;
  relativePath: string;
  outputFd: number;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "--literal-pathspecs",
        "diff",
        "--cached",
        "--binary",
        "--full-index",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        input.baseCommit,
        "--",
        input.relativePath,
      ],
      { cwd: input.cwd, stdio: ["ignore", input.outputFd, "pipe"] },
    );
    let stderr = "";
    const errorStream = child.stderr;
    if (!errorStream) {
      reject(new GitArtifactError("git_failed", "git diff did not provide an error stream"));
      return;
    }
    errorStream.setEncoding("utf8");
    errorStream.on("data", (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk.slice(0, 16_384 - stderr.length);
    });
    child.once("error", (error) => reject(gitFailed(error)));
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new GitArtifactError(
          "git_failed",
          stderr.trim() ||
            `git diff stopped with ${signal ? `signal ${signal}` : `exit code ${String(code)}`}`,
        ),
      );
    });
  });
}

async function streamedFileDigest(file: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += bytes.byteLength;
    hash.update(bytes);
  }
  return { size, sha256: hash.digest("hex") };
}

async function restoreProductTree(cwd: string, commit: string): Promise<void> {
  const paths = [
    ...new Set([
      ...(await currentTrackedProductPaths(cwd)),
      ...(await sealedProductPaths(cwd, commit)),
    ]),
  ].sort();
  if (paths.length === 0) return;
  const pathspecRoot = await mkdtemp(path.join(os.tmpdir(), "factory-pathspec-"));
  const pathspec = path.join(pathspecRoot, "paths");
  const handle = await open(pathspec, "wx", 0o600);
  try {
    for (const relative of paths) {
      await handle.write(Buffer.from(`${relative}\0`));
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await execFileAsync(
      "git",
      [
        "--literal-pathspecs",
        "restore",
        "--source",
        commit,
        "--staged",
        "--worktree",
        `--pathspec-from-file=${pathspec}`,
        "--pathspec-file-nul",
      ],
      { cwd },
    );
  } catch (error) {
    throw gitFailed(error);
  } finally {
    await rm(pathspecRoot, { recursive: true, force: true });
  }
}

async function fsyncPath(target: string): Promise<void> {
  const handle = await open(target, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function isAlreadyExists(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "EEXIST");
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

export async function createGitArtifactStore(input: {
  repoRoot: string;
}): Promise<GitArtifactStore> {
  await ensureFactoryGitRepository(input.repoRoot);
  const worktrees = new Map<string, string[]>();
  const worktreeRoot = factoryArtifactWorktreesRoot(input.repoRoot);
  let worktreeRootReady: Promise<void> | null = null;

  function prepareWorktreeRoot(): Promise<void> {
    worktreeRootReady ??= isLinkedGitWorktree(input.repoRoot)
      ? prepareLinkedWorktreeRoot(input.repoRoot, worktreeRoot)
      : Promise.resolve();
    return worktreeRootReady;
  }

  async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
    try {
      const result = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
        cwd,
        env: { ...process.env, ...env },
      });
      return result.stdout.trim();
    } catch (error) {
      throw gitFailed(error);
    }
  }

  async function captureTree(cwd: string): Promise<string> {
    await ensureRepositoryHead(input.repoRoot);
    const indexDir = await mkdtemp(path.join(os.tmpdir(), "factory-index-"));
    const indexFile = path.join(indexDir, "index");
    try {
      await git(cwd, ["read-tree", "HEAD"], { GIT_INDEX_FILE: indexFile });
      await git(cwd, ["add", "-A"], { GIT_INDEX_FILE: indexFile });
      await git(
        cwd,
        ["rm", "-r", "--cached", "--ignore-unmatch", "node_modules", ".playwright-mcp"],
        { GIT_INDEX_FILE: indexFile },
      );
      for (const relative of [
        ...STATION_CONTRACT_RELATIVES,
        ...SHAPE_WIKI_PAGE_PATHS,
        INTEGRATION_INPUTS_FILE,
      ]) {
        if (!existsSync(path.join(cwd, relative))) {
          continue;
        }
        try {
          await git(cwd, ["add", "-f", "--", relative], { GIT_INDEX_FILE: indexFile });
        } catch {
          // Missing or unreadable contract paths stay out of the tree.
        }
      }
      return await git(cwd, ["write-tree"], { GIT_INDEX_FILE: indexFile });
    } finally {
      await rm(indexDir, { recursive: true, force: true });
    }
  }

  function refFor(factoryId: string, revision: string): string {
    return `refs/openkals/factory/${factoryId}/${revision}`;
  }

  return {
    async openGenerationWorktree({ factoryId, generationId, base }) {
      await ensureRepositoryHead(input.repoRoot);
      await prepareWorktreeRoot();
      const cwd = path.join(
        worktreeRoot,
        `factory-gen-${generationId}-${randomBytes(4).toString("hex")}`,
      );
      await mkdir(path.dirname(cwd), { recursive: true });
      const start = base ?? "HEAD";
      await git(input.repoRoot, ["worktree", "add", "--detach", cwd, start]);
      const list = worktrees.get(factoryId) ?? [];
      list.push(cwd);
      worktrees.set(factoryId, list);
      return { cwd };
    },

    async capture({ cwd, revision, factoryId, writeScopes, verifyStable }) {
      const trustedParent = verifyStable ? await git(cwd, ["rev-parse", "HEAD"]) : undefined;
      if (writeScopes && writeScopes.length > 0) {
        const changed = (await git(cwd, ["diff", "--name-only", "HEAD"]))
          .split("\n")
          .filter(Boolean);
        const untracked = (await git(cwd, ["ls-files", "--others", "--exclude-standard"]))
          .split("\n")
          .filter(Boolean);
        for (const file of [...changed, ...untracked]) {
          if (!isProductTreeEntry(file)) {
            continue;
          }
          if (!inScopes(file, writeScopes)) {
            throw new GitArtifactError(
              "out_of_scope",
              `${file} is outside the generation write scopes`,
            );
          }
        }
      }
      const digest = verifyStable
        ? await stableCapturedTree(() => captureTree(cwd))
        : await captureTree(cwd);
      const parent = await git(cwd, ["rev-parse", "HEAD"]);
      if (trustedParent && parent !== trustedParent)
        throw new GitArtifactError(
          "unstable_worktree",
          "The Pi writer base changed during capture. Its work was retained for manual recovery.",
        );
      if (verifyStable && writeScopes?.length) {
        const capturedPaths = await gitPathList(cwd, [
          "diff",
          "--no-renames",
          "--name-only",
          "-z",
          parent,
          digest,
          "--",
        ]);
        const outside = capturedPaths.find(
          (file) => isProductTreeEntry(file) && !inScopes(file, writeScopes),
        );
        if (outside)
          throw new GitArtifactError(
            "out_of_scope",
            `${outside} is outside the generation write scopes`,
          );
      }
      const commit = await git(
        cwd,
        ["commit-tree", digest, "-p", parent, "-m", `factory ${revision}`],
        AUTHOR_ENV,
      );
      if (factoryId) {
        await git(cwd, ["update-ref", refFor(factoryId, revision), commit]);
      }
      return { commit, digest };
    },

    async promote({ commit, branch, expectedOld }) {
      const ref = branch.startsWith("refs/") ? branch : `refs/heads/${branch}`;
      if (expectedOld === undefined) {
        await git(input.repoRoot, ["update-ref", ref, commit]);
        return;
      }
      if (expectedOld === null) {
        try {
          await git(input.repoRoot, [
            "update-ref",
            "--no-deref",
            ref,
            commit,
            "0000000000000000000000000000000000000000",
          ]);
          return;
        } catch {
          if (await isSymbolicGitRef(input.repoRoot, ref)) {
            throw new GitArtifactError(
              "conflicting_promotion",
              "A symbolic ref cannot satisfy an exact Factory promotion replay",
            );
          }
          try {
            await git(input.repoRoot, ["update-ref", "--no-deref", ref, commit, commit]);
            return;
          } catch (error) {
            throw new GitArtifactError(
              "conflicting_promotion",
              error instanceof Error ? error.message : "Ref changed after capture",
            );
          }
        }
      }
      try {
        await git(input.repoRoot, ["update-ref", ref, commit, expectedOld]);
      } catch (error) {
        throw new GitArtifactError(
          "conflicting_promotion",
          error instanceof Error ? error.message : "Ref changed after capture",
        );
      }
    },

    async openCheckerWorktree({ commit }) {
      await prepareWorktreeRoot();
      const cwd = path.join(worktreeRoot, `factory-check-${randomBytes(4).toString("hex")}`);
      await mkdir(path.dirname(cwd), { recursive: true });
      await git(input.repoRoot, ["worktree", "add", "--detach", cwd, commit]);
      const list = worktrees.get("*") ?? [];
      list.push(cwd);
      worktrees.set("*", list);
      return { cwd };
    },

    async verifyUnchanged({ cwd, digest }) {
      const current = await captureTree(cwd);
      if (current === digest) {
        return { unchanged: true };
      }
      const before = await productTreeSignature(cwd, digest);
      const after = await productTreeSignature(cwd, current);
      return { unchanged: before.length > 0 && before === after };
    },

    async verifyFinalCheckerUnchanged({ cwd, digest }) {
      const current = await captureTree(cwd);
      if (current === digest) {
        return { unchanged: true };
      }
      const before = await finalCheckerTreeSignature(cwd, digest);
      const after = await finalCheckerTreeSignature(cwd, current);
      return { unchanged: before.length > 0 && before === after };
    },

    async verifyWriterOutputUnchanged({ cwd, digest }) {
      const current = await captureTree(cwd);
      if (current === digest) {
        return { unchanged: true };
      }
      const before = await writerOutputTreeSignature(cwd, digest);
      const after = await writerOutputTreeSignature(cwd, current);
      return { unchanged: before.length > 0 && before === after };
    },

    async applyCommits({ cwd, commits }) {
      for (const commit of commits) {
        try {
          await git(cwd, ["cherry-pick", "--allow-empty", "--keep-redundant-commits", commit], {
            ...AUTHOR_ENV,
            GIT_EDITOR: "true",
          });
        } catch (error) {
          try {
            await git(cwd, ["cherry-pick", "--abort"]);
          } catch {
            // already clean or not in a cherry-pick
          }
          throw new GitArtifactError(
            "merge_conflict",
            error instanceof Error ? error.message : `Could not apply ${commit}`,
          );
        }
      }
    },

    async syncWorkingTree({ cwd, commit }) {
      const quarantine = await quarantineDivergentProductTree({ cwd, sealedCommit: commit });
      const rescannedDivergentPaths = await divergentProductPaths(cwd, commit);
      const initialDivergentPaths = new Set(quarantine.initialDivergentPaths);
      const newlyDivergent = [
        ...new Set([
          ...rescannedDivergentPaths.filter((relative) => !initialDivergentPaths.has(relative)),
          ...(await existingProductEntries(cwd, rescannedDivergentPaths)).map(
            (entry) => entry.relativePath,
          ),
        ]),
      ].sort();
      if (newlyDivergent.length > 0) {
        throw new GitArtifactError(
          "working_tree_changed_during_sync",
          `Factory stopped before restore because product paths changed: ${newlyDivergent.join(
            ", ",
          )}`,
        );
      }
      if ((await currentIndexTree(cwd)) !== quarantine.sourceIndexTree) {
        throw new GitArtifactError(
          "working_tree_changed_during_sync",
          "Factory stopped before restore because the staged product index changed",
        );
      }
      await restoreProductTree(cwd, commit);
      const remaining = await divergentProductPaths(cwd, commit);
      if (remaining.length > 0) {
        throw new GitArtifactError(
          "working_tree_sync_incomplete",
          `Factory could not restore the sealed product tree; remaining paths: ${remaining.join(", ")}`,
        );
      }
    },

    async listCaptures(factoryId) {
      let refs = "";
      try {
        refs = await git(input.repoRoot, [
          "for-each-ref",
          "--format=%(refname) %(objectname)",
          `refs/openkals/factory/${factoryId}`,
        ]);
      } catch {
        return [];
      }
      const captures: Array<{ revision: string; commit: string }> = [];
      for (const line of refs.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const splitAt = trimmed.lastIndexOf(" ");
        if (splitAt <= 0) {
          continue;
        }
        const ref = trimmed.slice(0, splitAt);
        const commit = trimmed.slice(splitAt + 1);
        const revision = ref.split("/").pop();
        if (!revision || commit.length === 0) {
          continue;
        }
        captures.push({ revision, commit });
      }
      return captures;
    },

    async disposeFactory(factoryId) {
      const paths = [...(worktrees.get(factoryId) ?? []), ...(worktrees.get("*") ?? [])];
      for (const worktree of paths) {
        try {
          await git(input.repoRoot, ["worktree", "remove", "--force", worktree]);
        } catch {
          await rm(worktree, { recursive: true, force: true });
        }
      }
      worktrees.delete(factoryId);
      worktrees.delete("*");
    },
  };
}

export function factoryArtifactWorktreesRoot(repoRoot: string): string {
  return isLinkedGitWorktree(repoRoot)
    ? path.join(repoRoot, ".openfactory", "worktrees")
    : path.join(repoRoot, ".git", "openkals-worktrees");
}

function isLinkedGitWorktree(repoRoot: string): boolean {
  try {
    return !statSync(path.join(repoRoot, ".git")).isDirectory();
  } catch {
    return false;
  }
}

async function ensureLinkedWorktreeRootIgnored(repoRoot: string): Promise<void> {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--git-path", "info/exclude"], {
    cwd: repoRoot,
  });
  const excludePath = path.resolve(repoRoot, stdout.trim());
  const pattern = ".openfactory/worktrees/";
  let contents = "";
  try {
    contents = await readFile(excludePath, "utf8");
  } catch {
    // Git permits a missing per-repository exclude file.
  }
  if (contents.split(/\r?\n/).includes(pattern)) {
    return;
  }
  await mkdir(path.dirname(excludePath), { recursive: true });
  const separator = contents.length > 0 && !contents.endsWith("\n") ? "\n" : "";
  await appendFile(excludePath, `${separator}${pattern}\n`, "utf8");
}

async function prepareLinkedWorktreeRoot(repoRoot: string, worktreeRoot: string): Promise<void> {
  await ensureDirectoryIsNotSymlink(path.join(repoRoot, ".openfactory"));
  await ensureDirectoryIsNotSymlink(worktreeRoot);
  await ensureLinkedWorktreeRootIgnored(repoRoot);
}

async function ensureDirectoryIsNotSymlink(directory: string): Promise<void> {
  try {
    await assertRealDirectory(directory);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      try {
        await mkdir(directory);
      } catch (mkdirError) {
        if (
          !mkdirError ||
          typeof mkdirError !== "object" ||
          !("code" in mkdirError) ||
          mkdirError.code !== "EEXIST"
        ) {
          throw mkdirError;
        }
      }
      await assertRealDirectory(directory);
      return;
    }
    throw error;
  }
}

async function assertRealDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new GitArtifactError(
      "unsafe_worktree_root",
      `${directory} must be a real directory before Factory can create an isolated worktree`,
    );
  }
}

export async function discardOutOfScopeWrites(
  cwd: string,
  writeScopes: string[],
): Promise<string[]> {
  if (writeScopes.length === 0) {
    return [];
  }
  const discarded: string[] = [];
  const { stdout: diffOut } = await execFileAsync(
    "git",
    ["-c", "core.quotepath=false", "diff", "--name-only", "HEAD"],
    { cwd },
  );
  const { stdout: untrackedOut } = await execFileAsync(
    "git",
    ["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"],
    { cwd },
  );
  const changed = diffOut.split("\n").filter(Boolean);
  const untracked = untrackedOut.split("\n").filter(Boolean);
  const tracked = changed.filter(
    (file) => isProductTreeEntry(file) && !inScopes(file, writeScopes),
  );
  if (tracked.length > 0) {
    await execFileAsync("git", ["checkout", "--", ...tracked], { cwd });
    discarded.push(...tracked);
  }
  for (const file of untracked) {
    if (!isProductTreeEntry(file) || inScopes(file, writeScopes)) {
      continue;
    }
    await rm(path.join(cwd, file), { recursive: true, force: true });
    discarded.push(file);
  }
  return discarded;
}

function gitFailed(error: unknown): GitArtifactError {
  if (error && typeof error === "object" && "stderr" in error) {
    const stderr = String(error.stderr).trim();
    if (stderr) {
      return new GitArtifactError("git_failed", stderr);
    }
  }
  return new GitArtifactError("git_failed", error instanceof Error ? error.message : String(error));
}

function inScopes(file: string, scopes: string[]): boolean {
  return scopes.some((scope) => {
    const prefix = scope.replace(/\/+$/, "");
    return file === prefix || file.startsWith(`${prefix}/`);
  });
}

export async function writeGitFile(cwd: string, relative: string, contents: string): Promise<void> {
  const full = path.join(cwd, relative);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, contents);
}

export async function productTreeSignature(cwd: string, tree: string): Promise<string> {
  return treeSignature(cwd, tree, isSealedMakerProductTreeEntry);
}

export async function writerOutputTreeSignature(cwd: string, tree: string): Promise<string> {
  return treeSignature(cwd, tree, isWriterOutputTreeEntry);
}

async function finalCheckerTreeSignature(cwd: string, tree: string): Promise<string> {
  return treeSignature(cwd, tree, isFinalCheckerTreeEntry);
}

async function treeSignature(
  cwd: string,
  tree: string,
  includes: (name: string | undefined) => boolean,
): Promise<string> {
  let stdout = "";
  try {
    const result = await execFileAsync("git", ["ls-tree", "-r", tree], { cwd });
    stdout = result.stdout;
  } catch {
    return "";
  }
  const lines = stdout
    .split("\n")
    .filter((line) => includes(line.split("\t")[1]))
    .sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

function isWriterOutputTreeEntry(name: string | undefined): boolean {
  return isProductTreeEntry(name) || (name !== undefined && SHAPE_WIKI_PAGE_PATHS.includes(name));
}

function isFinalCheckerTreeEntry(name: string | undefined): boolean {
  return name !== "docs/verification.md" && isProductTreeEntry(name);
}

const LATE_FACTORY_OWNED_PRODUCT_PATHS = new Set([
  "docs/brief.md",
  "docs/verification.md",
  "docs/handoff.md",
]);

// Factory owns these after the Maker seal, so only sealed equality and sync omit them.
// Writer scopes and final-Checker integrity keep using the strict product predicate below.
function isSealedMakerProductTreeEntry(name: string | undefined): boolean {
  return (
    isProductTreeEntry(name) && name !== undefined && !LATE_FACTORY_OWNED_PRODUCT_PATHS.has(name)
  );
}

function isProductTreeEntry(name: string | undefined): boolean {
  if (!name) {
    return false;
  }
  if (name.startsWith(".openfactory/") || name.startsWith("openwiki/")) {
    return false;
  }
  if (name === "node_modules" || name.startsWith("node_modules/")) {
    return false;
  }
  const playwrightCapture = name.startsWith(".playwright-mcp/");
  const pythonCache = name.startsWith("__pycache__/") || name.includes("/__pycache__/");
  if (playwrightCapture || pythonCache) {
    return false;
  }
  if (name.startsWith("tests/") && name.endsWith(".json")) {
    return false;
  }
  if (name.startsWith("data/") && name.endsWith(".json")) {
    return false;
  }
  return !/\.(sqlite|db|png|jpe?g|webp|gif|pyc)$/i.test(name);
}
