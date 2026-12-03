import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";

export const ROLE_PROMPT_ROLES = [
  "pm",
  "discovery",
  "research",
  "design",
  "approach",
  "approachReview",
  "architecture",
  "architectureReview",
  "implementation",
  "integration",
  "checking",
  "documentation",
  "handoff",
] as const;
export const RolePromptRoleSchema = z.enum(ROLE_PROMPT_ROLES);
export const RolePromptIconSchema = z.enum([
  "ClipboardCheck",
  "PenTool",
  "Route",
  "Search",
  "Blocks",
  "Code",
  "GitMerge",
  "ShieldCheck",
  "PackageCheck",
  "Accessibility",
  "Database",
  "Bot",
]);
export const RolePromptGroupSchema = z.enum(["Control", "Shape", "Build", "Verify", "Other"]);
export const RolePromptIdSchema = z.union([
  RolePromptRoleSchema,
  z.string().regex(/^custom_[a-f0-9]{24}$/),
]);

const profileFields = {
  name: z.string().trim().min(1).max(80),
  role: RolePromptRoleSchema,
  icon: RolePromptIconSchema,
  group: RolePromptGroupSchema,
  tags: z.array(z.string().trim().min(1).max(30)).max(6),
  inspiration: z.string().trim().max(120),
  prompt: z.string().trim().min(1).max(600),
};
export const RolePromptProfileSchema = z
  .object({
    id: RolePromptIdSchema,
    ...profileFields,
    builtin: z.boolean(),
  })
  .strict();
export const RolePromptConfigurationSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    profiles: z.array(RolePromptProfileSchema).min(13).max(40),
    activeByRole: z
      .array(
        z
          .object({
            role: RolePromptRoleSchema,
            profileId: RolePromptIdSchema,
          })
          .strict(),
      )
      .length(13),
  })
  .strict();
export const RolePromptSnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative(),
    profiles: z.array(RolePromptProfileSchema).length(13),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const roles = new Set(snapshot.profiles.map((profile) => profile.role));
    const ids = new Set(snapshot.profiles.map((profile) => profile.id));
    if (ids.size !== snapshot.profiles.length) {
      context.addIssue({
        code: "custom",
        message: "A frozen role snapshot must contain unique profile identities.",
      });
    }
    if (roles.size !== ROLE_PROMPT_ROLES.length) {
      context.addIssue({
        code: "custom",
        message: "A frozen role snapshot must contain each supported station type exactly once.",
      });
    }
    const invalidIdentity = snapshot.profiles.some((profile) =>
      profile.builtin ? profile.id !== profile.role : !profile.id.startsWith("custom_"),
    );
    if (invalidIdentity)
      context.addIssue({
        code: "custom",
        message: "A frozen role snapshot contains an invalid profile identity.",
      });
  });
export const RolePromptSaveInputSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    profile: z.object({ id: RolePromptIdSchema.nullable(), ...profileFields }).strict(),
    activate: z.boolean(),
  })
  .strict();
export const RolePromptResetInputSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    profileId: RolePromptIdSchema,
  })
  .strict();

export const factoryRolePromptsGetRpc = defineRpc({
  name: "factory.role-prompts.get",
  access: "read",
  input: z.object({}).strict(),
  output: RolePromptConfigurationSchema,
});
export const factoryRolePromptsSaveRpc = defineRpc({
  name: "factory.role-prompts.save",
  input: RolePromptSaveInputSchema,
  output: RolePromptConfigurationSchema,
});
export const factoryRolePromptsResetRpc = defineRpc({
  name: "factory.role-prompts.reset",
  input: RolePromptResetInputSchema,
  output: RolePromptConfigurationSchema,
});
export type RolePromptRole = z.infer<typeof RolePromptRoleSchema>;
export type RolePromptProfile = z.infer<typeof RolePromptProfileSchema>;
export type RolePromptConfiguration = z.infer<typeof RolePromptConfigurationSchema>;
export type RolePromptSnapshot = z.infer<typeof RolePromptSnapshotSchema>;
export type RolePromptSaveInput = z.infer<typeof RolePromptSaveInputSchema>;
export type RolePromptResetInput = z.infer<typeof RolePromptResetInputSchema>;

export function resolvedRoleGuidance(snapshot: RolePromptSnapshot, role: string): string | null {
  const profile = snapshot.profiles.find((entry) => entry.role === role);
  if (!profile) return null;
  if (!profile.inspiration) return profile.prompt;
  return `Working principles reference: ${profile.inspiration}. Apply principles, not impersonation.\n${profile.prompt}`;
}
