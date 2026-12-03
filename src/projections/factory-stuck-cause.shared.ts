import type { FactorySnapshot } from "./factory-snapshot.shared";
import { displayNameForTask, taskNeedsPermission } from "./watch-squads.shared";

export interface FactoryStuckCause {
  title: string;
  detail: string;
  source: "decision" | "permission" | "failure";
}

/** Only persisted decision, agent activity, and report evidence may explain a blocker. */
export function factoryStuckCause(snapshot: FactorySnapshot): FactoryStuckCause | null {
  const decision = snapshot.pendingDecision;
  if (decision && decision.id !== "accept_plan") {
    return {
      title: "Factory needs your decision",
      detail: concise(`${decision.question} ${decision.whyNow}`),
      source: "decision",
    };
  }
  const permission = snapshot.watch.tasks.find(taskNeedsPermission);
  if (permission) {
    return {
      title: `${displayNameForTask(permission)} needs permission`,
      detail: "The agent is waiting for a host permission decision.",
      source: "permission",
    };
  }
  const failed = snapshot.watch.tasks.find((task) => task.status === "failed");
  if (!failed) return null;
  const reportFinding = snapshot.runReport?.chains.find(
    (chain) => chain.id === failed.id && (chain.verdict === "reject" || chain.verdict === "failed"),
  )?.excerpt;
  return {
    title: `${displayNameForTask(failed)} stopped`,
    detail: concise(
      reportFinding ||
        snapshot.error ||
        "The station failed. Open its agent conversation to inspect the cause.",
    ),
    source: "failure",
  };
}

function concise(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 220 ? `${oneLine.slice(0, 219).trimEnd()}…` : oneLine;
}
