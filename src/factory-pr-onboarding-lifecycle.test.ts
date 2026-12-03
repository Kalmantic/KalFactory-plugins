import { expect, test, vi } from "vitest";
import {
  openPrOnboarding,
  prOnboardingDraft,
  needsPrSelectionRefresh,
  type PrOnboardingDependencies,
  type PrProjectChoice,
  type PrOnboardingDraft,
} from "./factory-pr-onboarding.shared";

type Model = ReturnType<typeof openPrOnboarding>;
type LaunchInput = Parameters<PrOnboardingDependencies["launch"]>[0];
type LaunchResult = Awaited<ReturnType<PrOnboardingDependencies["launch"]>>;

const folder: PrProjectChoice = {
  projectId: "prj_lifecycle",
  rootPath: "/fixture/pr-lifecycle",
  displayName: "PR lifecycle fixture",
  projectKind: "git",
};
const repository = {
  projectId: folder.projectId,
  cwd: folder.rootPath,
  owner: "fixture",
  repo: "pr-lifecycle",
  displayName: folder.displayName,
};
const pull = {
  number: 44,
  title: "PR review lifecycle fixture",
  url: "https://github.com/fixture/pr-lifecycle/pull/44",
  isDraft: false,
};
const planningResult: LaunchResult = {
  ok: true,
  code: null,
  message: "PM review ready",
  workspaceId: "wks_pm_review_44",
  destination: "planning",
};

function deferred<T>() {
  let complete: (value: T) => void = () => {
    throw new Error("Deferred result is not initialized");
  };
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, resolve: (value: T) => complete(value) };
}

function launcherPort() {
  let nextRequest = 0;
  const calls: LaunchInput[] = [];
  const callListeners = new Set<() => void>();
  // This typed dependency adapter models the prepare service's request identity,
  // not a provider/transport. No worktree or agent is created by this test.
  const operations = new Map<string, ReturnType<typeof deferred<LaunchResult>>>();
  const deps: PrOnboardingDependencies = {
    listProjects: async () => [folder],
    pickProject: async () => folder,
    resolve: async () => ({ ok: true, message: null, project: repository }),
    list: async () => ({ ok: true, message: null, pullRequests: [pull] }),
    requestId: () => `request-${++nextRequest}`,
    launch: (input) => {
      calls.push(input);
      for (const listener of callListeners) listener();
      let operation = operations.get(input.requestId);
      if (!operation) {
        operation = deferred<LaunchResult>();
        operations.set(input.requestId, operation);
      }
      return operation.promise;
    },
  };
  return {
    deps,
    calls,
    settle: (result: LaunchResult = planningResult) =>
      operations.forEach((operation) => operation.resolve(result)),
    settleRequest: (requestId: string, result: LaunchResult = planningResult) =>
      operations.get(requestId)?.resolve(result),
    waitForCalls: async (count: number) => {
      if (calls.length >= count) return;
      await new Promise<void>((resolve) => {
        const listener = () => {
          if (calls.length >= count) {
            callListeners.delete(listener);
            resolve();
          }
        };
        callListeners.add(listener);
      });
    },
  };
}

async function idle(model: Model) {
  if (model.getState().pending === null) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = model.subscribe(() => {
      if (model.getState().pending === null) {
        unsubscribe();
        resolve();
      }
    });
  });
}

test("pending PR prepare retains its request identity when the launcher closes and remounts", async () => {
  const port = launcherPort();
  const first = openPrOnboarding(port.deps);
  let restored: Model | null = null;
  const starts: Promise<void>[] = [];
  try {
    await idle(first);
    await first.chooseProject(folder);
    first.toggle(44);
    first.review();
    starts.push(first.start());
    expect(port.calls).toHaveLength(1);
    expect(first.getState()).toMatchObject({ step: "results", pending: "start", selected: [44] });
    const originalRequestId = port.calls[0]?.requestId;
    const draft = prOnboardingDraft(first.getState());
    first.close();

    restored = openPrOnboarding(port.deps, draft);
    await idle(restored);
    starts.push(restored.start());
    expect(port.calls).toHaveLength(2);
    expect(port.calls[1]?.requestId).toBe(originalRequestId);
    port.settle();
    await Promise.all(starts);
    expect(restored.getState().outcomes).toEqual([
      {
        number: 44,
        ok: true,
        workspaceId: "wks_pm_review_44",
        destination: "planning",
        code: null,
        message: "PM review ready",
      },
    ]);
  } finally {
    first.close();
    restored?.close();
    port.settle();
    await Promise.all(starts);
  }
});

