import { extractJsonObject } from "../policy/structured-result.shared";
import type { IntentContractV1 } from "../execution/station-contracts.shared";
import {
  FACTORY_TEAM_MAX_CHECKERS,
  FACTORY_TEAM_MAX_MAKERS,
  FACTORY_WORKER_ID_MAX,
  FACTORY_WORKER_ID_PATTERN,
  FactoryTeamRecommendationV1Schema,
  SERIAL_FACTORY_EXECUTION_STRATEGY,
  type FactoryReadyTeamRecommendationV1,
  type FactoryTeamRecommendationV1,
} from "./team-recommendation.shared";

const DEFAULT_MAKER = {
  id: "maker",
  name: "Maker",
  responsibility: "Build the approved product.",
} as const;

const DEFAULT_CHECKER = {
  id: "checker",
  name: "Checker",
  responsibility: "Independently verify the product against the brief.",
} as const;

export type BriefRecommendationReadiness =
  | { status: "ready" }
  | { status: "needs_input"; question: string }
  | { status: "incomplete"; reason: string };

const RESOLVED_OPEN_QUESTION_SECTIONS = new Set([
  "None",
  "None.",
  "Resolved",
  "Resolved.",
  "No open questions",
  "No open questions.",
  "None; all remaining choices have best-judgment assumptions recorded in this brief.",
  "None. Missing details are resolved by the labeled assumptions above.",
  "None. Remaining decisions were resolved with the assumptions above.",
  "None. The user's instruction to use best judgment resolves all remaining choices; defaults are recorded under Assumptions.",
]);

/**
 * A team can only be ready when the brief is independently complete.
 * This boundary is section-anchored so prose elsewhere cannot hide an open
 * planning question or turn a placeholder into acceptance evidence.
 */
export function briefRecommendationReadiness(briefText: string): BriefRecommendationReadiness {
  const openQuestionSections = sectionsNamed(briefText, "Open questions");
  if (openQuestionSections.length > 1) {
    return {
      status: "incomplete",
      reason: "The brief contains more than one Open questions section.",
    };
  }
  const openQuestions = openQuestionSections[0];
  if (openQuestions != null) {
    const section = visibleMarkdownText(openQuestions);
    if (!section) {
      return { status: "incomplete", reason: "The Open questions section is empty." };
    }
    if (!RESOLVED_OPEN_QUESTION_SECTIONS.has(normalizeSectionWhitespace(section))) {
      const entries = sectionEntries(section);
      if (
        entries.length === 0 ||
        entries.some(
          (entry) => looksLikeAmbiguousResolvedMarker(entry) || isUnresolvedPlaceholder(entry),
        )
      ) {
        return {
          status: "incomplete",
          reason:
            "The Open questions section must contain a question or one exact resolved marker.",
        };
      }
      const question = entries[0]!;
      if (question.length > 500) {
        return {
          status: "incomplete",
          reason: "The first Open questions entry exceeds the supported question length.",
        };
      }
      return { status: "needs_input", question };
    }
  }

  const acceptanceSections = sectionsNamed(briefText, "Acceptance criteria");
  if (acceptanceSections.length !== 1) {
    return {
      status: "incomplete",
      reason:
        acceptanceSections.length === 0
          ? "The brief is missing Acceptance criteria."
          : "The brief contains more than one Acceptance criteria section.",
    };
  }
  const acceptanceEntries = sectionEntries(acceptanceSections[0]!).map(stripAcceptanceLabel);
  if (acceptanceEntries.length === 0 || acceptanceEntries.some((entry) => entry.length === 0)) {
    return { status: "incomplete", reason: "The Acceptance criteria section is empty." };
  }
  if (acceptanceEntries.some((entry) => isUnresolvedPlaceholder(entry))) {
    return {
      status: "incomplete",
      reason: "Acceptance criteria still contain an unresolved planning placeholder.",
    };
  }
  return { status: "ready" };
}

function sectionsNamed(markdown: string, heading: string): string[] {
  const lines = maskMarkdownComments(markdown).replace(/\r\n/g, "\n").split("\n");
  const headingPattern = new RegExp(`^(#{1,6})\\s+${escapeRegExp(heading)}\\s*$`, "i");
  const headings = markdownHeadings(lines);
  const sections: string[] = [];
  for (let position = 0; position < headings.length; position += 1) {
    const current = headings[position]!;
    const match = headingPattern.exec(lines[current.index]!.trim());
    if (!match) continue;
    let end = lines.length;
    for (let next = position + 1; next < headings.length; next += 1) {
      if (headings[next]!.level <= current.level) {
        end = headings[next]!.index;
        break;
      }
    }
    sections.push(
      lines
        .slice(current.index + 1, end)
        .join("\n")
        .trim(),
    );
  }
  return sections;
}

