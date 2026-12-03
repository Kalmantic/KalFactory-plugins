import { describe, expect, it } from "vitest";
import { planningPresentation, planningSteps, isPlanningReviewRace } from "./planning-view.shared";

describe("Factory planning presentation", () => {
  it("shows the pending question without requiring Review or presenting an error", () => {
    expect(
      planningPresentation({
        readiness: { phase: "needs_input", question: "Who will use this?", message: null },
        canBuildNow: true,
        agentStatus: "idle",
        inputBusy: false,
      }),
    ).toEqual({
      phase: "needs_input",
      canReview: false,
      question: "Who will use this?",
      message: "Reply below, or choose Skip remaining questions and build.",
    });
  });

  it("does not call an idle planner ready without a server-confirmed brief", () => {
    expect(planningPresentation({ agentStatus: "idle", inputBusy: false })).toEqual({
      phase: "checking",
      canReview: false,
      question: null,
      message: "Checking planning progress…",
    });
  });

  it.each(["running", "initializing"] as const)(
    "vetoes stale ready state while %s",
    (agentStatus) => {
      expect(
        planningPresentation({
          readiness: { phase: "ready_for_review", question: null, message: null },
          agentStatus,
          inputBusy: false,
        }),
      ).toEqual({
        phase: "working",
        canReview: false,
        question: null,
        message: "Updating your brief…",
      });
    },
  );

  it("keeps queued or submitting input ahead of an old ready brief", () => {
    expect(
      planningPresentation({
        readiness: { phase: "ready_for_review", question: null, message: null },
        agentStatus: "idle",
        inputBusy: true,
      }),
    ).toEqual({
      phase: "working",
      canReview: false,
      question: null,
      message: "Your reply is pending. The brief updates automatically after it is processed.",
    });
  });

  it("enables Review only after confirmed readiness and an idle conversation", () => {
    expect(
      planningPresentation({
        readiness: { phase: "ready_for_review", question: null, message: null },
        agentStatus: "idle",
        inputBusy: false,
      }),
    ).toEqual({
      phase: "ready_for_review",
      canReview: true,
      question: null,
      message: "Your brief and team are ready. Review them before starting.",
    });
  });

  it("does not reuse a ready brief after the new reply failed to send", () => {
    const failed = planningPresentation({
      readiness: { phase: "ready_for_review", question: null, message: null },
      agentStatus: "idle",
      inputBusy: true,
      submissionFailed: true,
    });
    expect(failed.canReview).toBe(false);
    expect(failed.phase).toBe("unavailable");
    expect(failed.message).toContain("Retry it in the conversation");
  });

  it("does not replace server working state with a cached idle state", () => {
    expect(
      planningPresentation({
        readiness: { phase: "working", question: null, message: null },
        agentStatus: "idle",
        inputBusy: false,
      }).canReview,
    ).toBe(false);
  });

  it("keeps genuine unavailable errors actionable", () => {
    expect(
      planningPresentation({
        readiness: { phase: "unavailable", question: null, message: "Reconnect the host." },
        agentStatus: "idle",
        inputBusy: false,
      }),
    ).toEqual({
      phase: "unavailable",
      canReview: false,
      question: null,
      message: "Reconnect the host.",
    });
  });

  it("treats an incomplete or busy review race as planning, not a red failure", () => {
    expect(isPlanningReviewRace("intake_requirements_incomplete")).toBe(true);
    expect(isPlanningReviewRace("intake_planner_busy")).toBe(true);
    expect(isPlanningReviewRace("intake_document_changed")).toBe(false);
  });

  it("shows real navigation stages, not invented question completion", () => {
    expect(planningSteps("planning", false)).toEqual([
      { label: "Discuss", state: "current" },
      { label: "Review brief", state: "upcoming" },
      { label: "Start", state: "upcoming" },
    ]);
    expect(planningSteps("reviewed", true)).toEqual([
      { label: "Discuss", state: "complete" },
      { label: "Review brief", state: "current" },
      { label: "Start", state: "upcoming" },
    ]);
    expect(planningSteps("reviewed", false)).toEqual(planningSteps("reviewed", true));
    expect(planningSteps("planning", false)[0].state).toBe("current");
    expect(planningSteps("starting", false).at(-1)).toEqual({ label: "Start", state: "current" });
    expect(planningSteps("started", false).every((step) => step.state === "complete")).toBe(true);
  });
});
