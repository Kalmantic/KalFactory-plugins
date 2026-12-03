import { parseGitHubPullCheckout, type GitHubRepoRef } from "./factory-prepare-pr.shared";

const BLOCKED_LABEL =
  /^(rfc|design|discussion|breaking|needs-human|wip|do-not-merge|donotmerge|blocked)$/i;
const PREFERRED_LABEL = /^(autofix|chore|deps|dependencies|good-first-issue)$/i;
const BARE_PR_NUMBER = /^(?:#)?(\d+)$/;

export interface AutoPrCandidate {
  number: number;
  url: string;
  title: string;
  isDraft?: boolean;
  labels?: string[];
  additions?: number;
  deletions?: number;
  reviewDecision?: string | null;
  statusCheckRollup?: string | null;
}

export function parsePriorityPrLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function resolvePriorityPrUrls(input: {
  lines: readonly string[];
  origin: GitHubRepoRef | null;
}): string[] {
  const urls: string[] = [];
  for (const line of input.lines) {
    const fromUrl = parseGitHubPullCheckout(line);
    if (fromUrl) {
      urls.push(fromUrl.url);
      continue;
    }
    const bare = BARE_PR_NUMBER.exec(line);
    if (bare?.[1] && input.origin) {
      urls.push(`https://github.com/${input.origin.owner}/${input.origin.repo}/pull/${bare[1]}`);
    }
  }
  return urls;
}

export function pickAutoPr(input: {
  candidates: readonly AutoPrCandidate[];
  priorityUrls?: readonly string[];
}): AutoPrCandidate | null {
  const open = input.candidates.filter((candidate) => canPickUnattended(candidate));
  for (const url of input.priorityUrls ?? []) {
    const parsed = parseGitHubPullCheckout(url);
    if (!parsed) {
      continue;
    }
    const match = open.find(
      (candidate) => candidate.number === parsed.number && urlsMatch(candidate.url, parsed.url),
    );
    if (match) {
      return match;
    }
  }
  const ranked = [...open].sort(
    (left, right) => scoreUnattendedPr(right) - scoreUnattendedPr(left),
  );
  const best = ranked[0];
  if (!best || scoreUnattendedPr(best) < 1) {
    return null;
  }
  return best;
}

function canPickUnattended(candidate: AutoPrCandidate): boolean {
  if (candidate.isDraft) {
    return false;
  }
  return !(candidate.labels ?? []).some((label) => BLOCKED_LABEL.test(label));
}

function scoreUnattendedPr(candidate: AutoPrCandidate): number {
  let score = 0;
  if ((candidate.labels ?? []).some((label) => PREFERRED_LABEL.test(label))) {
    score += 3;
  }
  const rollup = (candidate.statusCheckRollup ?? "").toUpperCase();
  if (rollup === "FAILURE" || rollup === "FAILED") {
    score += 2;
  }
  const size = (candidate.additions ?? 0) + (candidate.deletions ?? 0);
  if (size > 0 && size <= 400) {
    score += 2;
  }
  if ((candidate.reviewDecision ?? "").toUpperCase() === "CHANGES_REQUESTED") {
    score += 1;
  }
  return score;
}

function urlsMatch(left: string, right: string): boolean {
  return left.replace(/\/+$/, "").toLowerCase() === right.replace(/\/+$/, "").toLowerCase();
}
