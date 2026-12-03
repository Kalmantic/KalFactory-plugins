import type { PluginRepoInsightsResult } from "@openkals/plugin";
import type { StartWorkflow } from "./factory-start.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

export type FactoryAidaState =
  | { kind: "waiting"; message: string }
  | { kind: "unsupported" }
  | { kind: "analyzing" }
  | { kind: "report"; report: PluginRepoInsightsResult }
  | { kind: "error"; message: string };

/** New Build needs source evidence; a PR starts with an existing checkout. */
export function sourceReadyForAida(
  workflow: StartWorkflow,
  snapshot: FactorySnapshot | null,
): boolean {
  if (workflow === "pr") return true;
  if (!snapshot) return false;
  if (snapshot.runnable?.ready || snapshot.receipts?.runnable) return true;
  // Planning contracts are useful repo evidence too; a scan is not a runnable verdict.
  if (
    snapshot.watch.tasks.filter((task) => task.role !== "governor" && task.status === "completed")
      .length >= 2
  )
    return true;
  return snapshot.watch.tasks.some(
    (task) =>
      /implementation|integration|maker/i.test(task.role) &&
      (task.status === "completed" || task.status === "checkpointed"),
  );
}

export interface FactoryAidaCheckpoint {
  token: string;
  label: string;
}

/** Stable milestones, never polling revisions or elapsed-time guesses about loops. */
export function factoryAidaCheckpoint(
  snapshot: FactorySnapshot | null,
): FactoryAidaCheckpoint | null {
  if (!snapshot || snapshot.status === "archived") return null;
  const prefix = snapshot.factoryId;
  if (snapshot.deliveryLabel) {
    return { token: `${prefix}:delivery:${snapshot.deliveryLabel}`, label: "Delivery checkpoint" };
  }
  const decision = snapshot.pendingDecision;
  if (decision && !["accept_plan", "archived_restart"].includes(decision.id)) {
    return {
      token: JSON.stringify([prefix, "decision", decision.id, decision.question, decision.whyNow]),
      label: decision.id === "review_exhausted" ? "Review repair limit" : "Harness needs attention",
    };
  }
  const blocked = snapshot.watch.tasks.find(
    (task) =>
      task.agentActivity === "permission" ||
      task.attentionReason === "permission" ||
      task.status === "failed",
  );
  if (blocked) {
    return {
      token: JSON.stringify([
        prefix,
        blocked.id,
        blocked.status,
        blocked.agentActivity,
        snapshot.error,
      ]),
      label: blocked.status === "failed" ? "Station failure" : "Permission checkpoint",
    };
  }
  const completed = snapshot.watch.tasks.filter(
    (task) => task.role !== "governor" && task.status === "completed",
  ).length;
  const milestone = Math.floor(completed / 2);
  return milestone > 0
    ? {
        token: `${prefix}:milestone:${String(milestone)}`,
        label: `${String(milestone * 2)} stations completed`,
      }
    : null;
}

export function aidaStateFromReport(report: PluginRepoInsightsResult): FactoryAidaState {
  if (report.state === "pending") return { kind: "analyzing" };
  if (report.state === "error") {
    return {
      kind: "error",
      message: report.error?.trim() || "The repo analysis could not finish.",
    };
  }
  return { kind: "report", report };
}

export function aidaCoverageLabel(report: PluginRepoInsightsResult): string {
  const coverage = report.coverage;
  if (!coverage?.scannedRepo) return "Repository source not scanned";
  if (coverage.sessions <= 0) return "Repository source only";
  return `${String(coverage.sessions)} agent ${coverage.sessions === 1 ? "session" : "sessions"} + repository source`;
}

export function aidaCoverageCaveat(report: PluginRepoInsightsResult): string {
  const coverage = report.coverage;
  if (!coverage) return "Session coverage is unavailable.";
  const unsupported = coverage.caveat
    .replace(/^No sessions is not a clean bill of health\.\s*/i, "")
    .trim();
  return coverage.sessions === 0
    ? `No recorded sessions does not mean a clean repo. ${unsupported}`.trim()
    : unsupported;
}
