export type CostlyActionKind =
  | "start_factory"
  | "deploy"
  | "delete_files"
  | "remove_plugin"
  | "reload"
  | "prompt"
  | "retry"
  | "archive"
  | "navigate";

export interface CostlyActionInput {
  kind: CostlyActionKind;
  hostName: string;
  stationCount: number | null;
  costWarning: boolean;
  externalEffect: string | null;
  interruptsRunningWork: boolean;
  alreadyApproved: boolean;
}

export interface CostlyConfirmation {
  required: boolean;
  confirmLabel: "Start Factory" | "Deploy" | "Delete files" | "Interrupt and reload" | null;
  title: string;
  hostName: string;
  estimate: string;
  externalEffect: string | null;
  cancelBehavior: "Cancel leaves this unchanged.";
}

const LARGE_ROSTER = 2;

export function decideCostlyAction(input: CostlyActionInput): CostlyConfirmation {
  const estimate =
    input.stationCount === null ? "Estimate unavailable" : `${input.stationCount} stations`;
  const base = {
    hostName: input.hostName,
    estimate,
    externalEffect: input.externalEffect,
    cancelBehavior: "Cancel leaves this unchanged." as const,
  };
  if (
    input.alreadyApproved ||
    input.kind === "prompt" ||
    input.kind === "retry" ||
    input.kind === "archive" ||
    input.kind === "navigate"
  ) {
    return { required: false, confirmLabel: null, title: input.kind, ...base };
  }
  if (input.kind === "deploy" || input.externalEffect) {
    return { required: true, confirmLabel: "Deploy", title: "Deploy", ...base };
  }
  if (input.kind === "delete_files" || input.kind === "remove_plugin") {
    return { required: true, confirmLabel: "Delete files", title: "Delete files", ...base };
  }
  if (input.kind === "reload" && input.interruptsRunningWork) {
    return {
      required: true,
      confirmLabel: "Interrupt and reload",
      title: "Interrupt and reload",
      ...base,
    };
  }
  const largeRoster = input.stationCount !== null && input.stationCount > LARGE_ROSTER;
  if (input.kind === "start_factory" && (largeRoster || input.costWarning)) {
    return { required: true, confirmLabel: "Start Factory", title: "Start Factory", ...base };
  }
  return { required: false, confirmLabel: null, title: input.kind, ...base };
}
