import { describe, expect, test } from "vitest";
import {
  factoryReviewActions,
  type FactoryReviewActionSnapshot,
} from "./factory-review-actions.shared";
import { MISSING_RUNNABLE_RECEIPT } from "./factory-host-check-eligibility.shared";

const base: FactoryReviewActionSnapshot = {
  factoryId: "factory_review",
  status: "needs_attention",
  activityRevision: 12,
  retryActivityRevision: 12,
  runnable: { ready: true, crashed: false, startCommand: ["npm", "start"] },
  receipts: { runnable: true },
  pendingDecision: { id: "station_failed", options: [{ id: "retry" }, { id: "stop" }] },
};

describe.each(["pull_request", "greenfield_product"] as const)("review actions: %s", (mode) => {
  const snapshot = (
    patch: Partial<FactoryReviewActionSnapshot> = {},
  ): FactoryReviewActionSnapshot => ({ ...base, mode, ...patch });

  test("runs the app without claiming to run checks", () => {
    const { run } = factoryReviewActions(snapshot());
    expect(run).toMatchObject({ label: "Run app", disabled: false, reason: null });
    expect(run.detail).toContain("does not rerun tests");
    expect(factoryReviewActions(snapshot({ previewUrl: "http://127.0.0.1:3141/" })).run.label).toBe(
      "Open app",
    );
  });

  test("runs recorded command even after a failed readiness attempt, matching existing app launch policy", () => {
    expect(
      factoryReviewActions(
        snapshot({ runnable: { ready: false, crashed: true, startCommand: ["node", "app.js"] } }),
      ).run.disabled,
    ).toBe(false);
  });

  test("missing app command remains visibly unavailable", () => {
    expect(factoryReviewActions(snapshot({ runnable: null })).run).toMatchObject({
      disabled: true,
      reason: expect.stringContaining("not available"),
    });
  });

  test.each(["forming", "running"])(
    "does not dispatch fixes during %s (including paused stations)",
    (status) => {
      expect(factoryReviewActions(snapshot({ status })).fix).toMatchObject({
        action: null,
        disabled: true,
      });
    },
  );

  test("retry is only an explicitly offered checkpoint action", () => {
    expect(factoryReviewActions(snapshot()).fix).toMatchObject({
      action: "accept_plan",
      disabled: false,
    });
    expect(factoryReviewActions(snapshot({ pendingDecision: null })).fix.action).toBeNull();
  });

  test("provider waiting uses its explicit retry, not a new repair", () => {
    expect(factoryReviewActions(snapshot({ status: "waiting_for_provider" })).fix).toMatchObject({
      action: "accept_plan",
      disabled: false,
    });
  });

  test.each([undefined, 11])("missing or stale progress %s cannot retry", (activityRevision) => {
    expect(factoryReviewActions(snapshot({ activityRevision })).fix).toMatchObject({
      action: null,
      disabled: true,
      reason: expect.stringContaining("Refresh"),
    });
  });

  test.each(["needs_attention", "archived"])(
    "exhausted review in %s starts an approved linked repair",
    (status) => {
      const exhausted = snapshot({
        status,
        pendingDecision: { id: "review_exhausted", options: [{ id: "new_run" }] },
      });
      expect(factoryReviewActions(exhausted).fix).toMatchObject({
        action: "start_repair",
        disabled: false,
      });
      expect(factoryReviewActions(exhausted).fix.detail).toContain("for approval");
      expect(factoryReviewActions({ ...exhausted, activityRevision: 11 }).fix.disabled).toBe(true);
      expect(
        factoryReviewActions({
          ...exhausted,
          pendingDecision: { id: "review_exhausted", options: [{ id: "stop" }] },
        }).fix.action,
      ).toBeNull();
    },
  );

  test("a stopped run never silently restarts under Fix issues", () => {
    expect(factoryReviewActions(snapshot({ status: "archived" })).fix).toMatchObject({
      action: null,
      disabled: true,
      reason: expect.stringContaining("Restart Factory explicitly"),
    });
  });

  test.each(["needs_attention", "archived", "verified"])(
    "uncertain Pi work in %s never offers an agent continuation",
    (status) => {
      expect(
        factoryReviewActions(
          snapshot({
            status,
            pendingDecision: {
              id: "managed_pi_recovery_required",
              options: [{ id: "diagnostics" }],
            },
          }),
        ).fix,
      ).toMatchObject({
        action: null,
        disabled: true,
        reason: expect.stringContaining("Manual recovery"),
      });
    },
  );

  test("readiness-only failure directs to narrow host recovery without dispatching stations", () => {
    const actions = factoryReviewActions(
      snapshot({ error: MISSING_RUNNABLE_RECEIPT, receipts: { runnable: false } }),
    );
    expect(actions.hostCheckSettings).toBe(true);
    expect(actions.fix).toMatchObject({
      action: null,
      disabled: true,
      reason: expect.stringContaining("Host check settings"),
    });
  });

  test.each(["verified", "verified_with_gaps", "delivered_single_path"])(
    "%s offers an honestly named continuation",
    (status) => {
      expect(factoryReviewActions(snapshot({ status, pendingDecision: null })).fix).toMatchObject({
        label: "Continue improving",
        action: "continue_improving",
        disabled: false,
      });
    },
  );

  test.each([{ busy: true }, { runPending: true }])(
    "prevents overlapping app/repair operations %j",
    (pending) => {
      const actions = factoryReviewActions(snapshot(), pending);
      expect(actions.run.disabled).toBe(true);
      expect(actions.fix).toMatchObject({
        disabled: true,
        reason: expect.stringContaining("Wait"),
      });
    },
  );
});

test("a missing snapshot cannot run or fix another Factory", () => {
  const actions = factoryReviewActions(null);
  expect(actions.run.disabled).toBe(true);
  expect(actions.fix).toMatchObject({ action: null, disabled: true });
  expect(actions.hostCheckSettings).toBe(false);
});
