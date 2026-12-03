import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createGitArtifactStore } from "../execution/git-artifact.server";
import {
  prepareOwnedReviewWorkspace,
  prepareOwnedReviewWorkspaceFromPromotion,
  resolveOwnedReviewWorkspaceProject,
  verifyOwnedReviewWorkspace,
} from "./owned-review-workspace.server";
import type { OwnedReviewWorkspaceOwnership } from "./owned-review-workspace.shared";

const roots: string[] = [];
const owned: OwnedReviewWorkspaceOwnership[] = [];
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
async function fixture() {
  const source = await realpath(await mkdtemp(path.join(os.tmpdir(), "factory-owned-source-")));
  roots.push(source);
  const factoryParent = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "factory-owned-parent-")),
  );
  roots.push(factoryParent);
  vi.stubEnv("OPENFACTORY_PARENT", factoryParent);
  git(source, "init", "-q");
  git(source, "config", "user.email", "factory@test.invalid");
  git(source, "config", "user.name", "Factory Test");
  await writeFile(path.join(source, "tracked.txt"), "committed\n");
  await writeFile(path.join(source, ".gitignore"), "node_modules/\n");
  git(source, "add", ".");
  git(source, "commit", "-qm", "seed");
  const entries: Array<{ id: string; workspaceDirectory: string; projectId?: string }> = [];
  const host = {
    workspaces: {
      create: vi.fn(async (input: { source: { path: string; projectId?: string } }) => {
        const id = `workspace-${entries.length + 1}`;
        entries.push({
          id,
          workspaceDirectory: input.source.path,
          projectId: input.source.projectId ?? "auto-project",
        });
        return { id, directory: input.source.path };
      }),
      list: vi.fn(
        async (): Promise<{
          entries: typeof entries;
          pageInfo: { hasMore: boolean; nextCursor: string | null };
        }> => ({
          entries: [...entries],
          pageInfo: { hasMore: false, nextCursor: null },
        }),
      ),
    },
  };
  return { source, host, requestId: `request-${path.basename(source)}` };
}
afterEach(async () => {
  for (const proof of owned.splice(0)) {
    try {
      git(proof.sourceCwd, "worktree", "remove", "--force", proof.worktreeRoot);
    } catch {
      /* fixture cleanup */
    }
    await rm(path.dirname(proof.worktreeRoot), { recursive: true, force: true });
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

test("creates a pinned separate worktree and preserves dirty and concurrent source changes across retry", async () => {
  const f = await fixture();
  await writeFile(path.join(f.source, "tracked.txt"), "staged\n");
  git(f.source, "add", "tracked.txt");
  await writeFile(path.join(f.source, "tracked.txt"), "unstaged\n");
  await writeFile(path.join(f.source, "untracked.txt"), "user\n");
  await mkdir(path.join(f.source, "node_modules"));
  await writeFile(path.join(f.source, "node_modules", "dependency"), "ignored\n");
  const head = git(f.source, "rev-parse", "HEAD");
  const index = git(f.source, "write-tree");
  const first = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  owned.push(first.ownership);
  expect(first.cwd).not.toBe(f.source);
  expect(await readFile(path.join(first.cwd, "tracked.txt"), "utf8")).toBe("committed\n");
  await expect(readFile(path.join(first.cwd, "untracked.txt"))).rejects.toThrow();
  await expect(readFile(path.join(first.cwd, "node_modules", "dependency"))).rejects.toThrow();
  await writeFile(path.join(f.source, "tracked.txt"), "concurrent\n");
  await writeFile(path.join(first.cwd, "tracked.txt"), "factory\n");
  const retried = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  expect(retried.ownership).toEqual(first.ownership);
  expect(retried.workspaceId).toBe(first.workspaceId);
  expect(f.host.workspaces.create).toHaveBeenCalledTimes(1);
  await verifyOwnedReviewWorkspace({ cwd: first.cwd, ownership: first.ownership });
  const artifacts = await createGitArtifactStore({ repoRoot: first.cwd });
  const capture = await artifacts.capture({ cwd: first.cwd, revision: "test" });
  await writeFile(path.join(first.cwd, "tracked.txt"), "later owned change\n");
  await artifacts.syncWorkingTree({ cwd: first.cwd, commit: capture.commit });
  expect(await readFile(path.join(first.cwd, "tracked.txt"), "utf8")).toBe("factory\n");
  expect(await readFile(path.join(f.source, "tracked.txt"), "utf8")).toBe("concurrent\n");
  expect(await readFile(path.join(f.source, "untracked.txt"), "utf8")).toBe("user\n");
  expect(git(f.source, "write-tree")).toBe(index);
  expect(git(f.source, "rev-parse", "HEAD")).toBe(head);
});

test("linked reviews use separate worktrees at the exact promoted commit and reject changed or symbolic branches", async () => {
  const f = await fixture();
  const parent = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Parent review",
  });
  owned.push(parent.ownership);
  await writeFile(path.join(parent.cwd, "tracked.txt"), "reviewed parent result\n");
  const artifacts = await createGitArtifactStore({ repoRoot: parent.cwd });
  const capture = await artifacts.capture({ cwd: parent.cwd, revision: "parent" });
  const branch = "pr-42-factory_parent";
  git(parent.cwd, "update-ref", `refs/heads/${branch}`, capture.commit);
  const args = {
    parentCwd: parent.cwd,
    parentOwnership: parent.ownership,
    promotion: { branch, commit: capture.commit },
    requestId: "linked-parent-command-a",
    host: f.host,
    title: "Linked review",
  };
  const child = await prepareOwnedReviewWorkspaceFromPromotion(args);
  owned.unshift(child.ownership);
  expect(child.cwd).not.toBe(parent.cwd);
  expect(child.ownership.baseCommit).toBe(capture.commit);
  expect(await readFile(path.join(child.cwd, "tracked.txt"), "utf8")).toBe(
    "reviewed parent result\n",
  );
  const retry = await prepareOwnedReviewWorkspaceFromPromotion(args);
  expect(retry.workspaceId).toBe(child.workspaceId);
  const sibling = await prepareOwnedReviewWorkspaceFromPromotion({
    ...args,
    requestId: "linked-parent-command-b",
  });
  owned.unshift(sibling.ownership);
  expect(sibling.cwd).not.toBe(child.cwd);
  await writeFile(path.join(child.cwd, "tracked.txt"), "child edit\n");
  expect(await readFile(path.join(sibling.cwd, "tracked.txt"), "utf8")).toBe(
    "reviewed parent result\n",
  );
  expect(await readFile(path.join(f.source, "tracked.txt"), "utf8")).toBe("committed\n");
  git(parent.cwd, "symbolic-ref", "refs/heads/alias", `refs/heads/${branch}`);
  await expect(
    prepareOwnedReviewWorkspaceFromPromotion({
      ...args,
      requestId: "symbolic",
      promotion: { branch: "alias", commit: capture.commit },
    }),
  ).rejects.toThrow(/direct local branch/);
  git(parent.cwd, "update-ref", `refs/heads/${branch}`, parent.ownership.baseCommit);
  await expect(prepareOwnedReviewWorkspaceFromPromotion(args)).rejects.toThrow(
    /promoted branch has changed/,
  );
});

test("resolves a linked review project only from the verified parent workspace registration", async () => {
  const f = await fixture();
  const parent = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
    projectId: "project-1",
  });
  owned.push(parent.ownership);
  const input = {
    cwd: parent.cwd,
    ownership: parent.ownership,
    workspaceId: parent.workspaceId,
    host: f.host,
  };
  await expect(resolveOwnedReviewWorkspaceProject(input)).resolves.toBe("project-1");
  await expect(
    resolveOwnedReviewWorkspaceProject({ ...input, workspaceId: "other" }),
  ).rejects.toThrow(/registration/);
  f.host.workspaces.list.mockResolvedValueOnce({
    entries: [
      { id: parent.workspaceId, workspaceDirectory: parent.cwd, projectId: "other-project" },
    ],
    pageInfo: { hasMore: false, nextCursor: null },
  });
  await expect(resolveOwnedReviewWorkspaceProject(input)).rejects.toThrow(/identity/);
  const key = createHash("sha256")
    .update(JSON.stringify([parent.ownership.gitCommonDir, f.requestId]))
    .digest("hex");
  const marker = path.join(
    parent.ownership.gitCommonDir,
    "openfactory-owned-review-workspaces",
    key,
  );
  const lock = path.join(marker, "workspace-registration.lock");
  await mkdir(lock);
  await expect(resolveOwnedReviewWorkspaceProject(input)).rejects.toThrow(/needs recovery/);
  await rm(lock, { recursive: true });
  await writeFile(
    path.join(marker, "workspace-registration.json"),
    JSON.stringify({ id: parent.workspaceId, cwd: parent.cwd, projectId: null }),
  );
  await expect(resolveOwnedReviewWorkspaceProject(input)).rejects.toThrow(/registration/);
});

