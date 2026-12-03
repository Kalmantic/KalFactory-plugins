import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { fileLaunchPersistence, type FactoryLaunchCheckpoint } from "./factory-launch.server";

const execFileAsync = promisify(execFile);

test("file launch persistence reloads the fingerprint-keyed checkpoint", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-launch-persistence-"));
  await execFileAsync("git", ["init"], { cwd });
  const checkpoint: FactoryLaunchCheckpoint = {
    schemaVersion: 1,
    requestId: "launch-user-request",
    fingerprint: "a".repeat(64),
    baselineFactoryIds: [],
    factoryId: null,
  };

  await fileLaunchPersistence.save(cwd, checkpoint);

  await expect(fileLaunchPersistence.load(cwd, checkpoint.fingerprint)).resolves.toEqual(
    checkpoint,
  );
});

test("stores proof-bound fingerprints under a stable logical lookup key", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-launch-proof-"));
  await execFileAsync("git", ["init"], { cwd });
  const checkpoint: FactoryLaunchCheckpoint = {
    schemaVersion: 1,
    requestId: "pr",
    logicalKey: "a".repeat(64),
    fingerprint: "b".repeat(64),
    baselineFactoryIds: [],
    factoryId: null,
  };
  await fileLaunchPersistence.save(cwd, checkpoint);
  await expect(fileLaunchPersistence.load(cwd, checkpoint.logicalKey!)).resolves.toEqual(
    checkpoint,
  );
  await expect(fileLaunchPersistence.load(cwd, checkpoint.fingerprint)).resolves.toBeNull();
});

test("a different process holding a launch reservation blocks this process", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-launch-process-lock-"));
  try {
    await execFileAsync("git", ["init"], { cwd });
    const key = "request:cross-process";
    const release = await fileLaunchPersistence.acquireLock!(cwd, key);
    try {
      const id = createHash("sha256").update(key).digest("hex");
      const lock = path.join(cwd, ".git", "openkals", "launches", `${id}.json.lock`);
      const child = spawn(process.execPath, [
        "-e",
        "try { require('fs').mkdirSync(process.argv[1]); process.exit(0); } catch (e) { process.exit(e.code === 'EEXIST' ? 17 : 1); }",
        lock,
      ]);
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", resolve);
      });
      expect(exitCode).toBe(17);
      await expect(fileLaunchPersistence.acquireLock!(cwd, key)).rejects.toMatchObject({
        code: "launch_in_progress",
      });
    } finally {
      await release();
    }
    const releaseAgain = await fileLaunchPersistence.acquireLock!(cwd, key);
    await releaseAgain();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
