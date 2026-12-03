import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  deliveredChanges,
  stationChangedFiles,
  stationSkillFiles,
} from "./delivered-changes.server";

const execFileAsync = promisify(execFile);
const AUTHOR = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, env: { ...process.env, ...AUTHOR } });
  return stdout.trim();
}

/** Commits the working tree onto `parent` the way the artifact store captures it. */
async function capture(cwd: string, parent: string, subject: string): Promise<string> {
  await git(cwd, ["add", "-A"]);
  const tree = await git(cwd, ["write-tree"]);
  const commit = await git(cwd, ["commit-tree", tree, "-p", parent, "-m", subject]);
  await git(cwd, ["reset", "-q", "--soft", commit]);
  return commit;
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "delivered-changes-"));
  roots.push(root);
  await git(root, ["init", "-q", "-b", "main"]);
  await writeFile(path.join(root, "README.md"), "before\n");
  await writeFile(path.join(root, "old.txt"), "gone soon\n");
  await git(root, ["add", "-A"]);
  await git(root, ["commit", "-q", "-m", "user work before the run"]);
  return root;
}

describe("deliveredChanges", () => {
  test("lists everything the run changed since its shape capture, across stations and agent commits", async () => {
    const root = await repo();
    const head = await git(root, ["rev-parse", "HEAD"]);
    const shape = await capture(root, head, "factory shape-station_integration");

    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src", "server.mjs"), "export {};\n");
    const architecture = await capture(root, shape, "factory station_architecture-1");

    // The Maker's agent commits part of its own work; the capture holds the rest.
    await writeFile(path.join(root, "README.md"), "after\n");
    await rm(path.join(root, "old.txt"));
    const agent = await capture(root, architecture, "agent: first pass");
    await mkdir(path.join(root, ".openfactory"));
    await writeFile(path.join(root, ".openfactory", "station-goal.station_integration.md"), "g\n");
    await writeFile(path.join(root, "index.html"), "<!doctype html>\n");
    const delivered = await capture(root, agent, "factory station_integration-1");

    const changed = await deliveredChanges(root, delivered);
    expect(changed).toEqual({
      base: shape,
      commit: delivered,
      files: [
        { path: "README.md", status: "modified" },
        { path: "index.html", status: "added" },
        { path: "old.txt", status: "deleted" },
        { path: "src/server.mjs", status: "added" },
      ],
      fileCount: 4,
      contractFiles: [".openfactory/station-goal.station_integration.md"],
    });
  });

  test("claims no list when the run's start is not in reach", async () => {
    const root = await repo();
    const head = await git(root, ["rev-parse", "HEAD"]);
    await writeFile(path.join(root, "index.html"), "x\n");
    const orphan = await capture(root, head, "factory station_integration-1");
    expect(await deliveredChanges(root, orphan)).toBeNull();
    expect(await deliveredChanges(root, "not-a-commit")).toBeNull();
  });
});

describe("stationSkillFiles", () => {
  test("unreadable station captures keep skill changes unknown", async () => {
    expect(
      await stationSkillFiles({
        repoRoot: "/nonexistent",
        captures: [{ stationId: "station_implementation", commit: "a".repeat(40) }],
      }),
    ).toBeNull();
  });

  test("records the skill files each station's capture wrote, and none for a station that wrote none", async () => {
    const root = await repo();
    const head = await git(root, ["rev-parse", "HEAD"]);
    const shape = await capture(root, head, "factory shape-station_implementation");

    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src", "server.mjs"), "export {};\n");
    const architecture = await capture(root, shape, "factory station_architecture-1");

    // The Maker writes a skill, then its agent commits a second one before the capture.
    await mkdir(path.join(root, ".claude", "skills", "run-tests"), { recursive: true });
    await writeFile(path.join(root, ".claude", "skills", "run-tests", "SKILL.md"), "# Run\n");
    const agent = await capture(root, architecture, "agent: skill");
    await mkdir(path.join(root, "tools", "lint"), { recursive: true });
    await writeFile(path.join(root, "tools", "lint", "SKILL.md"), "# Lint\n");
    await writeFile(path.join(root, "index.html"), "<!doctype html>\n");
    const maker = await capture(root, agent, "factory station_implementation-1");

    expect(await stationChangedFiles(root, "station_implementation", maker)).toEqual([
      { path: ".claude/skills/run-tests/SKILL.md", status: "added" },
      { path: "index.html", status: "added" },
      { path: "tools/lint/SKILL.md", status: "added" },
    ]);

    const changed = await deliveredChanges(root, maker);
    const files = await stationSkillFiles({
      repoRoot: root,
      captures: [
        { stationId: "station_architecture", commit: architecture },
        { stationId: "station_implementation", commit: maker },
      ],
      changed,
    });
    expect(files).toEqual([
      {
        path: ".claude/skills/run-tests/SKILL.md",
        status: "added",
        stationId: "station_implementation",
      },
      { path: "tools/lint/SKILL.md", status: "added", stationId: "station_implementation" },
    ]);

    expect(
      await stationSkillFiles({
        repoRoot: root,
        captures: [{ stationId: "station_architecture", commit: architecture }],
      }),
    ).toEqual([]);
  });

  test("keeps a skill file in the run's diff that no station capture names", async () => {
    const files = await stationSkillFiles({
      repoRoot: "/nonexistent",
      captures: [],
      changed: {
        base: "a",
        commit: "b",
        files: [
          { path: ".agents/skills/deploy/run.sh", status: "added" },
          { path: "src/app.ts", status: "modified" },
        ],
        fileCount: 2,
        contractFiles: [],
      },
    });
    expect(files).toEqual([{ path: ".agents/skills/deploy/run.sh", status: "added" }]);
  });
});
