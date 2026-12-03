import type { DecisionRequestV1 } from "../contracts.shared";
import type { ProviderExhaustion } from "../harness/failure-class.shared";

export function startApprovalDecision(roles: string[]): DecisionRequestV1 {
  const roster = roles.length > 0 ? roles.join(" → ") : "formed team";
  return {
    id: "accept_plan",
    question: "Approve this Factory run?",
    whyNow: `No station starts until you approve. Roster: ${roster}.`,
    options: [
      { id: "accept_plan", label: "Approve", tradeoff: "Stations start against this roster" },
      { id: "stop", label: "Cancel", tradeoff: "Archive without running" },
    ],
    recommendation: "accept_plan",
    allowsFreeText: true,
  };
}

export function repairApprovalDecision(roles: string[]): DecisionRequestV1 {
  const decision = startApprovalDecision(roles);
  return {
    ...decision,
    question: "Review this repair run",
    options: decision.options.map((option) =>
      option.id === "accept_plan" ? { ...option, label: "Start Factory" } : option,
    ),
  };
}

export function continuationApprovalDecision(roles: string[]): DecisionRequestV1 {
  const roster = roles.length > 0 ? roles.join(" → ") : "formed team";
  const decision = startApprovalDecision(roles);
  return {
    ...decision,
    question: "Review this continuation",
    whyNow: `Saved files and brief stay. No station starts until you approve. Roster: ${roster}.`,
    options: decision.options.map((option) =>
      option.id === "accept_plan" ? { ...option, label: "Start Factory" } : option,
    ),
  };
}

export function legacyIntentReviewDecision(): DecisionRequestV1 {
  return {
    id: "legacy_intent_review",
    question: "Review this Simple app to continue",
    whyNow:
      "This Factory predates reviewed intent contracts. Files and the saved brief stay. Review that brief, then Start. Retry cannot invent a past approval.",
    options: [
      {
        id: "review_legacy_intent",
        label: "Review and continue",
        tradeoff: "Open a linked review on this workspace, then one Start approval",
      },
      { id: "stop", label: "Stop", tradeoff: "Keep files unchanged" },
    ],
    recommendation: "review_legacy_intent",
    allowsFreeText: true,
  };
}

export function damagedIntentDecision(detail: string): DecisionRequestV1 {
  return {
    id: "legacy_intent_damaged",
    question: "This Factory's reviewed intent record is damaged.",
    whyNow: `${detail.trim()} Existing files are unchanged. Start a new planned Factory to continue this work.`,
    options: [{ id: "stop", label: "Stop", tradeoff: "Keep files unchanged" }],
    recommendation: "stop",
    allowsFreeText: true,
  };
}

export function mismatchedIntentDecision(detail: string): DecisionRequestV1 {
  return {
    id: "legacy_intent_mismatched",
    question: "This Factory's reviewed intent record does not match this run.",
    whyNow: `${detail.trim()} Existing files are unchanged. Start a new planned Factory to continue this work.`,
    options: [{ id: "stop", label: "Stop", tradeoff: "Keep files unchanged" }],
    recommendation: "stop",
    allowsFreeText: true,
  };
}

export function recoveryDecision(proposedGoal: string): DecisionRequestV1 {
  return {
    id: "confirm_recovery",
    question: proposedGoal,
    whyNow:
      "Project evidence is read-only until you confirm recovery. No product writes start yet.",
    options: [
      {
        id: "confirm_recovery",
        label: "Confirm recovery",
        tradeoff: "Stations may write after this",
      },
      { id: "stop", label: "Stop", tradeoff: "Archive without writing" },
    ],
    recommendation: "confirm_recovery",
    allowsFreeText: true,
  };
}

