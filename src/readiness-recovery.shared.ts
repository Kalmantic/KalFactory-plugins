import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { FactoryIdSchema } from "./ids.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";

const RequestIdSchema = z.string().trim().min(1).max(128);
const CaptureDigestSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const StartCommandDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export const ExplicitHostReadyPathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      /^\/(?:[-_A-Za-z0-9.]+(?:\/[-_A-Za-z0-9.]+)*)?$/.test(value) &&
      !value.split("/").some((segment) => segment === "." || segment === ".."),
    "Use a normalized local absolute path without encoded traversal or URL components.",
  );

export const FactoryHostReproofContextSchema = z
  .object({
    available: z.boolean(),
    reason: z.string().nullable(),
    revision: z.number().int().nonnegative().nullable(),
    captureDigest: CaptureDigestSchema.nullable(),
    startCommand: z.array(z.string().min(1)).min(1).nullable(),
    startCommandDigest: StartCommandDigestSchema.nullable(),
    attemptedPath: ExplicitHostReadyPathSchema.nullable(),
  })
  .strict();

export type FactoryHostReproofContext = z.output<typeof FactoryHostReproofContextSchema>;

const FactoryHostReproofInputSchema = z
  .object({
    requestId: RequestIdSchema,
    cwd: z.string().min(1),
    workspaceId: z.string().min(1),
    factoryId: FactoryIdSchema,
    expectedRevision: z.number().int().nonnegative(),
    expectedCaptureDigest: CaptureDigestSchema,
    expectedStartCommandDigest: StartCommandDigestSchema,
    readyPath: ExplicitHostReadyPathSchema,
  })
  .strict();

export type FactoryHostReproofInput = z.output<typeof FactoryHostReproofInputSchema>;

export const FactoryHostReproofResultSchema = z
  .object({
    ok: z.boolean(),
    code: z.string().nullable(),
    message: z.string().nullable(),
    snapshot: FactorySnapshotSchema.nullable(),
    context: FactoryHostReproofContextSchema,
  })
  .strict();

export const factoryHostReproofGetRpc = defineRpc({
  name: "factory.host.reproof.get",
  access: "read",
  input: z
    .object({
      cwd: z.string().min(1),
      workspaceId: z.string().min(1),
      factoryId: FactoryIdSchema,
    })
    .strict(),
  output: FactoryHostReproofContextSchema,
});

export const factoryHostReproofRpc = defineRpc({
  name: "factory.host.reproof.request",
  input: FactoryHostReproofInputSchema,
  output: FactoryHostReproofResultSchema,
});
