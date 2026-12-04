import { createHash } from "node:crypto";
import { z } from "zod";

const IdentifierSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const ShortTextSchema = z.string().min(1).max(160);

export const HOST_BROWSER_PHASE_1_BLOCKER = Object.freeze({
  id: "visual_inspection_unavailable",
  issue: "A host-controlled receipt for this captured artifact is still required.",
} as const);

const VERIFICATION_ENVIRONMENT_BLOCK_IDS = new Set<string>([HOST_BROWSER_PHASE_1_BLOCKER.id]);

/**
 * A finding that says only the reviewer's own browser could not inspect the page. Some
 * Checkers write it as an object ({id}), others as a string ("visual_inspection_unavailable:
 * …"); either names no product defect, so it never sends the work back to the Maker.
 */
export function isVerificationEnvironmentBlock(item: unknown): boolean {
  if (item && typeof item === "object" && !Array.isArray(item)) {
    const id = (item as { id?: unknown }).id;
    return typeof id === "string" && VERIFICATION_ENVIRONMENT_BLOCK_IDS.has(id);
  }
  if (typeof item !== "string") return false;
  const id = item.trim().split(/[\s:]/, 1)[0] ?? "";
  return VERIFICATION_ENVIRONMENT_BLOCK_IDS.has(id);
}

export const HOST_BROWSER_MAX_STEPS_PER_SCENARIO = 16;
export const HOST_BROWSER_MAX_TOTAL_STEPS = 32;

const NAMED_HOST_BROWSER_ROLES = [
  "button",
  "link",
  "textbox",
  "combobox",
  "spinbutton",
  "checkbox",
  "radio",
  "heading",
  "region",
] as const;
const LANDMARK_HOST_BROWSER_ROLES = ["alert", "status"] as const;

export const HOST_BROWSER_TARGET_GUIDANCE = `Supported targets are {"by":"id","value":"observed-id"}, {"by":"test_id","value":"observed-test-id"}, {"by":"text","value":"exact visible text"}, or an observed role and accessible name. Named roles (name is required): ${NAMED_HOST_BROWSER_ROLES.join(", ")}. Only ${LANDMARK_HOST_BROWSER_ROLES.join(" and ")} may omit name. Other roles, including img, are unsupported; do not resend them or invent an id. Keep source-backed assertions and approved outcome coverage using supported HTML targets; Host baseline captures and the final independent visual review cover SVG/image appearance. Literal ids have no leading # and are not selectors. Use expect_text with contains for ordinary visible text, including status elements; expect_value with equals is only for an input control's value.`;

export const HostBrowserTargetSchema = z.union([
  z.object({ by: z.literal("id"), value: IdentifierSchema }).strict(),
  z.object({ by: z.literal("text"), value: ShortTextSchema }).strict(),
  z
    .object({
      by: z.literal("test_id"),
      value: IdentifierSchema,
    })
    .strict(),
  z
    .object({
      by: z.literal("role"),
      role: z.enum(LANDMARK_HOST_BROWSER_ROLES),
    })
    .strict(),
  z
    .object({
      by: z.literal("role"),
      role: z.enum(LANDMARK_HOST_BROWSER_ROLES),
      name: ShortTextSchema,
    })
    .strict(),
  z
    .object({
      by: z.literal("role"),
      role: z.enum(NAMED_HOST_BROWSER_ROLES),
      name: ShortTextSchema,
    })
    .strict(),
]);

export const HostBrowserStepSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("fill"),
      target: HostBrowserTargetSchema,
      value: z.string().max(256),
    })
    .strict(),
  z.object({ action: z.literal("click"), target: HostBrowserTargetSchema }).strict(),
  z.object({ action: z.literal("reload") }).strict(),
  z.object({ action: z.literal("expect_visible"), target: HostBrowserTargetSchema }).strict(),
  z
    .object({
      action: z.literal("expect_text"),
      target: HostBrowserTargetSchema,
      contains: ShortTextSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_value"),
      target: HostBrowserTargetSchema,
      equals: z.string().max(256),
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_enabled"),
      target: HostBrowserTargetSchema,
      equals: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_checked"),
      target: HostBrowserTargetSchema,
      equals: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("expect_url_path"),
      equals: z
        .string()
        .min(1)
        .max(256)
        .refine((value) => value.startsWith("/") && !value.includes("://"), {
          message: "URL expectations must be same-origin paths",
        }),
    })
    .strict(),
]);

export const HostBrowserScenarioSchema = z
  .object({
    id: IdentifierSchema,
    outcomeId: IdentifierSchema,
    title: ShortTextSchema,
    viewport: z.enum(["wide", "compact"]),
    steps: z.array(HostBrowserStepSchema).min(1).max(HOST_BROWSER_MAX_STEPS_PER_SCENARIO),
  })
  .strict();