export function archivedRestartDecision(
  input: { partialWorkRetained?: boolean } = {},
): DecisionRequestV1 {
  if (input.partialWorkRetained) {
    return {
      id: "archived_restart",
      question: "Partial work could not be checkpointed yet.",
      whyNow:
        "The agent workspace was kept to avoid losing files. Its partial work is not tested or verified; retry to checkpoint it before Factory restarts.",
      options: [
        {
          id: "retry",
          label: "Retry checkpoint",
          tradeoff: "Capture the retained partial work, then restart",
        },
        {
          id: "new_run",
          label: "Start a new run",
          tradeoff: "Enter a different goal. This checkpoint stays.",
        },
        {
          id: "stop",
          label: "Leave stopped",
          tradeoff: "Keep the retained workspace for recovery",
        },
      ],
      recommendation: "retry",
      allowsFreeText: true,
    };
  }
  return {
    id: "archived_restart",
    question: "This Factory was stopped. Restart from the last checkpoint?",
    whyNow: "Stop archived the agents. The captured product and engine checkpoint are still here.",
    options: [
      {
        id: "retry",
        label: "Restart",
        tradeoff: "Dispatch again from the last checkpoint",
      },
      {
        id: "new_run",
        label: "Start a new run",
        tradeoff: "Enter a different goal. This checkpoint stays.",
      },
      { id: "stop", label: "Leave stopped", tradeoff: "Keep this Factory archived" },
    ],
    recommendation: "retry",
    allowsFreeText: true,
  };
}

export function knowledgeGapDecision(): DecisionRequestV1 {
  return {
    id: "accept_gap",
    question:
      "OpenWiki docs could not be written. Accept a knowledge gap so delivery can finish verified_with_gaps?",
    whyNow: "The app runs. Docs could not be written automatically.",
    options: [
      {
        id: "accept_gap",
        label: "Accept knowledge gap",
        tradeoff: "Delivery is verified_with_gaps, not verified",
      },
      { id: "stop", label: "Stop", tradeoff: "Leave the Factory at needs_attention" },
    ],
    recommendation: "accept_gap",
    allowsFreeText: true,
  };
}

export function paidDependencyDecision(names: string[]): DecisionRequestV1 {
  return {
    id: "paid_dependency",
    question: `A paid or non-MIT license is in play${names.length ? ` (${names.join(", ")})` : ""}. Continue?`,
    whyNow: "Dependency policy cannot silently add paid or non-MIT work.",
    options: [
      { id: "accept_gap", label: "Accept the dependency", tradeoff: "You own the license risk" },
      { id: "stop", label: "Stop", tradeoff: "Do not keep the dependency" },
    ],
    recommendation: "stop",
    allowsFreeText: true,
  };
}

export const PROVIDER_LOGIN_STEPS =
  "Open Settings → Providers and check the selected provider's setup and authentication. Follow that provider's sign-in instructions, then Retry. The Factory keeps this checkpoint.";

function namedHost(provider: string): string {
  const providerId = provider.toLowerCase().split("/")[0];
  switch (providerId) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    case "cursor":
      return "Cursor";
    case "copilot":
      return "GitHub Copilot";
    case "agy":
      return "Antigravity";
    case "pi":
      return "Pi";
    case "factory-goose":
      return "Goose";
    default:
      return "the selected provider";
  }
}

export function waitingForProviderDecision(failure?: ProviderExhaustion): DecisionRequestV1 {
  if (failure?.category === "authentication") {
    const latest = failure.attempts.at(-1);
    const provider = latest ? namedHost(latest.binding) : "The selected provider";
    return providerRetryDecision(`${provider} needs authentication.`, PROVIDER_LOGIN_STEPS);
  }
  if (failure?.category === "quota") {
    const retry = failure.retryHint
      ? ` The provider says to try again at ${failure.retryHint}.`
      : "";
    return providerRetryDecision(
      "Provider usage limit reached.",
      `This Factory did not change your provider account.${retry}`,
    );
  }
  if (failure?.category === "model_unavailable") {
    return providerRetryDecision(
      "The selected model is not available for this provider account.",
      "Factory selects another eligible provider when one remains. Retry only when every remaining host is exhausted. This Factory kept its checkpoint.",
    );
  }
  if (failure?.category === "stalled") {
    if (failure.stationLimit === "deadline")
      return providerRetryDecision(
        "The station reached its time limit.",
        "Time ran out before the final handoff. Inspect the saved work before retrying or adjusting the station limit.",
      );
    if (failure.stationLimit !== "no_activity")
      return providerRetryDecision(
        "The station did not finish.",
        "Whether time expired or output stopped was not recorded. Inspect the saved work before retrying.",
      );
    return providerRetryDecision(
      "A station stopped making progress.",
      "Its last step gave no output for a long time, so Factory stopped it and tried again. Factory retries on its own; Retry runs the station again now from the checkpoint.",
    );
  }
  if (failure?.category === "service") {
    const retry = failure.retryHint
      ? ` The provider says to try again at ${failure.retryHint}.`
      : "";
    return providerRetryDecision(
      "Provider service is unavailable.",
      `Retry when the provider is available. This Factory kept its checkpoint.${retry}`,
    );
  }
  if (failure?.category === "permission") {
    return providerRetryDecision(
      "The provider needs an approval or permission.",
      "Resolve that provider requirement, then Retry. This Factory kept its checkpoint.",
    );
  }
  if (failure) {
    return providerRetryDecision(
      "A provider could not complete this station.",
      "Retry against the live provider pool. This Factory kept its checkpoint.",
    );
  }
  return providerRetryDecision(
    "Set up an available provider, then Retry.",
    "Open Settings → Providers and check that a supported provider is available on this host. Retry when it is ready. The Factory keeps this checkpoint.",
  );
}

