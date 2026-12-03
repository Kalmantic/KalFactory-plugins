import type { DecisionRequestV1 } from "./contracts.shared";

export type FloorStripDecisionTone = "resume" | "recover" | "leave" | "stop";

export type FloorActionStripAction =
  | {
      kind: "decision";
      optionId: string;
      label: string;
      tone: FloorStripDecisionTone;
    }
  | {
      kind: "diagnostics";
      label: string;
      tone: "diagnostics";
    };

/** Pathways that use FloorActionStrip instead of classic ApprovalBar. */
export function isFloorActionStrip(decisionId: string | null | undefined): boolean {
  return (
    decisionId === "archived_restart" ||
    decisionId === "waiting_for_provider" ||
    decisionId === "managed_pi_recovery_required"
  );
}

/** @deprecated Prefer isFloorActionStrip — kept for call-site clarity on Stopped. */
export function isFloorStoppedStrip(decisionId: string | null | undefined): boolean {
  return decisionId === "archived_restart";
}

export function floorActionStripOwnsDiagnostics(decisionId: string | null | undefined): boolean {
  return isFloorActionStrip(decisionId);
}

export function floorStoppedStripOwnsDiagnostics(decisionId: string | null | undefined): boolean {
  return floorActionStripOwnsDiagnostics(decisionId);
}

export function floorActionStripStatus(
  decision: DecisionRequestV1,
  input: { failedStationLabel?: string | null } = {},
): string {
  if (decision.id === "managed_pi_recovery_required") {
    return "Pi work retained · Manual recovery required";
  }
  if (decision.id === "waiting_for_provider") {
    const station = input.failedStationLabel?.trim() || "Station";
    return `${station} waiting · ${providerStallReason(decision)} · Retry against live pool`;
  }
  const retryLabel = decision.options.find((option) => option.id === "retry")?.label;
  if (retryLabel === "Retry checkpoint") {
    return "Partial work retained · Retry checkpoint to continue";
  }
  return "Factory stopped · Restart to continue";
}

export function floorStoppedStripStatus(
  decision: DecisionRequestV1,
  input: { failedStationLabel?: string | null } = {},
): string {
  return floorActionStripStatus(decision, input);
}

/** Two-line display copy; action availability and dispatch remain decision-owned. */
export function floorActionStripPresentation(
  decision: DecisionRequestV1,
  input: { failedStationLabel?: string | null } = {},
): { title: string; detail: string } {
  const retry = decision.options.find((option) => option.id === "retry");
  if (decision.id === "waiting_for_provider") {
    const station = input.failedStationLabel?.trim() || "Station";
    return {
      title: `${station} is waiting for a provider`,
      detail: `${providerStallReason(decision)}.${retry ? " Retry checks the available provider pool." : ""}`,
    };
  }
  if (decision.id === "archived_restart") {
    if (retry?.label === "Retry checkpoint") {
      return {
        title: "Partial work retained",
        detail: "Retry checkpoint before restarting; partial work is not verified.",
      };
    }
    const newRun = decision.options.some((option) => option.id === "new_run");
    return {
      title: "Factory stopped",
      detail: retry
        ? `Restart from the last checkpoint${newRun ? ", or start a new run" : ""}.`
        : newRun
          ? "Start a new run for a different goal; this checkpoint stays."
          : "The Factory remains stopped.",
    };
  }
  return { title: decision.question, detail: decision.whyNow };
}

