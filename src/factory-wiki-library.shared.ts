import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import { retainWikiPageIds, type WikiNavigationPage } from "./factory-wiki-navigation.shared";

export type WikiLibraryNavigation =
  | { view: "library"; pageId: string | null; visitedPageIds: readonly string[] }
  | { view: "reader"; pageId: string; visitedPageIds: readonly string[] };

export const initialWikiLibraryNavigation: WikiLibraryNavigation = {
  view: "library",
  pageId: null,
  visitedPageIds: [],
};

/** Where the Wiki opens: on a section's first written page when a link named one, else the library. */
export function wikiLibraryNavigationAt(
  pages: readonly WikiNavigationPage[],
  sectionId: WikiNavigationPage["sectionId"] | null,
): WikiLibraryNavigation {
  const page = sectionId
    ? pages.find((item) => item.sectionId === sectionId && item.blocks.length > 0)
    : undefined;
  return page
    ? { view: "reader", pageId: page.id, visitedPageIds: [] }
    : initialWikiLibraryNavigation;
}

export type WikiLibraryAction = { type: "open"; pageId: string } | { type: "library" };

export function wikiLibraryNavigation(
  state: WikiLibraryNavigation,
  action: WikiLibraryAction,
): WikiLibraryNavigation {
  if (action.type === "library") return { ...state, view: "library" };
  return {
    view: "reader",
    pageId: action.pageId,
    visitedPageIds: retainWikiPageIds(state.visitedPageIds, state.pageId, action.pageId),
  };
}

export function wikiLibraryPages(pages: readonly WikiNavigationPage[]) {
  const gamePlan = pages.find((page) => page.sectionId === "gamePlan") ?? null;
  const recipes = pages.filter((page) => page.sectionId === "design");
  const recipe =
    recipes.find((page) => page.path === "docs/design.md") ??
    recipes.find((page) => page.path === "openwiki/design.md") ??
    recipes[0] ??
    null;
  const primary = [gamePlan, recipe].filter((page): page is WikiNavigationPage => page !== null);
  return {
    primary,
    supporting: pages.filter((page) => !primary.some((featured) => featured.id === page.id)),
  };
}

export interface WikiLibrarySize {
  compact: boolean;
  width: number;
}
export function wikiLibraryGeometry({ compact, width }: WikiLibrarySize) {
  const stacked = compact || (width > 0 && width < 780);
  return {
    stacked,
    gutter: stacked ? 16 : 32,
    top: stacked ? 24 : 32,
    gap: stacked ? 16 : 20,
    cardPadding: stacked ? 20 : 24,
    cardMinHeight: stacked ? 160 : 176,
    cardRadius: 12,
    maxWidth: 1240,
  };
}

export function wikiPmAgentId(snapshot: FactorySnapshot | null): string | null {
  if (!snapshot || snapshot.status === "archived") return null;
  const pm = snapshot.watch.tasks.find((task) => task.role === "governor");
  const attachedActivities = ["running", "initializing", "idle", "finished", "permission"];
  if (!pm?.agentId || !pm.agentActivity || !attachedActivities.includes(pm.agentActivity))
    return null;
  return pm.agentId;
}

export function wikiLibraryContext(
  workspaceName: string | null,
  mode: FactorySnapshot["mode"] | undefined,
): string {
  const workspace = workspaceName?.trim();
  const kind = mode === "pull_request" ? "PR workspace" : "Build workspace";
  return workspace ? `${workspace} · ${kind}` : kind;
}
