import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { FactoryServiceError } from "./factory-service.server";
import {
  listFactoryPrProjects,
  prepareFactoryPrWorkspace,
  resolveFactoryPrProject,
} from "./factory-prepare-pr.server";
import {
  factoryPrWorkspaceTitle,
  githubProjectLabel,
  githubRepoFromRemote,
  listGithubPrProjects,
  parseGitHubPullCheckout,
  pickPrCheckoutWorkspace,
  shortProjectPath,
} from "./factory-prepare-pr.shared";

const execFileAsync = promisify(execFile);
const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitDirectory(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-pr-selected-"));
  tempDirectories.push(cwd);
  await execFileAsync("git", ["init", "-b", "main"], { cwd });
  return cwd;
}

async function linkedWorktree(cwd: string): Promise<string> {
  await execFileAsync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    ],
    { cwd },
  );
  const parent = await mkdtemp(path.join(tmpdir(), "factory-pr-worktree-"));
  tempDirectories.push(parent);
  const target = path.join(parent, "pr");
  await execFileAsync("git", ["worktree", "add", "--detach", target, "HEAD"], { cwd });
  return target;
}

describe("parseGitHubPullCheckout", () => {
  test("reads owner, repo, and number from a pull URL", () => {
    expect(
      parseGitHubPullCheckout("please take https://github.com/Acme/App/pull/12/files"),
    ).toEqual({
      owner: "Acme",
      repo: "App",
      number: 12,
      url: "https://github.com/Acme/App/pull/12",
    });
  });

  test("rejects issues, Linear, and bare PR numbers", () => {
    expect(parseGitHubPullCheckout("https://github.com/acme/app/issues/44")).toBeNull();
    expect(parseGitHubPullCheckout("https://linear.app/kalmantic/issue/KAL-123")).toBeNull();
    expect(parseGitHubPullCheckout("PR #12")).toBeNull();
  });
});

describe("githubRepoFromRemote", () => {
  test("reads https, ssh, and scp remotes", () => {
    expect(githubRepoFromRemote("https://github.com/Acme/App.git")).toEqual({
      owner: "acme",
      repo: "app",
    });
    expect(githubRepoFromRemote("git@github.com:Acme/App.git")).toEqual({
      owner: "acme",
      repo: "app",
    });
    expect(githubRepoFromRemote("ssh://git@github.com/Acme/App.git")).toEqual({
      owner: "acme",
      repo: "app",
    });
  });
});

describe("pickPrCheckoutWorkspace", () => {
  test("prefers the local checkout over a worktree on the same repo", () => {
    const picked = pickPrCheckoutWorkspace(
      [
        {
          id: "wks_tree",
          cwd: "/tmp/pr-12",
          kind: "worktree",
          origin: { owner: "acme", repo: "app" },
        },
        {
          id: "wks_main",
          cwd: "/src/app",
          projectId: "prj_app",
          kind: "local_checkout",
          origin: { owner: "acme", repo: "app" },
        },
      ],
      "Acme",
      "App",
    );
    expect(picked?.id).toBe("wks_main");
  });

  test("skips other remotes and archiving rows", () => {
    expect(
      pickPrCheckoutWorkspace(
        [
          {
            id: "wks_other",
            cwd: "/src/other",
            kind: "local_checkout",
            origin: { owner: "acme", repo: "other" },
          },
          {
            id: "wks_gone",
            cwd: "/src/app",
            kind: "local_checkout",
            archivingAt: "2026-09-04T00:00:00.000Z",
            origin: { owner: "acme", repo: "app" },
          },
        ],
        "acme",
        "app",
      ),
    ).toBeNull();
  });
});

