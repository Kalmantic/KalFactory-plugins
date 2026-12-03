import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { prepareOwnedReviewWorkspace } from "../recovery/owned-review-workspace.server";

const execFileAsync = promisify(execFile);

export async function ownedReviewFixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "factory-owned-fixture-")));
  const source = path.join(root, "source");
  const factoryParent = path.join(root, "factories");
  const testHome = path.join(root, "home");
  const testConfig = path.join(root, "config");
  const templates = path.join(root, "git-templates");
  const emptyHooks = path.join(root, "empty-hooks");
  const isolatedEnv: Record<string, string | undefined> = {
    HOME: testHome,
    USERPROFILE: testHome,
    XDG_CONFIG_HOME: testConfig,
    OPENKALS_HOME: path.join(root, "openkals"),
    OPENFACTORY_PARENT: factoryParent,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_SYSTEM: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    GIT_CONFIG: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_AUTHOR_NAME: "Factory Test",
    GIT_AUTHOR_EMAIL: "factory-test@example.invalid",
    GIT_COMMITTER_NAME: "Factory Test",
    GIT_COMMITTER_EMAIL: "factory-test@example.invalid",
    GIT_TEMPLATE_DIR: templates,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_NAMESPACE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  };
  const previousEnv = Object.fromEntries(
    Object.keys(isolatedEnv).map((key) => [key, process.env[key]]),
  );
  for (const [key, value] of Object.entries(isolatedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  let worktreeRoot: string | undefined;
  const cleanup = async () => {
    try {
      if (worktreeRoot)
        await execFileAsync("git", ["worktree", "remove", "--force", worktreeRoot], {
          cwd: source,
        });
      await rm(root, { recursive: true, force: true });
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
  try {
    await Promise.all(
      [source, factoryParent, testHome, testConfig, templates, emptyHooks].map((dir) =>
        mkdir(dir, { recursive: true }),
      ),
    );
    await execFileAsync("git", ["init"], { cwd: source });
    await execFileAsync("git", ["config", "--local", "core.hooksPath", emptyHooks], {
      cwd: source,
    });
    await writeFile(path.join(source, "README.md"), "Preserve the original project.\n");
    await execFileAsync("git", ["add", "README.md"], { cwd: source });
    await execFileAsync(
      "git",
      ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
      { cwd: source },
    );
    const entries: Array<{ id: string; workspaceDirectory: string; projectId: string }> = [];
    const openkals = {
      workspaces: {
        async create(input: { source: { path: string; projectId?: string } }) {
          const id = `workspace-${entries.length + 1}`;
          entries.push({ id, workspaceDirectory: input.source.path, projectId: "project_stop" });
          return { id, directory: input.source.path };
        },
        async list() {
          return { entries, pageInfo: { hasMore: false, nextCursor: null } };
        },
        ref(id: string) {
          return {
            async refresh() {
              return entries.find((entry) => entry.id === id);
            },
          };
        },
      },
      providers: {
        async snapshot() {
          return {
            entries: [
              { provider: "claude", status: "ready", enabled: true, models: [{ id: "opus" }] },
              { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-5.5" }] },
            ],
          };
        },
      },
    } as unknown as openKalsApi;
    const owned = await prepareOwnedReviewWorkspace({
      sourceCwd: source,
      requestId: "stop-owned-review",
      host: openkals,
      title: "Stop test",
      projectId: "project_stop",
    });
    worktreeRoot = owned.ownership.worktreeRoot;
    return { ...owned, openkals, entries, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
