import { executionLimits, limitReached } from "../execution-limits.shared";
import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";
import { formTeam, type HealthyBinding } from "../formation/form-team.shared";
import type { FactoryPack } from "../packs/pack.shared";
import { authorizeAcceptedPlan, assertPolicy } from "../policy/factory-policy.shared";
import { findingPath } from "./findings.shared";
import { authorizeRecovery, type GovernorDecisionV1 } from "./governor-decision.shared";

export interface GovernorInput {
  pack: FactoryPack;
  assembly: FactoryAssemblyV1;
  bindings: HealthyBinding[];
  goal: string;
}

export interface GovernorRecoveryInput {
  pack?: FactoryPack;
  assembly: FactoryAssemblyV1;
  bindings?: HealthyBinding[];
  goal?: string;
  plan: FactoryPlan;
  stallCycles: number;
  reason?: "review_exhausted" | "waiting_for_provider";
  remainingEligibleCount?: number;
  authorRole?: string;
  reviewerRole?: string;
  lookFailed?: boolean;
  lastNamedMiss?: string;
}

export function proposeInitialPlan(input: GovernorInput): FactoryPlan {
  const formed = formTeam({
    pack: input.pack,
    assembly: input.assembly,
    bindings: input.bindings,
  });
  assertPolicy(
    authorizeAcceptedPlan({
      pack: input.pack,
      assembly: input.assembly,
      plan: formed.plan,
      architecture: null,
    }),
  );
  return formed.plan;
}

export function proposeRecovery(input: GovernorRecoveryInput): GovernorDecisionV1 & {
  plan: FactoryPlan;
} {
  const limit = executionLimits(input.assembly).maxGenerationsPerRole;
  const repairsLeft = limit === null ? null : Math.max(0, limit - 1);
  const budget = { repairsLeft };
  const miss = input.lastNamedMiss;
  const decided = decideRecovery(input, budget, miss);
  const allowed = authorizeRecovery({
    decision: decided,
    hostUnavailable: input.reason === "waiting_for_provider",
    lookFailed: input.lookFailed,
  });
  if (!allowed.ok && allowed.code === "illegal_host_stop") {
    return {
      action: "continue",
      continueAs: "wait_provider",
      why: allowed.message,
      lastNamedMiss: miss,
      remainingBudget: budget,
      plan: input.plan,
    };
  }
  if (!allowed.ok && allowed.code === "illegal_complete") {
    return {
      action: "stop",
      why: allowed.message,
      lastNamedMiss: miss,
      remainingBudget: budget,
      plan: input.plan,
    };
  }
  return { ...decided, plan: input.plan };
}

function decideRecovery(
  input: GovernorRecoveryInput,
  remainingBudget: { repairsLeft: number | null },
  lastNamedMiss: string | undefined,
): GovernorDecisionV1 {
  if (input.reason === "waiting_for_provider") {
    if ((input.remainingEligibleCount ?? 0) > 0) {
      return {
        action: "continue",
        continueAs: "repair",
        why: "Factory selected the next eligible provider.",
        lastNamedMiss,
        remainingBudget,
      };
    }
    return {
      action: "continue",
      continueAs: "wait_provider",
      why: "Keep the checkpoint until a host can run.",
      lastNamedMiss,
      remainingBudget,
    };
  }
  const lookFailed = input.lookFailed ?? false;
  if (input.reason === "review_exhausted") {
    if (executionLimits(input.assembly).maxGenerationsPerRole === null)
      return {
        action: "continue",
        continueAs: "repair",
        why: "Continue repairing the named findings until independently accepted.",
        lastNamedMiss,
        remainingBudget,
      };
    if (lookFailed) {
      return {
        action: "stop",
        why: "Look or health still fails after the repair budget.",
        lastNamedMiss,
        remainingBudget,
      };
    }
    const planning = input.authorRole === "approach" || input.authorRole === "architecture";
    if (
      planning &&
      limitReached(input.stallCycles, executionLimits(input.assembly).maxStallCycles)
    ) {
      return {
        action: "stop",
        why: "Planning recovery budget is spent.",
        lastNamedMiss,
        remainingBudget,
      };
    }
    return {
      action: "continue",
      continueAs: "accept_gap",
      why: "Leftover findings are backlog. Keep the last contract.",
      lastNamedMiss,
      remainingBudget,
    };
  }
  const path = findingPath({
    blocking: true,
    needsUser: false,
    stallCycles: input.stallCycles,
    maxStallCycles: executionLimits(input.assembly).maxStallCycles,
    paidOrNonMit: false,
  });
  if (path === "stop") {
    return {
      action: "stop",
      why: "Recovery bounds are spent.",
      lastNamedMiss,
      remainingBudget,
    };
  }
  if (path === "ask_user") {
    return {
      action: "ask_user",
      why: "The remaining call needs a human decision.",
      lastNamedMiss,
      remainingBudget,
    };
  }
  if (path === "backlog") {
    return {
      action: "continue",
      continueAs: "accept_gap",
      why: "Bounded leftover. Keep the last contract.",
      lastNamedMiss,
      remainingBudget,
    };
  }
  return {
    action: "continue",
    continueAs: "repair",
    why: "A named product miss still has repairs left.",
    lastNamedMiss,
    remainingBudget,
  };
}
