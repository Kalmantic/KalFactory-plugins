import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createGitArtifactStore,
  factoryArtifactWorktreesRoot,
} from "./execution/git-artifact.server";
import { prepareLaunchWorkspace } from "./factory-launch.server";
import { resolveFactoryPrProject } from "./factory-prepare-pr.server";
import {
  MAINTENANCE_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  REQUIREMENT_PR_TEMPLATE,
  SOFTWARE_APPLICATION_TEMPLATE,
} from "./templates/catalog.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

// Review runs (Maintenance, Requirement change, PR) work in a Factory-owned
// worktree under $OPENFACTORY_PARENT. Keep it out of the developer's ~/Factories.
beforeEach(async () => {
  vi.stubEnv("OPENFACTORY_PARENT", await tempDir("factory-git-open-parent-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function occupiedGitless(): Promise<string> {
  const cwd = await tempDir("factory-git-open-old-gitless-");
  await writeFile(path.join(cwd, "README.md"), "old app\n");
  await mkdir(path.join(cwd, "node_modules"));
  await writeFile(path.join(cwd, "node_modules", "skip.js"), "ignore\n");
  return cwd;
}

async function occupiedGit(input?: { withHead?: boolean; origin?: string }): Promise<string> {
  const cwd = await tempDir("factory-git-open-old-git-");
  await git(cwd, ["init", "-b", "main"]);
  await writeFile(path.join(cwd, "README.md"), "existing app\n");
  if (input?.origin) {
    await git(cwd, ["remote", "add", "origin", input.origin]);
  }
  if (input?.withHead === false) {
    return cwd;
  }
  await git(cwd, ["add", "README.md"]);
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
  return cwd;
}

function workspaceHost(workspaceId: string, options?: { directory?: string }): openKalsApi {
  const entries: Array<{ id: string; workspaceDirectory: string; projectId: string }> = [];
  return {
    workspaces: {
      async create(input: { source: { path?: string; cwd?: string; projectId?: string } }) {
        const directory = options?.directory ?? input.source.path ?? input.source.cwd ?? "";
        entries.push({
          id: workspaceId,
          workspaceDirectory: directory,
          projectId: input.source.projectId ?? "prj_auto",
        });
        return { id: workspaceId, directory };
      },
      async list() {
        return { entries: [...entries], pageInfo: { hasMore: false, nextCursor: null } };
      },
    },
  } as unknown as openKalsApi;
}

/** A review run leaves the project checkout alone and works in its own worktree. */
async function expectOwnedReviewWorktree(
  prepared: { cwd: string; ownership?: { sourceCwd: string } },
  project: string,
): Promise<void> {
  expect(prepared.ownership?.sourceCwd).toBe(project);
  expect(prepared.cwd).not.toBe(project);
  expect(prepared.cwd.startsWith(`${process.env.OPENFACTORY_PARENT}${path.sep}`)).toBe(true);
  expect(await git(prepared.cwd, ["rev-parse", "HEAD"])).toBe(
    await git(project, ["rev-parse", "HEAD"]),
  );
}

async function expectMakerWorktree(cwd: string): Promise<void> {
  const store = await createGitArtifactStore({ repoRoot: cwd });
  try {
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_open",
      generationId: "station_implementation",
    });
    expect(generation.cwd.startsWith(`${factoryArtifactWorktreesRoot(cwd)}${path.sep}`)).toBe(true);
  } finally {
    await store.disposeFactory("factory_git_open");
  }
}

describe("Old Factory, New Factory, and New PR start whether Git is already open", () => {
  test("Old Factory continues a gitless occupied folder and spins Maker", async () => {
    const cwd = await occupiedGitless();
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "old-gitless",
        title: "Old notes",
        goal: "Continue the old app",
        project: { kind: "existing", cwd },
        template: MAINTENANCE_TEMPLATE,
      },
      workspaceHost("wks_old_gitless"),
      {},
    );

    expect(prepared).toMatchObject({ workspaceId: "wks_old_gitless", name: "Old notes" });
    expect(await git(cwd, ["ls-files"])).toContain("README.md");
    expect(await git(cwd, ["ls-files"])).not.toContain("skip.js");
    expect(await git(cwd, ["rev-parse", "--verify", "HEAD"])).toMatch(/^[a-f0-9]{40}$/);
    await expectOwnedReviewWorktree(prepared, cwd);
    expect(await readdir(prepared.cwd)).toContain("README.md");
    await expectMakerWorktree(prepared.cwd);
  });

  test("Old Factory continues a Git repo without moving HEAD and spins Maker", async () => {
    const cwd = await occupiedGit();
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "old-git",
        title: "Maintain product",
        goal: "Continue the existing repo",
        project: { kind: "existing", cwd },
        template: MAINTENANCE_TEMPLATE,
      },
      workspaceHost("wks_old_git"),
      {},
    );

    expect(prepared).toMatchObject({ workspaceId: "wks_old_git", name: "Maintain product" });
    expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(head);
    expect(await git(cwd, ["ls-files"])).toContain("README.md");
    await expectOwnedReviewWorktree(prepared, cwd);
    expect(await readdir(prepared.cwd)).toContain("README.md");
    await expectMakerWorktree(prepared.cwd);
  });

  test("Old Factory continues a Git folder that has no HEAD yet", async () => {
    const cwd = await occupiedGit({ withHead: false });
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "old-git-no-head",
        title: "Uncommitted repo",
        goal: "Continue",
        project: { kind: "existing", cwd },
        template: MAINTENANCE_TEMPLATE,
      },
      workspaceHost("wks_old_no_head"),
      {},
    );

    expect(prepared.workspaceId).toBe("wks_old_no_head");
    expect(await git(cwd, ["rev-parse", "--verify", "HEAD"])).toMatch(/^[a-f0-9]{40}$/);
    expect(await readdir(cwd)).toContain("README.md");
    await expectOwnedReviewWorktree(prepared, cwd);
    await expectMakerWorktree(prepared.cwd);
  });

  test("New Factory opens Git on a brand-new empty folder", async () => {
    const parentDirectory = await tempDir("factory-git-open-new-");
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "new-factory",
        title: "HealthApp",
        goal: "Build a tiny app",
        project: { kind: "new", name: "health-app", parentDirectory },
        template: SOFTWARE_APPLICATION_TEMPLATE,
      },
      workspaceHost("wks_new"),
      {},
    );

    expect(prepared.workspaceId).toBe("wks_new");
    expect(prepared.cwd).toBe(path.join(parentDirectory, "health-app"));
    expect(await git(prepared.cwd, ["rev-parse", "--is-inside-work-tree"])).toBe("true");
    expect(await git(prepared.cwd, ["rev-parse", "--verify", "HEAD"])).toMatch(/^[a-f0-9]{40}$/);
    await expectMakerWorktree(prepared.cwd);
  });

  test("New PR requirement on a gitless occupied folder inits Git and spins Maker", async () => {
    const cwd = await occupiedGitless();
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "pr-req-gitless",
        title: "Change · notes",
        goal: "Add GET /health",
        project: { kind: "existing", cwd, projectId: "prj_notes" },
        template: REQUIREMENT_PR_TEMPLATE,
      },
      workspaceHost("wks_req_gitless"),
      {},
    );

    expect(prepared).toMatchObject({ workspaceId: "wks_req_gitless", name: "Change · notes" });
    expect(await git(cwd, ["ls-files"])).toContain("README.md");
    expect(await git(cwd, ["ls-files"])).not.toContain("skip.js");
    expect(await git(cwd, ["rev-parse", "--verify", "HEAD"])).toMatch(/^[a-f0-9]{40}$/);
    await expectOwnedReviewWorktree(prepared, cwd);
    expect(await readdir(prepared.cwd)).toContain("README.md");
    await expectMakerWorktree(prepared.cwd);
  });

  test("New PR requirement on a Git repo keeps HEAD and spins Maker", async () => {
    const cwd = await occupiedGit();
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    const prepared = await prepareLaunchWorkspace(
      {
        requestId: "pr-req-git",
        title: "Change · app",
        goal: "Add GET /health",
        project: { kind: "existing", cwd, projectId: "prj_app" },
        template: REQUIREMENT_PR_TEMPLATE,
      },
      workspaceHost("wks_req_git"),
      {},
    );

    expect(prepared).toMatchObject({ workspaceId: "wks_req_git", name: "Change · app" });
    expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(head);
    await expectOwnedReviewWorktree(prepared, cwd);
    expect(await readdir(prepared.cwd)).toContain("README.md");
    await expectMakerWorktree(prepared.cwd);
  });

  // A PR run starts only from the head the planning conversation verified.
  test("New PR GitHub checkout waits for the reviewed PR head and keeps HEAD", async () => {
    const cwd = await occupiedGit({ origin: "git@github.com:acme/app.git" });
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    await expect(
      prepareLaunchWorkspace(
        {
          requestId: "pr-github",
          title: "PR #12 · app",
          goal: "https://github.com/acme/app/pull/12\n\nReview locally",
          project: {
            kind: "pull_request",
            cwd,
            projectId: "prj_app",
            pullRequest: {
              number: 12,
              title: "Add GET /version",
              url: "https://github.com/acme/app/pull/12",
            },
          },
          template: PULL_REQUEST_TEMPLATE,
        },
        workspaceHost("wks_pr12"),
        {},
      ),
    ).rejects.toMatchObject({ code: "intake_pr_review_required" });
    expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(head);
    expect(await git(cwd, ["worktree", "list", "--porcelain"])).not.toContain("pr-12");
  });

  test("New PR GitHub checkout refuses a folder that is not Git", async () => {
    const cwd = await occupiedGitless();
    await expect(
      resolveFactoryPrProject({ project: { cwd, projectId: "prj_notes" } }),
    ).rejects.toMatchObject({
      code: "project_not_git",
      message: "The selected project is not an available Git repository.",
    });
    expect(await readdir(cwd)).not.toContain(".git");
  });
});
