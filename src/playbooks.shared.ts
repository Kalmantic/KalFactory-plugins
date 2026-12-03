import { z } from "zod";
import { ProviderModelRefSchema } from "./ids.shared";

/**
 * A Playbook is a named, versioned, re-runnable multi-agent workflow
 * definition. v1 steps reference a Factory station, a plain agent run, an AI
 * CoWorker run, a human gate, or a script; `needs` gives the dependency graph
 * and `retry` bounds one repair loop. The format is user-facing and pinned:
 * schemaVersion stays a literal, and every change ships as a new version.
 */
export const PlaybookStepIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, "Step ids are lowercase kebab-case.");

const PlaybookStepBase = {
  id: PlaybookStepIdSchema,
  needs: z.array(PlaybookStepIdSchema).default([]),
  model: ProviderModelRefSchema.optional(),
};

const PlaybookStationStepSchema = z
  .object({
    ...PlaybookStepBase,
    kind: z.literal("station"),
    role: z.string().min(1),
    goal: z.string().min(1),
    retry: z
      .object({ limit: z.number().int().min(0).max(2) })
      .strict()
      .optional(),
  })
  .strict();

const PlaybookAgentStepSchema = z
  .object({
    ...PlaybookStepBase,
    kind: z.literal("agent"),
    goal: z.string().min(1),
    retry: z
      .object({ limit: z.number().int().min(0).max(2) })
      .strict()
      .optional(),
  })
  .strict();

const PlaybookCoworkerStepSchema = z
  .object({
    ...PlaybookStepBase,
    kind: z.literal("coworker"),
    coworkerId: z.string().min(1),
    goal: z.string().min(1),
    retry: z
      .object({ limit: z.number().int().min(0).max(2) })
      .strict()
      .optional(),
  })
  .strict();

const PlaybookGateStepSchema = z
  .object({
    ...PlaybookStepBase,
    kind: z.literal("gate"),
    prompt: z.string().min(1),
  })
  .strict();

const PlaybookScriptStepSchema = z
  .object({
    ...PlaybookStepBase,
    kind: z.literal("script"),
    run: z.string().min(1),
    goal: z.string().min(1),
    retry: z
      .object({ limit: z.number().int().min(0).max(2) })
      .strict()
      .optional(),
  })
  .strict();

export const PlaybookStepSchema = z.discriminatedUnion("kind", [
  PlaybookStationStepSchema,
  PlaybookAgentStepSchema,
  PlaybookCoworkerStepSchema,
  PlaybookGateStepSchema,
  PlaybookScriptStepSchema,
]);

export const PlaybookV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)?$/, "Playbook ids are kebab-case."),
    name: z.string().min(1),
    description: z.string().optional(),
    // "none" is the author's declaration that the product has no browser
    // surface; the run then skips the mandatory host-browser phase.
    browserEvidence: z.enum(["required", "none"]).optional(),
    steps: z.array(PlaybookStepSchema).min(1),
  })
  .strict();

export type PlaybookV1 = z.infer<typeof PlaybookV1Schema>;
export type PlaybookStepV1 = z.infer<typeof PlaybookStepSchema>;

export const PLAYBOOK_V1_EXAMPLE: PlaybookV1 = {
  schemaVersion: 1,
  id: "ship-mini-app.v1",
  name: "Ship a mini app",
  description: "Build, independently check, and approve a small app.",
  steps: [
    { id: "build", kind: "station", role: "implementation", goal: "Build the app.", needs: [] },
    {
      id: "review",
      kind: "agent",
      goal: "Independently review the built app.",
      needs: ["build"],
    },
    { id: "approve", kind: "gate", prompt: "Ship it?", needs: ["review"] },
  ],
};

export type PlaybookValidationResult =
  | { ok: true; playbook: PlaybookV1 }
  | { ok: false; issues: string[] };

/** Structural and graph validation for a stored or drafted playbook. */
export function validatePlaybookV1(input: unknown): PlaybookValidationResult {
  const parsed = PlaybookV1Schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => {
        if (issue.path.length === 1 && issue.path[0] === "schemaVersion") {
          return "unsupported playbook schema version (expected 1)";
        }
        const path = issue.path.join(".");
        return `${path || "playbook"}: ${issue.message}`;
      }),
    };
  }
  const playbook = parsed.data;
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const step of playbook.steps) {
    if (ids.has(step.id)) issues.push(`duplicate step id: ${step.id}`);
    ids.add(step.id);
  }
  for (const step of playbook.steps) {
    for (const need of step.needs) {
      if (need === step.id) issues.push(`step ${step.id} needs itself`);
      else if (!ids.has(need)) issues.push(`step ${step.id} needs unknown step ${need}`);
    }
  }
  // Cycle detection: walk each step's needs with a visit stack.
  const edges = new Map(playbook.steps.map((step) => [step.id, step.needs]));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string, trail: string[]): boolean => {
    if (done.has(id)) return true;
    if (visiting.has(id)) {
      issues.push(`dependency cycle: ${[...trail, id].join(" -> ")}`);
      return false;
    }
    visiting.add(id);
    let acyclic = true;
    for (const need of edges.get(id) ?? []) {
      if (ids.has(need) && !visit(need, [...trail, id])) acyclic = false;
    }
    visiting.delete(id);
    done.add(id);
    return acyclic;
  };
  for (const step of playbook.steps) visit(step.id, []);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, playbook };
}
