import type { ProviderFailureCategory } from "../contracts.shared";
import type { ProviderModelRef } from "../ids.shared";

export type ProviderExhaustionCategory =
  | "authentication"
  | "quota"
  | "model_unavailable"
  | "service"
  | "permission"
  /** The runner stopped the station; stationLimit records the observed reason. */
  | "stalled"
  | "unknown";

/**
 * Safe-to-persist provider failure information. Never put a transport error,
 * credential, or provider response in this structure.
 */
export interface SanitizedProviderFailure {
  category: ProviderExhaustionCategory;
  detail: string;
  stationLimit?: "deadline" | "no_activity";
  /** An ISO timestamp only when the provider supplied an unambiguous one. */
  retryAt: string | null;
  /** A provider-supplied human retry time that cannot safely be normalized. */
  retryHint: string | null;
}

export interface ProviderFailureAttempt extends SanitizedProviderFailure {
  binding: ProviderModelRef;
}

export interface ProviderExhaustion {
  category: ProviderExhaustionCategory;
  detail: string;
  stationLimit?: "deadline" | "no_activity";
  retryAt: string | null;
  retryHint: string | null;
  attempts: readonly ProviderFailureAttempt[];
}

export function classifyProviderFailure(input: {
  status: string;
  error: string | null;
  source: "snapshot" | "launch" | "turn" | "diagnostic";
}): ProviderFailureCategory {
  if (isWorkerCleanupUnconfirmed(input.error)) return "unknown";
  const haystack = `${input.status} ${input.error ?? ""}`.toLowerCase();
  if (input.status === "permission" || /\bpermission\b/.test(haystack)) {
    return "permission";
  }
  if (input.status === "timeout" || /\btimeout\b/.test(haystack)) {
    return "timeout";
  }
  if (/\b(auth|unauthorized|unauthenticated|login|401)\b/.test(haystack)) {
    return "authentication";
  }
  if (isClaudeUsageCreditsLimit(input.error) || providerFailureLooksLikeQuota(haystack)) {
    return "quota";
  }
  if (
    /\bmodel\b.{0,120}\bnot supported\b|\bnot supported\b.{0,120}\bmodel\b|\bunsupported model\b/.test(
      haystack,
    )
  ) {
    return "model_unavailable";
  }
  if (
    providerFailureLooksLikeModelCapacity(input.error ?? "") ||
    /\b(unavailable|outage|503|502)\b/.test(haystack)
  ) {
    return "service";
  }
  // Agent/daemon socket drops are transient. Classify as service so the station
  // executor retries within its provider budget instead of hard-failing Floor.
  if (
    /\btransport closed\b/.test(haystack) ||
    /\btransport error\b/.test(haystack) ||
    /\bwebsocket\b.{0,40}\bclos/.test(haystack) ||
    /\bsocket (?:hang up|closed|disconnected)\b/.test(haystack) ||
    /\beconnreset\b|\beconnrefused\b|\benotfound\b/.test(haystack)
  ) {
    return "service";
  }
  if (
    /\b(crash|sigkill|exit code)\b|\bprocess (?:exited with code|terminated by signal)\b/.test(
      haystack,
    ) ||
    /^Claude stopped unexpectedly \((?:signal SIG[A-Z0-9]+|exit code \d+)\)/.test(input.error ?? "")
  ) {
    return "process_crash";
  }
  if (/\b(protocol|schema)\b/.test(haystack)) {
    return "protocol";
  }
  return "unknown";
}

/** A terminal owner is not evidence that its external tools stopped. */
export function isWorkerCleanupUnconfirmed(error: string | null): boolean {
  return (
    error !== null &&
    (/(?:^|:\s)(?:Claude tool|Pi tool|OpenCode helper process-tree|Station tool) cleanup is unconfirmed\./.test(
      error,
    ) ||
      /(?:^|:\s)\[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED\](?:\s|$)/.test(error))
  );
}

export function providerFailureLooksLikeQuota(text: string): boolean {
  // "session limit" is Claude's plan limit ("You've hit your session limit · resets 3pm"). Without
  // it the notice read as a station that ended without its receipt, not as a provider stop.
  return /\b(quota|rate limit|usage limit|session limit|weekly limit|limit exhausted|purchase more credits|429|balance is too low|insufficient balance|insufficient credits|credit balance is too low|free usage exceeded|subscribe to go)\b/i.test(
    text,
  );
}

