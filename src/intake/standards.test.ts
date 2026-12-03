import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  FACTORY_STANDARDS_FILE,
  FactoryStandardsFileSchema,
  projectStandardsLinks,
} from "./standards.shared";

const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("project standards links", () => {
  test("keeps only links that resolve to a file inside the project", () => {
    const standards = FactoryStandardsFileSchema.parse({
      designSystem: ["docs/design-system.md", "docs/missing.md"],
      brand: ["docs/brand.md"],
      guidelines: [],
      artifacts: ["artifacts/reference.png"],
    });
    const present = new Set(["docs/design-system.md", "docs/brand.md", "artifacts/reference.png"]);
    const links = projectStandardsLinks(standards, (relative) => present.has(relative));
    expect(links).toEqual([
      { kind: "designSystem", path: "docs/design-system.md" },
      { kind: "brand", path: "docs/brand.md" },
      { kind: "artifacts", path: "artifacts/reference.png" },
    ]);
  });

  test("refuses absolute paths and paths that climb out of the project", () => {
    const standards = FactoryStandardsFileSchema.parse({
      designSystem: ["/etc/passwd", "../outside.md", "docs/ok.md"],
    });
    const links = projectStandardsLinks(standards, () => true);
    expect(links).toEqual([{ kind: "designSystem", path: "docs/ok.md" }]);
  });

  test("the standards file is read from the project and only existing links survive", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-standards-"));
    roots.push(root);
    await mkdir(path.join(root, "docs"), { recursive: true });
    await writeFile(path.join(root, "docs", "design-system.md"), "# Design system\n");
    await mkdir(path.join(root, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(root, FACTORY_STANDARDS_FILE),
      JSON.stringify({
        designSystem: ["docs/design-system.md", "docs/gone.md"],
        brand: [],
      }),
    );

    const { readFactoryStandardsLinks } = await import("./standards.server");
    const links = await readFactoryStandardsLinks(root);
    expect(links).toEqual([{ kind: "designSystem", path: "docs/design-system.md" }]);
  });

  test("a project without a standards file has no links", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-standards-empty-"));
    roots.push(root);
    const { readFactoryStandardsLinks } = await import("./standards.server");
    expect(await readFactoryStandardsLinks(root)).toEqual([]);
  });
});
