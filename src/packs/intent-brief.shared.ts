export function formatIntentBrief(intent: unknown): string | null {
  const jobs = jobsFromIntent(intent);
  if (jobs.length === 0) {
    return null;
  }
  const lines: string[] = ["Original jobs from the start:"];
  for (const job of jobs) {
    const punct = /[.!?]$/.test(job.statement) ? "" : ".";
    const evidenceBit = job.evidence ? ` Evidence: ${job.evidence}` : "";
    lines.push(`- ${job.id}: ${job.statement}${punct}${evidenceBit}`);
  }
  return lines.join("\n");
}

export function jobIdsFromIntent(intent: unknown): string[] {
  return jobsFromIntent(intent).map((job) => job.id);
}

function jobsFromIntent(
  intent: unknown,
): Array<{ id: string; statement: string; evidence: string }> {
  const root = unwrapIntent(intent);
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    return [];
  }
  const outcomes = (root as { outcomes?: unknown }).outcomes;
  if (!Array.isArray(outcomes)) {
    return [];
  }
  const jobs: Array<{ id: string; statement: string; evidence: string }> = [];
  for (const item of outcomes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const row = item as Record<string, unknown>;
    const id = textField(row, ["id"]);
    const statement = textField(row, ["statement", "outcomeStatement", "title"]);
    if (!id || !statement) {
      continue;
    }
    jobs.push({ id, statement, evidence: evidenceField(row.observableEvidence) });
  }
  return jobs;
}

function unwrapIntent(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const nested = (value as { intent?: unknown }).intent;
  if (
    nested &&
    typeof nested === "object" &&
    !Array.isArray(nested) &&
    Array.isArray((nested as { outcomes?: unknown }).outcomes)
  ) {
    return nested;
  }
  return value;
}

function textField(row: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return "";
}

function evidenceField(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim())
    .join(" ");
}
