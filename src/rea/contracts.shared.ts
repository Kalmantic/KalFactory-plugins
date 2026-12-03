import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";

export const REA_VERSION = "6.5.0" as const;
export const REA_ARCHIVE_SHA256 =
  "531717a06e92ca651aab52691190f916fac044272c01f875e22c5e293218e699";
export const REA_PANEL_ID = "factory-rea";
export const REA_LIMITS = Object.freeze({
  entries: 512,
  files: 256,
  totalBytes: 16777216,
  fileBytes: 2097152,
  depth: 16,
  pathBytes: 1024,
  reportBytes: 65536,
  reports: 10,
});
export function utf8Size(value: string): number {
  return encodeURIComponent(value).replace(/%[a-f\d]{2}|./giu, "x").length;
}
/** Projection text never carries absolute target paths, even after punctuation. */
export function isSafeReportText(value: string): boolean {
  // Conservatively omit separator-bearing text in any script, rather than
  // guessing which Unicode characters can begin an absolute private path.
  if (!value.trim() || value.includes("\0") || value.includes("/") || value.includes("\\"))
    return false;
  try {
    return utf8Size(value) <= 4096;
  } catch {
    return false;
  }
}
function validRelative(value: string): boolean {
  if (value.length > 1024 || value.includes("\\") || value.includes("\0") || value.startsWith("/"))
    return false;
  try {
    return (
      utf8Size(value) <= REA_LIMITS.pathBytes &&
      value
        .split("/")
        .every(
          (part) =>
            part !== "" &&
            part !== "." &&
            part !== ".." &&
            !part.startsWith("-") &&
            !/^[a-z]:/iu.test(part),
        )
    );
  } catch {
    return false;
  }
}
export const RelativeDirectorySchema = z.string().min(1).max(1024).refine(validRelative);
export const ReaAvailabilitySchema = z
  .object({
    state: z.enum(["unavailable", "unsupported", "ready"]),
    reason: z.enum([
      "bundle_not_configured",
      "runtime_unverified",
      "unsupported_platform",
      "closed",
      "ready",
      "quarantined",
    ]),
    bundleConfigured: z.boolean(),
    bundleExpectedVersion: z.literal(REA_VERSION),
    runtimeVerified: z.boolean(),
    version: z.literal(REA_VERSION).nullable(),
    capabilities: z.array(z.literal("static_directory")).max(1),
  })
  .strict()
  .superRefine((value, context) => {
    const ready = value.state === "ready";
    if (
      ready
        ? value.reason !== "ready" ||
          !value.bundleConfigured ||
          !value.runtimeVerified ||
          value.version !== REA_VERSION ||
          value.capabilities.length !== 1
        : value.reason === "ready" ||
          value.runtimeVerified ||
          value.version !== null ||
          value.capabilities.length !== 0
    )
      context.addIssue({ code: "custom", message: "Inconsistent runtime availability" });
  });
