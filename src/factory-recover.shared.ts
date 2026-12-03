import { checkpointProgressRequiresNewFactory } from "./factory-checkpoint-progress.shared";
import { MISSING_RUNNABLE_RECEIPT } from "./factory-host-check-eligibility.shared";
import { classifyProviderFailure } from "./harness/failure-class.shared";

export type FloorRecoverAction = "retry" | "resume" | "new_run" | "none";

export interface FloorRecoverPlan {
  canRecover: boolean;
  action: FloorRecoverAction;
  considerNewRun: boolean;
  autoFixGit: boolean;
  recoverLabel: string;
  lead: string | null;
}

const GIT_MISSING =
  /git repository|git initialized|not a git repo|initialize a git|needs a git repository/i;
const GIT_NOT_AUTO_FIXABLE = /inside a git repository|top-level folder/i;

export function gitErrorIsAutoFixable(error: string | null | undefined): boolean {
  return typeof error === "string" && GIT_MISSING.test(error) && !GIT_NOT_AUTO_FIXABLE.test(error);
}

function recoverFailureCategory(status: string | null, error: string | null | undefined): string {
  const classified = classifyProviderFailure({
    status: status ?? "",
    error: error ?? null,
    source: "snapshot",
  });
  if (classified !== "unknown") {
    return classified;
  }
  if (
    /\b(usage credits?|out of (?:usage|tokens?)|token limit|tokens? (?:got |ran )?over)\b/i.test(
      error ?? "",
    )
  ) {
    return "quota";
  }
  return classified;
}

