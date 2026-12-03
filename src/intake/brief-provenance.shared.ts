export interface StagedDocumentProvenance {
  fileName: string;
  relativePath: string;
  sha256: string;
  size: number;
}

const PROVENANCE_START = "<!-- factory:attached-requirement-files:start -->";
const PROVENANCE_END = "<!-- factory:attached-requirement-files:end -->";
const PROVENANCE_HEADING = "### Attached requirement files";
const EXACT_CONSTRAINTS_SOURCE_MARKER = "Include these exact constraints:";
const EXACT_CONSTRAINTS_START = "<!-- factory:exact-constraints:start -->";
const EXACT_CONSTRAINTS_END = "<!-- factory:exact-constraints:end -->";
const EXACT_CONSTRAINTS_HEADING = "### Exact constraints (verbatim)";
const PROVENANCE_ROW =
  /^- `([^`\r\n]+)` — `([^`\r\n]+)`; SHA-256 `([a-f0-9]{64})`; ([0-9]+) bytes$/;
const PROVENANCE_RELATIVE_PATH = /^\.openfactory\/intake\/intake_[a-f0-9]{24}\/uploads\/([^/\\]+)$/;
const CONSTRAINTS_HEADING = /^##[ \t]+Constraints and source material[ \t]*$/im;
const NEXT_LEVEL_TWO_HEADING = /^##[ \t]+/gm;
const FIRST_FOLLOWING_SECTION =
  /^##[ \t]+(?:Assumptions and delivery|Initial run checks|Open questions|Acceptance criteria)[ \t]*$/im;

export function ensureBriefHasStagedDocumentProvenance(
  brief: string,
  documents: readonly StagedDocumentProvenance[],
): string {
  if (documents.length === 0) return brief;
  assertUniqueRelativePaths(documents);
  const block = renderProvenanceBlock(documents);
  const existing = locateManagedProvenanceBlock(brief);
  if (existing) {
    return `${brief.slice(0, existing.start)}${block}${brief.slice(existing.end)}`;
  }
  const heading = CONSTRAINTS_HEADING.exec(brief);
  if (!heading) {
    const following = FIRST_FOLLOWING_SECTION.exec(brief);
    const insertion = following?.index ?? brief.length;
    const before = brief.slice(0, insertion);
    const after = brief.slice(insertion);
    return `${before}${separatorAfter(before)}## Constraints and source material\n\n${block}${separatorBefore(after)}${after}`;
  }
  NEXT_LEVEL_TWO_HEADING.lastIndex = heading.index + heading[0].length;
  const nextHeading = NEXT_LEVEL_TWO_HEADING.exec(brief);
  const constraintsEnd = nextHeading?.index ?? brief.length;
  const insertion = constraintsEnd;
  const before = brief.slice(0, insertion);
  const after = brief.slice(insertion);
  return `${before}${separatorAfter(before)}${block}${separatorBefore(after)}${after}`;
}

export function extractStagedDocumentProvenance(brief: string): StagedDocumentProvenance[] {
  const block = locateManagedProvenanceBlock(brief);
  if (!block) return [];
  const body = brief.slice(
    block.start + PROVENANCE_START.length,
    block.end - PROVENANCE_END.length,
  );
  const lines = body.split(/\r?\n/);
  if (
    lines.length < 5 ||
    lines[0] !== "" ||
    lines[1] !== PROVENANCE_HEADING ||
    lines[2] !== "" ||
    lines.at(-1) !== ""
  ) {
    invalidProvenanceBlock();
  }
  const documents = lines.slice(3, -1).map((line) => {
    const match = PROVENANCE_ROW.exec(line);
    if (!match) invalidProvenanceBlock();
    const size = Number(match[4]);
    const canonicalPath = PROVENANCE_RELATIVE_PATH.exec(match[2]!);
    if (
      !canonicalPath ||
      canonicalPath[1] !== match[1] ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      String(size) !== match[4]
    ) {
      invalidProvenanceBlock();
    }
    return {
      fileName: match[1]!,
      relativePath: match[2]!,
      sha256: match[3]!,
      size,
    };
  });
  if (documents.length === 0) invalidProvenanceBlock();
  assertUniqueRelativePaths(documents);
  return documents;
}

export function extractExactConstraintsFromShortGoal(shortGoal: string): string | null {
  const normalized = shortGoal.replaceAll("\r\n", "\n");
  const markers = markerOffsets(normalized, EXACT_CONSTRAINTS_SOURCE_MARKER);
  if (markers.length === 0) return null;
  if (markers.length !== 1) {
    throw new Error("The Factory goal contains duplicate exact-constraints markers.");
  }
  let start = markers[0]! + EXACT_CONSTRAINTS_SOURCE_MARKER.length;
  if (normalized[start] === "\n") {
    start += 1;
  } else {
    const separator = /^[ \t]+/.exec(normalized.slice(start));
    start += separator?.[0].length ?? 0;
  }
  const remainder = normalized.slice(start);
  const paragraphEnd = /\n[ \t]*\n/.exec(remainder);
  const exact = remainder.slice(0, paragraphEnd?.index ?? remainder.length);
  if (!exact || !/\S/.test(exact)) {
    throw new Error("The Factory goal's exact-constraints tail is empty.");
  }
  return exact;
}

export function ensureBriefHasExactConstraints(
  brief: string,
  exactConstraints: string | null,
): string {
  const existing = locateManagedExactConstraintsBlock(brief);
  if (exactConstraints === null) {
    if (existing) {
      throw new Error("The Factory brief contains an unexpected exact-constraints block.");
    }
    return brief;
  }
  if (!exactConstraints || /\r/.test(exactConstraints) || /\n[ \t]*\n/.test(exactConstraints)) {
    invalidExactConstraintsBlock();
  }
  if (existing) {
    if (extractBriefExactConstraints(brief) !== exactConstraints) {
      invalidExactConstraintsBlock();
    }
    return brief;
  }
  const block = renderExactConstraintsBlock(exactConstraints);
  const heading = CONSTRAINTS_HEADING.exec(brief);
  let result: string;
  if (!heading) {
    const following = FIRST_FOLLOWING_SECTION.exec(brief);
    const insertion = following?.index ?? brief.length;
    const before = brief.slice(0, insertion);
    const after = brief.slice(insertion);
    result = `${before}${separatorAfter(before)}## Constraints and source material\n\n${block}${separatorBefore(after)}${after}`;
  } else {
    NEXT_LEVEL_TWO_HEADING.lastIndex = heading.index + heading[0].length;
    const constraintsEnd = NEXT_LEVEL_TWO_HEADING.exec(brief)?.index ?? brief.length;
    const before = brief.slice(0, constraintsEnd);
    const after = brief.slice(constraintsEnd);
    result = `${before}${separatorAfter(before)}${block}${separatorBefore(after)}${after}`;
  }
  if (extractBriefExactConstraints(result) !== exactConstraints) {
    invalidExactConstraintsBlock();
  }
  return result;
}

export function extractBriefExactConstraints(brief: string): string | null {
  const block = locateManagedExactConstraintsBlock(brief);
  if (!block) return null;
  const body = brief.slice(
    block.start + EXACT_CONSTRAINTS_START.length,
    block.end - EXACT_CONSTRAINTS_END.length,
  );
  const prefix = `\n${EXACT_CONSTRAINTS_HEADING}\n\n`;
  if (!body.startsWith(prefix) || !body.endsWith("\n")) invalidExactConstraintsBlock();
  const exact = body.slice(prefix.length, -1);
  if (!exact || !/\S/.test(exact) || /\r/.test(exact) || /\n[ \t]*\n/.test(exact)) {
    invalidExactConstraintsBlock();
  }
  return exact;
}

function locateManagedProvenanceBlock(brief: string): { start: number; end: number } | null {
  const startMarkers = markerOffsets(brief, PROVENANCE_START);
  const endMarkers = markerOffsets(brief, PROVENANCE_END);
  if (startMarkers.length === 0 && endMarkers.length === 0) return null;
  const heading = CONSTRAINTS_HEADING.exec(brief);
  if (!heading || startMarkers.length !== 1 || endMarkers.length !== 1) {
    invalidProvenanceBlock();
  }
  NEXT_LEVEL_TWO_HEADING.lastIndex = heading.index + heading[0].length;
  const constraintsEnd = NEXT_LEVEL_TWO_HEADING.exec(brief)?.index ?? brief.length;
  const start = startMarkers[0]!;
  const endMarker = endMarkers[0]!;
  if (
    endMarker < start ||
    !isExactStandaloneLine(brief, start, PROVENANCE_START) ||
    !isExactStandaloneLine(brief, endMarker, PROVENANCE_END) ||
    start < heading.index + heading[0].length ||
    endMarker + PROVENANCE_END.length > constraintsEnd
  ) {
    invalidProvenanceBlock();
  }
  return { start, end: endMarker + PROVENANCE_END.length };
}

function locateManagedExactConstraintsBlock(brief: string): { start: number; end: number } | null {
  const startMarkers = markerOffsets(brief, EXACT_CONSTRAINTS_START);
  const endMarkers = markerOffsets(brief, EXACT_CONSTRAINTS_END);
  const headings = markerOffsets(brief, EXACT_CONSTRAINTS_HEADING);
  if (startMarkers.length === 0 && endMarkers.length === 0 && headings.length === 0) return null;
  const heading = CONSTRAINTS_HEADING.exec(brief);
  if (!heading || startMarkers.length !== 1 || endMarkers.length !== 1 || headings.length !== 1) {
    invalidExactConstraintsBlock();
  }
  NEXT_LEVEL_TWO_HEADING.lastIndex = heading.index + heading[0].length;
  const constraintsEnd = NEXT_LEVEL_TWO_HEADING.exec(brief)?.index ?? brief.length;
  const start = startMarkers[0]!;
  const endMarker = endMarkers[0]!;
  if (
    endMarker < start ||
    !isExactStandaloneLine(brief, start, EXACT_CONSTRAINTS_START) ||
    !isExactStandaloneLine(brief, endMarker, EXACT_CONSTRAINTS_END) ||
    start < heading.index + heading[0].length ||
    endMarker + EXACT_CONSTRAINTS_END.length > constraintsEnd
  ) {
    invalidExactConstraintsBlock();
  }
  return { start, end: endMarker + EXACT_CONSTRAINTS_END.length };
}

function assertUniqueRelativePaths(documents: readonly StagedDocumentProvenance[]): void {
  const relativePaths = new Set<string>();
  for (const document of documents) {
    if (relativePaths.has(document.relativePath)) {
      throw new Error(
        `Factory attached-file provenance contains duplicate path ${document.relativePath}.`,
      );
    }
    relativePaths.add(document.relativePath);
  }
}

function markerOffsets(value: string, marker: string): number[] {
  const offsets: number[] = [];
  let offset = value.indexOf(marker);
  while (offset !== -1) {
    offsets.push(offset);
    offset = value.indexOf(marker, offset + marker.length);
  }
  return offsets;
}

function isExactStandaloneLine(value: string, offset: number, marker: string): boolean {
  const beforeLine = offset === 0 || value[offset - 1] === "\n";
  const afterOffset = offset + marker.length;
  const afterLine =
    afterOffset === value.length ||
    value[afterOffset] === "\n" ||
    (value[afterOffset] === "\r" && value[afterOffset + 1] === "\n");
  return beforeLine && afterLine;
}

function invalidProvenanceBlock(): never {
  throw new Error("The Factory brief contains an invalid attached-files provenance block.");
}

function invalidExactConstraintsBlock(): never {
  throw new Error("The Factory brief contains an invalid exact-constraints block.");
}

function renderProvenanceBlock(documents: readonly StagedDocumentProvenance[]): string {
  const rows = documents.map(
    (document) =>
      `- \`${document.fileName}\` — \`${document.relativePath}\`; SHA-256 \`${document.sha256}\`; ${document.size} bytes`,
  );
  return `${PROVENANCE_START}\n${PROVENANCE_HEADING}\n\n${rows.join("\n")}\n${PROVENANCE_END}`;
}

function renderExactConstraintsBlock(exactConstraints: string): string {
  return `${EXACT_CONSTRAINTS_START}\n${EXACT_CONSTRAINTS_HEADING}\n\n${exactConstraints}\n${EXACT_CONSTRAINTS_END}`;
}

function separatorAfter(value: string): string {
  if (value.endsWith("\n\n")) return "";
  if (value.endsWith("\n")) return "\n";
  return "\n\n";
}

function separatorBefore(value: string): string {
  if (!value) return "";
  if (value.startsWith("\n\n")) return "";
  if (value.startsWith("\n")) return "\n";
  return "\n\n";
}
