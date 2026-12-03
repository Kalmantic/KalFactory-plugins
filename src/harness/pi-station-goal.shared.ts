/** Session prompt context only. Factory owns all turn and receipt decisions. */
export function piStationGoalContext(input: {
  provider: string;
  factoryId: string;
  stationId: string;
  generation: number;
  goal?: string;
  instructions?: string;
  role?: string;
}): string | undefined {
  if (!input.provider.startsWith("pi/")) return undefined;
  return [
    "Factory station context (owned by this Pi session only)",
    "Use the approved Factory goal and assigned station work in the current Factory task message.",
    "The current Factory prompt defines the active phase, evidence requirements and final receipt. A rejected review completes the review; it does not authorize you to keep working until the product passes.",
    "Factory alone controls continuation, cancellation, retry, acceptance and next-station dispatch. Return the requested receipt and stop. Never auto-continue, create a goal file, or use a separate goal extension to schedule more turns.",
  ].join("\n\n");
}
