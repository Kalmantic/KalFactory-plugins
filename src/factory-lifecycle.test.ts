import { describe, expect, test } from "vitest";
import { factoryRunControls, snapshotRestoresEngine } from "./factory-lifecycle.shared";
import type { FactoryStationControlState } from "./factory-station-control.shared";

const maker: FactoryStationControlState = {
  stationId: "station_maker",
  generation: 2,
  status: "started",
  controlState: null,
  pauseError: null,
  provider: "codex/gpt-5.5",
};

describe("Factory Stop, Pause, and Resume", () => {
  test("reading Floor never restores workers by itself", () => {
    expect(snapshotRestoresEngine()).toBe(false);
  });

  test("a live working Factory can stop or pause, not resume", () => {
    expect(
      factoryRunControls({
        status: "running",
        engineAttached: true,
        activityRevision: 4,
        controls: [maker],
      }),
    ).toEqual({
      canStop: true,
      canPause: true,
      canResume: false,
      canRecover: false,
      resumeRestarts: false,
      stopLabel: "Stop Factory",
      pauseLabel: "Pause Factory",
      resumeLabel: "Resume Factory",
      recoverLabel: "Recover",
      recoverAction: "none",
      considerNewRun: false,
      detachedLead: null,
      recoverLead: null,
    });
  });

  test("a paused station offers Resume and Stop, not Pause", () => {
    expect(
      factoryRunControls({
        status: "running",
        engineAttached: true,
        activityRevision: 4,
        controls: [{ ...maker, controlState: "paused" }],
      }),
    ).toMatchObject({
      canStop: true,
      canPause: false,
      canResume: true,
      resumeRestarts: false,
      detachedLead: null,
    });
  });

  test("a running Factory with no attached engine offers Resume or Stop instead of silent restore", () => {
    expect(
      factoryRunControls({
        status: "running",
        engineAttached: false,
        activityRevision: undefined,
        controls: [],
      }),
    ).toMatchObject({
      canStop: true,
      canPause: false,
      canResume: true,
      resumeRestarts: false,
      detachedLead:
        "Workers are not attached. Resume to continue this Factory, or Stop to release it.",
      canRecover: false,
      recoverLead: null,
    });
  });

  test("an archived Factory can resume from the checkpoint and does not show Stop", () => {
    expect(
      factoryRunControls({
        status: "archived",
        engineAttached: false,
        activityRevision: 4,
        controls: [],
      }),
    ).toMatchObject({
      canStop: false,
      canPause: false,
      canResume: true,
      resumeRestarts: true,
    });
  });

  test("after Stop, FloorActionStrip owns Restart — toolbar hides Resume and Recover", () => {
    expect(
      factoryRunControls({
        status: "archived",
        engineAttached: false,
        activityRevision: 4,
        controls: [],
        pendingDecisionId: "archived_restart",
      }),
    ).toMatchObject({
      canStop: false,
      canPause: false,
      canResume: false,
      canRecover: false,
      resumeRestarts: true,
      recoverLead: null,
      detachedLead: null,
    });
  });

  test("provider stall FloorActionStrip owns Retry/Stop — toolbar hides Recover and Stop", () => {
    expect(
      factoryRunControls({
        status: "waiting_for_provider",
        engineAttached: false,
        activityRevision: 4,
        controls: [],
        pendingDecisionId: "waiting_for_provider",
        error: "A provider could not complete this station.",
        providerCategory: "unknown",
      }),
    ).toMatchObject({
      canStop: false,
      canResume: false,
      canRecover: false,
      recoverLead: null,
    });
  });

  test("quota stall still diagnoses Recover action, but strip owns the chrome", () => {
    expect(
      factoryRunControls({
        status: "waiting_for_provider",
        engineAttached: false,
        activityRevision: 4,
        controls: [],
        pendingDecisionId: "waiting_for_provider",
        error: "Provider usage limit reached.",
        providerCategory: "quota",
      }),
    ).toMatchObject({
      canStop: false,
      canRecover: false,
      recoverAction: "retry",
      considerNewRun: true,
      recoverLead: null,
    });
  });

  test("exhausted quota Recover action is new_run, but strip owns the chrome", () => {
    expect(
      factoryRunControls({
        status: "waiting_for_provider",
        engineAttached: false,
        activityRevision: 4,
        controls: [],
        pendingDecisionId: "waiting_for_provider",
        error: "Provider usage limit reached.",
        providerCategory: "quota",
        quotaExhausted: true,
      }),
    ).toMatchObject({
      canRecover: false,
      recoverAction: "new_run",
      considerNewRun: true,
      recoverLead: null,
    });
  });

  test("hides Stop after every worker finishes", () => {
    expect(
      factoryRunControls({
        status: "running",
        hideStop: true,
        engineAttached: true,
        activityRevision: 9,
        controls: [{ ...maker, status: "completed" }],
      }),
    ).toMatchObject({
      canStop: false,
      canPause: false,
    });
  });

  test("gitless Recover continues without asking the user to init Git", () => {
    expect(
      factoryRunControls({
        status: "needs_attention",
        engineAttached: false,
        activityRevision: 1,
        controls: [],
        pendingDecisionId: "confirm_recovery",
        error: "this folder does not have git initialized",
        gitPresent: false,
      }),
    ).toMatchObject({
      canRecover: true,
      recoverAction: "retry",
      recoverLead: expect.stringMatching(/opens Git/i),
    });
    expect(
      factoryRunControls({
        status: "needs_attention",
        engineAttached: false,
        activityRevision: 1,
        controls: [],
        pendingDecisionId: "confirm_recovery",
        error: "this folder does not have git initialized",
        gitPresent: false,
      }).recoverLead,
    ).not.toMatch(/does not have git/i);
  });

  test("a missing runnable receipt Recover names the host check", () => {
    expect(
      factoryRunControls({
        status: "needs_attention",
        engineAttached: false,
        activityRevision: 36,
        controls: [],
        error: "Delivery requires the runnable receipt",
      }),
    ).toMatchObject({
      canRecover: true,
      recoverAction: "retry",
      recoverLead: expect.stringMatching(/runnable receipt/i),
      detachedLead: null,
    });
  });
});
