import { z } from "zod";
import { FactoryModeSchema, RequiredReceiptKindSchema } from "../contracts.shared";
import { VersionedIdSchema } from "../ids.shared";

export const PackRoleSchema = z
  .object({
    skill: z.string().min(1),
    authority: z.enum(["read", "network_read", "write", "verify"]),
    parallelizable: z.boolean().optional(),
    reviewsOutput: z.string().optional(),
    reviewsOutputByExecutionStrategy: z
      .object({
        serial: z.string().optional(),
        parallel_modules: z.string().optional(),
      })
      .strict()
      .optional(),
    executionStrategies: z
      .array(z.enum(["serial", "parallel_modules"]))
      .min(1)
      .optional(),
  })
  .strict();

export const PackGateSchema = z
  .object({
    output: z.string().min(1),
    independentReview: z.boolean().optional(),
    beforeParallelWriters: z.boolean().optional(),
    executionStrategies: z
      .array(z.enum(["serial", "parallel_modules"]))
      .min(1)
      .optional(),
  })
  .strict();

export const FactoryPackSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: VersionedIdSchema,
    modes: z.array(FactoryModeSchema).min(1),
    roles: z.record(z.string(), PackRoleSchema),
    gates: z.array(PackGateSchema),
    completion: z
      .object({
        primaryOutcome: z.enum(["working_application", "review_ready_change"]),
        allowNonCriticalGaps: z.boolean(),
        requiredReceipts: z.array(RequiredReceiptKindSchema).min(1),
      })
      .strict(),
  })
  .strict();

export const PULL_REQUEST_PACK_IDS = ["pull-request.v1", "pull-request-shaped.v1"] as const;

export function isPullRequestPackId(value: string): boolean {
  return (PULL_REQUEST_PACK_IDS as readonly string[]).includes(value);
}

export type FactoryPack = z.infer<typeof FactoryPackSchema>;
export type PackRole = z.infer<typeof PackRoleSchema>;
export type PackGate = z.infer<typeof PackGateSchema>;

export function packEntryAppliesToExecutionStrategy(
  entry: { executionStrategies?: readonly ("serial" | "parallel_modules")[] },
  strategy: "serial" | "parallel_modules",
): boolean {
  return !entry.executionStrategies || entry.executionStrategies.includes(strategy);
}

export function packRoleReviewsOutput(
  role: PackRole,
  strategy: "serial" | "parallel_modules",
): string | undefined {
  return role.reviewsOutputByExecutionStrategy?.[strategy] ?? role.reviewsOutput;
}