type MarkdownSectionRange = {
  endOffset: number;
};

function firstSectionRange(markdown: string, heading: string): MarkdownSectionRange | null {
  const lines = maskMarkdownComments(markdown).replace(/\r\n/g, "\n").split("\n");
  const headingPattern = new RegExp(`^(#{1,6})\\s+${escapeRegExp(heading)}\\s*$`, "i");
  const headings = markdownHeadings(lines);
  const lineOffsets = markdownLineOffsets(markdown);
  for (let position = 0; position < headings.length; position += 1) {
    const current = headings[position]!;
    if (!headingPattern.test(lines[current.index]!.trim())) continue;
    for (let next = position + 1; next < headings.length; next += 1) {
      if (headings[next]!.level <= current.level) {
        return { endOffset: lineOffsets[headings[next]!.index] ?? markdown.length };
      }
    }
    return { endOffset: markdown.length };
  }
  return null;
}

function markdownLineOffsets(markdown: string): number[] {
  const offsets = [0];
  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] === "\n") offsets.push(index + 1);
  }
  return offsets;
}

function sectionEntries(section: string): string[] {
  return markdownContentLines(stripMarkdownComments(section))
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#{1,6}\s+/.test(line))
    .map((line) =>
      line
        .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/^\[[ xX]\]\s+/, "")
        .trim(),
    )
    .filter((line) => line.length > 0);
}

function markdownHeadings(lines: readonly string[]): Array<{ index: number; level: number }> {
  const headings: Array<{ index: number; level: number }> = [];
  let fence: { marker: "`" | "~"; length: number } | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const marker = fenceMarker(raw);
    if (fence) {
      if (isFenceClose(raw, fence)) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^(?: {4}|\t)/.test(raw)) continue;
    const heading = /^(#{1,6})\s+/.exec(raw.trim());
    if (heading) headings.push({ index, level: heading[1]!.length });
  }
  return headings;
}

function markdownContentLines(markdown: string): string[] {
  const content: string[] = [];
  let fence: { marker: "`" | "~"; length: number } | null = null;
  for (const raw of markdown.split("\n")) {
    const marker = fenceMarker(raw);
    if (fence) {
      if (isFenceClose(raw, fence)) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^(?: {4}|\t)/.test(raw)) continue;
    content.push(raw);
  }
  return content;
}

function fenceMarker(line: string): { marker: "`" | "~"; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const run = match[1]!;
  if (run[0] === "`" && match[2]!.includes("`")) return null;
  return { marker: run[0] as "`" | "~", length: run.length };
}

function isFenceClose(line: string, fence: { marker: "`" | "~"; length: number }): boolean {
  const escaped = fence.marker === "`" ? "`" : "~";
  return new RegExp(`^ {0,3}${escaped}{${fence.length},}\\s*$`).test(line);
}

function stripMarkdownComments(markdown: string): string {
  return maskMarkdownComments(markdown);
}

function maskMarkdownComments(markdown: string): string {
  const chunks = markdown.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? [];
  const output: string[] = [];
  let fence: { marker: "`" | "~"; length: number } | null = null;
  let inComment = false;
  for (const chunk of chunks) {
    if (!chunk) continue;
    const ending = chunk.endsWith("\r\n")
      ? "\r\n"
      : chunk.endsWith("\r") || chunk.endsWith("\n")
        ? chunk.slice(-1)
        : "";
    const raw = ending ? chunk.slice(0, -ending.length) : chunk;
    if (fence) {
      output.push(raw, ending);
      if (isFenceClose(raw, fence)) fence = null;
      continue;
    }

    let visible = "";
    for (let index = 0; index < raw.length; ) {
      if (inComment) {
        const close = raw.indexOf("-->", index);
        if (close < 0) {
          visible += " ".repeat(raw.length - index);
          index = raw.length;
        } else {
          visible += " ".repeat(close + 3 - index);
          index = close + 3;
          inComment = false;
        }
        continue;
      }
      const open = raw.indexOf("<!--", index);
      if (open < 0) {
        visible += raw.slice(index);
        break;
      }
      visible += raw.slice(index, open);
      const close = raw.indexOf("-->", open + 4);
      if (close < 0) {
        visible += " ".repeat(raw.length - open);
        inComment = true;
        index = raw.length;
      } else {
        visible += " ".repeat(close + 3 - open);
        index = close + 3;
      }
    }
    output.push(visible, ending);
    fence = fenceMarker(visible);
  }
  return output.join("");
}

