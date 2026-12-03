import {
  MISSING_RUNNABLE_RECEIPT,
  shouldShowFactoryHostCheck,
} from "./factory-host-check-eligibility.shared";
import { isDeliveredStatus } from "./factory-output-actions.shared";
import { canStartApp } from "./factory-run-ui.shared";

export type FactoryReviewFixAction = "start_repair" | "accept_plan" | "continue_improving";

export interface FactoryReviewActionSnapshot {
  factoryId: string;
  status: string;
  mode?: "pull_request" | "greenfield_product";
  activityRevision?: number;
  retryActivityRevision?: number;
  runnable?: { ready: boolean; crashed: boolean; startCommand: readonly string[] } | null;
  previewUrl?: string | null;
  receipts?: { runnable?: boolean };
  error?: string | null;
  pendingDecision?: { id: string; options: readonly { id: string }[] } | null;
}

export interface FactoryReviewAction {
  label: string;
  disabled: boolean;
  reason: string | null;
  detail: string;
}

export interface FactoryReviewActions {
  run: FactoryReviewAction;
  fix: FactoryReviewAction & { action: FactoryReviewFixAction | null };
  hostCheckSettings: boolean;
}

/** Presentation only: the existing command/RPC remains the authorization boundary. */
export function factoryReviewActions(
  snapshot: FactoryReviewActionSnapshot | null | undefined,
  pending: { busy?: boolean; runPending?: boolean } = {},
): FactoryReviewActions {
  const hostCheckSettings = shouldShowFactoryHostCheck(snapshot, snapshot?.factoryId ?? null);
  const canRun = Boolean(
    snapshot &&
    canStartApp({
      ready: Boolean(snapshot.runnable?.ready && !snapshot.runnable.crashed),
      previewUrl: snapshot.previewUrl ?? null,
      startCommand: snapshot.runnable?.startCommand ?? [],
    }),
  );
  const run: FactoryReviewAction = {
    label: pending.runPending ? "Starting app…" : snapshot?.previewUrl ? "Open app" : "Run app",
    disabled: Boolean(pending.busy || pending.runPending || !canRun),
    reason:
      pending.busy || pending.runPending
        ? "Wait for the current operation to finish."
        : !canRun
          ? "A recorded app start command or running preview is not available yet."
          : null,
    detail: "Runs the captured app locally; it does not rerun tests or independent review.",
  };
  let action: FactoryReviewFixAction | null = null;
  let label = "Fix issues";
  let detail = "Uses this Factory's existing recovery path and retains independent review.";
  let reason: string | null = "No supported fix is available for this Factory yet.";
  const decision = snapshot?.pendingDecision;
  const offered = (id: string) => decision?.options.some((option) => option.id === id) === true;
  const activityAvailable =
    snapshot?.activityRevision !== undefined &&
    (snapshot.retryActivityRevision === undefined ||
      snapshot.retryActivityRevision === snapshot.activityRevision);

  if (!snapshot) {
    reason = "Select a saved Factory before requesting a fix.";
  } else if (decision?.id === "managed_pi_recovery_required") {
    reason = "Manual recovery is required. Open Agent Squad to export diagnostics.";
    detail =
      "Factory retained the workspace and cannot safely continue until the previous Pi work has been reviewed.";
  } else if (snapshot.status === "forming" || snapshot.status === "running") {
    reason = "Review the current work on Agent Squad before requesting another fix.";
  } else if (
    (snapshot.status === "needs_attention" || snapshot.status === "archived") &&
    decision?.id === "review_exhausted" &&
    offered("new_run")
  ) {
    detail = "Opens a linked repair run with the original brief and Checker finding for approval.";
    if (activityAvailable) {
      action = "start_repair";
      reason = null;
    } else {
      reason = "Factory progress is unavailable. Refresh Agent Squad before requesting a repair.";
    }
  } else if (snapshot.status === "archived") {
    reason = "This Factory is stopped. Use Restart Factory explicitly to continue its checkpoint.";
  } else if (snapshot.error === MISSING_RUNNABLE_RECEIPT) {
    reason = hostCheckSettings
      ? "Open Host check settings to retry runnable proof without restarting agents."
      : "Runnable proof is missing. Review the delivery blocker on Agent Squad.";
  } else if (
    (snapshot.status === "needs_attention" || snapshot.status === "waiting_for_provider") &&
    offered("retry")
  ) {
    detail =
      "Retries the supported checkpoint; Factory retains its Maker and independent Checker gates.";
    if (activityAvailable) {
      action = "accept_plan";
      reason = null;
    } else {
      reason = "Factory progress is unavailable. Refresh Agent Squad before retrying.";
    }
  } else if (isDeliveredStatus(snapshot.status)) {
    label = "Continue improving";
    action = "continue_improving";
    reason = null;
    detail =
      "Opens a linked continuation for review and approval; it does not silently change the delivered app.";
  }

  if (pending.busy || pending.runPending) {
    reason = "Wait for the current operation to finish.";
  }
  return {
    run,
    fix: { label, action, disabled: action === null || reason !== null, reason, detail },
    hostCheckSettings,
  };
}
