import { createHash } from "node:crypto";
import { extractJsonObject } from "./policy/structured-result.shared";

/** A format-independent identity for a station's structured result or saved contract. */
export function structuredResultDigest(text: string): string | null {
  try {
    const value: unknown = JSON.parse(extractJsonObject(text));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return createHash("sha256")
      .update(JSON.stringify(sortJson(value)))
      .digest("hex");
  } catch {
    return null;
  }
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortJson(item)]),
    );
  }
  return value;
}