function reviewDraft(selected: number[] = [44]): Partial<PrOnboardingDraft> {
  return {
    step: "review",
    folder,
    project: repository,
    origin: "pulls",
    pulls: [
      pull,
      {
        ...pull,
        number: 45,
        title: "Second PR",
        url: "https://github.com/fixture/pr-lifecycle/pull/45",
      },
    ],
    selected,
    instructions: "Inspect scope before implementation",
    outcomes: [],
  };
}

test("successful single preparation publishes a settled durable planning result before its navigation callback closes the model", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, reviewDraft());
  const callbacks: { pending: string | null; draft: PrOnboardingDraft; requestId: string }[] = [];
  port.deps.onPrepared = (prepared) => {
    callbacks.push({
      pending: model.getState().pending,
      draft: prepared.draft,
      requestId: prepared.requestId,
    });
    model.close();
  };
  await idle(model);
  const pending = model.start();
  port.settle();
  await pending;
  expect(callbacks).toHaveLength(1);
  expect(callbacks[0]?.pending).toBeNull();
  expect(callbacks[0]?.draft).toMatchObject({
    step: "results",
    requestIds: { 44: port.calls[0]?.requestId },
    outcomes: [{ number: 44, ok: true, workspaceId: "wks_pm_review_44", destination: "planning" }],
  });
  const restored = openPrOnboarding(port.deps, callbacks[0]?.draft);
  try {
    await idle(restored);
    await restored.start(44);
    expect(port.calls).toHaveLength(1);
    expect(callbacks).toHaveLength(1);
    expect(restored.getState().outcomes).toEqual(callbacks[0]?.draft.outcomes);
  } finally {
    restored.close();
  }
});

test("duplicate pending actions cannot prepare the same PR twice", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, reviewDraft());
  await idle(model);
  const first = model.start(44);
  try {
    await model.start(44);
    await model.start();
    expect(port.calls).toHaveLength(1);
    expect(Object.isFrozen(model.getState().requestIds)).toBe(true);
    expect(prOnboardingDraft(model.getState()).requestIds).toEqual({
      44: port.calls[0]?.requestId,
    });
  } finally {
    model.close();
    port.settle();
    await first;
  }
});

test("closing an old host scope fences late preparation and never emits navigation", async () => {
  const port = launcherPort();
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  const model = openPrOnboarding(port.deps, reviewDraft());
  await idle(model);
  const pending = model.start();
  model.close();
  port.settle();
  await pending;
  expect(prepared).toBe(0);
  expect(model.getState().outcomes).toEqual([]);
});

test("a subscriber that closes after completion publication prevents a stale navigation callback", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, reviewDraft());
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  await idle(model);
  model.subscribe(() => {
    if (model.getState().pending === null && model.getState().outcomes.length) model.close();
  });
  const pending = model.start();
  port.settle();
  await pending;
  expect(model.getState().outcomes[0]?.workspaceId).toBe("wks_pm_review_44");
  expect(prepared).toBe(0);
});

test("partial failure with a created workspace stays accessible without automatic navigation or duplicate prepare", async () => {
  const port = launcherPort();
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  const model = openPrOnboarding(port.deps, reviewDraft());
  try {
    await idle(model);
    const pending = model.start();
    port.settle({
      ...planningResult,
      ok: false,
      code: "planner_unavailable",
      message: "PM access needs attention",
    });
    await pending;
    await model.start(44);
    expect(model.getState().outcomes).toEqual([
      {
        number: 44,
        ok: false,
        code: "planner_unavailable",
        message: "PM access needs attention",
        workspaceId: "wks_pm_review_44",
        destination: "planning",
      },
    ]);
    expect(prepared).toBe(0);
    expect(port.calls).toHaveLength(1);
  } finally {
    model.close();
  }
});

test("a batch starts both PR preparations before either finishes and never auto-opens a sibling", async () => {
  const port = launcherPort();
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  const model = openPrOnboarding(port.deps, reviewDraft([44, 45]));
  await idle(model);
  const pending = model.start();
  try {
    expect(model.getState().requestIds).toEqual({ 44: "request-1", 45: "request-2" });
    await port.waitForCalls(2);
    expect(port.calls.map((call) => call.pullRequest?.number)).toEqual([44, 45]);
    port.settleRequest("request-1");
    await vi.waitFor(() => expect(model.getState().outcomes).toHaveLength(1));
    expect(model.getState().outcomes.map((result) => result.number)).toEqual([44]);
    expect(model.getState().pending).toBe("start");
    expect(prepared).toBe(0);
    port.settleRequest("request-2", { ...planningResult, workspaceId: "wks_pm_review_45" });
    await pending;
    expect(model.getState().outcomes.map((result) => result.number)).toEqual([44, 45]);
    expect(prepared).toBe(0);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("one PR can fail and be shown while a sibling continues preparing", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, reviewDraft([44, 45]));
  const prepared: number[] = [];
  port.deps.onPrepared = (value) => prepared.push(value.outcome.number);
  await idle(model);
  const run = model.start();
  try {
    await port.waitForCalls(2);
    port.settleRequest("request-2", {
      ok: false,
      code: "planner_unavailable",
      message: "Provider unavailable",
      workspaceId: null,
    });
    await vi.waitFor(() => expect(model.getState().outcomes).toHaveLength(1));
    expect(model.getState()).toMatchObject({
      pending: "start",
      outcomes: [{ number: 45, ok: false, message: "Provider unavailable" }],
    });
    port.settleRequest("request-1");
    await run;
    expect(model.getState().outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 44, ok: true }),
        expect.objectContaining({ number: 45, ok: false }),
      ]),
    );
    expect(prepared).toEqual([]);
  } finally {
    model.close();
    port.settle();
    await run;
  }
});

