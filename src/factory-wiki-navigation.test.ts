import { describe, expect, test } from "vitest";
import type { WikiSection } from "./projections/factory-knowledge.shared";
import {
  retainWikiPageIds,
  shouldRetainWikiPage,
  wikiCollectionSummary,
  wikiNavigationPages,
  wikiNavigationAccessibilityLabel,
  wikiPageEntryCountLabel,
  wikiPagePathContext,
  wikiPageStatusLabel,
  wikiSectionPageCount,
  wikiSectionPageCountLabel,
  wikiSectionPathContext,
  wikiSectionStatusLabel,
  wikiReadingGroups,
  wikiReadingStatus,
  wikiReadingBody,
} from "./factory-wiki-navigation.shared";

function section(overrides: Partial<WikiSection> = {}): WikiSection {
  return {
    id: "tests",
    title: "Test cases",
    status: "ready",
    summary: "Acceptance tests",
    blocks: [
      { heading: "Create", body: "Works", path: "openwiki/test-cases.md" },
      { heading: "Resume", body: "Works", path: "openwiki/test-cases.md" },
    ],
    ...overrides,
  };
}

describe("Wiki navigation", () => {
  test("Reading Room leads with Game Plan and Recipe without dropping supporting pages", () => {
    const pages = wikiNavigationPages([
      section(),
      section({
        id: "design",
        title: "Recipe",
        blocks: [{ heading: "Recipe", body: "# Recipe\n\nDesign", path: "docs/design.md" }],
      }),
      section({
        id: "gamePlan",
        title: "Game Plan",
        blocks: [{ heading: "Game Plan", body: "# Game Plan\n\nScope", path: "docs/brief.md" }],
      }),
    ]);
    const groups = wikiReadingGroups(pages);
    expect(groups.primary.map((page) => page.title)).toEqual(["Game Plan", "Recipe"]);
    expect(groups.supporting.map((page) => page.title)).toEqual(["Test cases"]);
    expect(wikiReadingStatus(pages[0]!)).toBe("Recorded");
    expect(wikiReadingStatus({ ...pages[0]!, status: "gap" })).toBe("Needs attention");
    expect(wikiReadingStatus({ ...pages[0]!, blocks: [], status: "missing" })).toBe(
      "Not written yet",
    );
  });

  test("a supporting document named Game Plan does not impersonate the run-bound plan", () => {
    const groups = wikiReadingGroups(
      wikiNavigationPages([
        section({ id: "docs", title: "Game Plan" }),
        section({ id: "gamePlan", title: "Game Plan", status: "missing", blocks: [] }),
      ]),
    );
    expect(groups.primary.map((page) => page.sectionId)).toEqual(["gamePlan"]);
    expect(groups.supporting.map((page) => page.sectionId)).toEqual(["docs"]);
  });

  test("reading removes only a duplicate document title and never alters editor source", () => {
    expect(wikiReadingBody("# Game Plan\n\n## Outcome\n\nExport", "Game Plan")).toBe(
      "## Outcome\n\nExport",
    );
    expect(wikiReadingBody("# Make exports safe\n\nOutcome", "Game Plan")).toBe(
      "# Make exports safe\n\nOutcome",
    );
    expect(wikiReadingBody("```md\n# Game Plan\n```", "Game Plan")).toBe("```md\n# Game Plan\n```");
  });
  test("counts unique page paths instead of projected headings", () => {
    const tests = section();
    expect(wikiSectionPageCount(tests)).toBe(1);
    expect(wikiSectionPageCountLabel(tests)).toBe("1 page");
    expect(wikiSectionPathContext(tests)).toBe("openwiki/test-cases.md");
  });

  test("summarizes multiple paths and every visible section state", () => {
    const docs = section({
      id: "docs",
      title: "Docs",
      blocks: [
        { heading: "Overview", body: "Overview", path: "openwiki/overview.md" },
        { heading: "Quick start", body: "Start", path: "openwiki/quickstart.md" },
      ],
    });
    const gap = section({ id: "design", title: "Design", status: "gap" });
    const empty = section({ id: "plan", title: "Project plan", status: "missing", blocks: [] });

    expect(wikiSectionPageCountLabel(docs)).toBe("2 pages");
    expect(wikiSectionPathContext(docs)).toBe("openwiki/overview.md + 1 more");
    expect(wikiSectionPathContext(empty)).toBe("No page path yet");
    expect(wikiSectionStatusLabel(gap)).toBe("Gap");
    expect(wikiSectionStatusLabel(empty)).toBe("Empty");
    expect(wikiCollectionSummary([docs, gap, empty])).toBe("1 ready · 1 gap · 1 empty");
  });

  test("builds one selectable page per path and keeps same-path headings together", () => {
    const tests = section();
    const docs = section({
      id: "docs",
      title: "Docs",
      blocks: [
        { heading: "Overview", body: "Overview", path: "openwiki/overview.md" },
        { heading: "Quick start", body: "Start", path: "openwiki/quickstart.md" },
      ],
    });
    const empty = section({ id: "plan", title: "Project plan", status: "missing", blocks: [] });
    const pages = wikiNavigationPages([tests, docs, empty]);

    expect(pages.map((page) => [page.title, page.path, page.blocks.length])).toEqual([
      ["Test cases", "openwiki/test-cases.md", 2],
      ["Overview", "openwiki/overview.md", 1],
      ["Quick start", "openwiki/quickstart.md", 1],
      ["Project plan", null, 0],
    ]);
    expect(wikiPageStatusLabel(pages[3]!)).toBe("Empty");
    expect(wikiPagePathContext(pages[3]!)).toBe("No page path yet");
    expect(wikiPageEntryCountLabel(pages[0]!)).toBe("2 entries");
  });

  test("retains a visited page when selection moves so its draft stays mounted", () => {
    const visited = retainWikiPageIds([], "design:openwiki/design.md", "docs:openwiki/overview.md");
    expect(visited).toEqual(["design:openwiki/design.md", "docs:openwiki/overview.md"]);
    expect(
      shouldRetainWikiPage("design:openwiki/design.md", "docs:openwiki/overview.md", visited),
    ).toBe(true);
    expect(shouldRetainWikiPage("plan:missing", "docs:openwiki/overview.md", visited)).toBe(false);
  });

  test("keeps the Wiki Brief page on its docs path instead of the Floor Brief stage", () => {
    const [page] = wikiNavigationPages([
      section({
        id: "requirements",
        title: "Brief",
        blocks: [
          { heading: "Outcome", body: "Build a tested focus-list app", path: "docs/brief.md" },
        ],
      }),
    ]);
    expect(page?.path).toBe("docs/brief.md");
    expect(wikiNavigationAccessibilityLabel(page!)).toBe("Brief, Ready, docs/brief.md");
    expect(wikiNavigationAccessibilityLabel(page!)).not.toBe("Brief");
  });
});
