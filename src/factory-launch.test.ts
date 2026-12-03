import { createHash } from "node:crypto";
import type { openKalsApi } from "@openkals/client";
import { describe, expect, test, vi } from "vitest";
import type { FactoryRuntime } from "./factory-runtime.server";
import type { prepareFactoryPrWorkspace } from "./factory-prepare-pr.server";
import type { PrepareOwnedReviewWorkspaceInput } from "./recovery/owned-review-workspace.server";
import type { prepareReservedPrCheckout } from "./recovery/reserved-pr-checkout.server";
import {
  assertDirectPackStartAllowed,
  createFactoryLaunchService,
  prepareLaunchWorkspace,
  prepareFactoryIntakeWorkspace,
  type FactoryLaunchCheckpoint,
  type FactoryLaunchPersistence,
} from "./factory-launch.server";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { intentContractDigest } from "./execution/approved-intent.server";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  PULL_REQUEST_TEMPLATE,
  REQUIREMENT_PR_TEMPLATE,
} from "./templates/catalog.shared";

const host = {} as openKalsApi;
const prepareReservedPr = async (input: Parameters<typeof prepareReservedPrCheckout>[0]) =>
  input.create();
const prepareOwnedReview = vi.fn(async (input: PrepareOwnedReviewWorkspaceInput) => ({
  workspaceId: "wks_owned",
  cwd: `${input.sourceCwd}-owned`,
  name: input.title,
  ownership: {
    version: 1 as const,
    kind: "factory_owned_review_worktree" as const,
    sourceCwd: input.sourceCwd,
    sourceRepoRoot: input.sourceCwd,
    worktreeCwd: `${input.sourceCwd}-owned`,
    worktreeRoot: `${input.sourceCwd}-owned`,
    gitCommonDir: "/git",
    baseCommit: "a".repeat(40),
    requestId: input.requestId,
  },
}));
const APPROVED_INTENT = {
  revision: 1,
  originalGoal: "Build a tiny app",
  outcomes: [
    {
      id: "tiny_app",
      statement: "A tiny app is runnable.",
      observableEvidence: "The primary action works in wide and compact views.",
    },
  ],
};
const APPROVED_OPTIONS = {
  approvedIntent: {
    intent: APPROVED_INTENT,
    digest: intentContractDigest(APPROVED_INTENT),
  },
};

