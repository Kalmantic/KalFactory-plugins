import { z } from "zod";

/** Serialized evidence; the server must verify it against Git and the owned marker. */
export const OwnedReviewWorkspaceOwnershipSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("factory_owned_review_worktree"),
    sourceCwd: z.string().min(1),
    sourceRepoRoot: z.string().min(1),
    worktreeCwd: z.string().min(1),
    worktreeRoot: z.string().min(1),
    gitCommonDir: z.string().min(1),
    baseCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
    requestId: z.string().min(1).max(512),
  })
  .strict();

export type OwnedReviewWorkspaceOwnership = z.infer<typeof OwnedReviewWorkspaceOwnershipSchema>;
