import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  recoveryTierFor,
  refreshGitRemoteRecovery,
  replicateFactoryRemote,
} from "./git-remote.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-remote-"));
  directories.push(cwd);
  await git(cwd, ["init"]);
  await git(cwd, ["config", "user.email", "factory@test.local"]);
  await git(cwd, ["config", "user.name", "Factory Test"]);
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await git(cwd, ["add", "README.md"]);
  await git(cwd, ["commit", "-m", "init"]);
  return cwd;
}

describe("git-remote.v1", () => {
  test("stays local_only when origin is missing", async () => {
    const cwd = await gitRepo();
    const result = await replicateFactoryRemote({
      cwd,
      factoryId: "factory_remote01",
      sequence: 3,
      snapshot: { factoryId: "factory_remote01", sequence: 3 },
    });
    expect(result.recoveryTier).toBe("local_only");
    expect(await recoveryTierFor(cwd, "factory_remote01", 3)).toBe("local_only");
  });

  test("device_loss_ready only after fetch-verify and only while the receipt covers sequence", async () => {
    const cwd = await gitRepo();
    const remote = await mkdtemp(path.join(tmpdir(), "factory-bare-"));
    directories.push(remote);
    await git(remote, ["init", "--bare"]);
    await git(cwd, ["remote", "add", "origin", remote]);
    const commit = await git(cwd, ["rev-parse", "HEAD"]);
    const snapshot = { factoryId: "factory_remote02", sequence: 4, goal: "Build an app" };
    const result = await replicateFactoryRemote({
      cwd,
      factoryId: "factory_remote02",
      sequence: 4,
      snapshot,
      artifactCommit: commit,
    });
    expect(result.recoveryTier).toBe("device_loss_ready");
    expect(result.receipt?.sequence).toBe(4);
    expect(await recoveryTierFor(cwd, "factory_remote02", 4)).toBe("device_loss_ready");
    expect(await recoveryTierFor(cwd, "factory_remote02", 5)).toBe("local_only");
    const fetched = await git(cwd, ["rev-parse", "refs/openkals/verify/factory_remote02/snapshot"]);
    const local = await git(cwd, ["rev-parse", "refs/openkals/recovery/factory_remote02/snapshot"]);
    expect(fetched).toBe(local);
  });

  test("refresh re-replicates a stale receipt onto the current sequence", async () => {
    const cwd = await gitRepo();
    const remote = await mkdtemp(path.join(tmpdir(), "factory-bare-"));
    directories.push(remote);
    await git(remote, ["init", "--bare"]);
    await git(cwd, ["remote", "add", "origin", remote]);
    const commit = await git(cwd, ["rev-parse", "HEAD"]);
    await replicateFactoryRemote({
      cwd,
      factoryId: "factory_remote03",
      sequence: 4,
      snapshot: { factoryId: "factory_remote03", sequence: 4 },
      artifactCommit: commit,
    });
    expect(await recoveryTierFor(cwd, "factory_remote03", 5)).toBe("local_only");
    expect(
      await refreshGitRemoteRecovery({
        cwd,
        factoryId: "factory_remote03",
        sequence: 5,
        snapshot: { factoryId: "factory_remote03", sequence: 5, goal: "Continue" },
      }),
    ).toBe("device_loss_ready");
    expect(await recoveryTierFor(cwd, "factory_remote03", 5)).toBe("device_loss_ready");
  });
});