test("rejects altered or missing marker and a source-alias cwd", async () => {
  const f = await fixture();
  const result = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  owned.push(result.ownership);
  const key = createHash("sha256")
    .update(JSON.stringify([result.ownership.gitCommonDir, f.requestId]))
    .digest("hex");
  const marker = path.join(
    result.ownership.gitCommonDir,
    "openfactory-owned-review-workspaces",
    key,
    "ownership.json",
  );
  await expect(
    verifyOwnedReviewWorkspace({ cwd: f.source, ownership: result.ownership }),
  ).rejects.toThrow();
  await writeFile(marker, JSON.stringify({ ...result.ownership, baseCommit: "f".repeat(40) }));
  await expect(
    verifyOwnedReviewWorkspace({ cwd: result.cwd, ownership: result.ownership }),
  ).rejects.toThrow();
  await rm(marker);
  await expect(
    verifyOwnedReviewWorkspace({ cwd: result.cwd, ownership: result.ownership }),
  ).rejects.toThrow();
});

test("refuses non-Git source, wrong base and a host that returns another directory", async () => {
  const source = await mkdtemp(path.join(os.tmpdir(), "factory-owned-nongit-"));
  roots.push(source);
  const host = {
    workspaces: {
      create: vi.fn(async () => ({ id: "bad", directory: source })),
      list: vi.fn(async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } })),
    },
  };
  await expect(
    prepareOwnedReviewWorkspace({ sourceCwd: source, requestId: "non-git", host, title: "Review" }),
  ).rejects.toThrow();
  await expect(readFile(path.join(source, ".git"))).rejects.toThrow();
  const f = await fixture();
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
      expectedBaseCommit: "f".repeat(40),
    }),
  ).rejects.toThrow(/base commit/);
  const recovered = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
    expectedBaseCommit: git(f.source, "rev-parse", "HEAD"),
  });
  owned.push(recovered.ownership);
});

