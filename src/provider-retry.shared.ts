import { z } from "zod";

/** Persist only allowlisted recovery facts, never provider error text. */
export const ProviderRetryIssueSchema = z
  .object({
    code: z.enum([
      "loading",
      "timeout",
      "catalog_unavailable",
      "model_unavailable",
      "refresh_unacknowledged",
      "authentication",
      "unknown",
    ]),
    phase: z.enum(["catalog", "refresh", "verify", "station"]),
    providerId: z
      .enum(["pi", "claude", "codex", "cursor", "opencode", "factory-goose", "agy"])
      .optional(),
  })
  .strict();
export type ProviderRetryIssue = z.infer<typeof ProviderRetryIssueSchema>;
export const LastStationProviderIssueSchema = ProviderRetryIssueSchema.extend({
  phase: z.literal("station"),
});
export type LastStationProviderIssue = z.infer<typeof LastStationProviderIssueSchema>;

export function providerRetryMessage(issue: ProviderRetryIssue): string {
  switch (issue.code) {
    case "authentication":
      const name =
        issue.providerId === "factory-goose"
          ? "Goose"
          : (issue.providerId ?? "The selected provider");
      if (issue.phase === "verify")
        return `${name} may need authentication. Check its sign-in, then Retry.`;
      return `${name} needs authentication. Sign in, then Retry.`;
    case "loading":
      return "Provider discovery is still in progress. Wait, then Retry.";
    case "timeout":
      return "Provider discovery took too long and may still be running. Wait, then Retry.";
    case "catalog_unavailable":
      return "Provider discovery is unavailable. Check provider settings, then Retry.";
    case "model_unavailable":
      return "The selected provider has no available model. Check provider settings, then Retry.";
    case "refresh_unacknowledged":
      return "The host could not confirm provider discovery. Check provider settings, then Retry.";
    default:
      return "Provider discovery could not be refreshed. Check provider settings, then Retry.";
  }
}
