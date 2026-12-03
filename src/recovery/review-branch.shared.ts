import { z } from "zod";
import { FactoryIdSchema } from "../ids.shared";

/** Server-verified intake evidence, never derived from a goal or branch label. */
export const VerifiedPullRequestSourceSchema = z
  .object({
    kind: z.literal("pull_request"),
    number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    headOid: z.string().regex(/^[a-f0-9]{40}$/),
    remoteDigest: z.string().regex(/^[a-f0-9]{64}$/),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type VerifiedPullRequestSource = z.infer<typeof VerifiedPullRequestSourceSchema>;

/** An explicit user label, not proof that the issue exists. */
export const UserProvidedIssueSourceSchema = z
  .object({
    kind: z.literal("user_provided_issue"),
    identifier: z.string().regex(/^(?:[1-9][0-9]{0,11}|[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,11})$/),
  })
  .strict();
export type UserProvidedIssueSource = z.infer<typeof UserProvidedIssueSourceSchema>;
const ReviewSourceSchema = z.discriminatedUnion("kind", [
  VerifiedPullRequestSourceSchema,
  UserProvidedIssueSourceSchema,
]);
export type ReviewSource = z.infer<typeof ReviewSourceSchema>;

export function normalizeUserIssueIdentifier(raw: string): string | null {
  const identifier = raw.trim().replace(/^#/, "").toUpperCase();
  return UserProvidedIssueSourceSchema.shape.identifier.safeParse(identifier).success
    ? identifier
    : null;
}

export const FactoryReviewBranchSchema = z
  .object({
    version: z.literal(1),
    source: ReviewSourceSchema,
    branch: z.string().min(1),
  })
  .strict();

export type FactoryReviewBranch = z.infer<typeof FactoryReviewBranchSchema>;

export function createFactoryReviewBranch(
  factoryId: string,
  source: ReviewSource,
): FactoryReviewBranch {
  const id = FactoryIdSchema.parse(factoryId);
  const verified = ReviewSourceSchema.parse(source);
  return {
    version: 1,
    source: verified,
    branch:
      verified.kind === "pull_request"
        ? `pr-${verified.number}-${id}`
        : `issue-${verified.identifier.toLowerCase()}-${id}`,
  };
}

/** Old ledgers retain their original branch; damaged identities fail closed. */
export function reviewReadyBranch(factoryId: string, saved?: FactoryReviewBranch): string {
  const id = FactoryIdSchema.parse(factoryId);
  if (!saved) return `factory/${id}`;
  const expected = createFactoryReviewBranch(id, saved.source);
  if (saved.version !== expected.version || saved.branch !== expected.branch) {
    throw new Error("The saved Factory review branch identity is inconsistent.");
  }
  return expected.branch;
}
