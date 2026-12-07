import { z } from "zod";
import { allow, deny, type PolicyResult } from "../policy/factory-policy.shared";

export type GovernorAction = "complete" | "continue" | "ask_user" | "stop";

export type ContinueAs = "repair" | "evidence" | "accept_gap" | "replace_checker" | "wait_provider";

export const GovernorDecisionV1Schema = z
  .object({
    action: z.enum(["complete", "continue", "ask_user", "stop"]),
    continueAs: z
      .enum(["repair", "evidence", "accept_gap", "replace_checker", "wait_provider"])
      .optional(),
    why: z.string().min(1),
    lastNamedMiss: z.string().min(1).optional(),
    remainingBudget: z.object({ repairsLeft: z.number().int().nonnegative().nullable() }).strict(),
  })
  .strict();

export type GovernorDecisionV1 = z.infer<typeof GovernorDecisionV1Schema>;

const ENGINE_LOOK_FAIL =
  /Product look is not met|no user-visible UI|Health JSON is not the product UI|not usable product chrome|not a real product look|no-op|noop|unlabeled control|mock-only|pretty-dead|can do nothing|does nothing/i;

export function engineLookFailed(rawText: string): boolean {
  return ENGINE_LOOK_FAIL.test(rawText);
}

export function authorizeRecovery(input: {
  decision: GovernorDecisionV1;
  hostUnavailable?: boolean;
  lookFailed?: boolean;
}): PolicyResult {
  if (input.decision.action === "stop" && input.hostUnavailable) {
    return deny("illegal_host_stop", "A cooling host cannot fail the Factory");
  }
  if (input.decision.action === "complete" && input.lookFailed) {
    return deny("illegal_complete", "Cannot complete without product look");
  }
  return allow();
}