test("rejects a host response for the source checkout and blocks ambiguous retry", async () => {
  const f = await fixture();
  const wrongHost = {
    workspaces: {
      create: vi.fn(async () => ({ id: "wrong", directory: f.source })),
      list: f.host.workspaces.list,
    },
  };
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: wrongHost,
      title: "Review",
    }),
  ).rejects.toThrow(/host did not confirm/);
  const common = await realpath(path.join(f.source, ".git"));
  const key = createHash("sha256")
    .update(JSON.stringify([common, f.requestId]))
    .digest("hex");
  owned.push(
    JSON.parse(
      await readFile(
        path.join(common, "openfactory-owned-review-workspaces", key, "ownership.json"),
        "utf8",
      ),
    ),
  );
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
    }),
  ).rejects.toThrow(/manual recovery/);
  expect(f.host.workspaces.create).not.toHaveBeenCalled();
});

test("retains the original pinned commit when the source advances before retry", async () => {
  const f = await fixture();
  const first = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  owned.push(first.ownership);
  await writeFile(path.join(f.source, "tracked.txt"), "new commit\n");
  git(f.source, "commit", "-qam", "advance source");
  const retried = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  expect(retried.ownership.baseCommit).toBe(first.ownership.baseCommit);
  expect(git(retried.cwd, "rev-parse", "HEAD")).toBe(first.ownership.baseCommit);
  expect(await readFile(path.join(f.source, "tracked.txt"), "utf8")).toBe("new commit\n");
});

