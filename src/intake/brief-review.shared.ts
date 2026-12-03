/**
 * Reads the small review excerpt from the canonical Markdown brief. The full
 * brief remains the digest-pinned approval source; this only keeps important
 * planning assumptions visible without requiring a Markdown renderer.
 */
export function briefSection(brief: string, heading: string): string | null {
  const lines = brief.replace(/\r\n/g, "\n").split("\n");
  const headingPattern = new RegExp(`^#{1,6}\\s+${escapeRegExp(heading)}\\s*$`, "i");
  const start = lines.findIndex((line) => headingPattern.test(line.trim()));
  if (start === -1) return null;
  const level = /^#+/.exec(lines[start]!.trim())![0].length;
  const end = lines.findIndex((line, index) => {
    if (index <= start) return false;
    const next = /^(#{1,6})\s+/.exec(line.trim());
    return next !== null && next[1]!.length <= level;
  });
  const text = lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
  return text || null;
}

export function briefAssumptionsExcerpt(brief: string): string | null {
  return briefSection(brief, "Assumptions and delivery");
}

export function briefOutcome(brief: string): string | null {
  const outcome = briefSection(brief, "Outcome");
  if (!outcome) return null;
  const normalized = outcome.replace(/\s+/g, " ").trim();
  return normalized || null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