describe("listGithubPrProjects", () => {
  test("keeps one GitHub project per origin and prefers the local folder", () => {
    expect(
      listGithubPrProjects([
        {
          id: "wks_tree",
          cwd: "/tmp/pr-12",
          kind: "worktree",
          origin: { owner: "acme", repo: "app" },
        },
        {
          id: "wks_main",
          cwd: "/src/app",
          projectId: "prj_app",
          kind: "local_checkout",
          origin: { owner: "acme", repo: "app" },
        },
        {
          id: "wks_other",
          cwd: "/src/tools",
          kind: "local_checkout",
          origin: { owner: "acme", repo: "tools" },
        },
        {
          id: "wks_gitlab",
          cwd: "/src/gitlab",
          kind: "local_checkout",
          origin: null,
        },
        {
          id: "wks_gone",
          cwd: "/src/old",
          kind: "local_checkout",
          archivingAt: "2026-09-04T00:00:00.000Z",
          origin: { owner: "acme", repo: "old" },
        },
      ]),
    ).toEqual([
      { cwd: "/src/app", projectId: "prj_app", owner: "acme", repo: "app" },
      { cwd: "/src/tools", owner: "acme", repo: "tools" },
    ]);
  });

  test("is empty when no GitHub folder exists", () => {
    expect(
      listGithubPrProjects([
        {
          id: "wks_local",
          cwd: "/src/notes",
          kind: "directory",
          origin: null,
        },
      ]),
    ).toEqual([]);
  });
});

describe("shortProjectPath", () => {
  test("keeps the last two path segments", () => {
    expect(shortProjectPath("/Users/k/work/Software-Factory-Core")).toBe("work/openKals");
    expect(shortProjectPath("/src/app")).toBe("/src/app");
    expect(githubProjectLabel({ owner: "acme", repo: "app" })).toBe("acme/app");
  });
});

describe("factoryPrWorkspaceTitle", () => {
  test("uses the typed name, else owner/repo#number", () => {
    expect(
      factoryPrWorkspaceTitle({ title: " Login SSO ", owner: "acme", repo: "app", number: 12 }),
    ).toBe("Login SSO");
    expect(factoryPrWorkspaceTitle({ owner: "acme", repo: "app", number: 12 })).toBe("acme/app#12");
  });
});

describe("listFactoryPrProjects", () => {
  test("lists unique GitHub folders from workspace origins", async () => {
    const projects = await listFactoryPrProjects({
      readOriginUrl: async (cwd) =>
        cwd === "/src/app" ? "git@github.com:acme/app.git" : "git@github.com:acme/other.git",
      openkals: {
        workspaces: {
          async list() {
            return {
              entries: [
                {
                  id: "wks_other",
                  projectRootPath: "/src/other",
                  workspaceKind: "local_checkout",
                },
                {
                  id: "wks_main",
                  projectId: "prj_app",
                  projectRootPath: "/src/app",
                  workspaceKind: "local_checkout",
                },
                {
                  id: "wks_pr",
                  projectRootPath: "/src/app",
                  workspaceKind: "worktree",
                },
              ],
            };
          },
          async create() {
            throw new Error("should not create");
          },
        },
      },
    });
    expect(projects).toEqual([
      { cwd: "/src/app", projectId: "prj_app", owner: "acme", repo: "app" },
      { cwd: "/src/other", owner: "acme", repo: "other" },
    ]);
  });
});

