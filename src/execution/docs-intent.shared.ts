export function evidenceByOutcomeId(markdown: string): Map<string, string> {
  const evidence = new Map<string, string>();
  for (const part of markdown.split(/^## /m).slice(1)) {
    const newline = part.indexOf("\n");
    const id = (newline === -1 ? part : part.slice(0, newline)).trim();
    const body = newline === -1 ? "" : part.slice(newline + 1);
    const then = body.match(/^- Then (.+)$/m);
    const text = then?.[1]?.trim();
    if (id.length > 0 && text) {
      evidence.set(id, text);
    }
  }
  return evidence;
}

export function resolveIntentEvidence(raw: unknown, testCases: string | null): unknown {
  if (!testCases) {
    return raw;
  }
  const evidence = evidenceByOutcomeId(testCases);
  if (evidence.size === 0 || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.outcomes)) {
    return raw;
  }
  return {
    ...record,
    outcomes: record.outcomes.map((outcome) => {
      if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
        return outcome;
      }
      const row = outcome as Record<string, unknown>;
      const id = typeof row.id === "string" ? row.id : "";
      const fromDocs = evidence.get(id);
      if (!fromDocs) {
        return outcome;
      }
      const statement =
        typeof row.statement === "string" && row.statement.trim().length > 0
          ? row.statement
          : fromDocs;
      return {
        ...row,
        statement,
        observableEvidence: fromDocs,
      };
    }),
  };
}
