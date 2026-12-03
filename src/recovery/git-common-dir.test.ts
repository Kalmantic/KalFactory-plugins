import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { resolveGitCommonDir } from "./git-common-dir.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("resolveGitCommonDir", () => {
  test("uses one service identity through an aliased checkout path", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "factory-git-common-"));
    directories.push(parent);
    const repo = path.join(parent, "repo");
    const alias = path.join(parent, "repo-alias");
    await execFileAsync("git", ["init", repo]);
    await symlink(repo, alias, "dir");

    await expect(resolveGitCommonDir(alias)).resolves.toBe(await resolveGitCommonDir(repo));
  });
});
