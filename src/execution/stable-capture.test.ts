import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { createGitArtifactStore, stableCapturedTree } from "./git-artifact.server";

test("a stable capture requires matching trees before, during and after capture", async () => {
  const stable = ["tree-a", "tree-a", "tree-a"];
  await expect(stableCapturedTree(async () => stable.shift()!)).resolves.toBe("tree-a");
  for (const values of [
    ["tree-a", "tree-b", "tree-b"],
    ["tree-a", "tree-a", "tree-b"],
  ]) {
    await expect(stableCapturedTree(async () => values.shift()!)).rejects.toMatchObject({
      code: "unstable_worktree",
    });
  }
});

test("a file introduced after the live scope check is rejected from the immutable tree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-pi-scope-race-"));
  const repo = path.join(root, "repo"),
    bin = path.join(root, "bin");
  await mkdir(repo);
  await mkdir(bin);
  await initEmptyGitDirectory(repo);
  await mkdir(path.join(repo, "src"));
  await writeFile(path.join(repo, "src", "allowed.txt"), "allowed\n");
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const wrapper = path.join(bin, "git");
  await writeFile(
    wrapper,
    '#!/bin/sh\nif [ "$3" = "read-tree" ] && [ -n "$GIT_INDEX_FILE" ] && [ ! -e "$FACTORY_CAPTURE_TEST_MARKER" ]; then printf "retained\\n" > "$FACTORY_CAPTURE_TEST_TARGET"; touch "$FACTORY_CAPTURE_TEST_MARKER"; fi\nexec "$FACTORY_CAPTURE_TEST_GIT" "$@"\n',
  );
  await chmod(wrapper, 0o700);
  const previous = {
    path: process.env.PATH,
    marker: process.env.FACTORY_CAPTURE_TEST_MARKER,
    target: process.env.FACTORY_CAPTURE_TEST_TARGET,
    git: process.env.FACTORY_CAPTURE_TEST_GIT,
  };
  process.env.PATH = `${bin}:${previous.path ?? ""}`;
  process.env.FACTORY_CAPTURE_TEST_MARKER = path.join(root, "injected");
  process.env.FACTORY_CAPTURE_TEST_TARGET = path.join(repo, "outside.txt");
  process.env.FACTORY_CAPTURE_TEST_GIT = realGit;
  const store = await createGitArtifactStore({ repoRoot: repo });
  try {
    await expect(
      store.capture({
        cwd: repo,
        factoryId: "factory_race",
        revision: "writer-1",
        writeScopes: ["src"],
        verifyStable: true,
      }),
    ).rejects.toMatchObject({ code: "out_of_scope" });
    expect(await readFile(path.join(repo, "outside.txt"), "utf8")).toBe("retained\n");
    expect(await store.listCaptures("factory_race")).toEqual([]);
  } finally {
    if (previous.path === undefined) delete process.env.PATH;
    else process.env.PATH = previous.path;
    if (previous.marker === undefined) delete process.env.FACTORY_CAPTURE_TEST_MARKER;
    else process.env.FACTORY_CAPTURE_TEST_MARKER = previous.marker;
    if (previous.target === undefined) delete process.env.FACTORY_CAPTURE_TEST_TARGET;
    else process.env.FACTORY_CAPTURE_TEST_TARGET = previous.target;
    if (previous.git === undefined) delete process.env.FACTORY_CAPTURE_TEST_GIT;
    else process.env.FACTORY_CAPTURE_TEST_GIT = previous.git;
    await rm(root, { recursive: true, force: true });
  }
});

test("moving a tracked out-of-scope file into scope preserves and rejects the source deletion", async () => {
  const repo = await mkdtemp(path.join(tmpdir(), "factory-pi-scope-rename-"));
  try {
    await initEmptyGitDirectory(repo);
    await writeFile(path.join(repo, "outside.txt"), "original\n");
    execFileSync("git", ["add", "outside.txt"], { cwd: repo });
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "seed"],
      { cwd: repo },
    );
    await mkdir(path.join(repo, "src"));
    await rename(path.join(repo, "outside.txt"), path.join(repo, "src", "moved.txt"));
    execFileSync("git", ["add", "-A"], { cwd: repo });
    expect(
      execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    ).toBe("src/moved.txt");
    const store = await createGitArtifactStore({ repoRoot: repo });
    await expect(
      store.capture({
        cwd: repo,
        factoryId: "factory_rename",
        revision: "writer-1",
        writeScopes: ["src"],
        verifyStable: true,
      }),
    ).rejects.toMatchObject({ code: "out_of_scope" });
    expect(await readFile(path.join(repo, "src", "moved.txt"), "utf8")).toBe("original\n");
    expect(await store.listCaptures("factory_rename")).toEqual([]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
