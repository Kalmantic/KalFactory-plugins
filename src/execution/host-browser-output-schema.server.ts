import { z } from "zod";
import {
  HostBrowserPhase1BlockerSchema,
  HostBrowserRequestSchema,
  HostBrowserStepSchema,
} from "./host-browser-verification.shared";

// Native formats require every property to be present. The null request permits
// a real product rejection without inventing browser steps or allowing Phase 1 acceptance.
export const CHECKER_PHASE_1_OUTPUT_SCHEMA = z.toJSONSchema(
  z
    .object({
      verdict: z.enum(["reject", "needs_host_verification"]),
      blocking: z.array(z.union([z.string().min(1), HostBrowserPhase1BlockerSchema])),
      hostVerificationRequest: HostBrowserRequestSchema.nullable(),
    })
    .strict(),
  {
    target: "draft-07",
    unrepresentable: "any",
    override(context) {
      // Codex rejects oneOf. Distinct action literals make these branches disjoint,
      // so anyOf preserves the accepted steps without weakening Host validation.
      if (context.zodSchema === HostBrowserStepSchema) {
        context.jsonSchema.anyOf = context.jsonSchema.oneOf;
        delete context.jsonSchema.oneOf;
      }
    },
  },
);

export const CHECKER_PHASE_2_OUTPUT_SCHEMA = z.toJSONSchema(
  z
    .object({
      verdict: z.enum(["accept", "reject"]),
      blocking: z.array(z.string().min(1)),
    })
    .strict(),
  { target: "draft-07" },
);