test("a restored durable identity replaces the renderer's new ID while preparation is pending", async () => {
  const port = launcherPort();
  const originalLaunch = port.deps.launch;
  port.deps.launch = (input) => {
    input.onRequestIdResolved?.("restored-request");
    return originalLaunch(input);
  };
  const prepared: string[] = [];
  port.deps.onPrepared = (value) => prepared.push(value.requestId);
  const model = openPrOnboarding(port.deps, reviewDraft());
  await idle(model);
  const pending = model.start();
  try {
    expect(model.getState().requestIds[44]).toBe("restored-request");
    port.settle();
    await pending;
    expect(prepared).toEqual(["restored-request"]);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("explicit recovery targets only the missing PR and preserves its preallocated identity and known sibling", async () => {
  const port = launcherPort();
  const known = {
    number: 44,
    workspaceId: "wks_pm_review_44",
    destination: "planning" as const,
    message: "PM review ready",
  };
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft([44, 45]),
    step: "results",
    outcomes: [known],
    requestIds: { 44: "known-id", 45: "pending-id" },
  });
  const prepared: number[] = [];
  port.deps.onPrepared = (value) => {
    prepared.push(value.outcome.number);
  };
  await idle(model);
  const pending = model.start(45);
  try {
    expect(
      port.calls.map((call) => ({ number: call.pullRequest?.number, requestId: call.requestId })),
    ).toEqual([{ number: 45, requestId: "pending-id" }]);
    port.settle({ ...planningResult, workspaceId: "wks_pm_review_45" });
    await pending;
    expect(model.getState().outcomes[0]).toEqual(known);
    expect(prepared).toEqual([45]);
    await model.start(44);
    await model.start(99);
    expect(port.calls).toHaveLength(1);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("stale PR selections need a fresh list, not a targeted retry with old request identity", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft(),
    step: "results",
    outcomes: [{ number: 44, workspaceId: null, code: "intake_pr_changed", message: "PR changed" }],
    requestIds: { 44: "old-pr-revision" },
  });
  try {
    await idle(model);
    await model.start(44);
    expect(port.calls).toEqual([]);
    expect(model.getState().error).toBe("Refresh pull requests before retrying this selection.");
  } finally {
    model.close();
  }
});

test("restored planning and legacy Factory destinations remain accessible and are never re-prepared or auto-opened", async () => {
  const port = launcherPort();
  const outcomes = [
    {
      number: 44,
      workspaceId: "wks_known_planning",
      destination: "planning" as const,
      message: "PM review ready",
    },
    {
      number: 45,
      workspaceId: "wks_known_factory",
      destination: "factory" as const,
      message: "Factory ready",
    },
  ];
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft([44, 45]),
    step: "results",
    outcomes,
  });
  try {
    await idle(model);
    await model.start();
    expect(model.getState().outcomes).toEqual(outcomes);
    expect(port.calls).toEqual([]);
    expect(prepared).toBe(0);
  } finally {
    model.close();
  }
});

