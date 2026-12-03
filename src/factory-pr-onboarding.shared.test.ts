import { describe, expect, it, vi } from "vitest";
import {
  needsPullRequestRefresh,
  openPrOnboarding,
  prOnboardingDraft,
  type PrOnboardingDependencies,
  type PrProjectChoice,
} from "./factory-pr-onboarding.shared";

const choice: PrProjectChoice = {
  projectId: "p1",
  rootPath: "/work/repo",
  displayName: "repo",
  projectKind: "git",
};
const repository = {
  projectId: "p1",
  cwd: choice.rootPath,
  displayName: "repo",
  owner: "team",
  repo: "repo",
};
const pulls = [1, 2, 3, 4].map((number) => ({
  number,
  title: `Fix ${number}`,
  url: `https://github.com/team/repo/pull/${number}`,
  isDraft: false,
}));
function fixture(overrides: Partial<PrOnboardingDependencies> = {}) {
  let id = 0;
  const deps: PrOnboardingDependencies = {
    listProjects: vi.fn().mockResolvedValue([choice]),
    pickProject: vi.fn().mockResolvedValue(choice),
    resolve: vi.fn().mockResolvedValue({ ok: true, message: null, project: repository }),
    list: vi.fn().mockResolvedValue({ ok: true, message: null, pullRequests: pulls }),
    launch: vi.fn().mockResolvedValue({ ok: true, message: null, workspaceId: "w1" }),
    requestId: () => `request-${++id}`,
    ...overrides,
  };
  return { deps, model: openPrOnboarding(deps) };
}
async function ready(model: ReturnType<typeof openPrOnboarding>) {
  await vi.waitFor(() => expect(model.getState().pending).toBeNull());
}
async function review(model: ReturnType<typeof openPrOnboarding>) {
  await ready(model);
  await model.chooseProject(choice);
  model.toggle(1);
  model.toggle(2);
  model.review();
}

