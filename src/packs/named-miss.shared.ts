import { makerHostLabel } from "../projections/watch-squads.shared";

export function formatNamedMiss(input: {
  authorProvider?: string;
  cwd?: string;
  contractCwd?: string;
  detail: string;
}): string {
  const detail = input.detail.trim();
  if (NAMED_MISS.test(detail)) {
    return detail;
  }
  // The intent contract lists goals, not evidence that every goal failed.
  // Keep outcome scope in the checker’s finding rather than inferring it here.
  return `${makerHostLabel(input.authorProvider)} missed: ${detail}`;
}

const NAMED_MISS = /^(Claude|Codex|Cursor|Maker) missed\b/i;
