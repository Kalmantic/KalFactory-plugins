import { describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
import {
  classifyGitHubListError,
  runAutoFactory,
  runAutoPr,
  type FactoryAutoRuntime,
  type FactoryAutoSnapshot,
} from "./factory-auto.server";
import { PARALLEL_INSTANCE_LIMIT_MESSAGE } from "./harness/machine-instances.shared";
import {
  parsePriorityPrLines,
  pickAutoPr,
  resolvePriorityPrUrls,
  type AutoPrCandidate,
} from "./factory-auto.shared";

function pr(input: Partial<AutoPrCandidate> & Pick<AutoPrCandidate, "number" | "url" | "title">) {
  return input;
}

class FakeAutoRuntime implements FactoryAutoRuntime {
  readonly starts: Parameters<FactoryAutoRuntime["start"]>[0][] = [];
  readonly commands: Parameters<FactoryAutoRuntime["command"]>[0][] = [];

  constructor(
    private readonly started: FactoryAutoSnapshot,
    private readonly accepted: FactoryAutoSnapshot = {
      factoryId: started.factoryId,
      revision: started.revision + 1,
      status: "running",
      pendingDecision: null,
    },
  ) {}

  async reloadGuard() {
    return { ok: true, message: null };
  }

  async parallelCapacity(): Promise<{ ok: boolean; message: string | null }> {
    return { ok: true, message: null };
  }

  withHost() {
    return this;
  }

  async start(input: Parameters<FactoryAutoRuntime["start"]>[0]) {
    this.starts.push(input);
    return this.started;
  }

  async command(input: Parameters<FactoryAutoRuntime["command"]>[0]) {
    this.commands.push(input);
    return this.accepted;
  }
}

const HOST = {} as openKalsApi;

describe("parsePriorityPrLines", () => {
  test("drops blank lines", () => {
    expect(parsePriorityPrLines("\nhttps://github.com/acme/app/pull/4\n\n#5\n")).toEqual([
      "https://github.com/acme/app/pull/4",
      "#5",
    ]);
  });
});

describe("GitHub PR list failure classification", () => {
  test("maps missing CLI, expired login, permission denial, and unknown errors to sanitized recovery codes", () => {
    const missingCli = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    const expiredLogin = Object.assign(new Error("command failed"), {
      stderr: "To authenticate, run: gh auth login",
    });
    const permissionDenied = Object.assign(new Error("command failed"), {
      stderr: "GraphQL: Resource not accessible by integration",
    });
    const unknown = Object.assign(new Error("request failed: token firebase-secret"), {
      stderr: "unexpected proxy response",
    });

    expect(classifyGitHubListError(missingCli)).toEqual({
      code: "github_cli_missing",
      message: "GitHub CLI (gh) is not available on this host.",
    });
    expect(classifyGitHubListError(expiredLogin)).toEqual({
      code: "github_auth",
      message: "GitHub CLI is not signed in for this host.",
    });
    expect(classifyGitHubListError(permissionDenied)).toEqual({
      code: "github_permission",
      message: "GitHub CLI does not have access to this repository.",
    });
    expect(classifyGitHubListError(unknown)).toEqual({
      code: "github_list_failed",
      message: "Could not list GitHub pull requests.",
    });
  });
});

describe("resolvePriorityPrUrls", () => {
  test("keeps full URLs and expands bare numbers against origin", () => {
    expect(
      resolvePriorityPrUrls({
        lines: ["https://github.com/Acme/App/pull/9", "#12", "15", "not-a-pr"],
        origin: { owner: "acme", repo: "app" },
      }),
    ).toEqual([
      "https://github.com/Acme/App/pull/9",
      "https://github.com/acme/app/pull/12",
      "https://github.com/acme/app/pull/15",
    ]);
  });

  test("drops bare numbers when origin is missing", () => {
    expect(
      resolvePriorityPrUrls({
        lines: ["#12", "https://github.com/acme/app/pull/3"],
        origin: null,
      }),
    ).toEqual(["https://github.com/acme/app/pull/3"]);
  });
});

describe("pickAutoPr", () => {
  const failingSmall = pr({
    number: 4,
    url: "https://github.com/acme/app/pull/4",
    title: "Fix lint",
    additions: 12,
    deletions: 3,
    statusCheckRollup: "FAILURE",
  });
  const designRfc = pr({
    number: 8,
    url: "https://github.com/acme/app/pull/8",
    title: "RFC",
    labels: ["rfc"],
    additions: 20,
    statusCheckRollup: "FAILURE",
  });
  const hugeGreen = pr({
    number: 11,
    url: "https://github.com/acme/app/pull/11",
    title: "Rewrite",
    additions: 2000,
    deletions: 400,
    statusCheckRollup: "SUCCESS",
  });
  const draft = pr({
    number: 2,
    url: "https://github.com/acme/app/pull/2",
    title: "WIP",
    isDraft: true,
    additions: 10,
    statusCheckRollup: "FAILURE",
  });

  test("takes the first still-open priority URL", () => {
    expect(
      pickAutoPr({
        candidates: [failingSmall, hugeGreen],
        priorityUrls: ["https://github.com/acme/app/pull/11", "https://github.com/acme/app/pull/4"],
      }),
    ).toEqual(hugeGreen);
  });

  test("skips draft and blocked labels, then prefers failing small PRs", () => {
    expect(
      pickAutoPr({
        candidates: [draft, designRfc, hugeGreen, failingSmall],
      }),
    ).toEqual(failingSmall);
  });

  test("returns null when nothing looks unattended", () => {
    expect(pickAutoPr({ candidates: [draft, designRfc, hugeGreen] })).toBeNull();
  });
});

describe("scheduled Factory dispatch", () => {
  test("Auto PR accepts the ordinary plan with a deterministic workspace-bound command", async () => {
    const runtime = new FakeAutoRuntime({
      factoryId: "factory_pr42",
      revision: 7,
      status: "forming",
      pendingDecision: { id: "accept_plan", question: "Start this Factory?" },
    });

    const result = await runAutoPr({
      openkals: HOST,
      runtime,
      cwd: "/repo",
      readOriginUrl: async () => "https://github.com/acme/app.git",
      listPullRequests: async () => [
        pr({
          number: 42,
          url: "https://github.com/acme/app/pull/42",
          title: "Fix startup",
          additions: 5,
          statusCheckRollup: "FAILURE",
        }),
      ],
      preparePullRequest: async () => ({
        workspaceId: "wks_pr42",
        cwd: "/worktrees/pr-42",
        name: "PR 42",
      }),
    });

    expect(runtime.commands).toEqual([
      {
        cwd: "/worktrees/pr-42",
        workspaceId: "wks_pr42",
        factoryId: "factory_pr42",
        command: {
          id: "schedule:auto-pr:factory_pr42:accept-plan",
          expectedRevision: 7,
          kind: "accept_plan",
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: true,
      message: "Started Factory on https://github.com/acme/app/pull/42",
      workspaceId: "wks_pr42",
      factoryId: "factory_pr42",
    });
  });

  test.each([
    ["confirm_recovery", "Confirm recovery before Factory can write."],
    ["retry", "Sign in to an available provider, then retry."],
    ["permission", "Approve the required permission before Factory can run."],
  ])("Auto Factory preserves the %s gate instead of dispatching", async (id, question) => {
    const runtime = new FakeAutoRuntime({
      factoryId: "factory_auto1",
      revision: 3,
      status: "needs_attention",
      pendingDecision: { id, question },
    });

    const result = await runAutoFactory({
      openkals: HOST,
      runtime,
      cwd: "/configured/project",
      goal: "Implement the configured goal",
      prepareWorkspace: async () => ({
        workspaceId: "wks_auto1",
        cwd: "/factories/auto-1",
        name: "Auto Factory",
      }),
    });

    expect(runtime.commands).toEqual([]);
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      code: "factory_needs_input",
      message: question,
      workspaceId: "wks_auto1",
      factoryId: "factory_auto1",
    });
    expect(result.message).not.toContain("Started");
  });

  test("skips Auto Factory when occupying Factories are at the cap", async () => {
    class CappedRuntime extends FakeAutoRuntime {
      async parallelCapacity() {
        return { ok: false, message: PARALLEL_INSTANCE_LIMIT_MESSAGE };
      }
    }
    const runtime = new CappedRuntime({
      factoryId: "factory_auto1",
      revision: 3,
      status: "forming",
      pendingDecision: { id: "accept_plan", question: "Review this run" },
    });
    let prepared = false;
    const result = await runAutoFactory({
      openkals: HOST,
      runtime,
      cwd: "/configured/project",
      goal: "Implement the configured goal",
      prepareWorkspace: async () => {
        prepared = true;
        return {
          workspaceId: "wks_auto1",
          cwd: "/factories/auto-1",
          name: "Auto Factory",
        };
      },
    });
    expect(prepared).toBe(false);
    expect(runtime.starts).toEqual([]);
    expect(result).toMatchObject({
      ok: true,
      skipped: true,
      message: PARALLEL_INSTANCE_LIMIT_MESSAGE,
    });
  });
});
