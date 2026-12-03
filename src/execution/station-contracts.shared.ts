import { z, type ZodType } from "zod";

export const STATION_CONTRACT_FILES: Record<string, string> = {
  discovery: ".openfactory/intent-contract.v1.json",
  design: ".openfactory/experience-receipt.v1.json",
  approach: ".openfactory/approach.v1.json",
  approachReview: ".openfactory/approach-review.v1.json",
  architecture: ".openfactory/architecture-contract.v1.json",
  architectureReview: ".openfactory/architecture-review.v1.json",
  research: ".openfactory/component-research.v1.json",
};

export const STATION_CONTRACT_RELATIVES = Object.values(STATION_CONTRACT_FILES);

const IntentOutcomeIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export const IntentContractV1Schema = z
  .object({
    revision: z.number().int().min(1),
    originalGoal: z.string().min(1),
    outcomes: z
      .array(
        z
          .object({
            id: IntentOutcomeIdSchema,
            statement: z.string().trim().min(1).max(2_000),
            observableEvidence: z.string().trim().min(1).max(2_000),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()
  .superRefine((intent, context) => {
    const ids = new Set<string>();
    for (const [index, outcome] of intent.outcomes.entries()) {
      if (ids.has(outcome.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate outcome id ${outcome.id}`,
          path: ["outcomes", index, "id"],
        });
      }
      ids.add(outcome.id);
    }
  });

export type IntentContractV1 = z.output<typeof IntentContractV1Schema>;

export const ExperienceReceiptV1Schema = z
  .object({
    primaryJourney: z.string(),
    exercised: z.boolean(),
  })
  .strict();

export type ExperienceReceiptV1 = z.output<typeof ExperienceReceiptV1Schema>;

const INTENT_CONTRACT_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["revision", "originalGoal", "outcomes"],
  properties: {
    revision: { type: "integer", minimum: 1 },
    originalGoal: { type: "string", minLength: 1 },
    outcomes: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "statement", "observableEvidence"],
        properties: {
          id: {
            type: "string",
            minLength: 1,
            maxLength: 80,
            pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$",
          },
          statement: { type: "string", minLength: 1, maxLength: 2000 },
          observableEvidence: { type: "string", minLength: 1, maxLength: 2000 },
        },
      },
    },
  },
} as const;

const EXPERIENCE_RECEIPT_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["primaryJourney", "exercised"],
  properties: {
    primaryJourney: { type: "string" },
    exercised: { type: "boolean" },
  },
} as const;

export function stationContractSchema(role: string): ZodType | null {
  if (role === "discovery") return IntentContractV1Schema;
  if (role === "design") return ExperienceReceiptV1Schema;
  return null;
}

export function stationContractOutputSchema(role: string): Record<string, unknown> | null {
  if (role === "discovery") return INTENT_CONTRACT_OUTPUT_SCHEMA;
  if (role === "design") return EXPERIENCE_RECEIPT_OUTPUT_SCHEMA;
  return null;
}
