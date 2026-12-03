import { describe, expect, it } from "vitest";
import {
  buildNowLiveActivity,
  buildNowPresentation,
  canSkipPlanning,
  formatPrepareElapsed,
  justBuildLaunchProgress,
} from "./build-now-view.shared";

describe("one-action Factory planning", () => {
  it("allows AstoStar to skip the interview without repeated best-judgment replies", () => {
    expect(
      canSkipPlanning({
        agentStatus: "idle",
        inputBusy: false,
        submissionFailed: false,
        busy: false,
      }),
    ).toBe(true);
  });

  it.each(["running", "initializing", "closed", "error", null] as const)(
    "does not skip while the planner is %s",
    (agentStatus) => {
      expect(
        canSkipPlanning({ agentStatus, inputBusy: false, submissionFailed: false, busy: false }),
      ).toBe(false);
    },
  );

  it.each(["inputBusy", "submissionFailed", "busy"] as const)(
    "keeps %s from racing the start",
    (guard) => {
      expect(
        canSkipPlanning({
          agentStatus: "idle",
          inputBusy: false,
          submissionFailed: false,
          busy: false,
          [guard]: true,
        }),
      ).toBe(false);
    },
  );

  it("shows real finalization stages with no second Review or Start", () => {
    const progress = buildNowPresentation({ phase: "finalizing", active: true });
    expect(progress.title).toBe("Creating your Factory");
    expect(progress.working).toBe(true);
    expect(progress.canRetry).toBe(false);
    expect(progress.steps).toEqual([
      "Factory brief · in progress",
      "Start workers · next",
      "Agent Squad · next",
    ]);
    expect(progress.stages[0]).toEqual({
      label: "Factory brief",
      detail: "in progress",
      state: "current",
    });
  });

  it("keeps the New Factory screen moving while Just build is still creating the workspace", () => {
    expect(formatPrepareElapsed(0)).toBe("0:00");
    expect(formatPrepareElapsed(75)).toBe("1:15");
    expect(justBuildLaunchProgress(0).activity).toBe("Creating the Factory project");
    expect(justBuildLaunchProgress(20).activity).toContain("Opening the Factory");
    expect(justBuildLaunchProgress(55).activity).toContain("usually takes a few minutes");
    expect(justBuildLaunchProgress(0).stages[0]?.state).toBe("current");
    expect(justBuildLaunchProgress(55).stages[2]?.state).toBe("complete");
    expect(justBuildLaunchProgress(55).stages[3]?.state).toBe("current");
  });

  it("advances preparing copy while the planner is still writing the Floor", () => {
    expect(
      buildNowLiveActivity({
        phase: "finalizing",
        active: true,
        elapsedSeconds: 8,
      }),
    ).toBe("Filling missing details with labeled assumptions");
    expect(
      buildNowLiveActivity({
        phase: "finalizing",
        active: true,
        elapsedSeconds: 40,
      }),
    ).toBe("Choosing the Maker and Checker team");
    expect(
      buildNowLiveActivity({
        phase: "finalizing",
        active: true,
        plannerStatus: "running",
        elapsedSeconds: 200,
      }),
    ).toBe("The planner is writing the assumed brief and team");
  });

  it("provides a retry after an interrupted background operation instead of claiming Working", () => {
    const progress = buildNowPresentation({ phase: "finalizing", active: false });
    expect(progress.title).toBe("Factory start needs attention");
    expect(progress.working).toBe(false);
    expect(progress.canRetry).toBe(true);
    expect(progress.steps).toEqual([
      "Conversation · saved",
      "Start workers · waiting",
      "Agent Squad · next",
    ]);
  });

  it("does not claim a finalizer is running before the host confirms its activity", () => {
    expect(buildNowPresentation({ phase: "finalizing" }).title).toBe("Checking Factory start");
    expect(buildNowPresentation({ phase: "starting" }).title).toBe("Checking Factory start");
    expect(buildNowPresentation({ phase: "started" }).title).toBe("Your Factory is ready");
  });

  it("keeps an actionable Checker failure visible", () => {
    const result = buildNowPresentation({
      phase: "failed",
      active: false,
      message: "Required Checker is unavailable. Choose an available provider.",
    });
    expect(result.canRetry).toBe(true);
    expect(result.message).toBe("Required Checker is unavailable. Choose an available provider.");
  });
});