export type ReaAvailability = z.infer<typeof ReaAvailabilitySchema>;
export const ReaErrorCodeSchema = z.enum([
  "busy",
  "invalid_request",
  "deadline",
  "quarantined",
  "runtime_unverified",
  "unsupported_platform",
  "invalid_workspace",
  "invalid_target",
  "source_changed",
  "resource_limit",
  "invalid_evidence",
  "cleanup_incomplete",
  "not_found",
  "closed",
]);
export type ReaErrorCode = z.infer<typeof ReaErrorCodeSchema>;
export const reaMessages: Readonly<Record<ReaErrorCode, string>> = {
  busy: "An analysis is already running. Cancel it before starting another.",
  invalid_request: "This analysis request is no longer valid.",
  deadline: "Analysis did not finish within its time limit.",
  quarantined: "An earlier analysis has unverified cleanup. New analysis is blocked.",
  runtime_unverified: "The bundled REA runtime has not been verified on this host.",
  unsupported_platform: "REA analysis is experimental and currently limited to macOS.",
  invalid_workspace: "This workspace could not be verified on the selected host.",
  invalid_target:
    "Choose a narrower extracted source directory without links, reserved files or unsupported entries.",
  source_changed:
    "The source changed during capture. Prepare a stable extracted directory and try again.",
  resource_limit:
    "The selected source exceeds the static-analysis limits. Prepare a smaller directory.",
  invalid_evidence: "REA returned evidence that cannot be used as a report.",
  cleanup_incomplete: "Analysis resources have not finished closing. A new analysis is blocked.",
  not_found: "That analysis is not available for this workspace.",
  closed: "This REA connection is closed.",
};
const ownerFields = { workspaceId: z.string().min(1).max(128), cwd: z.string().min(1).max(4096) };
const failure = z.object({ ok: z.literal(false), code: ReaErrorCodeSchema }).strict();
export const CountSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const DigestSchema = z.string().regex(/^[a-f\d]{64}$/u);
export const StatisticsSchema = z
  .object({
    relevant_files: CountSchema,
    nested_asar_containers: CountSchema,
    text_bytes_read: CountSchema,
    invalid_utf8_files: CountSchema,
    parsed_javascript_files: CountSchema,
    visited_ast_nodes: CountSchema,
    findings: CountSchema,
    modules: CountSchema,
    parse_failures: CountSchema,
  })
  .strict();
export const ElectronSchema = z
  .object({
    browser_windows: CountSchema,
    explicit_web_preferences: CountSchema,
    preload_entrypoints: CountSchema,
    context_bridge_apis: CountSchema,
    exposed_api_members: CountSchema,
    sender_validation_observations: CountSchema,
    utility_processes: CountSchema,
    resolved_utility_entrypoints: CountSchema,
    native_addon_bindings: CountSchema,
    resolved_native_addon_bindings: CountSchema,
    ipc: z
      .object({
        operations: CountSchema,
        literal_channels: CountSchema,
        dynamic_channel_operations: CountSchema,
        renderer_transmissions: CountSchema,
        renderer_listeners: CountSchema,
        main_handlers: CountSchema,
        paired_renderer_transmissions: CountSchema,
        ambiguous_renderer_transmissions: CountSchema,
        unpaired_literal_renderer_transmissions: CountSchema,
      })
      .strict(),
  })
  .strict();
const limit = z
  .object({
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z][a-z0-9_.-]*$/iu),
    value: CountSchema,
    unit: z.enum([
      "items",
      "bytes",
      "milliseconds",
      "depth",
      "characters",
      "instructions",
      "other",
    ]),
  })
  .strict();
export const ApplicationCoverageSchema = z
  .object({
    status: z.enum(["complete", "partial", "unknown", "unavailable"]),
    truncated: z.boolean(),
    omitted_count: CountSchema.nullable(),
    limits: z.array(limit).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.status === "complete" && (value.truncated || value.omitted_count !== 0)) ||
      (["unknown", "unavailable"].includes(value.status) &&
        (value.truncated || value.omitted_count !== null)) ||
      (value.truncated &&
        (value.status !== "partial" || !value.limits.length || value.omitted_count === 0))
    )
      context.addIssue({ code: "custom", message: "Inconsistent coverage" });
  });
