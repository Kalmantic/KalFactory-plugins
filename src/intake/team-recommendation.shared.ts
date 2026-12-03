import { z } from "zod";
import { FactoryExecutionStrategySchema, type FactoryExecutionStrategy } from "../contracts.shared";
import { IntentContractV1Schema } from "../execution/station-contracts.shared";

/**
 * A reviewed request for writer capacity. Runtime policy remains the authority
 * on whether a request can form and start. Keeping this in the recommendation
 * makes the existing recommendation digest bind the user's reviewed choice.
 */
export const FactoryExecutionStrategyV1Schema = FactoryExecutionStrategySchema;
export type FactoryExecutionStrategyV1 = FactoryExecutionStrategy;

export const SERIAL_FACTORY_EXECUTION_STRATEGY: FactoryExecutionStrategyV1 = {
  kind: "serial",
  requestedWriterConcurrency: 1,
};

/** Same bound as template station ids. Planners slug worker names; do not tighten. */
export const FACTORY_WORKER_ID_MAX = 64;
export const FACTORY_WORKER_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The largest team a planner may recommend: 25 sequential workers. The runtime itself takes any
 * template of up to 64 stations; this bounds only what a planner proposes for you to review.
 * The planner's instructions quote these numbers, so change them here and nowhere else.
 */
export const FACTORY_TEAM_MAX_MAKERS = 20;
export const FACTORY_TEAM_MAX_CHECKERS = 5;

const FactoryTeamMemberV1Schema = z
  .object({
    id: z.string().regex(FACTORY_WORKER_ID_PATTERN),
    name: z.string().trim().min(1).max(80),
    responsibility: z.string().trim().min(1).max(2_000),
  })
  .strict();

const FactoryTeamNeedsInputV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    status: z.literal("needs_input"),
    openQuestions: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
  })
  .strict();

export const FactoryReadyTeamRecommendationV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    status: z.literal("ready"),
    openQuestions: z.array(z.never()).max(0),
    rationale: z.string().trim().min(1).max(2_000),
    makers: z.array(FactoryTeamMemberV1Schema).min(1).max(FACTORY_TEAM_MAX_MAKERS),
    checkers: z.array(FactoryTeamMemberV1Schema).min(1).max(FACTORY_TEAM_MAX_CHECKERS),
    // Optional so already-persisted V2 planning artifacts retain their serial
    // behavior. New reviewed recommendations write this explicitly.
    executionStrategy: FactoryExecutionStrategyV1Schema.optional(),
    // Optional only so persisted v2 planning sessions from before reviewed
    // intent remain readable. Review requires this for every new approval.
    intent: IntentContractV1Schema.optional(),
  })
  .strict();

export const FactoryTeamRecommendationV1Schema = z.discriminatedUnion("status", [
  FactoryTeamNeedsInputV1Schema,
  FactoryReadyTeamRecommendationV1Schema,
]);

export type FactoryTeamRecommendationV1 = z.output<typeof FactoryTeamRecommendationV1Schema>;
export type FactoryReadyTeamRecommendationV1 = z.output<
  typeof FactoryReadyTeamRecommendationV1Schema
>;

/** Missing on a legacy planning artifact means the original serial behavior. */
export function executionStrategyForRecommendation(
  recommendation: FactoryReadyTeamRecommendationV1,
): FactoryExecutionStrategyV1 {
  return recommendation.executionStrategy ?? SERIAL_FACTORY_EXECUTION_STRATEGY;
}

export function executionStrategyChoices(): readonly FactoryExecutionStrategyV1[] {
  return [
    SERIAL_FACTORY_EXECUTION_STRATEGY,
    { kind: "parallel_modules", requestedWriterConcurrency: 2 },
    { kind: "parallel_modules", requestedWriterConcurrency: 3 },
  ];
}

export function executionStrategyLabel(strategy: FactoryExecutionStrategyV1): string {
  return strategy.kind === "serial"
    ? "Standard team · one builder at a time"
    : `${strategy.requestedWriterConcurrency} builders in parallel`;
}
