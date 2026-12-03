import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";

const exec = promisify(execFile);
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((cwd) => rm(cwd, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-reload-corruption-"));
  directories.push(cwd);
  await exec("git", ["init"], { cwd });
  await exec(
    "git",
    [
      "-c",
      "user.email=qa@test",
      "-c",
      "user.name=QA",
      "commit",
      "--allow-empty",
      "-m",
      "QA fixture",
    ],
    { cwd },
  );
  return cwd;
}

test("damaged inactive history cannot prevent reload or bypass an active start", async () => {
  const damagedCwd = await repository();
  const original = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
  const created = await original.start({
    cwd: damagedCwd,
    goal: "A local QA app",
    packId: "software-application.v1",
  });
  await original.shutdown();
  const snapshotPath = path.join(
    factoryRoot(await resolveGitCommonDir(damagedCwd), created.factoryId),
    "snapshot.json",
  );
  const damagedBytes = '{"schemaVersion":';
  await writeFile(snapshotPath, damagedBytes);

  const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
  try {
    await runtime.preflight({ cwd: damagedCwd });
    await expect(runtime.reloadGuard()).resolves.toEqual({ ok: true, message: null });
    expect(await readFile(snapshotPath, "utf8")).toBe(damagedBytes);

    const cwd = await repository();
    const pending = runtime.start({
      cwd,
      goal: "A separate local QA app",
      packId: "software-application.v1",
    });
    await expect(runtime.reloadGuard()).resolves.toMatchObject({ ok: false });
    await pending;
    await expect(runtime.reloadGuard()).resolves.toEqual({ ok: true, message: null });
    expect(await readFile(snapshotPath, "utf8")).toBe(damagedBytes);
  } finally {
    await runtime.shutdown();
  }
});
