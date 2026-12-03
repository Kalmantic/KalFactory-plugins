import type { WikiBlock, WikiSection } from "./projections/factory-knowledge.shared";

export interface WikiNavigationPage {
  id: string;
  sectionId: WikiSection["id"];
  title: string;
  sectionTitle: string;
  status: WikiSection["status"];
  summary: string;
  path: string | null;
  blocks: readonly WikiBlock[];
}

export function wikiReadingGroups(pages: readonly WikiNavigationPage[]): {
  primary: WikiNavigationPage[];
  supporting: WikiNavigationPage[];
} {
  const primary = pages.filter(
    (page) => page.sectionId === "gamePlan" || page.sectionId === "design",
  );
  primary.sort((a, b) => Number(b.sectionId === "gamePlan") - Number(a.sectionId === "gamePlan"));
  return { primary, supporting: pages.filter((page) => !primary.includes(page)) };
}

/** Document presence is not a station verdict or user approval. */
export function wikiReadingStatus(page: WikiNavigationPage): string {
  if (page.status === "gap") return "Needs attention";
  if (!page.blocks.length) return "Not written yet";
  return "Recorded";
}

export function wikiReadingBody(body: string, title: string): string {
  const match = /^# ([^\r\n]+)\r?\n/.exec(body);
  return match?.[1]?.trim() === title.trim() ? body.slice(match[0].length).trimStart() : body;
}

export function wikiNavigationPages(sections: readonly WikiSection[]): WikiNavigationPage[] {
  const pages: WikiNavigationPage[] = [];
  for (const section of sections) {
    if (section.blocks.length === 0) {
      pages.push({
        id: `${section.id}:missing`,
        sectionId: section.id,
        title: section.title,
        sectionTitle: section.title,
        status: section.status,
        summary: section.summary,
        path: null,
        blocks: [],
      });
      continue;
    }
    const byPath = new Map<string, WikiBlock[]>();
    for (const block of section.blocks) {
      const group = byPath.get(block.path) ?? [];
      group.push(block);
      byPath.set(block.path, group);
    }
    const hasSeveralPages = byPath.size > 1;
    for (const [path, blocks] of byPath) {
      pages.push({
        id: `${section.id}:${path}`,
        sectionId: section.id,
        title: hasSeveralPages ? (blocks[0]?.heading ?? section.title) : section.title,
        sectionTitle: section.title,
        status: section.status,
        summary: section.summary,
        path,
        blocks,
      });
    }
  }
  return pages;
}

export function wikiPageStatusLabel(page: WikiNavigationPage): "Ready" | "Gap" | "Empty" {
  if (page.status === "ready") {
    return "Ready";
  }
  if (page.status === "gap") {
    return "Gap";
  }
  return "Empty";
}

export function wikiPagePathContext(page: WikiNavigationPage): string {
  return page.path ?? "No page path yet";
}

export function wikiNavigationAccessibilityLabel(page: WikiNavigationPage): string {
  return `${page.title}, ${wikiPageStatusLabel(page)}, ${wikiPagePathContext(page)}`;
}

export function wikiPageEntryCountLabel(page: WikiNavigationPage): string {
  const count = page.blocks.length;
  return `${String(count)} ${count === 1 ? "entry" : "entries"}`;
}

export function retainWikiPageIds(
  visitedIds: readonly string[],
  currentId: string | null,
  nextId: string,
): readonly string[] {
  return [...new Set([...visitedIds, ...(currentId ? [currentId] : []), nextId])];
}

export function shouldRetainWikiPage(
  pageId: string,
  selectedId: string | null,
  visitedIds: readonly string[],
): boolean {
  return pageId === selectedId || visitedIds.includes(pageId);
}

export function wikiSectionPageCount(section: WikiSection): number {
  return new Set(section.blocks.map((block) => block.path)).size;
}

export function wikiSectionPageCountLabel(section: WikiSection): string {
  const count = wikiSectionPageCount(section);
  return `${String(count)} ${count === 1 ? "page" : "pages"}`;
}

export function wikiSectionStatusLabel(section: WikiSection): "Ready" | "Gap" | "Empty" {
  if (section.status === "ready") {
    return "Ready";
  }
  if (section.status === "gap") {
    return "Gap";
  }
  return "Empty";
}

export function wikiSectionPathContext(section: WikiSection): string {
  const paths = [...new Set(section.blocks.map((block) => block.path))];
  if (paths.length === 0) {
    return "No page path yet";
  }
  const [first, ...rest] = paths;
  return rest.length === 0 ? first : `${first} + ${String(rest.length)} more`;
}

export function wikiCollectionSummary(sections: readonly WikiSection[]): string {
  const ready = sections.filter((section) => section.status === "ready").length;
  const gaps = sections.filter((section) => section.status === "gap").length;
  const empty = sections.length - ready - gaps;
  const parts = [`${String(ready)} ready`];
  if (gaps > 0) {
    parts.push(`${String(gaps)} ${gaps === 1 ? "gap" : "gaps"}`);
  }
  if (empty > 0) {
    parts.push(`${String(empty)} empty`);
  }
  return parts.join(" · ");
}