test("reconciles the persisted workspace through all inventory pages and rejects duplicates", async () => {
  const f = await fixture();
  const first = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  owned.push(first.ownership);
  const entry = { id: first.workspaceId, workspaceDirectory: first.cwd, projectId: "auto-project" };
  f.host.workspaces.list
    .mockResolvedValueOnce({ entries: [], pageInfo: { hasMore: true, nextCursor: "page-2" } })
    .mockResolvedValueOnce({ entries: [entry], pageInfo: { hasMore: false, nextCursor: null } });
  const retry = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  expect(retry.workspaceId).toBe(first.workspaceId);
  expect(f.host.workspaces.create).toHaveBeenCalledTimes(1);
  f.host.workspaces.list.mockResolvedValueOnce({
    entries: [entry, { ...entry, id: "duplicate" }],
    pageInfo: { hasMore: false, nextCursor: null },
  });
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
    }),
  ).rejects.toThrow(/multiple workspaces/);
  expect(f.host.workspaces.create).toHaveBeenCalledTimes(1);
});

test("rejects incomplete or looping workspace inventory pages without creating a workspace", async () => {
  const f = await fixture();
  f.host.workspaces.list.mockResolvedValue({
    entries: [],
    pageInfo: { hasMore: true, nextCursor: "same" },
  });
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
    }),
  ).rejects.toThrow(/pagination/);
  const common = await realpath(path.join(f.source, ".git"));
  const key = createHash("sha256")
    .update(JSON.stringify([common, f.requestId]))
    .digest("hex");
  owned.push(
    JSON.parse(
      await readFile(
        path.join(common, "openfactory-owned-review-workspaces", key, "ownership.json"),
        "utf8",
      ),
    ),
  );
  expect(f.host.workspaces.create).not.toHaveBeenCalled();
});

test("a registration lock left by another process blocks duplicate creation", async () => {
  const f = await fixture();
  const first = await prepareOwnedReviewWorkspace({
    sourceCwd: f.source,
    requestId: f.requestId,
    host: f.host,
    title: "Review",
  });
  owned.push(first.ownership);
  const key = createHash("sha256")
    .update(JSON.stringify([first.ownership.gitCommonDir, f.requestId]))
    .digest("hex");
  const lock = path.join(
    first.ownership.gitCommonDir,
    "openfactory-owned-review-workspaces",
    key,
    "workspace-registration.lock",
  );
  execFileSync(process.execPath, ["-e", "require('fs').mkdirSync(process.argv[1])", lock]);
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
    }),
  ).rejects.toThrow(/manual recovery/);
  expect(f.host.workspaces.create).toHaveBeenCalledTimes(1);
});

test("rejects symlinked ownership directories rather than adopting them", async () => {
  const f = await fixture();
  const common = await realpath(path.join(f.source, ".git"));
  const markerBase = path.join(common, "openfactory-owned-review-workspaces");
  await symlink(f.source, markerBase);
  await expect(
    prepareOwnedReviewWorkspace({
      sourceCwd: f.source,
      requestId: f.requestId,
      host: f.host,
      title: "Review",
    }),
  ).rejects.toThrow(/Unsafe/);
});