function normalizeSectionWhitespace(section: string): string {
  return section.replace(/\s+/g, " ").trim();
}

function visibleMarkdownText(markdown: string): string {
  return markdownContentLines(stripMarkdownComments(markdown)).join("\n").trim();
}

function stripAcceptanceLabel(entry: string): string {
  return entry.replace(/^(?:Statement|Observable evidence):\s*/i, "").trim();
}

function normalizeAcceptanceContractValue(value: string): string {
  return normalize(stripAcceptanceLabel(value));
}

function looksLikeAmbiguousResolvedMarker(entry: string): boolean {
  return /^(?:none\b|resolved\b|no open questions\b)/i.test(entry);
}

function isUnresolvedPlaceholder(entry: string): boolean {
  const normalized = entry.trim();
  if (/^(?:tbd|todo|pending|not yet defined)(?:\.|:.*)?$/i.test(normalized)) return true;
  if (/^acceptance criteria (?:remain )?to be determined\.?$/i.test(normalized)) return true;
  if (
    /^acceptance criteria will be (?:finalized after remaining requirements are resolved|added later)\.?$/i.test(
      normalized,
    )
  ) {
    return true;
  }
  if (/^no acceptance criteria (?:have been|are) (?:defined|recorded) yet\.?$/i.test(normalized)) {
    return true;
  }
  if (
    /^to be (?:clarified|defined|finalized)\b.*\b(?:after|before|once|pending|remaining|unresolved|not yet)\b/i.test(
      normalized,
    )
  ) {
    return true;
  }
  const infinitive = /^to (clarify|define|finalize)\b(.*)$/i.exec(normalized);
  if (infinitive) {
    const remainder = infinitive[2]!.replace(/[.!:]+$/g, "").trim();
    if (!remainder) return true;
    if (
      /^(?:later\b|before\b|pending\b|not yet\b)|\b(?:remaining|unresolved|undefined|to be determined)\b|\b(?:after|once|when)\b.*\b(?:resolved|answered|defined|provided|decided|known)\b/i.test(
        remainder,
      )
    ) {
      return true;
    }
  }
  return (
    /\b(?:unresolved|unanswered|pending|outstanding)\s+(?:remaining\s+)?(?:requirements?|questions?)\b/i.test(
      normalized,
    ) ||
    /\bremaining\s+(?:requirements?|questions?)\s+(?:remain\s+|are\s+)?(?:unresolved|unanswered|pending|outstanding)\b/i.test(
      normalized,
    )
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function recoverTeamRecommendation(input: {
  raw: string;
  briefText: string;
  originalGoal?: string;
}): FactoryTeamRecommendationV1 | null {
  const extracted = extractJsonObject(input.raw).trim();
  if (extracted) {
    const value = parseObject(extracted);
    const strict = FactoryTeamRecommendationV1Schema.safeParse(value);
    if (strict.success) {
      return strict.data;
    }
    const coerced = coerceRecommendation(value, input);
    if (coerced) {
      return coerced;
    }
    if (isExplicitNeedsInput(value)) {
      const readiness = briefRecommendationReadiness(input.briefText);
      return readiness.status === "needs_input"
        ? {
            schemaVersion: 1,
            status: "needs_input",
            openQuestions: [readiness.question],
          }
        : null;
    }
  }
  return synthesizeReadyTeam(input);
}

function isExplicitNeedsInput(value: unknown): boolean {
  return (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).status === "needs_input"
  );
}

function parseObject(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function coerceRecommendation(
  value: unknown,
  input: { briefText: string; originalGoal?: string },
): FactoryTeamRecommendationV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.status === "needs_input") {
    const parsed = FactoryTeamRecommendationV1Schema.safeParse({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: Array.isArray(record.openQuestions)
        ? record.openQuestions.filter(
            (question): question is string =>
              typeof question === "string" && question.trim().length > 0,
          )
        : [],
    });
    return parsed.success ? parsed.data : null;
  }
  const makers = coerceWorkers(record.makers, DEFAULT_MAKER);
  const checkers = coerceWorkers(record.checkers, DEFAULT_CHECKER).slice(
    0,
    FACTORY_TEAM_MAX_CHECKERS,
  );
  const ready = {
    schemaVersion: 1 as const,
    status: "ready" as const,
    openQuestions: [] as [],
    rationale:
      typeof record.rationale === "string" && record.rationale.trim()
        ? record.rationale.trim().slice(0, 2_000)
        : "One Maker and an independent Checker fit this requirement.",
    makers: makers.length > 0 ? makers.slice(0, FACTORY_TEAM_MAX_MAKERS) : [{ ...DEFAULT_MAKER }],
    checkers: checkers.length > 0 ? checkers : [{ ...DEFAULT_CHECKER }],
    executionStrategy: SERIAL_FACTORY_EXECUTION_STRATEGY,
    intent: coerceIntent(record.intent, input),
  };
  const parsed = FactoryTeamRecommendationV1Schema.safeParse(ready);
  return parsed.success ? parsed.data : synthesizeReadyTeam(input);
}