test("requirement action zero remains distinct from PR preparation and cannot emit PM navigation", async () => {
  const port = launcherPort();
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft(),
    origin: "requirement",
    selected: [],
    instructions: "Add a health check",
  });
  await idle(model);
  await model.start(44);
  expect(port.calls).toEqual([]);
  const pending = model.start(0);
  try {
    expect(port.calls[0]?.pullRequest).toBeUndefined();
    expect(port.calls[0]?.requestId).toBe("request-1");
    expect(model.getState().requestIds).toEqual({ 0: "request-1" });
    port.settle({ ...planningResult, destination: "factory", workspaceId: "wks_requirement" });
    await pending;
    await model.start(0);
    expect(port.calls).toHaveLength(1);
    expect(prepared).toBe(0);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("only explicit PR-list refresh replaces unknown request identities while preserving created workspaces", async () => {
  const port = launcherPort();
  port.deps.list = async () => ({
    ok: true,
    message: null,
    pullRequests: reviewDraft([44, 45]).pulls ?? [],
  });
  const known = {
    number: 44,
    workspaceId: "wks_known",
    destination: "planning" as const,
    message: "PM review ready",
  };
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft([44, 45]),
    step: "results",
    outcomes: [known],
    requestIds: { 44: "known-request", 45: "unknown-old-request" },
  });
  await idle(model);
  await model.refreshProjects();
  expect(model.getState().requestIds).toEqual({ 44: "known-request", 45: "unknown-old-request" });
  await model.refreshPulls();
  expect(model.getState().requestIds).toEqual({});
  expect(model.getState().outcomes).toEqual([known]);
  const pending = model.start(45);
  try {
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]?.pullRequest?.number).toBe(45);
    expect(port.calls[0]?.requestId).not.toBe("unknown-old-request");
    port.settle();
    await pending;
    expect(model.getState().outcomes[0]).toEqual(known);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("a missing unresolved selection requires a fresh pull list and cannot silently launch or disappear into an empty result", async () => {
  const port = launcherPort();
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft(),
    step: "results",
    pulls: [],
    requestIds: { 44: "stale-selection" },
  });
  try {
    await idle(model);
    expect(needsPrSelectionRefresh(model.getState())).toBe(true);
    await model.start(44);
    expect(port.calls).toEqual([]);
    expect(model.getState().error).toBe("Refresh pull requests before retrying this selection.");
    await model.recoverStalePulls();
    expect(model.getState()).toMatchObject({
      step: "pulls",
      pending: null,
      selected: [],
      requestIds: {},
      pulls: [pull],
    });
    expect(needsPrSelectionRefresh(model.getState())).toBe(false);
    expect(port.calls).toEqual([]);
  } finally {
    model.close();
  }
});

test("a disappeared completed sibling stays accessible and cannot turn the remaining batch into automatic navigation", async () => {
  const port = launcherPort();
  const known = {
    number: 44,
    workspaceId: "wks_completed_pr_44",
    destination: "planning" as const,
    message: "PM review ready",
  };
  const pulls = reviewDraft([44, 45]).pulls?.filter((item) => item.number === 45) ?? [];
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft([44, 45]),
    step: "results",
    pulls,
    outcomes: [known],
  });
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  await idle(model);
  expect(needsPrSelectionRefresh(model.getState())).toBe(false);
  const pending = model.start();
  try {
    expect(
      port.calls.map((call) => ({
        number: call.pullRequest?.number,
        selectedCount: call.selectedCount,
      })),
    ).toEqual([{ number: 45, selectedCount: 2 }]);
    port.settle({ ...planningResult, workspaceId: "wks_pm_review_45" });
    await pending;
    expect(model.getState().outcomes[0]).toEqual(known);
    expect(model.getState().selected).toEqual([44, 45]);
    expect(prepared).toBe(0);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});

test("stale-list recovery and same-repository reselection preserve a prepared sibling and skip duplicate preparation", async () => {
  const port = launcherPort();
  port.deps.list = async () => ({
    ok: true,
    message: null,
    pullRequests: reviewDraft([44, 45]).pulls ?? [],
  });
  const known = {
    number: 44,
    workspaceId: "wks_already_prepared",
    destination: "planning" as const,
    message: "PM review ready",
  };
  const model = openPrOnboarding(port.deps, {
    ...reviewDraft([44, 45]),
    step: "results",
    outcomes: [
      known,
      { number: 45, workspaceId: null, code: "intake_pr_changed", message: "PR changed" },
    ],
    requestIds: { 44: "known", 45: "stale" },
  });
  let prepared = 0;
  port.deps.onPrepared = () => {
    prepared += 1;
  };
  await idle(model);
  await model.recoverStalePulls();
  model.toggle(45);
  expect(model.getState().outcomes).toEqual([known]);
  model.toggle(44);
  expect(model.getState().outcomes).toEqual([known]);
  model.review();
  const pending = model.start();
  try {
    expect(port.calls.map((call) => call.pullRequest?.number)).toEqual([45]);
    expect(port.calls[0]?.requestId).not.toBe("stale");
    port.settle({ ...planningResult, workspaceId: "wks_new_revision_45" });
    await pending;
    expect(model.getState().outcomes[0]).toEqual(known);
    expect(prepared).toBe(0);
  } finally {
    model.close();
    port.settle();
    await pending;
  }
});