export const SemanticFamilies = [
  "boundary",
  "call-flow",
  "child-process",
  "closure",
  "configuration",
  "data-flow",
  "event",
  "object-flow",
  "promise-ownership",
  "request",
  "resource-lifecycle",
  "timer",
] as const;
export const SemanticCoverageSchema = z
  .object({
    status: z.enum(["complete", "partial", "unknown", "unavailable"]),
    truncated: z.boolean(),
    omitted_nodes: CountSchema.nullable(),
    omitted_relations: CountSchema.nullable(),
    limits: z.array(limit).max(100),
    families: z
      .array(
        z
          .object({
            family: z.enum(SemanticFamilies),
            status: z.enum(["complete", "partial", "unknown", "unsupported"]),
            retained_relations: CountSchema,
            omitted_relations: CountSchema.nullable(),
            unknown_ids: z.array(z.string().regex(/^jsrg_unknown_[a-f\d]{64}$/u)).max(10000),
          })
          .strict(),
      )
      .length(12),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.families.map((entry) => entry.family)).size !== 12 ||
      (value.status === "complete" &&
        (value.truncated ||
          value.omitted_nodes !== 0 ||
          value.omitted_relations !== 0 ||
          value.families.some(
            (entry) =>
              entry.status !== "complete" ||
              entry.omitted_relations !== 0 ||
              entry.unknown_ids.length !== 0,
          )))
    )
      context.addIssue({ code: "custom", message: "Inconsistent semantic coverage" });
  });
export const SemanticCoverageSummarySchema = z
  .object({
    status: z.enum(["complete", "partial", "unknown", "unavailable"]),
    truncated: z.boolean(),
    omitted_nodes: CountSchema.nullable(),
    omitted_relations: CountSchema.nullable(),
    limits: z.array(limit).max(100),
    families: z
      .array(
        z
          .object({
            family: z.enum(SemanticFamilies),
            status: z.enum(["complete", "partial", "unknown", "unsupported"]),
            retained_relations: CountSchema,
            omitted_relations: CountSchema.nullable(),
            unknownCount: CountSchema,
          })
          .strict(),
      )
      .length(12),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.families.map((entry) => entry.family)).size !== 12 ||
      (value.status === "complete" &&
        (value.truncated ||
          value.omitted_nodes !== 0 ||
          value.omitted_relations !== 0 ||
          value.families.some(
            (entry) =>
              entry.status !== "complete" ||
              entry.omitted_relations !== 0 ||
              entry.unknownCount !== 0,
          )))
    )
      context.addIssue({ code: "custom", message: "Inconsistent semantic summary" });
  });
export const ReaReportSchema = z
  .object({
    version: z.literal(1),
    jobId: z.string().min(1).max(128),
    state: z.enum(["ready", "partial"]),
    cleanupComplete: z.literal(true),
    tool: z
      .object({
        package: z.literal("rea-agents"),
        version: z.literal(REA_VERSION),
        archiveSha256: z.literal(REA_ARCHIVE_SHA256),
      })
      .strict(),
    source: z
      .object({
        workspaceId: z.string().min(1).max(128),
        label: RelativeDirectorySchema,
        snapshotDigest: DigestSchema,
        fileCount: CountSchema.max(256),
        bytes: CountSchema.max(REA_LIMITS.totalBytes),
      })
      .strict(),
    evidence: z
      .object({
        id: z.string().regex(/^ev_[a-f\d]{64}$/u),
        rawOutputSha256: DigestSchema,
        artifactSha256: DigestSchema,
        inventoryManifestId: z.string().regex(/^agm_[a-f\d]{64}$/u),
      })
      .strict(),
    statistics: StatisticsSchema,
    electron: ElectronSchema,
    coverage: z
      .object({
        application: ApplicationCoverageSchema,
        semantic: SemanticCoverageSummarySchema,
        semanticUnknownCount: CountSchema,
      })
      .strict(),
    limitations: z.array(z.string().min(1).max(4096).refine(isSafeReportText)).max(32),
    omittedLimitations: CountSchema,
    untrustedContent: z.literal(true),
    staticOnly: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.state === "ready" &&
      (value.coverage.application.status !== "complete" ||
        value.coverage.semantic.status !== "complete" ||
        value.coverage.semanticUnknownCount !== 0 ||
        value.statistics.invalid_utf8_files !== 0 ||
        value.statistics.parse_failures !== 0 ||
        value.omittedLimitations !== 0)
    )
      context.addIssue({ code: "custom", message: "Ready reports require complete observations" });
  });
export type ReaReport = z.infer<typeof ReaReportSchema>;

