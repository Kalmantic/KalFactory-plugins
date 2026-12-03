import { execFile } from "node:child_process";
import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { FactoryServiceError } from "./factory-service.server";
import {
  defaultFactoryParentDir,
  initEmptyGitDirectory,
  prepareAgentWorkspace,
  prepareExistingFactoryWorkspace,
  prepareFactoryWorkspace,
  prepareNamedFactoryWorkspace,
  prepareRequirementPrWorkspace,
} from "./factory-prepare.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe("prepareFactoryWorkspace", () => {
  test("creates the exact safe project name and reuses it for the same request", async () => {
    const parentDirectory = await tempDir("factory-exact-");
    const entries: Array<{ id: string; projectRootPath: string; status: string }> = [];
    const created: string[] = [];
    const openkals = {
      workspaces: {
        async create(input: { title: string; source: { kind: "directory"; path: string } }) {
          created.push(input.source.path);
          const entry = { id: "wks_exact", projectRootPath: input.source.path, status: "active" };
          entries.push(entry);
          return entry;
        },
        async list() {
          return { entries };
        },
      },
    };
    const input = {
      openkals,
      parentDirectory,
      name: "health-dashboard",
      requestId: "launch-exact",
    };
    const first = await prepareNamedFactoryWorkspace(input);
    const second = await prepareNamedFactoryWorkspace(input);

    expect(first.cwd).toBe(path.join(parentDirectory, "health-dashboard"));
    expect(second).toEqual(first);
    expect(created).toEqual([first.cwd]);
  });

  test("expands a home-relative parent instead of creating a literal tilde folder", async () => {
    const name = `factory-home-${Date.now().toString(36)}`;
    const expected = path.join(homedir(), name);
    directories.push(expected);
    const result = await prepareNamedFactoryWorkspace({
      openkals: {
        workspaces: {
          async create() {
            return { id: "wks_home" };
          },
        },
      },
      parentDirectory: "~",
      name,
      requestId: "launch-home",
    });
    expect(result.cwd).toBe(expected);
  });

  test("rejects unsafe or already-owned project names", async () => {
    const parentDirectory = await tempDir("factory-safe-name-");
    const openkals = {
      workspaces: {
        async create() {
          return { id: "unused" };
        },
      },
    };
    await expect(
      prepareNamedFactoryWorkspace({
        openkals,
        parentDirectory,
        name: "../escape",
        requestId: "launch-escape",
      }),
    ).rejects.toMatchObject({ code: "invalid_project_name" });
    await mkdir(path.join(parentDirectory, "occupied"));
    await expect(
      prepareNamedFactoryWorkspace({
        openkals,
        parentDirectory,
        name: "occupied",
        requestId: "launch-occupied",
      }),
    ).rejects.toMatchObject({ code: "target_exists" });
  });

  test("OPENFACTORY_PARENT overrides the default Factories directory", () => {
    const previous = process.env.OPENFACTORY_PARENT;
    process.env.OPENFACTORY_PARENT = "/tmp/openfactory-parent-override";
    try {
      expect(defaultFactoryParentDir()).toBe(path.resolve("/tmp/openfactory-parent-override"));
    } finally {
      if (previous === undefined) {
        delete process.env.OPENFACTORY_PARENT;
      } else {
        process.env.OPENFACTORY_PARENT = previous;
      }
    }
  });

  test("creates an empty git directory and a workspace from it", async () => {
    const parentDir = await tempDir("factory-parent-");
    const created: Array<{ title: string; path: string }> = [];
    const result = await prepareFactoryWorkspace({
      openkals: {
        workspaces: {
          async create(input) {
            created.push({ title: input.title, path: input.source.path });
            return { id: "wks_factory1" };
          },
        },
      },
      parentDir,
      now: new Date("2026-08-22T17:20:00.000Z"),
      entropy: "ab12",
    });

    expect(result).toEqual({
      workspaceId: "wks_factory1",
      cwd: path.join(parentDir, "factory-20260822-1720-ab12"),
      name: "factory-20260822-1720-ab12",
    });
    expect(created).toEqual([
      {
        title: "factory-20260822-1720-ab12",
        path: result.cwd,
      },
    ]);
    expect(await readdir(result.cwd)).toEqual([".git"]);
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: result.cwd,
    });
    expect(stdout.trim()).toBe("true");
    const head = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd: result.cwd });
    expect(head.stdout.trim()).toMatch(/^[a-f0-9]{40}$/);
  });

  test("stores the Factory name as the workspace title", async () => {
    const parentDir = await tempDir("factory-named-");
    const created: Array<{ title: string; path: string }> = [];
    const result = await prepareFactoryWorkspace({
      openkals: {
        workspaces: {
          async create(input) {
            created.push({ title: input.title, path: input.source.path });
            return { id: "wks_health" };
          },
        },
      },
      parentDir,
      now: new Date("2026-08-22T17:20:00.000Z"),
      entropy: "ab12",
      title: "HealthApp",
    });

    expect(result.name).toBe("HealthApp");
    expect(path.basename(result.cwd)).toBe("factory-20260822-1720-ab12");
    expect(created).toEqual([
      {
        title: "HealthApp",
        path: result.cwd,
      },
    ]);
    expect(await readdir(result.cwd)).toEqual([".git"]);
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: result.cwd,
    });
    expect(stdout.trim()).toBe("true");
  });

  test("refuses a non-empty target", async () => {
    const cwd = await tempDir("factory-occupied-");
    await writeFile(path.join(cwd, "README.md"), "nope\n");
    await expect(initEmptyGitDirectory(cwd)).rejects.toMatchObject({
      name: "FactoryServiceError",
      code: "non_empty_target",
    });
  });

  test("removes the directory when workspace create fails", async () => {
    const parentDir = await tempDir("factory-fail-");
    await expect(
      prepareFactoryWorkspace({
        openkals: {
          workspaces: {
            async create() {
              throw new Error("daemon refused");
            },
          },
        },
        parentDir,
        now: new Date("2026-08-22T17:20:00.000Z"),
        entropy: "dead",
      }),
    ).rejects.toThrow("daemon refused");
    expect(await readdir(parentDir)).toEqual([]);
  });

  test("wraps a claimed occupied path as FactoryServiceError", async () => {
    const parentDir = await tempDir("factory-taken-");
    const name = "factory-20260822-1720-ab12";
    await mkdir(path.join(parentDir, name));
    await writeFile(path.join(parentDir, name, "keep.txt"), "x\n");
    await expect(
      prepareFactoryWorkspace({
        openkals: {
          workspaces: {
            async create() {
              throw new Error("should not create");
            },
          },
        },
        parentDir,
        now: new Date("2026-08-22T17:20:00.000Z"),
        entropy: "ab12",
      }),
    ).rejects.toBeInstanceOf(FactoryServiceError);
    expect(await readdir(path.join(parentDir, name))).toEqual(["keep.txt"]);
  });

  test("reuses the workspace already bound to that directory", async () => {
    const parentDir = await tempDir("factory-reuse-");
    const created: string[] = [];
    const entries: Array<{ id: string; projectRootPath: string; status: string }> = [];
    const openkals = {
      workspaces: {
        async create(input: { title: string; source: { kind: "directory"; path: string } }) {
          created.push(input.source.path);
          const id = `wks_${String(created.length)}`;
          entries.push({ id, projectRootPath: input.source.path, status: "active" });
          return { id };
        },
        async list() {
          return { entries };
        },
      },
    };
    const first = await prepareFactoryWorkspace({
      openkals,
      parentDir,
      now: new Date("2026-08-22T17:20:00.000Z"),
      entropy: "ab12",
    });
    const second = await prepareFactoryWorkspace({
      openkals,
      parentDir,
      now: new Date("2026-08-22T17:20:00.000Z"),
      entropy: "ab12",
    });
    expect(second).toEqual(first);
    expect(created).toEqual([first.cwd]);
  });

  test("opens an existing Git project without creating a blank replacement", async () => {
    const cwd = await tempDir("factory-existing-");
    await execFileAsync("git", ["init", "-b", "main"], { cwd });
    await ensureTestHead(cwd);
    const created: string[] = [];
    const result = await prepareExistingFactoryWorkspace({
      cwd,
      title: "Maintain product",
      openkals: {
        workspaces: {
          async create(input) {
            created.push(input.source.path);
            return { id: "wks_existing" };
          },
        },
      },
    });
    expect(result).toEqual({
      workspaceId: "wks_existing",
      cwd,
      name: "Maintain product",
    });
    expect(created).toEqual([cwd]);
  });

  test("initializes Git when the selected existing folder is empty", async () => {
    const cwd = await tempDir("factory-not-git-");
    const created: Array<{ path: string; projectId: string | undefined }> = [];
    const result = await prepareExistingFactoryWorkspace({
      cwd,
      projectId: "prj_empty",
      openkals: {
        workspaces: {
          async create(input) {
            created.push({ path: input.source.path, projectId: input.source.projectId });
            return { id: "wks_empty" };
          },
        },
      },
    });

    expect(result).toEqual({ workspaceId: "wks_empty", cwd, name: path.basename(cwd) });
    expect(created).toEqual([{ path: cwd, projectId: "prj_empty" }]);
    expect(await readdir(cwd)).toEqual([".git", ".gitignore"]);
    const root = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd });
    expect(await realpath(root.stdout.trim())).toBe(await realpath(cwd));
    const head = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd });
    expect(head.stdout.trim()).toMatch(/^[a-f0-9]{40}$/);
  });

  test("initializes Git in an occupied folder so an existing Factory can continue", async () => {
    const cwd = await tempDir("factory-not-git-occupied-");
    await writeFile(path.join(cwd, "README.md"), "keep me\n");
    await mkdir(path.join(cwd, "node_modules"));
    await writeFile(path.join(cwd, "node_modules", "skip.js"), "ignore\n");
    const created: string[] = [];

    const result = await prepareExistingFactoryWorkspace({
      cwd,
      title: "Old notes",
      openkals: {
        workspaces: {
          async create(input) {
            created.push(input.source.path);
            return { id: "wks_occupied" };
          },
        },
      },
    });
    expect(result).toEqual({
      workspaceId: "wks_occupied",
      cwd,
      name: "Old notes",
    });
    expect(created).toEqual([cwd]);
    const tracked = await execFileAsync("git", ["ls-files"], { cwd });
    expect(tracked.stdout).toContain("README.md");
    expect(tracked.stdout).not.toContain("skip.js");
    const head = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd });
    expect(head.stdout.trim()).toMatch(/^[a-f0-9]{40}$/);
  });

  test("initializes Git in an occupied folder for a requirement PR", async () => {
    const cwd = await tempDir("factory-requirement-pr-");
    await writeFile(path.join(cwd, "README.md"), "keep me\n");
    await mkdir(path.join(cwd, "node_modules"));
    await writeFile(path.join(cwd, "node_modules", "skip.js"), "ignore\n");
    const created: string[] = [];
    const result = await prepareRequirementPrWorkspace({
      cwd,
      title: "Notes",
      openkals: {
        workspaces: {
          async create(input) {
            created.push(input.source.path);
            return { id: "wks_requirement" };
          },
        },
      },
    });
    expect(result).toEqual({ workspaceId: "wks_requirement", cwd, name: "Notes" });
    expect(created).toEqual([cwd]);
    const tracked = await execFileAsync("git", ["ls-files"], { cwd });
    expect(tracked.stdout).toContain("README.md");
    expect(tracked.stdout).not.toContain("skip.js");
    const head = await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd });
    expect(head.stdout.trim()).toMatch(/^[a-f0-9]{40}$/);
  });

  test("opens an occupied folder as an Agent workspace without initializing Git", async () => {
    const cwd = await tempDir("factory-agent-occupied-");
    await writeFile(path.join(cwd, "README.md"), "keep me\n");
    const created: Array<{ path: string; projectId: string | undefined; requestId?: string }> = [];
    const result = await prepareAgentWorkspace({
      cwd,
      projectId: "prj_notes",
      title: "Notes",
      requestId: "agent-open-1",
      openkals: {
        workspaces: {
          async create(input) {
            created.push({
              path: input.source.path,
              projectId: input.source.projectId,
              requestId: input.requestId,
            });
            return { id: "wks_agent" };
          },
        },
      },
    });
    expect(result).toEqual({ workspaceId: "wks_agent", cwd, name: "Notes" });
    expect(created).toEqual([{ path: cwd, projectId: "prj_notes", requestId: "agent-open-1" }]);
    expect(await readdir(cwd)).toEqual(["README.md"]);
  });

  test("reuses the Agent workspace already bound to that folder", async () => {
    const cwd = await tempDir("factory-agent-reuse-");
    await writeFile(path.join(cwd, "app.ts"), "export {}\n");
    let createCalls = 0;
    const result = await prepareAgentWorkspace({
      cwd,
      title: "Notes",
      openkals: {
        workspaces: {
          async create() {
            createCalls += 1;
            return { id: "never" };
          },
          async list() {
            return {
              entries: [{ id: "wks_existing_agent", projectRootPath: cwd, status: "active" }],
            };
          },
        },
      },
    });
    expect(result).toEqual({ workspaceId: "wks_existing_agent", cwd, name: "Notes" });
    expect(createCalls).toBe(0);
  });

  test("opens a nested folder as an Agent workspace without requiring the Git root", async () => {
    const cwd = await tempDir("factory-agent-nested-");
    await execFileAsync("git", ["init", "-b", "main"], { cwd });
    await ensureTestHead(cwd);
    const nested = path.join(cwd, "packages", "app");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, "index.ts"), "export {}\n");
    const created: string[] = [];
    const result = await prepareAgentWorkspace({
      cwd: nested,
      openkals: {
        workspaces: {
          async create(input) {
            created.push(input.source.path);
            return { id: "wks_nested" };
          },
        },
      },
    });
    expect(result).toEqual({
      workspaceId: "wks_nested",
      cwd: nested,
      name: "app",
    });
    expect(created).toEqual([nested]);
    expect(await readdir(nested)).toEqual(["index.ts"]);
  });

  test("rejects a nested folder instead of attaching Factory to its parent repository", async () => {
    const cwd = await tempDir("factory-parent-repo-");
    await execFileAsync("git", ["init", "-b", "main"], { cwd });
    await ensureTestHead(cwd);
    const nested = path.join(cwd, "nested");
    await mkdir(nested);

    await expect(
      prepareExistingFactoryWorkspace({
        cwd: nested,
        openkals: {
          workspaces: {
            async create() {
              return { id: "never" };
            },
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "invalid_execution_target",
      message: "This folder is inside a Git repository. Choose the repository's top-level folder.",
    });
    expect(await readdir(nested)).toEqual([]);
  });
});

async function ensureTestHead(cwd: string): Promise<void> {
  await writeFile(path.join(cwd, "README.md"), "# Test\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    [
      "-c",
      "user.name=Factory Test",
      "-c",
      "user.email=factory@example.test",
      "commit",
      "-m",
      "init",
    ],
    { cwd },
  );
}