describe("prepareFactoryPrWorkspace", () => {
  test("refuses a missing, identical or symlink-alias worktree directory", async () => {
    const cwd = await gitDirectory();
    const aliasParent = await mkdtemp(path.join(tmpdir(), "factory-pr-alias-"));
    tempDirectories.push(aliasParent);
    const alias = path.join(aliasParent, "alias");
    await symlink(cwd, alias);
    for (const directory of [undefined, cwd, alias]) {
      await expect(
        prepareFactoryPrWorkspace({
          project: { projectId: "prj_app", cwd },
          prUrl: "https://github.com/acme/app/pull/12",
          readOriginUrl: async () => "git@github.com:acme/app.git",
          openkals: {
            workspaces: {
              async list() {
                return { entries: [] };
              },
              async create() {
                return { id: "wks_unsafe", directory };
              },
            },
          },
        }),
      ).rejects.toMatchObject({ code: "pr_worktree_missing" });
    }
  });

  test("rejects a checkout from an unrelated Git common directory even at the same commit", async () => {
    const cwd = await gitDirectory();
    await linkedWorktree(cwd);
    const parent = await mkdtemp(path.join(tmpdir(), "factory-pr-clone-"));
    tempDirectories.push(parent);
    const clone = path.join(parent, "clone");
    await execFileAsync("git", ["clone", cwd, clone]);
    await expect(
      prepareFactoryPrWorkspace({
        project: { projectId: "prj_app", cwd },
        prUrl: "https://github.com/acme/app/pull/12",
        readOriginUrl: async () => "git@github.com:acme/app.git",
        openkals: {
          workspaces: {
            async list() {
              return { entries: [] };
            },
            async create() {
              return { id: "wks_other", directory: clone };
            },
          },
        },
      }),
    ).rejects.toMatchObject({ code: "pr_worktree_missing" });
  });
  test("uses and validates the selected project without listing workspaces", async () => {
    const cwd = await gitDirectory();
    const worktree = await linkedWorktree(cwd);
    const created: string[] = [];
    const result = await prepareFactoryPrWorkspace({
      project: { projectId: "prj_app", cwd },
      prUrl: "https://github.com/acme/app/pull/12",
      prNumber: 12,
      entropy: "selected",
      readOriginUrl: async () => "git@github.com:acme/app.git",
      openkals: {
        workspaces: {
          async list() {
            throw new Error("selected PR preparation must not scan workspaces");
          },
          async create(input) {
            created.push(input.source.cwd);
            return { id: "wks_selected", directory: worktree };
          },
        },
      },
    });

    expect(result.workspaceId).toBe("wks_selected");
    expect(created).toEqual([cwd]);
  });

  test("rejects a PR from a different repository than the selected project", async () => {
    const cwd = await gitDirectory();
    await expect(
      prepareFactoryPrWorkspace({
        project: { projectId: "prj_app", cwd },
        prUrl: "https://github.com/acme/other/pull/12",
        readOriginUrl: async () => "git@github.com:acme/app.git",
        openkals: {
          workspaces: {
            async create() {
              throw new Error("should not create");
            },
            async list() {
              throw new Error("should not list");
            },
          },
        },
      }),
    ).rejects.toMatchObject({ code: "pr_project_mismatch" });
  });

  test("resolves GitHub metadata from the selected folder", async () => {
    const cwd = await gitDirectory();
    await expect(
      resolveFactoryPrProject({
        project: { projectId: "prj_app", cwd },
        readOriginUrl: async () => "https://github.com/Acme/App.git",
      }),
    ).resolves.toEqual({
      projectId: "prj_app",
      cwd,
      owner: "acme",
      repo: "app",
      displayName: "acme/app",
    });
  });

  test("cuts a worktree on the matching local checkout", async () => {
    const created: Array<{ title: string; cwd: string; number: number }> = [];
    const cwd = await gitDirectory();
    const worktree = await linkedWorktree(cwd);
    const result = await prepareFactoryPrWorkspace({
      prUrl: "https://github.com/acme/app/pull/12",
      entropy: "ab12",
      readOriginUrl: async (cwd) =>
        cwd === worktree || cwd === "/src/other"
          ? "git@github.com:acme/other.git"
          : "git@github.com:acme/app.git",
      openkals: {
        workspaces: {
          async list() {
            return {
              entries: [
                {
                  id: "wks_other",
                  projectRootPath: "/src/other",
                  workspaceKind: "local_checkout",
                },
                {
                  id: "wks_main",
                  projectId: "prj_app",
                  projectRootPath: cwd,
                  workspaceKind: "local_checkout",
                },
              ],
            };
          },
          async create(input) {
            created.push({
              title: input.title,
              cwd: input.source.cwd,
              number: input.source.githubPrNumber,
            });
            return { id: "wks_pr12", directory: worktree };
          },
        },
      },
    });

    expect(result).toEqual({
      workspaceId: "wks_pr12",
      cwd: worktree,
      name: "acme/app#12",
    });
    expect(created).toEqual([{ title: "acme/app#12", cwd, number: 12 }]);
  });

  test("rejects a URL that is not a GitHub pull", async () => {
    await expect(
      prepareFactoryPrWorkspace({
        prUrl: "PR #12",
        openkals: {
          workspaces: {
            async list() {
              return { entries: [] };
            },
            async create() {
              throw new Error("should not create");
            },
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "invalid_pr_url",
    } satisfies Partial<FactoryServiceError>);
  });
});
