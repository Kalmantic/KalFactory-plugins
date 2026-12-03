import type { FactoryIntakeStateV2 } from "./contracts.shared";

export type FactoryPrepareStageState = "complete" | "current" | "upcoming";

export interface FactoryPrepareStage {
  label: string;
  detail: string;
  state: FactoryPrepareStageState;
}

export function canSkipPlanning(input: {
  agentStatus?: string | null;
  inputBusy: boolean;
  submissionFailed: boolean;
  busy: boolean;
}): boolean {
  return input.agentStatus === "idle" && !input.inputBusy && !input.submissionFailed && !input.busy;
}

export function formatPrepareElapsed(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(clamped / 60);
  const rest = clamped % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function stage(
  label: string,
  detail: string,
  state: FactoryPrepareStageState,
): FactoryPrepareStage {
  return { label, detail, state };
}

function stepLine(item: FactoryPrepareStage): string {
  return `${item.label} · ${item.detail}`;
}

/** A persisted request is not evidence that a finalizer is still running. */
export function buildNowPresentation(input: {
  phase: NonNullable<FactoryIntakeStateV2["buildNow"]>["phase"];
  active?: boolean;
  message?: string | null;
}) {
  if (input.phase === "started") {
    const stages = [
      stage("Factory brief", "complete", "complete"),
      stage("Start workers", "complete", "complete"),
      stage("Agent Squad", "ready", "complete"),
    ];
    return {
      title: "Your Factory is ready",
      message: "Opening Agent Squad. Pause or steer the team there.",
      canRetry: false,
      working: false,
      stages,
      steps: stages.map(stepLine),
    };
  }
  if (input.phase === "failed" || input.active === false) {
    const stages = [
      stage("Conversation", "saved", "complete"),
      stage("Start workers", "waiting", "current"),
      stage("Agent Squad", "next", "upcoming"),
    ];
    return {
      title: "Factory start needs attention",
      message:
        input.message ??
        "The start was interrupted. Retry using the saved conversation and the same Factory request.",
      canRetry: true,
      working: false,
      stages,
      steps: stages.map(stepLine),
    };
  }
  if (input.active !== true) {
    const stages = [
      stage("Conversation", "saved", "complete"),
      stage("Start workers", "checking", "current"),
      stage("Agent Squad", "next", "upcoming"),
    ];
    return {
      title: "Checking Factory start",
      message:
        "Waiting for the host to confirm the saved start request. No additional start is needed.",
      canRetry: false,
      working: true,
      stages,
      steps: stages.map(stepLine),
    };
  }
  if (input.phase === "starting") {
    const stages = [
      stage("Factory brief", "complete", "complete"),
      stage("Start workers", "in progress", "current"),
      stage("Agent Squad", "next", "upcoming"),
    ];
    return {
      title: "Starting your Factory",
      message:
        "The assumed brief is ready. Starting the selected workflow with an independent Checker.",
      canRetry: false,
      working: true,
      stages,
      steps: stages.map(stepLine),
    };
  }
  const stages = [
    stage("Factory brief", "in progress", "current"),
    stage("Start workers", "next", "upcoming"),
    stage("Agent Squad", "next", "upcoming"),
  ];
  return {
    title: "Creating your Factory",
    message:
      "Filling missing details with labeled assumptions and checking the team. The Factory will open automatically.",
    canRetry: false,
    working: true,
    stages,
    steps: stages.map(stepLine),
  };
}

export function justBuildLaunchProgress(elapsedSeconds: number): {
  title: string;
  message: string;
  activity: string;
  working: true;
  stages: FactoryPrepareStage[];
} {
  const elapsed = Math.max(0, Math.floor(elapsedSeconds));
  const current = elapsed < 12 ? 0 : elapsed < 28 ? 1 : elapsed < 48 ? 2 : 3;
  const labels = ["Create Factory", "Start planner", "Write Factory brief", "Open Agent Squad"];
  const details = ["in progress", "in progress", "in progress", "next"];
  const activities = [
    "Creating the Factory project",
    "Opening the Factory and starting the planner",
    "Writing the Factory brief from your goal",
    "Forming Maker and Checker, then opening Agent Squad. This usually takes a few minutes",
  ];
  return {
    title: "Creating your Factory",
    message: "Just build is creating the Factory from your goal. This usually takes a few minutes.",
    activity: activities[current] ?? activities[3]!,
    working: true,
    stages: labels.map((label, index) =>
      stage(
        label,
        index < current ? "complete" : index === current ? details[index]! : "next",
        index < current ? "complete" : index === current ? "current" : "upcoming",
      ),
    ),
  };
}

export function buildNowLiveActivity(input: {
  phase: NonNullable<FactoryIntakeStateV2["buildNow"]>["phase"];
  active?: boolean;
  message?: string | null;
  plannerStatus?: string | null;
  elapsedSeconds: number;
  hasReview?: boolean;
}): string {
  const progress = buildNowPresentation(input);
  if (!progress.working) return progress.message;
  if (input.phase === "starting") return "Starting Maker and Checker workers in Agent Squad";
  if (input.phase === "started") return "Opening Agent Squad";
  if (input.hasReview) return "Assumed brief is written. Checking the team, then starting workers";
  if (input.plannerStatus === "running" || input.plannerStatus === "initializing")
    return "The planner is writing the assumed brief and team";
  const elapsed = Math.max(0, Math.floor(input.elapsedSeconds));
  if (elapsed < 25) return "Filling missing details with labeled assumptions";
  if (elapsed < 70) return "Choosing the Maker and Checker team";
  if (elapsed < 130) return "Checking the brief before workers start";
  return "Still preparing Agent Squad. This can take a few minutes";
}