export function floorActionStripActions(decision: DecisionRequestV1): FloorActionStripAction[] {
  if (decision.id === "managed_pi_recovery_required") {
    return [{ kind: "diagnostics", label: "Export diagnostics", tone: "diagnostics" }];
  }
  const byId = new Map(decision.options.map((option) => [option.id, option]));
  const actions: FloorActionStripAction[] = [];

  if (decision.id === "waiting_for_provider") {
    const retry = byId.get("retry");
    if (retry) {
      actions.push({
        kind: "decision",
        optionId: retry.id,
        label: retry.label,
        tone: "resume",
      });
    }
    const stop = byId.get("stop");
    if (stop) {
      actions.push({
        kind: "decision",
        optionId: stop.id,
        label: stop.label,
        tone: "stop",
      });
    }
    actions.push({
      kind: "diagnostics",
      label: "Run diagnostics",
      tone: "diagnostics",
    });
    return actions;
  }

  const retry = byId.get("retry");
  if (retry) {
    actions.push({
      kind: "decision",
      optionId: retry.id,
      label: retry.label,
      tone: "resume",
    });
  }
  const newRun = byId.get("new_run");
  if (newRun) {
    actions.push({
      kind: "decision",
      optionId: newRun.id,
      label: newRun.label,
      tone: "recover",
    });
  }
  const stop = byId.get("stop");
  if (stop) {
    actions.push({
      kind: "decision",
      optionId: stop.id,
      label: stop.label,
      tone: "leave",
    });
  }
  actions.push({
    kind: "diagnostics",
    label: "Run diagnostics",
    tone: "diagnostics",
  });
  return actions;
}

export function floorStoppedStripActions(decision: DecisionRequestV1): FloorActionStripAction[] {
  return floorActionStripActions(decision);
}

/** Prefer a short display name for the failed/waiting station on pathway B. */
export function floorStripFailedStationLabel(input: {
  overlayTasks?: readonly { id: string; status?: string }[] | null;
  watchTasks?:
    | readonly {
        id: string;
        role?: string;
        label?: string;
        name?: string;
        status?: string;
      }[]
    | null;
}): string | null {
  const overlayStatusById = new Map(input.overlayTasks?.map((task) => [task.id, task.status]));
  const watchIds = new Set(input.watchTasks?.map((task) => task.id));
  const tasks = [
    ...(input.watchTasks ?? []).map((task) => ({
      ...task,
      status: overlayStatusById.get(task.id) ?? task.status,
    })),
    ...(input.overlayTasks ?? []).filter((task) => !watchIds.has(task.id)),
  ];
  const isGovernor = (task: (typeof tasks)[number]) => {
    const role = "role" in task ? task.role : undefined;
    return role === "governor" || (!role && task.id === "station_governor");
  };
  const task =
    tasks.find((candidate) => !isGovernor(candidate) && candidate.status === "failed") ??
    tasks.find((candidate) => !isGovernor(candidate) && candidate.status === "waiting") ??
    tasks.find(
      (candidate) =>
        isGovernor(candidate) && (candidate.status === "failed" || candidate.status === "waiting"),
    );
  if (!task) {
    return null;
  }
  if ("role" in task && typeof task.role === "string") {
    switch (task.role) {
      case "checking":
        return "Checker";
      case "implementation":
        return "Maker";
      case "discovery":
        return "Discovery";
      case "governor":
        return "Governor";
    }
  }
  if ("label" in task && typeof task.label === "string" && task.label.trim()) {
    return task.label.trim();
  }
  if ("name" in task && typeof task.name === "string" && task.name.trim()) {
    const name = task.name.trim();
    // Legacy callers may still supply a plan name instead of the Watch label.
    const short = /\b(Checker|Maker|Governor|Writer|Reviewer)\b/i.exec(name);
    return short ? short[1].replace(/^./, (c) => c.toUpperCase()) : name;
  }
  if ("role" in task && typeof task.role === "string") {
    return task.role;
  }
  if (task.id.includes("discovery")) {
    return "Discovery";
  }
  if (task.id === "station_governor") {
    return "Governor";
  }
  if (task.id.includes("checker")) {
    return "Checker";
  }
  if (task.id.includes("maker") || task.id.includes("implementation")) {
    return "Maker";
  }
  return null;
}

function providerStallReason(decision: DecisionRequestV1): string {
  const q = decision.question.trim();
  if (q === "A provider could not complete this station.") {
    return "Provider could not finish";
  }
  if (q.endsWith(".")) {
    return q.slice(0, -1);
  }
  return q || "Provider stall";
}