export const HostBrowserRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("host_browser_request"),
    scenarios: z.array(HostBrowserScenarioSchema).min(2).max(6),
  })
  .strict()
  .superRefine((request, context) => {
    const ids = new Set<string>();
    let stepCount = 0;
    for (const scenario of request.scenarios) {
      if (ids.has(scenario.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate scenario id ${scenario.id}`,
          path: ["scenarios"],
        });
      }
      ids.add(scenario.id);
      stepCount += scenario.steps.length;
    }
    if (stepCount > HOST_BROWSER_MAX_TOTAL_STEPS) {
      context.addIssue({
        code: "custom",
        message: `Host browser requests may contain at most ${HOST_BROWSER_MAX_TOTAL_STEPS} steps`,
        path: ["scenarios"],
      });
    }
    for (const viewport of ["wide", "compact"] as const) {
      if (!request.scenarios.some((scenario) => scenario.viewport === viewport)) {
        context.addIssue({
          code: "custom",
          message: `Host browser requests require a ${viewport} scenario`,
          path: ["scenarios"],
        });
      }
    }
  });

export const HostBrowserPhase1BlockerSchema = z
  .object({
    id: z.literal(HOST_BROWSER_PHASE_1_BLOCKER.id),
    issue: z.literal(HOST_BROWSER_PHASE_1_BLOCKER.issue),
  })
  .strict();

export const HostBrowserRequestEnvelopeSchema = z
  .object({
    verdict: z.literal("needs_host_verification"),
    blocking: z.tuple([HostBrowserPhase1BlockerSchema]),
    findings: z.array(z.never()).max(0).optional(),
    hostVerificationRequest: HostBrowserRequestSchema,
  })
  .strict();

const ObservationSchema = z
  .object({
    step: z.number().int().nonnegative(),
    passed: z.boolean(),
    detail: z.string().min(1).max(500),
  })
  .strict();

export const HostBrowserScreenshotSchema = z
  .object({
    path: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const HostBrowserReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("host_browser_receipt"),
    factoryId: z.string().min(1),
    stationId: z.string().min(1),
    captureDigest: z.string().regex(/^[a-f0-9]{40,64}$/),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    runner: z.literal("chrome-cdp"),
    status: z.enum(["passed", "failed", "unavailable"]),
    start: z
      .object({
        command: z.array(z.string()).max(32),
        readyPath: z.string().min(1),
        httpStatus: z.number().int().nullable(),
      })
      .strict(),
    scenarios: z.array(
      z
        .object({
          id: IdentifierSchema,
          outcomeId: IdentifierSchema,
          viewport: z
            .object({ width: z.number().int().positive(), height: z.number().int().positive() })
            .strict(),
          status: z.enum(["passed", "failed"]),
          observations: z.array(ObservationSchema).min(1).max(HOST_BROWSER_MAX_STEPS_PER_SCENARIO),
          screenshot: HostBrowserScreenshotSchema.nullable(),
        })
        .strict(),
    ),
    artifactUnchanged: z.boolean(),
    findings: z.array(z.string().min(1).max(500)).max(16),
    appBaseline: z
      .object({
        profile: z.literal("app-maker-checker.v1"),
        status: z.enum(["passed", "failed"]),
        tests: z
          .object({
            status: z.enum(["passed", "failed"]),
            command: z.tuple([z.literal("npm"), z.literal("test")]),
            detail: z.string().min(1).max(2_000),
            /** False when the repository had no test script to run; absent on older receipts. */
            ran: z.boolean().optional(),
            exitCode: z.number().int().nullable().optional(),
            ranAt: z.string().datetime().optional(),
          })
          .strict(),
        docs: z
          .object({
            status: z.enum(["passed", "failed"]),
            paths: z.array(z.string().min(1).max(500)).max(16),
            findings: z.array(z.string().min(1).max(500)).max(16),
            provenanceDigest: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
          })
          .strict(),
        productLook: z
          .object({
            status: z.enum(["passed", "failed"]),
            detail: z.string().min(1).max(2_000),
          })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type HostBrowserTargetV1 = z.infer<typeof HostBrowserTargetSchema>;
export type HostBrowserStepV1 = z.infer<typeof HostBrowserStepSchema>;
export type HostBrowserScenarioV1 = z.infer<typeof HostBrowserScenarioSchema>;
export type HostBrowserRequestV1 = z.infer<typeof HostBrowserRequestSchema>;
export type HostBrowserReceiptV1 = z.infer<typeof HostBrowserReceiptSchema>;
export type HostAppBaselineV1 = NonNullable<HostBrowserReceiptV1["appBaseline"]>;

export function hostBrowserRequestDigest(request: HostBrowserRequestV1): string {
  return createHash("sha256")
    .update(canonicalJson(HostBrowserRequestSchema.parse(request)))
    .digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
