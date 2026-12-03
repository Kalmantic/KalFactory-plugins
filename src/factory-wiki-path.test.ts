import { describe, expect, test } from "vitest";
import {
  documentationCoversRequired,
  isOpenWikiPagePath,
  isShapeWikiPath,
  SHAPE_WIKI_PAGES,
  SHAPE_WIKI_READ_PATHS,
  VISIBLE_FACTORY_DOCS,
} from "./factory-wiki-path.shared";

describe("isOpenWikiPagePath", () => {
  test("allows a top-level OpenWiki or docs markdown file", () => {
    expect(isOpenWikiPagePath("openwiki/overview.md")).toBe(true);
    expect(isOpenWikiPagePath("openwiki/quick-start.md")).toBe(true);
    expect(isOpenWikiPagePath("docs/brief.md")).toBe(true);
    expect(isOpenWikiPagePath("docs/design.md")).toBe(true);
  });

  test("rejects escapes, nested files, and non-markdown", () => {
    expect(isOpenWikiPagePath("openwiki/../secret.md")).toBe(false);
    expect(isOpenWikiPagePath("openwiki/nested/page.md")).toBe(false);
    expect(isOpenWikiPagePath("docs/nested/page.md")).toBe(false);
    expect(isOpenWikiPagePath("README.md")).toBe(false);
    expect(isOpenWikiPagePath("openwiki/overview.txt")).toBe(false);
    expect(isOpenWikiPagePath("/tmp/openwiki/overview.md")).toBe(false);
  });
});

describe("shape wiki pages", () => {
  test("Sam and Leah own the requirements, test-case, and design pages under docs/", () => {
    expect(SHAPE_WIKI_PAGES.requirements).toBe(VISIBLE_FACTORY_DOCS.requirements);
    expect(SHAPE_WIKI_PAGES.tests).toBe(VISIBLE_FACTORY_DOCS.tests);
    expect(SHAPE_WIKI_PAGES.design).toBe(VISIBLE_FACTORY_DOCS.design);
    expect(SHAPE_WIKI_PAGES.tech).toBe("openwiki/tech.md");
    expect(SHAPE_WIKI_PAGES.plan).toBe(VISIBLE_FACTORY_DOCS.plan);
    expect(SHAPE_WIKI_READ_PATHS.design).toEqual(["docs/design.md", "openwiki/design.md"]);
    expect(isShapeWikiPath("docs/requirements.md")).toBe(true);
    expect(isShapeWikiPath("openwiki/requirements.md")).toBe(true);
    expect(isShapeWikiPath("src/app.js")).toBe(false);
  });

  test("host documentation accepts docs/ or openwiki/ for overlapping pages", () => {
    expect(
      documentationCoversRequired([
        "README.md",
        "docs/design.md",
        "docs/test-cases.md",
        "openwiki/overview.md",
        "openwiki/tech.md",
      ]),
    ).toBe(true);
    expect(
      documentationCoversRequired([
        "README.md",
        "openwiki/design.md",
        "openwiki/test-cases.md",
        "openwiki/overview.md",
        "openwiki/tech.md",
      ]),
    ).toBe(true);
    expect(documentationCoversRequired(["README.md", "docs/design.md"])).toBe(false);
  });
});

describe("shape skills", () => {
  test("discovery writes the intent, requirements page, and test cases together", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const path = await import("node:path");
    const skill = await readFile(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "packs/software-application.v1/skills/product-discovery.md",
      ),
      "utf8",
    );
    expect(skill).toContain(".openfactory/intent-contract.v1.json");
    expect(skill).toContain("docs/requirements.md");
    expect(skill).toContain("docs/test-cases.md");
    expect(skill).toContain("openwiki/requirements.md");
    expect(skill).toContain("openwiki/test-cases.md");
    expect(skill).toContain("Given / When / Then");
    expect(skill).toContain("tests/");
  });

  test("documentation fills quickstart without overwriting owned pages", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const path = await import("node:path");
    const skill = await readFile(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "packs/software-application.v1/skills/openwiki-documentation.md",
      ),
      "utf8",
    );
    expect(skill).toContain("openwiki/quickstart.md");
    expect(skill).toContain("openwiki/tech.md");
    expect(skill).toContain("docs/plan.md");
    expect(skill).toContain("leave them");
  });
});
