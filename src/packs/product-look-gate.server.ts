import { readPrimaryPage } from "../execution/primary-page.server";
import { formatNamedMiss } from "./named-miss.shared";
import { reviewProductLook } from "./visual-review.shared";

export { formatNamedMiss } from "./named-miss.shared";

export async function applyProductLookGate(input: {
  primaryOutcome: string;
  role: string;
  cwd: string;
  rawText: string;
  authorProvider?: string;
  contractCwd?: string;
}): Promise<string> {
  const named = nameReviewFindings(input);
  if (input.primaryOutcome !== "working_application" || input.role !== "checking") {
    return named;
  }
  const body = await readPrimaryPage(input.cwd);
  if (body === null || body.trim().length === 0) {
    return named;
  }
  const look = reviewProductLook({ status: 200, body });
  if (look.status !== "failed") {
    return named;
  }
  const parsed = parseReview(named) ?? { verdict: "reject", blocking: [] as unknown[] };
  const lookLine = formatNamedMiss({
    authorProvider: input.authorProvider,
    cwd: input.cwd,
    contractCwd: input.contractCwd,
    detail: look.detail,
  });
  return JSON.stringify({
    ...parsed,
    verdict: "reject",
    blocking: appendLook(parsed.blocking, lookLine),
  });
}

function nameReviewFindings(input: {
  rawText: string;
  authorProvider?: string;
  cwd: string;
  contractCwd?: string;
}): string {
  const parsed = parseReview(input.rawText);
  if (!parsed || !reviewAlreadyRejected(parsed)) {
    return input.rawText;
  }
  return JSON.stringify({
    ...parsed,
    blocking: rewriteFindings(parsed.blocking, input),
    findings: rewriteFindings(parsed.findings, input),
  });
}

function rewriteFindings(
  value: unknown,
  input: { authorProvider?: string; cwd: string; contractCwd?: string },
): unknown {
  if (value === undefined) {
    return value;
  }
  if (!Array.isArray(value)) {
    return value;
  }
  return value.map((item) => rewriteFinding(item, input));
}

function rewriteFinding(
  item: unknown,
  input: { authorProvider?: string; cwd: string; contractCwd?: string },
): unknown {
  if (typeof item === "string") {
    return formatNamedMiss({ ...input, detail: item });
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return item;
  }
  const row = item as Record<string, unknown>;
  for (const key of ["issue", "finding", "message", "text", "title", "summary"]) {
    if (typeof row[key] === "string" && row[key].trim().length > 0) {
      return { ...row, [key]: formatNamedMiss({ ...input, detail: row[key] }) };
    }
  }
  return item;
}

function parseReview(rawText: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function reviewAlreadyRejected(row: Record<string, unknown>): boolean {
  if (row.verdict === "reject" || row.verdict === "changes_requested" || row.verdict === "block") {
    return true;
  }
  return Array.isArray(row.blocking) && row.blocking.length > 0;
}

function appendLook(value: unknown, lookLine: string): unknown[] {
  const list = Array.isArray(value) ? [...value] : [];
  if (list.some((item) => item === lookLine)) {
    return list;
  }
  list.push(lookLine);
  return list;
}
