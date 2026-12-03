const FACTORY_WIKI_PAGE = /^(openwiki|docs)\/[A-Za-z0-9._-]+\.md$/;
export const OPEN_WIKI_BODY_MAX_BYTES = 1_048_576;

export const VISIBLE_FACTORY_DOCS = {
  brief: "docs/brief.md",
  requirements: "docs/requirements.md",
  design: "docs/design.md",
  plan: "docs/plan.md",
  tests: "docs/test-cases.md",
  verification: "docs/verification.md",
  handoff: "docs/handoff.md",
} as const;

export const SHAPE_WIKI_PAGES = {
  design: VISIBLE_FACTORY_DOCS.design,
  requirements: VISIBLE_FACTORY_DOCS.requirements,
  tests: VISIBLE_FACTORY_DOCS.tests,
  tech: "openwiki/tech.md",
  plan: VISIBLE_FACTORY_DOCS.plan,
} as const;

export const LEGACY_OPENWIKI_SHAPE_PAGES = {
  design: "openwiki/design.md",
  requirements: "openwiki/requirements.md",
  tests: "openwiki/test-cases.md",
  tech: "openwiki/tech.md",
  plan: "openwiki/plan.md",
} as const;

export const SHAPE_WIKI_READ_PATHS: {
  readonly [K in keyof typeof SHAPE_WIKI_PAGES]: readonly [string, string];
} = {
  design: [SHAPE_WIKI_PAGES.design, LEGACY_OPENWIKI_SHAPE_PAGES.design],
  requirements: [SHAPE_WIKI_PAGES.requirements, LEGACY_OPENWIKI_SHAPE_PAGES.requirements],
  tests: [SHAPE_WIKI_PAGES.tests, LEGACY_OPENWIKI_SHAPE_PAGES.tests],
  tech: [SHAPE_WIKI_PAGES.tech, "docs/tech.md"],
  plan: [SHAPE_WIKI_PAGES.plan, LEGACY_OPENWIKI_SHAPE_PAGES.plan],
};

export const SHAPE_WIKI_PAGE_PATHS: readonly string[] = [
  ...new Set(Object.values(SHAPE_WIKI_READ_PATHS).flat()),
];

export const REQUIRED_APP_DOCUMENTATION: readonly (readonly string[])[] = [
  ["README.md"],
  ["docs/design.md", "openwiki/design.md"],
  ["docs/test-cases.md", "openwiki/test-cases.md"],
  ["openwiki/overview.md", "docs/overview.md"],
  ["openwiki/tech.md", "docs/tech.md"],
];

export function isOpenWikiPagePath(relativePath: string): boolean {
  return FACTORY_WIKI_PAGE.test(relativePath.replaceAll("\\", "/"));
}

export function factoryWikiRoot(relativePath: string): "docs" | "openwiki" | null {
  const name = relativePath.replaceAll("\\", "/");
  if (!isOpenWikiPagePath(name)) {
    return null;
  }
  return name.startsWith("docs/") ? "docs" : "openwiki";
}

export function isShapeWikiPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  return (
    normalized === "openwiki" ||
    normalized.startsWith("openwiki/") ||
    normalized === "docs" ||
    normalized.startsWith("docs/")
  );
}

export function documentationCoversRequired(
  paths: readonly string[],
  required: readonly (readonly string[])[] = REQUIRED_APP_DOCUMENTATION,
): boolean {
  return required.every((candidates) => candidates.some((candidate) => paths.includes(candidate)));
}
