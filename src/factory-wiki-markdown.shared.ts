export type WikiMarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "code"; language: string; text: string };

export function parseWikiMarkdown(source: string): WikiMarkdownBlock[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: WikiMarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const fence = fenceOpen(line);
    if (fence) {
      const closed = readFence(lines, index + 1, fence.marker);
      blocks.push({ type: "code", language: fence.language, text: closed.text });
      index = closed.next;
      continue;
    }
    const heading = headingLine(line);
    if (heading) {
      blocks.push(heading);
      index += 1;
      continue;
    }
    const unordered = unorderedItem(line);
    if (unordered) {
      const list = readList(lines, index, false);
      blocks.push({ type: "list", ordered: false, items: list.items });
      index = list.next;
      continue;
    }
    const ordered = orderedItem(line);
    if (ordered) {
      const list = readList(lines, index, true);
      blocks.push({ type: "list", ordered: true, items: list.items });
      index = list.next;
      continue;
    }
    const para = readParagraph(lines, index);
    blocks.push({ type: "paragraph", text: para.text });
    index = para.next;
  }
  return blocks;
}

function fenceOpen(line: string): { marker: string; language: string } | null {
  const match = /^(```+|~~~+)([^\s]*)\s*$/.exec(line);
  if (!match) {
    return null;
  }
  return { marker: match[1] ?? "```", language: (match[2] ?? "").trim() };
}

function readFence(lines: string[], start: number, marker: string): { text: string; next: number } {
  const body: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === marker) {
      return { text: body.join("\n"), next: index + 1 };
    }
    body.push(line);
    index += 1;
  }
  return { text: body.join("\n"), next: index };
}

function headingLine(line: string): Extract<WikiMarkdownBlock, { type: "heading" }> | null {
  const match = /^(#{1,3})\s+(.+)$/.exec(line);
  if (!match) {
    return null;
  }
  const marks = match[1] ?? "#";
  const level = marks.length as 1 | 2 | 3;
  return { type: "heading", level, text: (match[2] ?? "").trim() };
}

function unorderedItem(line: string): string | null {
  const match = /^[-*]\s+(.+)$/.exec(line);
  return match ? (match[1] ?? "").trim() : null;
}

function orderedItem(line: string): string | null {
  const match = /^\d+\.\s+(.+)$/.exec(line);
  return match ? (match[1] ?? "").trim() : null;
}

function readList(
  lines: string[],
  start: number,
  ordered: boolean,
): { items: string[]; next: number } {
  const items: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const item = ordered ? orderedItem(line) : unorderedItem(line);
    if (item === null) {
      break;
    }
    items.push(item);
    index += 1;
  }
  return { items, next: index };
}

function readParagraph(lines: string[], start: number): { text: string; next: number } {
  const parts: string[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      break;
    }
    if (fenceOpen(line) || headingLine(line) || unorderedItem(line) || orderedItem(line)) {
      break;
    }
    parts.push(line.trim());
    index += 1;
  }
  return { text: parts.join(" "), next: index };
}

export type InlineMarkdownSpan =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "emphasis"; text: string }
  | { kind: "code"; text: string };

const INLINE_PATTERN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/g;

/**
 * Bold, emphasis and inline code inside one block. Markers are removed so a
 * reader never sees `**` or backticks; anything else stays literal text.
 */
export function parseInlineMarkdown(text: string): InlineMarkdownSpan[] {
  const spans: InlineMarkdownSpan[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > last) spans.push({ kind: "text", text: text.slice(last, start) });
    if (token.startsWith("`")) spans.push({ kind: "code", text: token.slice(1, -1) });
    else if (token.startsWith("**") || token.startsWith("__"))
      spans.push({ kind: "strong", text: token.slice(2, -2) });
    else spans.push({ kind: "emphasis", text: token.slice(1, -1) });
    last = start + token.length;
  }
  if (last < text.length) spans.push({ kind: "text", text: text.slice(last) });
  return spans;
}
