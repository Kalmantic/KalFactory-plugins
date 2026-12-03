import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { goalWithLocalPrSize, measureLocalDiff } from "./pull-request-size.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("measureLocalDiff", () => {
  test("is unknown on main with no extra commits", async () => {
    const cwd = await gitRepo();
    expect(await measureLocalDiff(cwd)).toEqual({
      files: 0,
      insertions: 0,
      deletions: 0,
      sizeClass: "unknown",
    });
  });

  test("sizes a feature branch against main", async () => {
    const cwd = await gitRepo();
    await execFileAsync("git", ["checkout", "-b", "feature"], { cwd });
    await writeFile(path.join(cwd, "a.ts"), "one\n");
    await writeFile(path.join(cwd, "b.ts"), "two\nthree\n");
    await execFileAsync("git", ["add", "a.ts", "b.ts"], { cwd });
    await execFileAsync(
      "git",
      ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "feat"],
      { cwd },
    );
    expect(await measureLocalDiff(cwd)).toEqual({
      files: 2,
      insertions: 3,
      deletions: 0,
      sizeClass: "small",
    });
  });
});

describe("goalWithLocalPrSize", () => {
  test("leaves a greenfield goal alone", async () => {
    const cwd = await gitRepo();
    expect(
      await goalWithLocalPrSize({
        packId: "software-application.v1",
        goal: "fairytale todos",
        cwd,
      }),
    ).toBe("fairytale todos");
  });

  test("appends local size when the pack is a pull request", async () => {
    const cwd = await gitRepo();
    expect(
      await goalWithLocalPrSize({
        packId: "pull-request.v1",
        goal: "https://github.com/acme/app/pull/12",
        cwd,
      }),
    ).toBe(
      "https://github.com/acme/app/pull/12\nPR size: unknown. No local diff yet. Stay in the pull request's scope.",
    );
  });
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-pr-size-"));
  directories.push(cwd);
  await execFileAsync("git", ["init", "-b", "main"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}
