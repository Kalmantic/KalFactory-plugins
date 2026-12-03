import { describe, expect, test } from "vitest";
import {
  initialWikiLibraryNavigation,
  wikiLibraryNavigation,
  wikiLibraryNavigationAt,
  wikiLibraryPages,
  wikiLibraryGeometry,
  wikiLibraryContext,
  wikiPmAgentId,
} from "./factory-wiki-library.shared";
import { wikiNavigationPages, wikiReadingStatus } from "./factory-wiki-navigation.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

function snapshot(
  activity: FactorySnapshot["watch"]["tasks"][number]["agentActivity"] = "idle",
): FactorySnapshot {
  return {
    factoryId: "factory_library",
    revision: 1,
    status: "running",
    mode: "pull_request",
    plane: "wiki",
    goal: "Real PR goal",
    deliveryLabel: null,
    watch: {
      routing: { decidedTeam: [], why: "Current run", ran: [] },
      spans: [],
      tasks: [
        {
          id: "station_governor",
          role: "governor",
          label: "PM Maya",
          status: "started",
          dependsOn: [],
          agentId: "agent_current_pm",
          agentActivity: activity,
        },
      ],
    },
  };
}

describe("Wiki document library", () => {
  test("opens on the library and retains selection and visited documents through back navigation", () => {
    expect(initialWikiLibraryNavigation.view).toBe("library");
    const reading = wikiLibraryNavigation(initialWikiLibraryNavigation, {
      type: "open",
      pageId: "gamePlan:docs/brief.md",
    });
    const back = wikiLibraryNavigation(reading, { type: "library" });
    expect(back).toEqual({ ...reading, view: "library" });
    const recipe = wikiLibraryNavigation(back, { type: "open", pageId: "design:docs/design.md" });
    expect(recipe.visitedPageIds).toEqual(["gamePlan:docs/brief.md", "design:docs/design.md"]);
    expect(
      wikiLibraryNavigation(recipe, { type: "open", pageId: "gamePlan:docs/brief.md" })
        .visitedPageIds,
    ).toEqual(recipe.visitedPageIds);
  });
  test("a link from another tab opens its section's first written page, else the library", () => {
    const pages = wikiNavigationPages([
      { id: "plan", title: "Project plan", status: "missing", summary: "Nothing", blocks: [] },
      {
        id: "tests",
        title: "Test cases",
        status: "ready",
        summary: "Cases",
        blocks: [{ heading: "save_clip", body: "Then saved", path: "docs/test-cases.md" }],
      },
    ]);
    expect(wikiLibraryNavigationAt(pages, "tests")).toEqual({
      view: "reader",
      pageId: "tests:docs/test-cases.md",
      visitedPageIds: [],
    });
    expect(wikiLibraryNavigationAt(pages, "plan")).toBe(initialWikiLibraryNavigation);
    expect(wikiLibraryNavigationAt(pages, "design")).toBe(initialWikiLibraryNavigation);
    expect(wikiLibraryNavigationAt(pages, null)).toBe(initialWikiLibraryNavigation);
  });
  test("features canonical source IDs while retaining every extra page and misleading supporting title", () => {
    const pages = wikiNavigationPages([
      {
        id: "docs",
        title: "Docs",
        status: "ready",
        summary: "Recorded",
        blocks: [
          { path: "docs/author.md", heading: "Game Plan", body: "Author content" },
          { path: "docs/another.md", heading: "Recipe", body: "Author content" },
        ],
      },
      {
        id: "design",
        title: "Recipe",
        status: "ready",
        summary: "Recorded",
        blocks: [
          { path: ".openfactory/design.json", heading: "Design context", body: "Recorded context" },
          { path: "docs/design.md", heading: "Recipe", body: "Real design" },
          { path: "openwiki/design.md", heading: "Previous design", body: "Preserved design" },
        ],
      },
      {
        id: "gamePlan",
        title: "Game Plan",
        status: "ready",
        summary: "Recorded",
        blocks: [
          {
            path: "docs/factory-game-plan-intake_aaaaaaaaaaaaaaaaaaaaaaaa.md",
            heading: "Game Plan",
            body: "Approved run-bound source",
          },
          { path: "docs/other-plan.md", heading: "Other plan", body: "Preserved" },
        ],
      },
    ]);
    const library = wikiLibraryPages(pages);
    expect(library.primary.map((page) => page.path)).toEqual([
      "docs/factory-game-plan-intake_aaaaaaaaaaaaaaaaaaaaaaaa.md",
      "docs/design.md",
    ]);
    expect(library.supporting).toHaveLength(5);
    expect(new Set([...library.primary, ...library.supporting].map((page) => page.id)).size).toBe(
      pages.length,
    );
  });
  test("missing documents retain real navigation and do not claim approval or a draft", () => {
    const pages = wikiNavigationPages([
      {
        id: "gamePlan",
        title: "Game Plan",
        status: "missing",
        summary: "Not recorded",
        blocks: [],
      },
      { id: "design", title: "Recipe", status: "gap", summary: "Needs review", blocks: [] },
    ]);
    expect(wikiLibraryPages(pages).primary).toHaveLength(2);
    expect(wikiReadingStatus(pages[0]!)).toBe("Not written yet");
    expect(wikiReadingStatus(pages[1]!)).toBe("Needs attention");
    expect(pages.map((page) => page.path)).toEqual([null, null]);
  });
  test.each([
    [false, 1080, false, 32, 176],
    [false, 600, true, 16, 160],
    [true, 1080, true, 16, 160],
  ] as const)(
    "uses measured responsive geometry (compact=%s,width=%s)",
    (compact, width, stacked, gutter, cardMinHeight) => {
      expect(wikiLibraryGeometry({ compact, width })).toMatchObject({
        stacked,
        gutter,
        cardMinHeight,
        cardRadius: 12,
        maxWidth: 1240,
      });
    },
  );
  test("context uses actual workspace and mode without extracting PR authority from text", () => {
    expect(wikiLibraryContext("Ledger CSV · PR #39", "pull_request")).toBe(
      "Ledger CSV · PR #39 · PR workspace",
    );
    expect(wikiLibraryContext("Build a page called PR #999", "greenfield_product")).toBe(
      "Build a page called PR #999 · Build workspace",
    );
    expect(wikiLibraryContext(null, "pull_request")).toBe("PR workspace");
  });
  test.each(["running", "initializing", "idle", "finished", "permission"] as const)(
    "exposes only an attached current-run PM conversation (%s)",
    (activity) => {
      expect(wikiPmAgentId(snapshot(activity))).toBe("agent_current_pm");
    },
  );
  test.each(["error", "closed", "missing", "unavailable", undefined] as const)(
    "does not invent a usable conversation (%s)",
    (activity) => {
      const current = snapshot();
      current.watch.tasks[0]!.agentActivity = activity;
      expect(wikiPmAgentId(current)).toBeNull();
    },
  );
  test("archived, absent and unrelated worker agents never become PM context actions", () => {
    const current = snapshot();
    current.status = "archived";
    expect(wikiPmAgentId(current)).toBeNull();
    expect(wikiPmAgentId(null)).toBeNull();
    current.status = "running";
    current.watch.tasks[0]!.role = "implementation";
    expect(wikiPmAgentId(current)).toBeNull();
    current.watch.tasks[0]!.role = "governor";
    delete current.watch.tasks[0]!.agentId;
    expect(wikiPmAgentId(current)).toBeNull();
  });
});
