export interface FactoryStartFailureCopy {
  title: string;
  reason: string;
  preserved: string;
  action: string;
  detail: string | null;
}

function knownReason(message: string | null): string {
  const raw = message?.trim() ?? "";
  const looksRaw =
    raw.length === 0 || raw.includes("\n") || raw.startsWith("Error:") || raw.length > 240;
  if (looksRaw) return "The host could not start this Factory.";
  return raw;
}

/**
 * Start failed after the user wrote a brief. The copy names the failure, the
 * known reason, what was kept, and the next action. A diagnostic code stays
 * under Details so a stack does not replace the message.
 */
export function factoryStartFailureCopy(input: {
  message: string | null;
  code?: string | null;
}): FactoryStartFailureCopy {
  const code = input.code?.trim() || null;
  return {
    title: "Factory could not start",
    reason: knownReason(input.message),
    preserved: "Your brief and workflow are saved.",
    action: "Retry",
    detail: code,
  };
}