export function diagnoseFloorRecover(input: {
  status?: string | null;
  engineAttached?: boolean;
  pendingDecisionId?: string | null;
  error?: string | null;
  gitPresent?: boolean | null;
  providerCategory?: string | null;
  checkpointRequiresNewFactory?: boolean;
  quotaExhausted?: boolean;
  /**
   * A failed station on a provider that is not ready, with nothing ready to take it: you pinned
   * it, or every model it could move to costs more (`pricierProvider` is the cheapest of those).
   */
  pinnedStation?: { label: string; provider: string; pricierProvider?: string } | null;
}): FloorRecoverPlan {
  const autoFixGit = input.gitPresent === false || gitErrorIsAutoFixable(input.error);
  const status = input.status ?? null;
  const decision = input.pendingDecisionId ?? null;
  const provider = input.providerCategory ?? recoverFailureCategory(status, input.error);
  const checkpointBlocked =
    input.checkpointRequiresNewFactory === true ||
    checkpointProgressRequiresNewFactory({ message: input.error ?? null });
  const gitOnlyBlock =
    autoFixGit && (decision === "confirm_recovery" || gitErrorIsAutoFixable(input.error));

  // A task limit cannot become provider quota or a fresh budget through Recover.
  if (
    /\b(?:the original (?:station deadline|task budget)|remaining budget: not recorded|replacement goal and budget enforcement: not checked|the task budget or context limit was reached)\b/i.test(
      input.error ?? "",
    )
  ) {
    return {
      canRecover: false,
      action: "none",
      considerNewRun: false,
      autoFixGit,
      recoverLabel: "Recover",
      lead: "This run's task budget is exhausted or not recorded, or enforcement is not checked. The work is preserved. Start a new Factory to approve a new goal and budget.",
    };
  }

  if (checkpointBlocked) {
    return plan("new_run", {
      autoFixGit,
      considerNewRun: true,
      lead: "Saved progress cannot restart. Recover starts a new run on this folder and keeps the brief.",
    });
  }

  if (decision === "legacy_intent_damaged" || decision === "legacy_intent_mismatched") {
    return plan("new_run", {
      autoFixGit,
      considerNewRun: true,
      lead: "This Factory's reviewed record cannot continue. Recover starts a new run and keeps the files.",
    });
  }

  if (decision === "confirm_recovery" && !gitOnlyBlock) {
    return plan("new_run", {
      autoFixGit,
      considerNewRun: true,
      lead: "Factory history is damaged. Recover starts a new run. The old bytes stay.",
    });
  }

  if (input.pinnedStation) {
    // Your pin is your decision. Retrying would only wait on the same provider again.
    const { label, provider: pinned, pricierProvider } = input.pinnedStation;
    if (pricierProvider) {
      // Spending more is your decision too. The Factory never moves a station to a pricier model.
      return {
        canRecover: false,
        action: "none",
        considerNewRun: false,
        autoFixGit,
        recoverLabel: "Recover",
        lead: `${label} is on ${pinned}, which is not ready, and every model the Factory could move it to costs more, starting with ${pricierProvider}. Only you can spend more: switch ${label} to another model, or get ${pinned} ready and Retry.`,
      };
    }
    return {
      canRecover: false,
      action: "none",
      considerNewRun: false,
      autoFixGit,
      recoverLabel: "Recover",
      lead: `${label} is pinned to ${pinned}, which is not ready. Only you can change that: switch ${label} to another provider, or get ${pinned} ready and Retry.`,
    };
  }

  if (provider === "quota") {
    if (input.quotaExhausted === true) {
      return plan("new_run", {
        autoFixGit,
        considerNewRun: true,
        lead: "Usage or quota stopped every remaining provider. Recover starts a new run and keeps the brief.",
      });
    }
    return plan("retry", {
      autoFixGit,
      considerNewRun: true,
      lead: "Usage or quota stopped a worker. Factory selects the next eligible provider and continues. If none remain, it starts a new run.",
    });
  }

  if (provider === "authentication") {
    return plan("retry", {
      autoFixGit,
      considerNewRun: false,
      lead: "Sign in under Settings → Providers, then Recover retries this Factory.",
    });
  }

  if (provider === "model_unavailable" || provider === "service" || provider === "permission") {
    return plan("retry", {
      autoFixGit,
      considerNewRun: provider === "model_unavailable",
      lead: "A provider stopped this station. Factory selects the next eligible host and continues.",
    });
  }

  if (
    input.error === MISSING_RUNNABLE_RECEIPT ||
    input.error?.includes("runnable receipt") === true
  ) {
    return plan("retry", {
      autoFixGit,
      considerNewRun: false,
      lead: "The host did not record a runnable receipt. Recover retries that host check. Open Output for Host check settings if the start path changed.",
    });
  }

  if (
    gitOnlyBlock ||
    status === "waiting_for_provider" ||
    status === "needs_attention" ||
    status === "failed" ||
    decision === "station_failed"
  ) {
    return plan("retry", {
      autoFixGit,
      considerNewRun: false,
      lead: gitOnlyBlock
        ? "Recover opens Git on this folder if needed and continues. It does not stop on a missing repository."
        : "Recover diagnoses this Agent Squad and continues from the last checkpoint.",
    });
  }

  if (status === "running" && input.engineAttached === false) {
    return plan("resume", {
      autoFixGit,
      considerNewRun: false,
      lead: "Workers are not attached. Recover continues this Factory without silently restoring on open.",
    });
  }

  if (status === "archived") {
    return plan("retry", {
      autoFixGit,
      considerNewRun: true,
      lead: "This Factory was stopped. Recover restarts from the last checkpoint. Start a new run if that checkpoint should stay.",
    });
  }

  if (autoFixGit) {
    return plan("retry", {
      autoFixGit: true,
      considerNewRun: false,
      lead: "Recover opens Git on this folder if needed and continues.",
    });
  }

  return {
    canRecover: false,
    action: "none",
    considerNewRun: false,
    autoFixGit: false,
    recoverLabel: "Recover",
    lead: null,
  };
}

function plan(
  action: Exclude<FloorRecoverAction, "none">,
  input: { autoFixGit: boolean; considerNewRun: boolean; lead: string },
): FloorRecoverPlan {
  return {
    canRecover: true,
    action,
    considerNewRun: input.considerNewRun,
    autoFixGit: input.autoFixGit,
    recoverLabel: "Recover",
    lead: input.lead,
  };
}