export const ReaPublicJobCodeSchema = z.enum([
  "invalid_request",
  "invalid_workspace",
  "invalid_target",
  "source_changed",
  "resource_limit",
  "runtime_unverified",
  "resource_mismatch",
  "analysis_failed",
  "invalid_evidence",
  "deadline",
  "cancelled",
  "cleanup_incomplete",
  "closed",
]);
export const ReaPublicJobSchema = z
  .object({
    jobId: z.string().min(1).max(128),
    state: z.enum([
      "verifying",
      "verified",
      "validating",
      "capturing",
      "running",
      "cancelling",
      "ready",
      "partial",
      "cancelled",
      "error",
      "cleanup_incomplete",
    ]),
    cleanupComplete: z.boolean(),
    code: ReaPublicJobCodeSchema.nullable(),
    report: ReaReportSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    let valid: boolean;
    if (value.state === "ready" || value.state === "partial")
      valid =
        value.cleanupComplete &&
        value.code === null &&
        value.report !== null &&
        value.report.jobId === value.jobId &&
        value.report.state === value.state;
    else if (
      ["verifying", "validating", "capturing", "running", "cancelling"].includes(value.state)
    )
      valid = !value.cleanupComplete && value.code === null && value.report === null;
    else if (value.state === "verified")
      valid = value.cleanupComplete && value.code === null && value.report === null;
    else if (value.state === "cleanup_incomplete")
      valid =
        !value.cleanupComplete && value.code === "cleanup_incomplete" && value.report === null;
    else if (value.state === "cancelled")
      valid = value.cleanupComplete && value.code === "cancelled" && value.report === null;
    else
      valid =
        value.cleanupComplete &&
        value.code !== null &&
        value.code !== "cleanup_incomplete" &&
        value.report === null;
    if (!valid) context.addIssue({ code: "custom", message: "Inconsistent analysis job" });
  });
export type ReaPublicJob = z.infer<typeof ReaPublicJobSchema>;
const jobSuccess = z.object({ ok: z.literal(true), job: ReaPublicJobSchema }).strict();
export const reaAvailabilityRpc = defineRpc({
  name: "factory.rea.availability",
  input: z.object({}).strict(),
  output: ReaAvailabilitySchema,
});
export const reaStartRpc = defineRpc({
  name: "factory.rea.start",
  input: z
    .object({
      ...ownerFields,
      relativeDirectory: RelativeDirectorySchema,
      consent: z.literal(true),
      requestId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/u)
        .optional(),
    })
    .strict(),
  output: z.union([
    failure,
    z
      .object({
        ok: z.literal(true),
        jobId: z.string().min(1).max(128),
        state: z.literal("validating"),
      })
      .strict(),
  ]),
});
export const reaGetRpc = defineRpc({
  name: "factory.rea.get",
  input: z.object({ ...ownerFields, jobId: z.string().min(1).max(128).optional() }).strict(),
  output: z.union([failure, jobSuccess]),
});
export const reaCancelRpc = defineRpc({
  name: "factory.rea.cancel",
  input: z.object({ ...ownerFields, jobId: z.string().min(1).max(128) }).strict(),
  output: z.union([failure, jobSuccess]),
});

export const reaVerifyRpc = defineRpc({
  name: "factory.rea.verify.request",
  input: z.object(ownerFields).strict(),
  output: z.union([
    failure,
    z
      .object({
        ok: z.literal(true),
        jobId: z.string().min(1).max(128),
        state: z.literal("verifying"),
      })
      .strict(),
  ]),
});

export type ReaPublicJobCode = z.infer<typeof ReaPublicJobCodeSchema>;
export const reaJobMessages: Readonly<Record<ReaPublicJobCode, string>> = {
  ...reaMessages,
  resource_mismatch: "The bundled runtime changed and cannot be used for this analysis.",
  analysis_failed: "REA could not finish this static analysis.",
  cancelled: "Analysis was cancelled.",
};