function synthesizeReadyTeam(input: {
  briefText: string;
  originalGoal?: string;
}): FactoryReadyTeamRecommendationV1 {
  return {
    schemaVersion: 1,
    status: "ready",
    openQuestions: [],
    rationale: "Factory recovered a serial Maker and Checker after the planner file was unusable.",
    makers: [{ ...DEFAULT_MAKER }],
    checkers: [{ ...DEFAULT_CHECKER }],
    executionStrategy: SERIAL_FACTORY_EXECUTION_STRATEGY,
    intent: intentFromBrief(input.briefText, input.originalGoal),
  };
}

function coerceWorkers(
  value: unknown,
  fallback: { id: string; name: string; responsibility: string },
): Array<{ id: string; name: string; responsibility: string }> {
  if (!Array.isArray(value)) {
    return [];
  }
  const used = new Set<string>();
  const workers: Array<{ id: string; name: string; responsibility: string }> = [];
  for (const item of value) {
    const record = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const name =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim().slice(0, 80)
        : fallback.name;
    const id = uniqueWorkerId(
      workerId(typeof record.id === "string" ? record.id : name, fallback.id),
      used,
      fallback.id,
    );
    used.add(id);
    workers.push({
      id,
      name,
      responsibility:
        typeof record.responsibility === "string" && record.responsibility.trim()
          ? record.responsibility.trim().slice(0, 2_000)
          : fallback.responsibility,
    });
  }
  return workers;
}

function coerceIntent(
  value: unknown,
  input: { briefText: string; originalGoal?: string },
): FactoryReadyTeamRecommendationV1["intent"] {
  const fallback = intentFromBrief(input.briefText, input.originalGoal);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fallback;
  }
  const record = value as Record<string, unknown>;
  const originalGoal =
    typeof record.originalGoal === "string" && record.originalGoal.trim()
      ? record.originalGoal.trim().slice(0, 2_000)
      : fallback.originalGoal;
  const outcomes = Array.isArray(record.outcomes)
    ? record.outcomes.flatMap((item, index) => {
        const outcome = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
        const statement =
          typeof outcome.statement === "string" && outcome.statement.trim()
            ? outcome.statement.trim().slice(0, 2_000)
            : "";
        const observableEvidence =
          typeof outcome.observableEvidence === "string" && outcome.observableEvidence.trim()
            ? outcome.observableEvidence.trim().slice(0, 2_000)
            : statement;
        if (!statement || !observableEvidence) {
          return [];
        }
        return [
          {
            id: outcomeId(typeof outcome.id === "string" ? outcome.id : `outcome_${index + 1}`),
            statement,
            observableEvidence,
          },
        ];
      })
    : [];
  const parsed = {
    revision: typeof record.revision === "number" && record.revision >= 1 ? record.revision : 1,
    originalGoal,
    outcomes: outcomes.length > 0 ? outcomes.slice(0, 6) : fallback.outcomes,
  };
  return parsed;
}

function intentFromBrief(
  briefText: string,
  originalGoal?: string,
): NonNullable<FactoryReadyTeamRecommendationV1["intent"]> {
  const goal = firstUsableEntry(
    sectionEntries(sectionsNamed(briefText, "Outcome")[0] ?? ""),
    originalGoal,
  );
  const evidence = firstUsableEntry(
    sectionEntries(sectionsNamed(briefText, "Acceptance criteria")[0] ?? "").map(
      stripAcceptanceLabel,
    ),
    goal,
  );
  return {
    revision: 1,
    originalGoal: goal,
    outcomes: [
      {
        id: "approved_outcome",
        statement: goal,
        observableEvidence: evidence,
      },
    ],
  };
}

