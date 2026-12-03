import type { FactoryIntakeState } from "./contracts.shared";
import type { FactoryModelEffort } from "../contracts.shared";

export interface FactoryIntakeReviewDraft {
  review: FactoryIntakeState | null;
  reviewOpen: boolean;
  /** Only v1 records allow an unsent client-side brief edit. */
  approvedGoal: string;
  modelEffort: FactoryModelEffort;
}

export function isCurrentIntakeReview(
  review: FactoryIntakeState,
  intake: FactoryIntakeState,
): boolean {
  if (
    intake.status !== "reviewed" ||
    review.schemaVersion !== intake.schemaVersion ||
    review.id !== intake.id ||
    review.revision !== intake.revision
  )
    return false;
  if (intake.schemaVersion === 1 && review.schemaVersion === 1)
    return review.briefDigest === intake.briefDigest;
  if (intake.schemaVersion === 2 && review.schemaVersion === 2)
    return (
      review.review?.briefDigest === intake.review?.briefDigest &&
      review.review?.recommendationDigest === intake.review?.recommendationDigest &&
      review.review?.templateDigest === intake.review?.templateDigest
    );
  return false;
}

/** The host remounts panels across layout changes; keep unsent edits in this app session. */
export function createFactoryIntakeReviewDraftSession() {
  const drafts = new Map<string, FactoryIntakeReviewDraft>();

  return {
    read(hostId: string, cwd: string): FactoryIntakeReviewDraft {
      const draft = drafts.get(JSON.stringify([hostId, cwd]));
      return {
        review: draft?.review ?? null,
        reviewOpen: draft?.reviewOpen ?? false,
        approvedGoal: draft?.approvedGoal ?? "",
        modelEffort: draft?.modelEffort ?? "default",
      };
    },

    write(
      hostId: string,
      cwd: string,
      draft: Omit<FactoryIntakeReviewDraft, "modelEffort"> & {
        modelEffort?: FactoryModelEffort;
      },
    ): void {
      drafts.set(JSON.stringify([hostId, cwd]), {
        ...draft,
        modelEffort: draft.modelEffort ?? "default",
      });
    },
  };
}

export const factoryIntakeReviewDraftSession = createFactoryIntakeReviewDraftSession();
