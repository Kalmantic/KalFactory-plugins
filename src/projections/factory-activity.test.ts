import { describe, expect, test } from "vitest";
import {
  claimCompletionPulseToken,
  deriveFactoryActivityTransition,
  reconcileFactoryActivityNotices,
  retainActivityEvents,
  retainCompletionPulseClaims,
  type FactoryActivityEvent,
  type FactoryActivityFrame,
  type FactoryActivityTask,
} from "./factory-activity.shared";

function task(
  id: string,
  role: string,
  status: FactoryActivityTask["status"],
  dependsOn: readonly string[] = [],
): FactoryActivityTask {
  return { id, role, status, dependsOn };
}

function frame(
  revision: number,
  tasks: readonly FactoryActivityTask[],
  overrides: Partial<FactoryActivityFrame> = {},
): FactoryActivityFrame {
  return {
    factoryId: "factory_alpha",
    revision,
    status: "running",
    tasks,
    pendingDecision: null,
    ...overrides,
  };
}

describe("Factory activity transitions", () => {
  test("stays silent on initial hydration and when a different Factory replaces the frame", () => {
    const current = frame(4, [task("station_design", "design", "started")]);
    expect(deriveFactoryActivityTransition(null, current)).toEqual({
      events: [],
      completedTaskIds: [],
    });
    expect(
      deriveFactoryActivityTransition(current, {
        ...current,
        factoryId: "factory_beta",
        revision: 1,
      }),
    ).toEqual({ events: [], completedTaskIds: [] });
  });

  test("ignores duplicate and stale revisions from overlapping polls", () => {
    const working = frame(7, [task("station_design", "design", "started")]);
    const staleDone = frame(6, [task("station_design", "design", "completed")]);
    const duplicateDone = frame(7, [task("station_design", "design", "completed")]);

    expect(deriveFactoryActivityTransition(working, staleDone)).toEqual({
      events: [],
      completedTaskIds: [],
    });
    expect(deriveFactoryActivityTransition(working, duplicateDone)).toEqual({
      events: [],
      completedTaskIds: [],
    });
  });

  test("coalesces a dependency-linked completion and start into one handoff", () => {
    const design = task("station_design", "design", "started");
    const architecture = task("station_architecture", "architecture", "queued", ["station_design"]);
    const transition = deriveFactoryActivityTransition(
      frame(8, [design, architecture]),
      frame(9, [
        { ...design, status: "completed" },
        { ...architecture, status: "started" },
      ]),
    );

    expect(transition.completedTaskIds).toEqual(["station_design"]);
    expect(transition.events).toEqual([
      {
        id: "factory_alpha:9:handoff:station_design:station_architecture",
        kind: "handoff",
        title: "Designer Leah → CTO Owen",
        detail: "CTO Owen picked up what Designer Leah handed over.",
        taskIds: ["station_design", "station_architecture"],
      },
    ]);
  });

  test("announces real engine handoffs while the command revision is unchanged", () => {
    const maker = { ...task("station_maker", "implementation", "started"), label: "Timer Builder" };
    const checker = {
      ...task("station_checker", "checking", "queued", [maker.id]),
      label: "Acceptance Checker",
    };
    const before = frame(2, [maker, checker], { activityRevision: 10 });
    const after = frame(
      2,
      [
        { ...maker, status: "completed" },
        { ...checker, status: "started" },
      ],
      { activityRevision: 12 },
    );
    expect(deriveFactoryActivityTransition(before, after)).toMatchObject({
      completedTaskIds: [maker.id],
      events: [
        {
          id: "factory_alpha:2:engine12:handoff:station_maker:station_checker",
          title: "Timer Builder → Acceptance Checker",
        },
      ],
    });
    expect(deriveFactoryActivityTransition(after, after).events).toEqual([]);
    expect(deriveFactoryActivityTransition(after, before).events).toEqual([]);
    expect(
      deriveFactoryActivityTransition(after, { ...before, revision: 1, activityRevision: 20 })
        .events,
    ).toEqual([]);
  });

  test("keeps unrelated parallel completion and start as separate notices", () => {
    const product = task("station_product", "discovery", "started");
    const integration = task("station_integration", "integration", "queued");
    const transition = deriveFactoryActivityTransition(
      frame(2, [product, integration]),
      frame(3, [
        { ...product, status: "completed" },
        { ...integration, status: "started" },
      ]),
    );

    expect(transition.events.map((event) => event.kind)).toEqual(["completed", "started"]);
    expect(transition.events[0]?.title).toBe("Product Sam completed");
    expect(transition.events[1]?.title).toBe("Integrator Kim started");
  });

  test("announces newly failed stations and changed decisions once", () => {
    const checking = task("station_checking", "checking", "started");
    const previous = frame(11, [checking]);
    const next = frame(12, [{ ...checking, status: "failed" }], {
      status: "needs_attention",
      pendingDecision: { id: "retry", question: "Retry independent review?" },
    });
    const transition = deriveFactoryActivityTransition(previous, next);

    expect(transition.events.map((event) => event.kind)).toEqual(["failed", "decision"]);
    expect(transition.events[0]?.title).toBe("Reviewer Noor needs attention");
    expect(transition.events[1]).toMatchObject({
      title: "Factory needs your decision",
      detail: "Retry independent review?",
    });
    expect(deriveFactoryActivityTransition(next, { ...next, revision: 13 }).events).toEqual([]);
  });

  test("explains permission from persisted agent activity, without a timer guess", () => {
    const station = task("station_implementation", "implementation", "started");
    const transition = deriveFactoryActivityTransition(
      frame(10, [station]),
      frame(11, [{ ...station, needsPermission: true }]),
    );
    expect(transition.events).toMatchObject([
      {
        kind: "permission",
        title: "Creator Kai needs permission",
        detail: "It is waiting for you to allow a command.",
      },
    ]);
  });

  test("decision notice shows persisted reason when the Governor provides it", () => {
    const transition = deriveFactoryActivityTransition(
      frame(1, []),
      frame(2, [], {
        pendingDecision: {
          id: "repair",
          question: "Repair the rejected change?",
          whyNow: "The checker found a missing test.",
        },
      }),
    );
    expect(transition.events).toMatchObject([
      {
        kind: "decision",
        detail: "Repair the rejected change? The checker found a missing test.",
      },
    ]);
  });

  test("retains unexpired failure and decision notices across later routine revisions", () => {
    const retained = retainActivityEvents(
      [
        event("failed", "failure"),
        event("decision", "decision"),
        event("started", "old-start"),
        event("started", "latest-start"),
      ],
      3,
    );

    expect(retained.map(({ id }) => id)).toEqual(["failure", "decision", "latest-start"]);
  });

  test.each(["verified", "verified_with_gaps", "delivered_single_path"] as const)(
    "clears stale and newly derived notices after successful delivery: %s",
    (status) => {
      expect(
        reconcileFactoryActivityNotices(
          [
            event("started", "started"),
            event("handoff", "handoff"),
            event("completed", "completed"),
            event("failed", "failed"),
            event("decision", "decision"),
          ],
          status,
        ),
      ).toEqual([]);
    },
  );

  test("preserves failure and decision attention outside successful delivery", () => {
    const notices = [event("failed", "failed"), event("decision", "decision")];
    expect(reconcileFactoryActivityNotices(notices, "needs_attention")).toBe(notices);
  });

  test("claims each completion pulse token once and bounds claims to active tasks", () => {
    const first = claimCompletionPulseToken({}, "station_design", "factory:9:station_design");
    expect(first.claimed).toBe(true);
    const duplicate = claimCompletionPulseToken(
      first.claims,
      "station_design",
      "factory:9:station_design",
    );
    expect(duplicate.claimed).toBe(false);

    const next = claimCompletionPulseToken(
      duplicate.claims,
      "station_design",
      "factory:12:station_design",
    );
    expect(next.claimed).toBe(true);
    expect(retainCompletionPulseClaims(next.claims, ["station_build"])).toEqual({});
  });
});

function event(kind: FactoryActivityEvent["kind"], id: string): FactoryActivityEvent {
  return { id, kind, title: id, detail: id, taskIds: [] };
}