function providerRetryDecision(question: string, whyNow: string): DecisionRequestV1 {
  return {
    id: "waiting_for_provider",
    question,
    whyNow,
    options: [
      { id: "retry", label: "Retry", tradeoff: "Dispatch again against the live pool" },
      { id: "stop", label: "Stop", tradeoff: "Archive this Factory" },
    ],
    recommendation: "retry",
    allowsFreeText: true,
  };
}

export function stationFailedDecision(detail: string): DecisionRequestV1 {
  const question = detail.trim() || "A station failed.";
  return {
    id: "station_failed",
    question,
    whyNow: "Retry restarts from the last checkpoint. The captured product stays.",
    options: [
      {
        id: "retry",
        label: "Retry",
        tradeoff: "Restart the failed station from the captured product",
      },
      { id: "stop", label: "Stop", tradeoff: "Archive this Factory" },
    ],
    recommendation: "retry",
    allowsFreeText: true,
  };
}

/** An accepted result needs its saved native acknowledgement, without running the station again. */
export function managedPiCompletionDecision(detail: string): DecisionRequestV1 {
  return {
    ...stationFailedDecision(detail),
    whyNow:
      "Retry preserves the saved station result and checks the original host goal and capture without repeating the station.",
    options: [
      {
        id: "retry",
        label: "Retry",
        tradeoff: "Confirm the saved Pi completion without another station turn",
      },
      { id: "stop", label: "Stop", tradeoff: "Archive this Factory" },
    ],
  };
}

/** An uncertain writer or checkpoint cannot safely be treated as an ordinary retry. */
export function managedPiRecoveryDecision(detail: string): DecisionRequestV1 {
  return {
    id: "managed_pi_recovery_required",
    question: detail.trim() || "The previous station work needs manual recovery.",
    whyNow:
      "Factory retained the workspace and cannot safely continue until the previous station work has been reviewed. Export diagnostics to help investigate.",
    options: [
      {
        id: "diagnostics",
        label: "Export diagnostics",
        tradeoff: "Save a diagnostic package for review",
      },
    ],
    recommendation: "diagnostics",
    allowsFreeText: true,
  };
}

export function exhaustedReviewDecision(detail: string): DecisionRequestV1 {
  return {
    id: "review_exhausted",
    question: detail.trim() || "The Checker rejected the product after the repair limit.",
    whyNow:
      "This run cannot be retried as accepted work. Start a bounded repair run with a different approach, or defer the retained rejection to a later iteration.",
    options: [
      {
        id: "new_run",
        label: "Start a repair run",
        tradeoff: "Review a linked repair run with the original brief and this finding",
      },
      {
        id: "stop",
        label: "Defer to next iteration",
        tradeoff: "Archive with the rejection and finding retained; this run is not verified",
      },
    ],
    recommendation: "new_run",
    allowsFreeText: true,
  };
}

export function modesMissingDecision(provider: string): DecisionRequestV1 {
  return {
    id: "modes_missing",
    question: `Sign in to ${namedHost(provider)}, then Retry.`,
    whyNow: PROVIDER_LOGIN_STEPS,
    options: [
      { id: "retry", label: "Retry", tradeoff: "Dispatch again once the provider is ready" },
      { id: "stop", label: "Stop", tradeoff: "Archive this Factory" },
    ],
    recommendation: "retry",
    allowsFreeText: true,
  };
}

export function decisionBody(decision: { id: string; whyNow: string }): string {
  return decision.whyNow;
}
