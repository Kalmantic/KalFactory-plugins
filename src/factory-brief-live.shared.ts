import { briefAssumptionsExcerpt, briefSection } from "./intake/brief-review.shared";

export type FloorBriefView =
  | { kind: "ready"; outcome: string; assumptions: string }
  | { kind: "writing"; text: string; lead: string }
  | { kind: "partial"; text: string }
  | { kind: "empty" };

const WRITING_LEAD = "Scope is writing the Factory brief.";

/** Presentation only; retain the complete authored goal in the run and disclosure. */
export function floorBriefHeadline(text: string): string {
  // The headline is the first line that says something: a label such as
  // "Original goal (verbatim):" introduces the goal, it is not the goal.
  const lines = text
    .split(/\r?\n/)
    // Markdown quote and list marks are formatting, not words.
    .map((line) =>
      line
        .trim()
        .replace(/^(?:>\s*)+/, "")
        .replace(/^[-*]\s+/, ""),
    )
    .filter(Boolean);
  const first = lines.find((line) => !/:\s*$/.test(line)) ?? lines[0] ?? "";
  // A goal that opens with the pull request's address reads as the request, never as the address:
  // the words after it when there are any, else the repository.
  const pullRequest =
    /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?(?:\s+(.+))?$/.exec(
      first,
    );
  const heading = pullRequest
    ? `PR #${pullRequest[3]} · ${pullRequest[4]?.trim() || `${pullRequest[1]}/${pullRequest[2]}`}`
    : first.replace(/^#+\s*/, "");
  return heading.length > 80 ? `${heading.slice(0, 79).trimEnd()}…` : heading;
}

export function floorBriefView(input: {
  goal: string;
  status?: string | null;
  discoveryWorking?: boolean;
}): FloorBriefView {
  const goal = input.goal.trim();
  const outcome = briefSection(goal, "Outcome");
  const assumptions = briefAssumptionsExcerpt(goal);
  if (outcome && assumptions) {
    return { kind: "ready", outcome, assumptions };
  }
  const writing = input.discoveryWorking === true || input.status === "forming";
  if (writing) {
    return {
      kind: "writing",
      lead: WRITING_LEAD,
      text: goal.length > 0 ? goal : WRITING_LEAD,
    };
  }
  if (outcome) {
    return { kind: "partial", text: outcome };
  }
  if (goal.length > 0) {
    return { kind: "partial", text: goal };
  }
  return { kind: "empty" };
}