/** Explicit provider diagnostics, not arbitrary prose about future capacity. */
export function providerFailureLooksLikeModelCapacity(text: string): boolean {
  return /^(?:\[system error\]\s*|error:\s*)?(?:(?:the|this)\s+)?(?:(?:selected|requested)\s+)?model\s+(?:is\s+)?(?:(?:currently|temporarily)\s+)?(?:at capacity|overloaded)(?:[.!:]|$)/i.test(
    text.trim(),
  );
}

/** A short whole-message provider limit, not product copy that mentions credits. */
export function isStandaloneProviderLimitNotice(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 800) {
    return false;
  }
  if (/\n#{1,6}\s/.test(trimmed) || trimmed.split(/\n/).length > 6) {
    return false;
  }
  return (
    isClaudeUsageCreditsLimit(trimmed) ||
    providerFailureLooksLikeQuota(trimmed) ||
    providerFailureLooksLikeModelCapacity(trimmed)
  );
}

function isClaudeUsageCreditsLimit(error: string | null): boolean {
  return (
    error !== null &&
    /^you['’]re out of usage credits\. switch to another model, or manage usage credits at claude\.ai\/settings\/usage\?from=cc_cli_limit_message, to continue\.$/i.test(
      error.trim(),
    )
  );
}

export function sanitizeProviderFailure(input: {
  category: ProviderFailureCategory;
  error: string | null;
}): SanitizedProviderFailure {
  // The station runner's own limits, not the provider's: say so, so nobody waits on a provider that is fine.
  if (input.category === "timeout" && isStationTimeout(input.error)) {
    const noActivity = input.error !== null && /^station stalled\b/i.test(input.error.trim());
    return {
      category: "stalled",
      stationLimit: noActivity ? "no_activity" : "deadline",
      detail: noActivity
        ? "The station stopped making progress before it finished."
        : "The station reached its time limit before its final handoff.",
      retryAt: null,
      retryHint: null,
    };
  }
  const category = exhaustionCategory(input.category);
  const retryHint = retryHintFrom(input.error);
  switch (category) {
    case "authentication":
      return {
        category,
        detail: "The provider needs you to sign in again.",
        retryAt: null,
        retryHint: null,
      };
    case "quota":
      return {
        category,
        detail: "The provider usage limit was reached.",
        retryAt: null,
        retryHint,
      };
    case "model_unavailable":
      return {
        category,
        detail: "The selected model is not available for this provider account.",
        retryAt: null,
        retryHint: null,
      };
    case "service":
      return {
        category,
        detail: "The provider service is unavailable.",
        retryAt: null,
        retryHint,
      };
    case "permission":
      return {
        category,
        detail: "The provider requires an approval or permission before it can continue.",
        retryAt: null,
        retryHint: null,
      };
    case "unknown":
      return {
        category,
        detail: "The provider could not complete this station.",
        retryAt: null,
        retryHint: null,
      };
  }
}

/** Errors the station runner writes when it ends a turn itself: its deadline or the stall watch. */
export const STATION_STALLED_ERROR = "station stalled";
export function isStationTimeout(error: string | null): boolean {
  return error !== null && /^station (?:timeout|stalled)\b/i.test(error.trim());
}

export function providerExhaustion(
  attempts: readonly ProviderFailureAttempt[],
): ProviderExhaustion {
  const latest = attempts.at(-1);
  if (!latest) {
    return {
      category: "unknown",
      detail: "No eligible provider binding remains.",
      retryAt: null,
      retryHint: null,
      attempts: [],
    };
  }
  return {
    category: latest.category,
    detail: latest.detail,
    ...(latest.stationLimit ? { stationLimit: latest.stationLimit } : {}),
    retryAt: latest.retryAt,
    retryHint: latest.retryHint,
    attempts,
  };
}

function exhaustionCategory(
  category: ProviderFailureCategory,
): Exclude<ProviderExhaustionCategory, "stalled"> {
  switch (category) {
    case "authentication":
    case "quota":
    case "model_unavailable":
    case "permission":
      return category;
    case "service":
    case "unavailable":
    case "timeout":
    case "process_crash":
      return "service";
    case "protocol":
    case "unknown":
      return "unknown";
  }
}

function retryHintFrom(error: string | null): string | null {
  if (!error) {
    return null;
  }
  const match = /\btry again at\s+([^.!\n]+)/i.exec(error);
  return match ? match[1].trim() : null;
}
