import type { FactoryIntakeReadiness, FactoryIntakeState } from "./contracts.shared";

type AgentStatus = "idle" | "running" | "initializing" | "error" | "closed";

export interface PlanningPresentation {
  phase: FactoryIntakeReadiness["phase"] | "checking";
  canReview: boolean;
  question: string | null;
  message: string;
}

/** Readiness comes from the server; local pending work can only veto it. */
export function planningPresentation(input: {
  readiness?: FactoryIntakeReadiness;
  agentStatus?: AgentStatus | null;
  inputBusy: boolean;
  submissionFailed?: boolean;
  canBuildNow?: boolean;
}): PlanningPresentation {
  const state = (phase: PlanningPresentation["phase"], message: string): PlanningPresentation => ({
    phase,
    message,
    question: null,
    canReview: false,
  });
  if (input.submissionFailed)
    return state(
      "unavailable",
      "Your reply was not sent. Retry it in the conversation before reviewing the brief.",
    );
  if (input.inputBusy)
    return state(
      "working",
      "Your reply is pending. The brief updates automatically after it is processed.",
    );
  if (input.agentStatus === "running" || input.agentStatus === "initializing")
    return state("working", "Updating your brief…");
  if (input.agentStatus === "closed")
    return state("unavailable", "This planner is closed. Your brief and documents are saved.");
  if (input.agentStatus === "error")
    return state(
      "unavailable",
      "The planner needs attention. Resolve the error in the conversation to continue.",
    );
  if (!input.readiness || !input.agentStatus)
    return state("checking", "Checking planning progress…");
  switch (input.readiness.phase) {
    case "working":
      return state("working", "Updating your brief…");
    case "needs_input":
      return {
        ...state(
          "needs_input",
          input.canBuildNow
            ? "Reply below, or choose Skip remaining questions and build."
            : "Reply below, or say Skip / Use best judgment.",
        ),
        question: input.readiness.question,
      };
    case "ready_for_review":
      return {
        ...state("ready_for_review", "Your brief and team are ready. Review them before starting."),
        canReview: true,
      };
    case "unavailable":
      return state("unavailable", input.readiness.message);
  }
}

export function isPlanningReviewRace(code: string | null): boolean {
  return code === "intake_planner_busy" || code === "intake_requirements_incomplete";
}

export function planningSteps(status: FactoryIntakeState["status"], reviewOpen: boolean) {
  const current =
    status === "starting" || status === "started" ? 2 : status === "reviewed" || reviewOpen ? 1 : 0;
  return ["Discuss", "Review brief", "Start"].map((label, index) => ({
    label,
    state:
      status === "started" || index < current
        ? ("complete" as const)
        : index === current
          ? ("current" as const)
          : ("upcoming" as const),
  }));
}