function formedSnapshot(decisionId = "accept_plan"): FactorySnapshot {
  return {
    factoryId: "factory_launch01",
    revision: 3,
    status: decisionId === "accept_plan" ? "forming" : "needs_attention",
    pendingDecision: { id: decisionId },
  } as FactorySnapshot;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function launchInput() {
  return {
    requestId: "launch-01",
    title: "Tiny app",
    goal: "Build a tiny app",
    project: { kind: "new" as const, name: "tiny-app", parentDirectory: "/projects" },
    template: APP_MAKER_CHECKER_TEMPLATE,
  };
}

describe("Factory launch service", () => {
  test("keeps the legacy direct Simple app start behind reviewed intake", () => {
    expect(() => assertDirectPackStartAllowed("app-maker-checker.v1")).toThrow(
      "reviewed planning conversation",
    );
    expect(() => assertDirectPackStartAllowed("software-application.v1")).not.toThrow();
  });

  test("refuses a pull request start the legacy RPC cannot complete", () => {
    expect(() => assertDirectPackStartAllowed("pull-request.v1")).toThrow("planning conversation");
    expect(() => assertDirectPackStartAllowed("pull-request-shaped.v1")).toThrow(
      "planning conversation",
    );
  });

  test("prepares intake from project identity without changing direct launch inputs", async () => {
    const prepareNew = vi.fn(async () => ({
      workspaceId: "wks_intake",
      cwd: "/projects/requirements-first",
      name: "Requirements first",
    }));

    await expect(
      prepareFactoryIntakeWorkspace(
        {
          requestId: "intake-project-only",
          title: "Requirements first",
          project: {
            kind: "new",
            name: "requirements-first",
            parentDirectory: "/projects",
          },
        },
        host,
        { prepareNew },
      ),
    ).resolves.toMatchObject({ workspaceId: "wks_intake" });
    expect(prepareNew).toHaveBeenCalledWith({
      openkals: host,
      parentDirectory: "/projects",
      name: "requirements-first",
      title: "Requirements first",
      requestId: expect.stringMatching(/^factory-intake-[a-f0-9]{24}$/),
    });
  });

  test("prepares a selected PR in its own checkout before intake", async () => {
    const preparePullRequest = vi.fn(
      async (_input: Parameters<typeof prepareFactoryPrWorkspace>[0]) => ({
        workspaceId: "wks_pr_39",
        cwd: "/worktrees/pr-39",
        name: "PR #39",
      }),
    );
    const project = {
      kind: "pull_request" as const,
      cwd: "/projects/timer",
      projectId: "project_timer",
      pullRequest: {
        number: 39,
        url: "https://github.com/example/timer/pull/39",
        title: "Fix export",
      },
    };
    const first = await prepareFactoryIntakeWorkspace(
      { requestId: "pr-39-first", project, expectedBaseCommit: "a".repeat(40) },
      host,
      {
        preparePullRequest,
        prepareOwnedReview,
        prepareReservedPr,
      },
    );
    const second = await prepareFactoryIntakeWorkspace(
      { requestId: "pr-39-second", project, expectedBaseCommit: "a".repeat(40) },
      host,
      { preparePullRequest, prepareOwnedReview, prepareReservedPr },
    );
    expect(first.cwd).toBe("/worktrees/pr-39-owned");
    expect(preparePullRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        project: { cwd: "/projects/timer", projectId: "project_timer" },
        prUrl: project.pullRequest.url,
        prNumber: 39,
      }),
    );
    expect(preparePullRequest.mock.calls[0]?.[0].requestId).not.toBe(
      preparePullRequest.mock.calls[1]?.[0].requestId,
    );
    expect(second.workspaceId).toBe("wks_owned");
  });

  test("prepares, pins, starts, and accepts once for an idempotent request", async () => {
    const prepareNew = vi.fn(async () => ({
      workspaceId: "wks_1",
      cwd: "/projects/tiny-app",
      name: "Tiny app",
    }));
    const writeTemplate = vi.fn(async () => undefined);
    const start = vi.fn(async () => formedSnapshot());
    const command = vi.fn(async () => ({ ...formedSnapshot(), revision: 4, status: "running" }));
    const pinIntent = vi.fn(async () => ({
      schemaVersion: 1 as const,
      factoryId: "factory_launch01",
      digest: APPROVED_OPTIONS.approvedIntent.digest,
      intent: APPROVED_INTENT,
    }));
    const runtime = {
      withHost: vi.fn(),
      start,
      command,
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate,
      pinIntent,
      persistence: null,
    });
    const gamePlanSource = {
      schemaVersion: 1 as const,
      intakeId: `intake_${"a".repeat(24)}`,
      approvedBriefDigest: "b".repeat(64),
      documentPath: "docs/brief.md",
    };
    const reviewedOptions = { ...APPROVED_OPTIONS, gamePlanSource };
    const first = service.launch(launchInput(), host, reviewedOptions);
    const second = service.launch(launchInput(), host, reviewedOptions);
    await expect(first).resolves.toMatchObject({
      ok: true,
      workspaceId: "wks_1",
      cwd: "/projects/tiny-app",
      snapshot: { status: "running" },
    });
    await expect(second).resolves.toMatchObject({ ok: true, workspaceId: "wks_1" });
    await expect(service.launch(launchInput(), host, reviewedOptions)).resolves.toMatchObject({
      ok: true,
      workspaceId: "wks_1",
    });
    expect(prepareNew).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(pinIntent).toHaveBeenCalledWith({
      cwd: "/projects/tiny-app",
      factoryId: "factory_launch01",
      intent: APPROVED_INTENT,
      digest: APPROVED_OPTIONS.approvedIntent.digest,
    });
    expect(pinIntent.mock.invocationCallOrder[0]).toBeLessThan(
      command.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "wks_1", gamePlanSource }),
    );
    await expect(
      service.launch(launchInput(), host, {
        ...reviewedOptions,
        gamePlanSource: { ...gamePlanSource, approvedBriefDigest: "c".repeat(64) },
      }),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
    expect(command).toHaveBeenCalledWith({
      cwd: "/projects/tiny-app",
      workspaceId: "wks_1",
      factoryId: "factory_launch01",
      command: {
        id: "launch:launch-01:accept",
        expectedRevision: 3,
        kind: "accept_plan",
      },
    });
  });

  test("pins reviewed intent before accepting a generic run that requires host evidence", async () => {
    const start = vi.fn(async () => formedSnapshot());
    const command = vi.fn(async () => ({ ...formedSnapshot(), revision: 4, status: "running" }));
    const pinIntent = vi.fn(async () => ({
      schemaVersion: 1 as const,
      factoryId: "factory_launch01",
      digest: APPROVED_OPTIONS.approvedIntent.digest,
      intent: APPROVED_INTENT,
    }));
    const service = createFactoryLaunchService({
      runtime: { withHost: vi.fn(), start, command } as unknown as FactoryRuntime,
      prepareExisting: async () => ({
        workspaceId: "wks_generic",
        cwd: "/projects/generic",
        name: "Generic",
      }),
      prepareOwnedReview,
      verifyOwnedReview: async () => undefined,
      writeTemplate: async () => undefined,
      pinIntent,
      persistence: null,
    });
    const input = {
      ...launchInput(),
      requestId: "generic-required",
      project: { kind: "existing" as const, cwd: "/projects/generic" },
      template: MAINTENANCE_TEMPLATE,
    };

    await expect(
      service.launch(input, host, {
        ...APPROVED_OPTIONS,
        hostBrowserEvidence: "required",
      }),
    ).resolves.toMatchObject({ ok: true, snapshot: { status: "running" } });
    expect(pinIntent).toHaveBeenCalledWith({
      cwd: "/projects/generic-owned",
      factoryId: "factory_launch01",
      intent: APPROVED_INTENT,
      digest: APPROVED_OPTIONS.approvedIntent.digest,
    });
    expect(pinIntent.mock.invocationCallOrder[0]).toBeLessThan(
      command.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ hostBrowserEvidence: "required" }),
    );
  });

  test("forwards required host evidence through the durable start branch", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const start = vi.fn(async () => formedSnapshot("none"));
    const service = createFactoryLaunchService({
      runtime: {
        withHost: vi.fn(),
        preflight: vi.fn(async () => ({ factoryIds: [] })),
        start,
        snapshot: vi.fn(),
        command: vi.fn(),
      } as unknown as FactoryRuntime,
      prepareExisting: async () => ({
        workspaceId: "wks_generic",
        cwd: "/projects/generic",
        name: "Generic",
      }),
      prepareOwnedReview,
      verifyOwnedReview: async () => undefined,
      writeTemplate: async () => undefined,
      pinIntent: vi.fn(async () => ({
        schemaVersion: 1 as const,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      })),
      persistence,
    });

    await expect(
      service.launch(
        {
          ...launchInput(),
          requestId: "generic-required-durable",
          project: { kind: "existing", cwd: "/projects/generic" },
          template: MAINTENANCE_TEMPLATE,
        },
        host,
        { ...APPROVED_OPTIONS, hostBrowserEvidence: "required" },
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        hostBrowserEvidence: "required",
        launchFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  test("fails a required generic run without reviewed intent and fingerprints the requirement", async () => {
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot("none")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const prepareExisting = vi.fn(async () => ({
      workspaceId: "wks_generic",
      cwd: "/projects/generic",
      name: "Generic",
    }));
    const service = createFactoryLaunchService({
      runtime,
      prepareExisting,
      prepareOwnedReview,
      verifyOwnedReview: async () => undefined,
      writeTemplate: async () => undefined,
      persistence: null,
    });
    const input = {
      ...launchInput(),
      requestId: "generic-required-missing",
      project: { kind: "existing" as const, cwd: "/projects/generic" },
      template: MAINTENANCE_TEMPLATE,
    };

    await expect(
      service.launch(input, host, { hostBrowserEvidence: "required" }),
    ).resolves.toMatchObject({ ok: false, code: "approved_intent_required" });
    expect(prepareExisting).not.toHaveBeenCalled();

    const acceptedInput = { ...input, requestId: "generic-required-fingerprint" };
    await expect(service.launch(acceptedInput, host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      service.launch(acceptedInput, host, {
        ...APPROVED_OPTIONS,
        hostBrowserEvidence: "required",
      }),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("rejects a Simple app launch without reviewed intent before workspace creation", async () => {
    const prepareNew = vi.fn();
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({ runtime, prepareNew, persistence: null });

    await expect(service.launch(launchInput(), host)).resolves.toMatchObject({
      ok: false,
      code: "approved_intent_required",
      workspaceId: null,
    });
    expect(prepareNew).not.toHaveBeenCalled();
    expect(runtime.start).not.toHaveBeenCalled();
  });

  test("forwards reviewed execution metadata without widening the launch RPC", async () => {
    const start = vi.fn(async () => formedSnapshot("confirm_recovery"));
    const runtime = {
      withHost: vi.fn(),
      start,
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_1",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await expect(
      service.launch(launchInput(), host, {
        ...APPROVED_OPTIONS,
        executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 2 },
      }),
    ).resolves.toMatchObject({ ok: true });

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        executionStrategy: { kind: "parallel_modules", requestedWriterConcurrency: 2 },
      }),
    );
  });

  test("returns recovery or provider decisions without approving them", async () => {
    const blocked = formedSnapshot("confirm_recovery");
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => blocked),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_1",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      snapshot: { pendingDecision: { id: "confirm_recovery" } },
    });
    expect(runtime.command).not.toHaveBeenCalled();
  });

  test("prepares a pull request from the explicitly selected project", async () => {
    const verifiedPullRequest = {
      kind: "pull_request" as const,
      number: 42,
      headOid: "a".repeat(40),
      remoteDigest: "b".repeat(64),
      sourceDigest: "c".repeat(64),
    };
    const preparePullRequest = vi.fn(async () => ({
      workspaceId: "wks_pr",
      cwd: "/worktrees/pr-42",
      name: "Fix login",
    }));
    const start = vi.fn(async () => formedSnapshot("confirm_recovery"));
    const runtime = {
      withHost: vi.fn(),
      start,
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      preparePullRequest,
      prepareOwnedReview,
      prepareReservedPr,
      verifyOwnedReview: async () => undefined,
      writeTemplate: async () => undefined,
      persistence: null,
    });

    await expect(
      service.launch(
        {
          requestId: "launch-pr-42",
          goal: "Review and complete this change",
          project: {
            kind: "pull_request",
            projectId: "prj_app",
            cwd: "/projects/app",
            pullRequest: {
              number: 42,
              url: "https://github.com/acme/app/pull/42",
              title: "Fix login",
            },
          },
          template: PULL_REQUEST_TEMPLATE,
        },
        host,
        { verifiedPullRequest },
      ),
    ).resolves.toMatchObject({ ok: true, workspaceId: "wks_owned" });
    expect(preparePullRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        project: { projectId: "prj_app", cwd: "/projects/app" },
        prUrl: "https://github.com/acme/app/pull/42",
        prNumber: 42,
      }),
    );
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/worktrees/pr-42-owned",
        packId: "pull-request.v1",
        reviewSource: verifiedPullRequest,
        goal: expect.stringContaining("https://github.com/acme/app/pull/42"),
      }),
    );
  });

  test("rejects verified source metadata that does not match the selected project", async () => {
    const start = vi.fn();
    const runtime = { withHost: vi.fn(), start, command: vi.fn() } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({ runtime, persistence: null });
    const result = await service.launch(
      {
        requestId: "mismatched-pr",
        goal: "Review change",
        project: {
          kind: "pull_request",
          projectId: "prj_app",
          cwd: "/projects/app",
          pullRequest: { number: 42, url: "https://github.com/acme/app/pull/42", title: "Change" },
        },
        template: PULL_REQUEST_TEMPLATE,
      },
      host,
      {
        prepared: { workspaceId: "wks_pr", cwd: "/worktrees/pr-42", name: "Change" },
        verifiedPullRequest: {
          kind: "pull_request",
          number: 43,
          headOid: "a".repeat(40),
          remoteDigest: "b".repeat(64),
          sourceDigest: "c".repeat(64),
        },
      },
    );
    expect(result).toMatchObject({ ok: false, code: "pr_source_mismatch" });
    expect(start).not.toHaveBeenCalled();
  });

  test("rejects a direct PR launch without verified source before creating a workspace", async () => {
    const preparePullRequest = vi.fn();
    const start = vi.fn();
    const service = createFactoryLaunchService({
      runtime: { withHost: vi.fn(), start } as unknown as FactoryRuntime,
      preparePullRequest,
      persistence: null,
    });
    await expect(
      service.launch(
        {
          requestId: "unverified-pr",
          goal: "Review",
          project: {
            kind: "pull_request",
            projectId: "p",
            cwd: "/project",
            pullRequest: {
              number: 42,
              title: "Change",
              url: "https://github.com/acme/app/pull/42",
            },
          },
          template: PULL_REQUEST_TEMPLATE,
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: false, code: "intake_pr_review_required" });
    expect(preparePullRequest).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  test("rejects changed PR evidence for the same durable launch after restart", async () => {
    const saved = new Map<string, FactoryLaunchCheckpoint>();
    const persistence: FactoryLaunchPersistence = {
      async load(_cwd, key) {
        return saved.get(key) ?? null;
      },
      async save(_cwd, checkpoint) {
        saved.set(checkpoint.logicalKey ?? checkpoint.fingerprint, checkpoint);
      },
    };
    let launchFingerprint = "";
    const start = vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
      launchFingerprint = input.launchFingerprint!;
      return { ...formedSnapshot("confirm_recovery"), launchFingerprint };
    });
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start,
      snapshot: vi.fn(async () => ({ ...formedSnapshot("confirm_recovery"), launchFingerprint })),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const deps = {
      runtime,
      persistence,
      writeTemplate: async () => undefined,
      verifyOwnedReview: async () => undefined,
    };
    const input = {
      requestId: "same-pr",
      goal: "Review change",
      project: {
        kind: "pull_request" as const,
        projectId: "p",
        cwd: "/project",
        pullRequest: { number: 42, url: "https://github.com/acme/app/pull/42", title: "Change" },
      },
      template: PULL_REQUEST_TEMPLATE,
    };
    const proof = {
      kind: "pull_request" as const,
      number: 42,
      headOid: "a".repeat(40),
      remoteDigest: "b".repeat(64),
      sourceDigest: "c".repeat(64),
    };
    const prepared = await prepareOwnedReview({
      sourceCwd: "/work/pr",
      requestId: "proof-test",
      host,
      title: "PR",
    });
    const options = {
      prepared,
      verifiedPullRequest: proof,
    };
    const first = createFactoryLaunchService(deps);
    expect((await first.launch(input, host, options)).ok).toBe(true);
    expect(
      (
        await first.launch(input, host, {
          ...options,
          verifiedPullRequest: { ...proof, headOid: "d".repeat(40) },
        })
      ).code,
    ).toBe("request_conflict");
    const reopened = createFactoryLaunchService(deps);
    expect((await reopened.launch(input, host, options)).ok).toBe(true);
    for (const changed of [
      { ...proof, headOid: "d".repeat(40) },
      { ...proof, sourceDigest: "e".repeat(64) },
    ]) {
      const retry = createFactoryLaunchService(deps);
      expect(["request_conflict", "pr_source_mismatch"]).toContain(
        (await retry.launch(input, host, { ...options, verifiedPullRequest: changed })).code,
      );
    }
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("prepares an opened folder for a requirement change with the pull-request pack", async () => {
    const prepareExisting = vi.fn();
    const start = vi.fn(async () => formedSnapshot("confirm_recovery"));
    const runtime = {
      withHost: vi.fn(),
      start,
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareExisting,
      prepareOwnedReview,
      verifyOwnedReview: async () => undefined,
      writeTemplate: async () => undefined,
      persistence: null,
    });

    await expect(
      service.launch(
        {
          requestId: "launch-req-1",
          goal: "Add GET /health",
          project: {
            kind: "existing",
            cwd: "/projects/notes",
            projectId: "prj_notes",
            issue: { kind: "user_provided_issue", identifier: "123" },
          },
          template: REQUIREMENT_PR_TEMPLATE,
        },
        host,
      ),
    ).resolves.toMatchObject({ ok: true, workspaceId: "wks_owned" });
    expect(prepareOwnedReview).toHaveBeenCalledWith(
      expect.objectContaining({ sourceCwd: "/projects/notes", projectId: "prj_notes" }),
    );
    expect(prepareExisting).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/projects/notes-owned",
        packId: "pull-request.v1",
        goal: "Add GET /health",
        reviewSource: { kind: "user_provided_issue", identifier: "123" },
      }),
    );
  });

  test("uses distinct owned worktrees for separate requests and reuses an exact retry identity", async () => {
    const allocate = vi.fn(async (input: PrepareOwnedReviewWorkspaceInput) =>
      prepareOwnedReview(input),
    );
    const request = {
      requestId: "request-1",
      goal: "Fix bug",
      project: { kind: "existing" as const, cwd: "/projects/app", projectId: "prj" },
      template: REQUIREMENT_PR_TEMPLATE,
    };
    await Promise.all([
      prepareLaunchWorkspace(request, host, { prepareOwnedReview: allocate }),
      prepareLaunchWorkspace({ ...request, requestId: "request-2" }, host, {
        prepareOwnedReview: allocate,
      }),
      prepareLaunchWorkspace(request, host, { prepareOwnedReview: allocate }),
    ]);
    expect(allocate.mock.calls[0]![0].requestId).not.toBe(allocate.mock.calls[1]![0].requestId);
    expect(allocate.mock.calls[0]![0].requestId).toBe(allocate.mock.calls[2]![0].requestId);
  });

  test("keeps prepared workspace and formed snapshot when approval dispatch fails", async () => {
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot()),
      command: vi.fn(async () => {
        throw new Error("dispatch unavailable");
      }),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_partial",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_partial",
      snapshot: { factoryId: "factory_launch01", status: "forming" },
    });
  });

  test("rejects a template whose target does not match before creating a directory", async () => {
    const prepareNew = vi.fn();
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({ runtime, prepareNew, persistence: null });

    await expect(
      service.launch({ ...launchInput(), template: MAINTENANCE_TEMPLATE }, host),
    ).resolves.toMatchObject({ ok: false, code: "template_target_mismatch" });
    expect(prepareNew).not.toHaveBeenCalled();
  });

  test("rejects reusing a request id for different inputs", async () => {
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot("confirm_recovery")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_1",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });
    await service.launch(launchInput(), host, APPROVED_OPTIONS);

    await expect(
      service.launch({ ...launchInput(), goal: "A different app" }, host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("forwards model effort and treats it as part of launch identity", async () => {
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot("confirm_recovery")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_effort",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await service.launch(launchInput(), host, { ...APPROVED_OPTIONS, modelEffort: "high" });

    expect(runtime.start).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "wks_effort", modelEffort: "high" }),
    );
    await expect(
      service.launch(launchInput(), host, { ...APPROVED_OPTIONS, modelEffort: "low" }),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("normalizes direct RPC model effort into runtime and launch identity", async () => {
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot("confirm_recovery")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_direct_effort",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await service.launch({ ...launchInput(), modelEffort: "high" }, host, APPROVED_OPTIONS);
    expect(runtime.start).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "wks_direct_effort", modelEffort: "high" }),
    );
    await expect(
      service.launch({ ...launchInput(), modelEffort: "low" }, host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("preserves the legacy omitted-effort execution fingerprint", async () => {
    let loadedFingerprint: string | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load(_cwd, fingerprint) {
        loadedFingerprint = fingerprint;
        return null;
      },
      async save() {},
    };
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start: vi.fn(async () => formedSnapshot("confirm_recovery")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_legacy_effort",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence,
    });
    const input = launchInput();
    const expectedLegacyFingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          input: { ...input, requestId: undefined },
          attachments: [],
          approvedIntent: APPROVED_OPTIONS.approvedIntent,
          executionStrategy: null,
        }),
      )
      .digest("hex");

    await service.launch(input, host, APPROVED_OPTIONS);

    expect(loadedFingerprint).toBe(expectedLegacyFingerprint);
    await expect(
      service.launch({ ...input, modelEffort: "default" }, host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: true, workspaceId: "wks_legacy_effort" });
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  test("allows the same request id to retry a failure before workspace creation", async () => {
    let attempts = 0;
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(async () => formedSnapshot("confirm_recovery")),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("host temporarily unavailable");
        return { workspaceId: "wks_retry", cwd: "/projects/tiny-app", name: "Tiny app" };
      },
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence: null,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: null,
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      workspaceId: "wks_retry",
    });
    expect(attempts).toBe(2);
  });

  test("retries a prepared failure before runtime.start with the same workspace", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    let writeAttempts = 0;
    const prepareNew = vi.fn(async () => ({
      workspaceId: "wks_prepared",
      cwd: "/projects/tiny-app",
      name: "Tiny app",
    }));
    const writeTemplate = vi.fn(async () => {
      writeAttempts += 1;
      if (writeAttempts === 1) throw new Error("template write unavailable");
    });
    const start = vi.fn(async () => formedSnapshot("confirm_recovery"));
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start,
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate,
      pinIntent: vi.fn(async () => ({
        schemaVersion: 1 as const,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      })),
      persistence,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_prepared",
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      workspaceId: "wks_prepared",
    });
    expect(prepareNew).toHaveBeenCalledTimes(1);
    expect(writeTemplate).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("recovers when saving the created Factory checkpoint fails", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    let saveAttempts = 0;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        saveAttempts += 1;
        if (saveAttempts === 2) throw new Error("checkpoint disk full");
        checkpoint = next;
      },
    };
    const factoryIds: string[] = [];
    let launchFingerprint: string | undefined;
    const recovered = formedSnapshot("confirm_recovery");
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [...factoryIds] })),
      start: vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
        launchFingerprint = input.launchFingerprint;
        factoryIds.push(recovered.factoryId);
        return recovered;
      }),
      snapshot: vi.fn(async () => ({ ...recovered, launchFingerprint })),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_checkpoint",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: vi.fn(async () => ({
        schemaVersion: 1 as const,
        factoryId: recovered.factoryId,
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      })),
      persistence,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_checkpoint",
      snapshot: { factoryId: recovered.factoryId },
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      snapshot: { factoryId: recovered.factoryId },
    });
    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot).toHaveBeenCalledTimes(1);
    expect(saveAttempts).toBe(3);
  });

  test("retries an accept_plan command after the first dispatch fails", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const start = vi.fn(async () => formedSnapshot());
    let launchFingerprint: string | undefined;
    let commandAttempts = 0;
    const command = vi.fn(async () => {
      commandAttempts += 1;
      if (commandAttempts === 1) throw new Error("accept dispatch unavailable");
      return { ...formedSnapshot(), revision: 4, status: "running" };
    });
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start: vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
        launchFingerprint = input.launchFingerprint;
        return start();
      }),
      snapshot: vi.fn(async () => ({ ...formedSnapshot(), launchFingerprint })),
      command,
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_accept_retry",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent: vi.fn(async () => ({
        schemaVersion: 1 as const,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      })),
      persistence,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_accept_retry",
      snapshot: { pendingDecision: { id: "accept_plan" } },
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      snapshot: { status: "running", revision: 4 },
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledTimes(2);
  });

  test("does not let a changed payload reuse a retryable request id", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const writeTemplate = vi.fn(async () => {
      throw new Error("template write unavailable");
    });
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start: vi.fn(),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_conflict",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate,
      persistence,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_conflict",
    });
    await expect(
      service.launch({ ...launchInput(), goal: "Build a different app" }, host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
    expect(writeTemplate).toHaveBeenCalledTimes(1);
  });

  test("joins concurrent matching retries instead of starting twice", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    let writeAttempts = 0;
    const startEntered = deferred<void>();
    const releaseStart = deferred<FactorySnapshot>();
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [] })),
      start: vi.fn(async () => {
        startEntered.resolve();
        return await releaseStart.promise;
      }),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_concurrent",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: vi.fn(async () => {
        writeAttempts += 1;
        if (writeAttempts === 1) throw new Error("template write unavailable");
      }),
      pinIntent: vi.fn(async () => ({
        schemaVersion: 1 as const,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      })),
      persistence,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
    });
    const retryOne = service.launch(launchInput(), host, APPROVED_OPTIONS);
    const retryTwo = service.launch(launchInput(), host, APPROVED_OPTIONS);
    await startEntered.promise;
    expect(runtime.start).toHaveBeenCalledTimes(1);
    releaseStart.resolve(formedSnapshot("confirm_recovery"));
    await expect(Promise.all([retryOne, retryTwo])).resolves.toEqual([
      expect.objectContaining({ ok: true }),
      expect.objectContaining({ ok: true }),
    ]);
    expect(runtime.start).toHaveBeenCalledTimes(1);
  });

  test("does not retry a prepared failure when persistence is disabled", async () => {
    const prepareNew = vi.fn(async () => ({
      workspaceId: "wks_unsafe_retry",
      cwd: "/projects/tiny-app",
      name: "Tiny app",
    }));
    const writeTemplate = vi.fn(async () => {
      throw new Error("template write unavailable");
    });
    const runtime = {
      withHost: vi.fn(),
      start: vi.fn(),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const service = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate,
      persistence: null,
    });

    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_unsafe_retry",
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_unsafe_retry",
    });
    expect(prepareNew).toHaveBeenCalledTimes(1);
    expect(writeTemplate).toHaveBeenCalledTimes(1);
    expect(runtime.start).not.toHaveBeenCalled();
  });

  test("retries a prepared durable launch without creating a second Factory", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const factoryIds: string[] = [];
    let fingerprint: string | undefined;
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [...factoryIds] })),
      start: vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
        fingerprint = input.launchFingerprint;
        factoryIds.push("factory_launch01");
        throw new Error("response lost after Factory creation");
      }),
      snapshot: vi.fn(async () => ({
        ...formedSnapshot("confirm_recovery"),
        launchFingerprint: fingerprint,
      })),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const prepareNew = vi.fn(async () => ({
      workspaceId: "wks_retry",
      cwd: "/projects/tiny-app",
      name: "Tiny app",
    }));
    const service = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1 as const,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence,
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: false,
      workspaceId: "wks_retry",
    });
    await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
      ok: true,
      snapshot: { factoryId: "factory_launch01" },
    });
    expect(prepareNew).toHaveBeenCalledTimes(1);
    expect(runtime.start).toHaveBeenCalledTimes(1);
    await expect(
      service.launch({ ...launchInput(), goal: "changed" }, host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: false, code: "request_conflict" });
  });

  test("recovers an interrupted start from durable state after plugin restart", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const factoryIds: string[] = [];
    const recovered = formedSnapshot("confirm_recovery");
    let launchFingerprint: string | undefined;
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [...factoryIds] })),
      start: vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
        launchFingerprint = input.launchFingerprint;
        factoryIds.push(recovered.factoryId);
        throw new Error("plugin stopped after the ledger was created");
      }),
      snapshot: vi.fn(async () => ({ ...recovered, launchFingerprint })),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const prepareNew = async () => ({
      workspaceId: "wks_durable",
      cwd: "/projects/tiny-app",
      name: "Tiny app",
    });
    const firstService = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence,
    });
    await expect(firstService.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject(
      {
        ok: false,
        workspaceId: "wks_durable",
      },
    );

    const restartedService = createFactoryLaunchService({
      runtime,
      prepareNew,
      writeTemplate: async () => undefined,
      pinIntent: async () => ({
        schemaVersion: 1,
        factoryId: "factory_launch01",
        digest: APPROVED_OPTIONS.approvedIntent.digest,
        intent: APPROVED_INTENT,
      }),
      persistence,
    });
    await expect(
      restartedService.launch(
        { ...launchInput(), requestId: "launch-after-restart" },
        host,
        APPROVED_OPTIONS,
      ),
    ).resolves.toMatchObject({
      ok: true,
      workspaceId: "wks_durable",
      snapshot: { factoryId: "factory_launch01" },
    });
    expect(runtime.start).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot).toHaveBeenCalledWith({
      cwd: "/projects/tiny-app",
      workspaceId: "wks_durable",
      factoryId: "factory_launch01",
    });
  });

  test.each([
    ["missing", undefined],
    ["different", "f".repeat(64)],
  ])(
    "rejects a persisted Factory with a %s launch fingerprint",
    async (_label, persistedFingerprint) => {
      const persistence: FactoryLaunchPersistence = {
        async load(_cwd, fingerprint) {
          return {
            schemaVersion: 1,
            requestId: "prior-request",
            fingerprint,
            baselineFactoryIds: [],
            factoryId: "factory_launch01",
          };
        },
        async save() {
          throw new Error("must not rewrite a conflicting checkpoint");
        },
      };
      const snapshot = vi.fn(async () => ({
        ...formedSnapshot("confirm_recovery"),
        launchFingerprint: persistedFingerprint,
      }));
      const pinIntent = vi.fn();
      const command = vi.fn();
      const runtime = {
        withHost: vi.fn(),
        preflight: vi.fn(),
        start: vi.fn(),
        snapshot,
        command,
      } as unknown as FactoryRuntime;
      const service = createFactoryLaunchService({
        runtime,
        prepareNew: async () => ({
          workspaceId: "wks_durable",
          cwd: "/projects/tiny-app",
          name: "Tiny app",
        }),
        writeTemplate: async () => undefined,
        pinIntent,
        persistence,
      });

      await expect(service.launch(launchInput(), host, APPROVED_OPTIONS)).resolves.toMatchObject({
        ok: false,
        code: "launch_state_conflict",
        workspaceId: "wks_durable",
        snapshot: null,
      });
      expect(snapshot).toHaveBeenCalledWith({
        cwd: "/projects/tiny-app",
        workspaceId: "wks_durable",
        factoryId: "factory_launch01",
      });
      expect(runtime.start).not.toHaveBeenCalled();
      expect(pinIntent).not.toHaveBeenCalled();
      expect(command).not.toHaveBeenCalled();
    },
  );

  test("never adopts an unrelated Factory that appeared after an interrupted launch", async () => {
    let checkpoint: FactoryLaunchCheckpoint | null = null;
    const persistence: FactoryLaunchPersistence = {
      async load() {
        return checkpoint;
      },
      async save(_cwd, next) {
        checkpoint = next;
      },
    };
    const factoryIds: string[] = [];
    let launchFingerprint: string | undefined;
    const unrelated = { ...formedSnapshot("confirm_recovery"), factoryId: "factory_unrelated01" };
    const recovered = formedSnapshot("confirm_recovery");
    const runtime = {
      withHost: vi.fn(),
      preflight: vi.fn(async () => ({ factoryIds: [...factoryIds] })),
      start: vi.fn(async (input: Parameters<FactoryRuntime["start"]>[0]) => {
        launchFingerprint = input.launchFingerprint;
        factoryIds.push(unrelated.factoryId, recovered.factoryId);
        throw new Error("plugin stopped after the ledger was created");
      }),
      snapshot: vi.fn(async ({ factoryId }: { factoryId: string }) =>
        factoryId === recovered.factoryId
          ? { ...recovered, launchFingerprint }
          : { ...unrelated, launchFingerprint: "f".repeat(64) },
      ),
      command: vi.fn(),
    } as unknown as FactoryRuntime;
    const pinIntent = vi.fn(async () => ({
      schemaVersion: 1 as const,
      factoryId: recovered.factoryId,
      digest: APPROVED_OPTIONS.approvedIntent.digest,
      intent: APPROVED_INTENT,
    }));
    const dependencies = {
      runtime,
      prepareNew: async () => ({
        workspaceId: "wks_durable",
        cwd: "/projects/tiny-app",
        name: "Tiny app",
      }),
      writeTemplate: async () => undefined,
      pinIntent,
      persistence,
    };

    await expect(
      createFactoryLaunchService(dependencies).launch(launchInput(), host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({ ok: false, workspaceId: "wks_durable" });
    await expect(
      createFactoryLaunchService(dependencies).launch(launchInput(), host, APPROVED_OPTIONS),
    ).resolves.toMatchObject({
      ok: true,
      snapshot: { factoryId: recovered.factoryId },
    });
    expect(pinIntent).toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: recovered.factoryId }),
    );
    expect(pinIntent).not.toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: unrelated.factoryId }),
    );
  });
});
