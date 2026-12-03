import { defineRpc } from "@openkals/plugin/server";
import type { output as ZodOutput } from "zod";
import { z } from "zod";
import { factorySidebarSummaryRpc } from "./factory-rpc.shared";

const CoverageSchema = z.enum(["complete", "partial", "unavailable"]);

export const factoryImpactGetRpc = defineRpc({
  name: "factory.impact.get",
  access: "read",
  input: z.object({}).strict(),
  output: z
    .object({
      schemaVersion: z.literal(1),
      observedAt: z.string().datetime(),
      window: z
        .object({
          basis: z.literal("run_started"),
          days: z.literal(30),
          startAt: z.string().datetime(),
        })
        .strict(),
      current: z
        .object({
          coverage: CoverageSchema,
          savedFactories: z.number().int().nonnegative(),
          occupyingSlots: z.number().int().nonnegative(),
          needsAttention: z.number().int().nonnegative(),
          providerWaits: z.number().int().nonnegative(),
          delivered: z.number().int().nonnegative(),
          unreadableFacts: z.number().int().nonnegative(),
        })
        .strict(),
      reviews: z
        .object({
          coverage: CoverageSchema,
          eligibleRuns: z.number().int().nonnegative(),
          reportedRuns: z.number().int().nonnegative(),
          acceptedGates: z.number().int().nonnegative(),
          firstPassAcceptedGates: z.number().int().nonnegative(),
          reviewBounces: z.number().int().nonnegative(),
          excludedLegacyRuns: z.number().int().nonnegative(),
          excludedOlderRuns: z.number().int().nonnegative(),
          unreadableReviewRecords: z.number().int().nonnegative(),
        })
        .strict(),
    })
    .strict(),
});

export type FactoryImpactResult = ZodOutput<typeof factoryImpactGetRpc.output>;
export type FactorySidebarSummary = ZodOutput<typeof factorySidebarSummaryRpc.output>;

/** These are observations of known rows, not extrapolated totals or time savings. */
export function currentFactoryCounts(
  summary: FactorySidebarSummary,
): FactoryImpactResult["current"] {
  return {
    coverage: summary.coverage,
    savedFactories: summary.rows.length,
    occupyingSlots: summary.rows.filter((row) => row.occupiesSlot === true).length,
    needsAttention: summary.rows.filter(
      (row) =>
        ["needs_attention", "waiting_for_provider", "failed"].includes(row.status) ||
        row.attentionAgents.length > 0,
    ).length,
    providerWaits: summary.rows.filter((row) => row.status === "waiting_for_provider").length,
    delivered: summary.rows.filter((row) =>
      ["verified", "verified_with_gaps", "delivered_single_path"].includes(row.status),
    ).length,
    unreadableFacts: summary.errors.length,
  };
}
