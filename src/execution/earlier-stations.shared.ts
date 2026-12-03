import type { EarlierStation } from "../ports.shared";
import { extractJsonObject } from "../policy/structured-result.shared";
import { STATION_CONTRACT_FILES } from "./station-contracts.shared";

/** Entries and paths are capped: the block points at files, it never pastes them. */
const MAX_ENTRIES = 12;
const MAX_PATHS = 6;
const MAX_TEXT = 200;

/**
 * Docs pages a role leaves for later stations, beside its `.openfactory` contract.
 * Mirrors the station sequence in openKals `docs/factory-station-instructions.md`.
 */
const OWNED_DOCS: Record<string, readonly string[]> = {
  discovery: ["docs/requirements.md", "docs/test-cases.md"],
  research: ["docs/research.md"],
  design: ["docs/design.md"],
  approach: ["docs/plan.md"],
  checking: ["docs/verification.md"],
  documentation: ["docs/verification.md"],
  handoff: ["docs/handoff.md"],
};

/** The files a role is expected to leave: its contract file, then its docs pages. */
export function stationLeaves(role: string): string[] {
  const contract = STATION_CONTRACT_FILES[role];
  return [...(contract ? [contract] : []), ...(OWNED_DOCS[role] ?? [])];
}

/**
 * The shared rule for upstream material. It never changes the receipt: the last
 * message stays the exact receipt object, so the note about a gap goes in a page.
 */
export const MISSING_UPSTREAM_RULE = [
  "Files earlier stations left are your inputs.",
  "If one is missing or incomplete, do not wait for it and do not ask another station or the human.",
  "Continue from what exists, write what you need yourself within your own authority,",
  "and name what was missing in the docs/ page you own or in a message before your last one.",
  "Your last message is still only your receipt.",
].join(" ");

export interface ReceiptFacts {
  verdict?: string;
  summary?: string;
  reason?: string;
}

/** Reads a station's last raw result into plain facts. Never throws. */
export function receiptFacts(rawText: string | undefined): ReceiptFacts {
  const text = rawText?.trim() ?? "";
  if (!text) return {};
  const facts: ReceiptFacts = {};
  const prose = leadingProse(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(text));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (prose) facts.summary = prose;
    return facts;
  }
  const record = parsed as Record<string, unknown>;
  if (record.ok === false) {
    const message = stringField(record.message) ?? stringField(record.code);
    if (message) facts.reason = clip(message);
    return facts;
  }
  const verdict = stringField(record.verdict);
  if (verdict) {
    facts.verdict = verdict;
  } else if (record.ok === true) {
    facts.verdict = "ok";
  } else {
    facts.verdict = "contract";
  }
  const findings = Array.isArray(record.blocking) ? record.blocking : [];
  const first = findings.map(findingText).find(Boolean);
  if (first) {
    const more = findings.length > 1 ? ` (+${findings.length - 1} more)` : "";
    facts.summary = `${clip(first)}${more}`;
  } else {
    const summary = stringField(record.summary) ?? prose;
    if (summary) facts.summary = clip(summary);
  }
  return facts;
}

const STATE_TEXT: Record<EarlierStation["state"], string> = {
  finished: "finished — do not wait for it or redo it",
  failed: "did not finish",
  canceled: "skipped",
  running: "still running beside you — do not wait for it",
};

/** The "Earlier stations" block. Null when this is the first station. */
export function formatEarlierStations(
  entries: readonly EarlierStation[] | undefined,
): string | null {
  if (!entries || entries.length === 0) return null;
  const shown = entries.slice(-MAX_ENTRIES);
  const omitted = entries.length - shown.length;
  const lines = ["Earlier stations (read what they left; do not wait for any of them):"];
  if (omitted > 0) {
    lines.push(`- ${omitted} older stations not listed.`);
  }
  for (const entry of shown) {
    lines.push(`- ${earlierStationLine(entry)}`);
  }
  return lines.join("\n");
}

function earlierStationLine(entry: EarlierStation): string {
  const label = entry.name?.trim() || entry.role;
  const parts = [`${label} (${entry.stationId}): ${stateText(entry)}.`];
  const missing = new Set(entry.missing ?? []);
  const leaves = (entry.leaves ?? []).map((file) =>
    missing.has(file) ? `${file} (missing)` : file,
  );
  if (leaves.length > 0) parts.push(`Leaves ${pathList(leaves)}.`);
  const changed = (entry.changed ?? []).filter((file) => !(entry.leaves ?? []).includes(file));
  if (changed.length > 0) parts.push(`Changed ${pathList(changed)}.`);
  if (entry.verdict) parts.push(`Receipt: ${entry.verdict}.`);
  if (entry.summary) parts.push(`Summary: ${clip(entry.summary)}`);
  const knowsNothing =
    leaves.length === 0 && changed.length === 0 && !entry.verdict && !entry.summary;
  if (knowsNothing && entry.state !== "running") parts.push("Nothing else is recorded for it.");
  return parts.join(" ");
}

function stateText(entry: EarlierStation): string {
  const base = STATE_TEXT[entry.state];
  if (entry.state !== "failed") return base;
  return `${base}: ${entry.reason ? clip(entry.reason) : "no reason recorded"}`;
}

function pathList(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_PATHS);
  const more = paths.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? ` (+${more} more)` : ""}`;
}

function leadingProse(text: string): string | undefined {
  const cut = text.search(/```|\{/);
  const before = (cut < 0 ? text : text.slice(0, cut)).trim();
  const line = before.split("\n").find((item) => item.trim().length > 0);
  return line ? clip(line.trim()) : undefined;
}

function findingText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  return (
    stringField(record.issue) ??
    stringField(record.summary) ??
    stringField(record.message) ??
    stringField(record.id)
  );
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat;
}
