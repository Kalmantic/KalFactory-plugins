import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { docsEvidence } from "./docs-evidence.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("docsEvidence", () => {
  test("marks README verified and OpenWiki failed when only a README exists", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-docs-"));
    directories.push(cwd);
    await writeFile(path.join(cwd, "README.md"), "start me\n");
    const docs = docsEvidence(cwd);
    expect(docs.find((item) => item.id === "readme")).toMatchObject({
      status: "verified",
      path: "README.md",
    });
    expect(docs.find((item) => item.id === "wiki")?.status).toBe("failed");
  });

  test("marks OpenWiki verified when the wiki tree has files", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    await writeFile(path.join(cwd, "openwiki", "index.md"), "wiki\n");
    const docs = docsEvidence(cwd);
    expect(docs.find((item) => item.id === "wiki")).toMatchObject({
      status: "verified",
      path: "openwiki",
    });
  });

  test("marks docs/ verified when the visible Factory docs tree has files", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-visible-docs-"));
    directories.push(cwd);
    await mkdir(path.join(cwd, "docs"), { recursive: true });
    await writeFile(path.join(cwd, "docs", "brief.md"), "# Brief\nFocus list.\n");
    const docs = docsEvidence(cwd);
    expect(docs.find((item) => item.id === "docs")).toMatchObject({
      status: "verified",
      path: "docs",
    });
  });
});
