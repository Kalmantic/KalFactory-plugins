export const DELIVERED_STATUSES = [
  "verified",
  "verified_with_gaps",
  "delivered_single_path",
] as const;

export type OutputAction =
  | "continue_improving"
  | "continue_factory"
  | "start_new_run"
  | "upgrade_verification";

export interface OutputReview {
  id: string;
  gate: string;
  verdict: string;
  detail: string;
}

type OutputReviewVerdict = "accept" | "reject" | "pending" | "canceled" | "failed";

export function isDeliveredStatus(status: string): boolean {
  return (DELIVERED_STATUSES as readonly string[]).includes(status);
}

export function outputActionsFor(
  status: string,
  startable = false,
  legacyUpgradeVerificationAvailable = true,
): OutputAction[] {
  if (status === "forming" || status === "running") {
    return [];
  }
  const actions: OutputAction[] = [];
  if (status === "archived") {
    return ["continue_factory", "start_new_run"];
  }
  if (isDeliveredStatus(status)) {
    actions.push("continue_improving");
    if (status === "delivered_single_path" && legacyUpgradeVerificationAvailable) {
      actions.push("upgrade_verification");
    }
    actions.push("start_new_run");
    return actions;
  }
  if (startable) {
    actions.push("continue_factory", "start_new_run");
  }
  return actions;
}

export function outputLead(status: string, previewUrl: string | null, startable = false): string {
  if (status === "archived") {
    return "The Factory is stopped. Restart its agents from the saved checkpoint, or run the captured app separately.";
  }
  if (previewUrl) {
    return "Open the running app, or copy the same steps onto another machine.";
  }
  if (isDeliveredStatus(status)) {
    return "Start it here, then copy the same steps onto another machine if you need to.";
  }
  if (startable) {
    return "Start it here, or run it yourself with the steps below.";
  }
  return "Run and deploy steps appear after a crash-free prove.";
}

export function outputReviews(
  chains: ReadonlyArray<{
    id: string;
    label: string;
    makerName: string;
    checkerName: string;
    verdict: OutputReviewVerdict;
    excerpt: string;
  }> = [],
): OutputReview[] {
  return chains.map((chain) => {
    const verdict = chain.verdict === "accept" ? "accepted" : chain.verdict.replaceAll("_", " ");
    const summary = `${chain.makerName} wrote. ${chain.checkerName} ${verdict}.`;
    return {
      id: chain.id,
      gate: chain.label,
      verdict,
      detail: isGenericReviewFallback(chain.verdict, chain.excerpt)
        ? summary
        : `${summary} ${chain.excerpt}`,
    };
  });
}

function isGenericReviewFallback(verdict: OutputReviewVerdict, excerpt: string): boolean {
  const fallback: Record<OutputReviewVerdict, string> = {
    accept: "Checker accepted.",
    reject: "Checker rejected.",
    failed: "Checker failed before a verdict.",
    canceled: "Gate canceled.",
    pending: "Independent verification pending.",
  };
  return excerpt === fallback[verdict];
}
