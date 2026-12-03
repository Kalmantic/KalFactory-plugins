import type { ZodType, output as ZodOutput } from "zod";
import { FactoryPolicyError } from "./factory-policy.shared";

/**
 * The JSON object a station ended its turn with. Models often say something
 * around it: evidence that itself contains JSON before, a closing note after.
 * So this finds the last complete object that parses, preferring one that is a
 * receipt (`verdict`, `ok`), instead of slicing from the first `{` to the last
 * `}`, which a closing note or an evidence table turns into invalid JSON.
 */
export function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return trimmed;
  }
  if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && parses(trimmed)) {
    return trimmed;
  }
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((match) =>
    (match[1] ?? "").trim(),
  );
  const fenced = fences.filter(parses);
  // A receipt fenced but malformed is a protocol failure: say so, do not salvage
  // an object from inside it (trailing prose may be a sign-in failure to act on).
  if (fences.length > 0 && fenced.length === 0) return fences[0] ?? trimmed;
  const objects = balancedObjects(trimmed).filter(parses);
  const candidates = [...fenced, ...objects];
  const receipt = [...objects].reverse().find(isReceipt) ?? [...fenced].reverse().find(isReceipt);
  if (receipt) return receipt;
  const last = objects.at(-1) ?? fenced.at(-1);
  if (last) return last;
  if (candidates.length === 0) {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

function parses(candidate: string): boolean {
  try {
    JSON.parse(candidate);
    return true;
  } catch {
    return false;
  }
}

function isReceipt(candidate: string): boolean {
  try {
    const value = JSON.parse(candidate) as unknown;
    return (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      ("verdict" in value || "ok" in value)
    );
  } catch {
    return false;
  }
}

/** Every top-level `{…}` span, in order. Quotes are only tracked inside a span. */
function balancedObjects(text: string): string[] {
  const spans: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (depth > 0 && inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (depth > 0 && char === '"') {
      inString = true;
    } else if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        spans.push(text.slice(start, index + 1));
        start = -1;
      }
    }
  }
  return spans;
}

export function parseStructuredResult<Schema extends ZodType>(
  text: string,
  schema: Schema,
): ZodOutput<Schema> {
  const trimmed = text.trim();
  if (trimmed.startsWith("```")) {
    throw new FactoryPolicyError(
      "structured_result_fenced",
      "Structured results must be a single JSON object, not a markdown fence",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new FactoryPolicyError("structured_result_invalid_json", "Structured result is not JSON");
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new FactoryPolicyError(
      "structured_result_schema",
      "Structured result failed schema validation",
    );
  }
  return result.data;
}

export function parseStationResult<Schema extends ZodType>(
  text: string,
  schema: Schema,
): ZodOutput<Schema> {
  return parseStructuredResult(extractJsonObject(text), schema);
}
