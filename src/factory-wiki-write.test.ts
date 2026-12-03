import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { OPEN_WIKI_BODY_MAX_BYTES } from "./factory-wiki-path.shared";
import { writeOpenWikiPage } from "./factory-wiki-write.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("writeOpenWikiPage", () => {
  test("writes an allowlisted OpenWiki page", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-write-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    await writeFile(path.join(cwd, "openwiki", "overview.md"), "# Old\n");
    await writeOpenWikiPage({
      cwd,
      path: "openwiki/overview.md",
      body: "# Product\n\n```mermaid\ngraph TD\n  A-->B\n```\n",
    });
    expect(await readFile(path.join(cwd, "openwiki", "overview.md"), "utf8")).toBe(
      "# Product\n\n```mermaid\ngraph TD\n  A-->B\n```\n",
    );
  });

  test("writes an allowlisted docs page", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-write-"));
    directories.push(cwd);
    await writeOpenWikiPage({
      cwd,
      path: "docs/brief.md",
      body: "# Brief\n\nVisible Factory brief.\n",
    });
    expect(await readFile(path.join(cwd, "docs", "brief.md"), "utf8")).toBe(
      "# Brief\n\nVisible Factory brief.\n",
    );
  });

  test("rejects a path outside docs/*.md and openwiki/*.md", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-write-"));
    directories.push(cwd);
    await expect(
      writeOpenWikiPage({ cwd, path: "README.md", body: "# No\n" }),
    ).rejects.toMatchObject({
      name: "FactoryServiceError",
      code: "wiki_path_rejected",
    });
  });

  test("rejects a body over the size bound", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-write-"));
    directories.push(cwd);
    await expect(
      writeOpenWikiPage({
        cwd,
        path: "openwiki/overview.md",
        body: "x".repeat(OPEN_WIKI_BODY_MAX_BYTES + 1),
      }),
    ).rejects.toMatchObject({ code: "wiki_too_large" });
  });
});