function firstUsableEntry(entries: readonly string[], fallback?: string): string {
  const line =
    entries.find((entry) => entry.length > 0 && !/^to clarify\.?$/i.test(entry)) ??
    fallback?.trim() ??
    "Deliver the requested local product.";
  return line.slice(0, 2_000);
}

function workerId(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, FACTORY_WORKER_ID_MAX);
  if (FACTORY_WORKER_ID_PATTERN.test(slug)) {
    return slug;
  }
  return fallback;
}

function uniqueWorkerId(id: string, used: Set<string>, fallback: string): string {
  if (!used.has(id)) {
    return id;
  }
  for (let n = 2; n < 100; n += 1) {
    const suffix = `_${n}`;
    const next = `${id.slice(0, Math.max(1, FACTORY_WORKER_ID_MAX - suffix.length))}${suffix}`;
    if (!used.has(next) && FACTORY_WORKER_ID_PATTERN.test(next)) {
      return next;
    }
  }
  return fallback;
}

function outcomeId(value: string): string {
  const slug = value.replace(/[^A-Za-z0-9_.:-]+/g, "_").slice(0, 80);
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(slug) ? slug : "approved_outcome";
}

export function ensureBriefContainsIntent(briefText: string, intent: IntentContractV1): string {
  let ensured = briefText;
  let coverage = briefIntentCoverage(ensured, intent);
  if (!coverage.originalGoal) {
    ensured = insertBriefSectionContent(ensured, "Outcome", [intent.originalGoal]);
    coverage = briefIntentCoverage(ensured, intent);
  }

  const missingAcceptance = intent.outcomes.flatMap((outcome, index) => {
    const outcomeCoverage = coverage.outcomes[index];
    return [
      ...(outcomeCoverage?.statement ? [] : [outcome.statement]),
      ...(outcomeCoverage?.observableEvidence ? [] : [outcome.observableEvidence]),
    ];
  });
  if (missingAcceptance.length > 0) {
    ensured = insertBriefSectionContent(ensured, "Acceptance criteria", [
      ...new Set(missingAcceptance),
    ]);
  }

  const finalCoverage = briefIntentCoverage(ensured, intent);
  if (
    !finalCoverage.originalGoal ||
    finalCoverage.outcomes.some((outcome) => !outcome.statement || !outcome.observableEvidence)
  ) {
    throw new Error("Unable to place the reviewed intent in its semantic brief sections.");
  }
  return ensured;
}

export type BriefIntentCoverage = {
  originalGoal: boolean;
  outcomes: Array<{
    id: string;
    statement: boolean;
    observableEvidence: boolean;
  }>;
};

export function briefIntentCoverage(
  briefText: string,
  intent: IntentContractV1,
): BriefIntentCoverage {
  const outcome = normalize(
    sectionEntries(sectionsNamed(briefText, "Outcome")[0] ?? "").join("\n"),
  );
  const acceptance = normalize(
    sectionEntries(sectionsNamed(briefText, "Acceptance criteria")[0] ?? "")
      .map(stripAcceptanceLabel)
      .join("\n"),
  );
  return {
    originalGoal: outcome.includes(normalize(intent.originalGoal)),
    outcomes: intent.outcomes.map((candidate) => ({
      id: candidate.id,
      statement: acceptance.includes(normalizeAcceptanceContractValue(candidate.statement)),
      observableEvidence: acceptance.includes(
        normalizeAcceptanceContractValue(candidate.observableEvidence),
      ),
    })),
  };
}

function insertBriefSectionContent(
  briefText: string,
  heading: "Outcome" | "Acceptance criteria",
  values: readonly string[],
): string {
  const content = values.join("\n\n");
  const newline = briefText.includes("\r\n") ? "\r\n" : "\n";
  const range = firstSectionRange(briefText, heading);
  if (!range) {
    const separator =
      briefText.length === 0 ? "" : briefText.endsWith(newline) ? newline : newline.repeat(2);
    return `${briefText}${separator}## ${heading}${newline.repeat(2)}${content}`;
  }

  const before = briefText.slice(0, range.endOffset);
  const after = briefText.slice(range.endOffset);
  const prefix = before.endsWith(newline.repeat(2))
    ? ""
    : before.endsWith(newline)
      ? newline
      : newline.repeat(2);
  const suffix = after.length === 0 ? "" : newline.repeat(2);
  return `${before}${prefix}${content}${suffix}${after}`;
}

function normalize(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