describe("project-first PR onboarding", () => {
  it("allows PR analysis with no extra notes", async () => {
    const { model, deps } = fixture();
    await review(model);
    expect(model.getState().instructions).toBe("");
    await model.start();
    expect(deps.launch).toHaveBeenCalledTimes(2);
    expect(deps.launch).toHaveBeenCalledWith(expect.objectContaining({ goal: "" }));
    model.close();
  });

  it("records a prepared PR as PM planning rather than a started Factory", async () => {
    const { model, deps } = fixture({
      launch: vi.fn().mockResolvedValue({
        ok: true,
        message: null,
        workspaceId: "w_pr_planning",
        destination: "planning",
      }),
    });
    await review(model);
    model.setInstructions("Check the PR scope and acceptance criteria.");
    await model.start();

    expect(deps.launch).toHaveBeenCalledTimes(2);
    expect(model.getState().outcomes).toEqual([
      {
        number: 1,
        ok: true,
        workspaceId: "w_pr_planning",
        destination: "planning",
        code: null,
        message: "PM review is ready",
      },
      {
        number: 2,
        ok: true,
        workspaceId: "w_pr_planning",
        destination: "planning",
        code: null,
        message: "PM review is ready",
      },
    ]);
    model.close();
  });
  it("recognizes malformed and stale pull selections as list-refresh recovery, not retries", () => {
    expect(
      needsPullRequestRefresh([
        { number: 1, workspaceId: null, code: "invalid_pr_url", message: "Invalid pull URL" },
      ]),
    ).toBe(true);
    expect(
      needsPullRequestRefresh([
        { number: 1, workspaceId: null, code: "pr_number_mismatch", message: "PR changed" },
      ]),
    ).toBe(true);
    for (const code of ["intake_pr_changed", "intake_pr_checkout_stale"]) {
      expect(
        needsPullRequestRefresh([{ number: 1, workspaceId: null, code, message: "PR changed" }]),
      ).toBe(true);
    }
    expect(
      needsPullRequestRefresh([
        { number: 1, workspaceId: null, code: "worktree_create_failed", message: "Retry" },
      ]),
    ).toBe(false);
  });

  it("preserves only recognized PR-list recovery codes with the selected project", async () => {
    const { model, deps } = fixture({
      list: vi.fn().mockResolvedValue({
        ok: false,
        code: "github_permission",
        message: "GitHub CLI does not have access to this repository.",
        pullRequests: [],
      }),
    });
    await ready(model);
    await model.chooseProject(choice);
    expect(deps.list).toHaveBeenCalledWith({ projectId: "p1", cwd: "/work/repo" });
    expect(model.getState()).toMatchObject({
      step: "pulls",
      project: repository,
      listFailureCode: "github_permission",
      error: "GitHub CLI does not have access to this repository.",
    });
    model.close();
  });

  it("returns from acquisition, resolves only that checkout, and never needs an existing workspace", async () => {
    const { model, deps } = fixture();
    await ready(model);
    await model.acquire("folder");
    expect(deps.resolve).toHaveBeenCalledWith({ projectId: "p1", cwd: "/work/repo" });
    expect(deps.list).toHaveBeenCalledWith({ projectId: "p1", cwd: "/work/repo" });
    expect(model.getState()).toMatchObject({ step: "pulls", pulls, pending: null });
    model.close();
  });

  it("keeps the draft intact when folder selection is cancelled", async () => {
    const { model } = fixture({ pickProject: async () => null });
    await review(model);
    model.back();
    await model.acquire("github");
    expect(model.getState()).toMatchObject({
      selected: [1, 2],
      project: repository,
      step: "pulls",
    });
    model.close();
  });

  it("rehydrates a host-scoped draft without carrying in-flight state", async () => {
    const { deps } = fixture();
    const model = openPrOnboarding(deps, {
      step: "review",
      project: repository,
      pulls,
      selected: [1, 2],
      query: "login",
      instructions: "Review the selected changes.",
      modelEffort: "high",
      outcomes: [{ number: 1, workspaceId: "w1", message: "Factory started" }],
    });
    await ready(model);
    expect(model.getState()).toMatchObject({
      step: "review",
      pending: null,
      project: repository,
      pulls,
      selected: [1, 2],
      query: "login",
      instructions: "Review the selected changes.",
      modelEffort: "high",
      outcomes: [{ number: 1, workspaceId: "w1", message: "Factory started" }],
      error: null,
    });
    model.close();
  });

  it("defaults legacy drafts to provider effort", async () => {
    const { deps } = fixture();
    const model = openPrOnboarding(deps, { instructions: "Legacy draft" });
    await ready(model);
    expect(model.getState().modelEffort).toBe("default");
    expect(prOnboardingDraft(model.getState()).modelEffort).toBe("default");
    model.close();
  });

  it("clears old PR selections when another repository is selected", async () => {
    const { model, deps } = fixture();
    await review(model);
    model.back();
    model.back();
    vi.mocked(deps.resolve).mockResolvedValue({
      ok: true,
      message: null,
      project: { ...repository, projectId: "p2", repo: "other", cwd: "/work/other" },
    });
    await model.chooseProject({ ...choice, projectId: "p2", rootPath: "/work/other" });
    expect(model.getState().selected).toEqual([]);
    expect(model.getState().project?.repo).toBe("other");
    model.close();
  });

  it("limits selections to three and keeps the launch explicit", async () => {
    const { model, deps } = fixture();
    await review(model);
    model.back();
    model.toggle(3);
    model.toggle(4);
    expect(model.getState().selected).toEqual([1, 2, 3]);
    expect(model.getState().error).toContain("up to 3");
    expect(deps.launch).not.toHaveBeenCalled();
    model.close();
  });

  it("retries only failed launches with the same request ID", async () => {
    const { model, deps } = fixture();
    vi.mocked(deps.launch)
      .mockResolvedValueOnce({ ok: true, message: null, workspaceId: "w1" })
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce({ ok: true, message: null, workspaceId: "w2" });
    await review(model);
    await model.start();
    expect(model.getState().outcomes).toHaveLength(2);
    await model.start();
    expect(deps.launch).toHaveBeenCalledTimes(3);
    const calls = vi.mocked(deps.launch).mock.calls;
    expect(calls[1]![0].requestId).toBe(calls[2]![0].requestId);
    expect(calls[1]![0].modelEffort).toBeUndefined();
    expect(calls[2]![0].modelEffort).toBeUndefined();
    expect(calls[2]![0].pullRequest?.number).toBe(2);
    expect(model.getState().outcomes.every((item) => item.workspaceId)).toBe(true);
    model.close();
  });

  it("starts a changed-effort retry with fresh request identity and no stale outcome", async () => {
    const { model, deps } = fixture({
      launch: vi.fn().mockResolvedValue({
        ok: false,
        code: "worktree_create_failed",
        message: "Retry",
        workspaceId: null,
      }),
    });
    await ready(model);
    await model.chooseProject(choice);
    model.reviewRequirement();
    model.setInstructions("Add a health endpoint");
    await model.start();
    const firstRequestId = vi.mocked(deps.launch).mock.calls[0]![0].requestId;

    model.setModelEffort("high");
    expect(model.getState().outcomes).toEqual([]);
    await model.start();

    const second = vi.mocked(deps.launch).mock.calls[1]![0];
    expect(second.requestId).not.toBe(firstRequestId);
    expect(second.modelEffort).toBe("high");
    model.close();
  });

  it("retains the bounded launch failure code on a retryable checkout outcome", async () => {
    const { model } = fixture({
      launch: vi.fn().mockResolvedValue({
        ok: false,
        code: "worktree_create_failed",
        message: "Could not create the PR worktree. Retry this run.",
        workspaceId: null,
      }),
    });
    await review(model);
    await model.start();
    expect(model.getState().outcomes).toEqual([
      {
        number: 1,
        ok: false,
        workspaceId: null,
        code: "worktree_create_failed",
        message: "Could not create the PR worktree. Retry this run.",
      },
      {
        number: 2,
        ok: false,
        workspaceId: null,
        code: "worktree_create_failed",
        message: "Could not create the PR worktree. Retry this run.",
      },
    ]);
    model.close();
  });

  it("refreshes the selected project's pull list after a stale PR launch instead of retrying it", async () => {
    const refreshedPull = {
      number: 1,
      title: "Current pull request revision",
      url: "https://github.com/team/repo/pull/1",
      isDraft: false,
    };
    const { model, deps } = fixture({
      list: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, message: null, pullRequests: pulls })
        .mockResolvedValueOnce({ ok: true, message: null, pullRequests: [refreshedPull] }),
      launch: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          code: "intake_pr_changed",
          message: "The selected pull request has changed.",
          workspaceId: null,
        })
        .mockResolvedValueOnce({ ok: true, message: null, workspaceId: "w_new_revision" }),
    });

    await ready(model);
    await model.chooseProject(choice);
    model.toggle(1);
    model.review();
    await model.start();
    expect(model.getState()).toMatchObject({
      step: "results",
      project: repository,
      outcomes: [
        {
          number: 1,
          code: "intake_pr_changed",
          workspaceId: null,
        },
      ],
    });

    await model.recoverStalePulls();

    expect(deps.list).toHaveBeenCalledTimes(2);
    expect(deps.launch).toHaveBeenCalledTimes(1);
    expect(model.getState()).toMatchObject({
      step: "pulls",
      project: repository,
      pulls: [refreshedPull],
      selected: [],
      outcomes: [],
      pending: null,
    });
    model.toggle(1);
    model.review();
    await model.start();
    expect(deps.launch).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.launch).mock.calls[0]?.[0].requestId).not.toBe(
      vi.mocked(deps.launch).mock.calls[1]?.[0].requestId,
    );
    model.close();
  });

  it("keeps a created but blocked Factory accessible without duplicate retries", async () => {
    const { model, deps } = fixture({
      launch: vi.fn().mockResolvedValue({
        ok: false,
        message: "Waiting for provider access",
        workspaceId: "w1",
      }),
    });
    await review(model);
    await model.start();
    await model.start();
    expect(deps.launch).toHaveBeenCalledTimes(2);
    expect(model.getState().outcomes[0]).toMatchObject({
      workspaceId: "w1",
      message: "Waiting for provider access",
    });
    model.close();
  });

  it("starts a requirement change from an opened folder that is not Git", async () => {
    const folder: PrProjectChoice = {
      projectId: "p-notes",
      rootPath: "/work/notes",
      displayName: "notes",
      projectKind: "non_git",
    };
    const { model, deps } = fixture({
      listProjects: vi.fn().mockResolvedValue([folder]),
      pickProject: vi.fn().mockResolvedValue(folder),
      resolve: vi.fn().mockResolvedValue({
        ok: false,
        code: "project_not_git",
        message: "The selected project is not an available Git repository.",
        project: null,
      }),
    });
    await ready(model);
    await model.acquire("folder");
    expect(deps.list).not.toHaveBeenCalled();
    expect(model.getState()).toMatchObject({
      step: "review",
      origin: "requirement",
      folder,
      project: null,
    });
    model.setInstructions("Add a version endpoint");
    model.setModelEffort("xhigh");
    await model.start();
    expect(deps.launch).toHaveBeenCalledWith({
      requestId: "request-1",
      folder,
      project: null,
      goal: "Add a version endpoint",
      modelEffort: "xhigh",
    });
    expect(model.getState().outcomes).toEqual([
      expect.objectContaining({ number: 0, workspaceId: "w1" }),
    ]);
    model.close();
  });

  it("lets a GitHub checkout create from a requirement without selecting a pull request", async () => {
    const { model, deps } = fixture();
    await ready(model);
    await model.chooseProject(choice);
    model.reviewRequirement();
    model.setInstructions("Add GET /health");
    model.setModelEffort("high");
    await model.start();
    expect(deps.launch).toHaveBeenCalledWith({
      requestId: "request-1",
      folder: choice,
      project: repository,
      goal: "Add GET /health",
      modelEffort: "high",
    });
    expect(vi.mocked(deps.launch).mock.calls[0]![0].pullRequest).toBeUndefined();
    model.close();
  });

  it("never publishes an acquisition after the launcher has closed", async () => {
    let resolve!: (value: PrProjectChoice) => void;
    const { model, deps } = fixture({
      pickProject: () =>
        new Promise((done) => {
          resolve = done;
        }),
    });
    await ready(model);
    const pending = model.acquire("folder");
    model.close();
    resolve(choice);
    await pending;
    expect(deps.resolve).not.toHaveBeenCalled();
  });
});
