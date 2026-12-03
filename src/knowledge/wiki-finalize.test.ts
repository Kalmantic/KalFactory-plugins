import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { finalizeWikiMetadata } from "./wiki-finalize.server";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "factory-wiki-finalize-"));
  const cwd = path.join(root, "repo");
  await mkdir(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "content\n");
  execFileSync("git", ["add", "README.md"], { cwd });
  execFileSync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-qm", "source"],
    { cwd },
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  return { root, cwd, head };
}

test("creates source-head metadata exclusively and retains a valid existing record", async () => {
  const f = await fixture();
  try {
    expect(await finalizeWikiMetadata(f.cwd)).toBe(false);
    await mkdir(path.join(f.cwd, "openwiki"));
    expect(await finalizeWikiMetadata(f.cwd)).toBe(true);
    const file = path.join(f.cwd, "openwiki", ".last-update.json");
    const contents = await readFile(file, "utf8");
    expect(JSON.parse(contents).gitHead).toBe(f.head);
    expect(await finalizeWikiMetadata(f.cwd)).toBe(true);
    expect(await readFile(file, "utf8")).toBe(contents);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test.each(["directory", "metadata"])(
  "rejects %s symlink before touching its target",
  async (kind) => {
    const f = await fixture();
    try {
      const outside = path.join(f.root, "outside");
      await mkdir(outside);
      const sentinel = path.join(outside, "sentinel");
      await writeFile(sentinel, "preserve\n");
      if (kind === "directory") await symlink(outside, path.join(f.cwd, "openwiki"));
      else {
        await mkdir(path.join(f.cwd, "openwiki"));
        await symlink(sentinel, path.join(f.cwd, "openwiki", ".last-update.json"));
      }
      await expect(finalizeWikiMetadata(f.cwd)).rejects.toThrow(/unsafe/);
      expect(await readFile(sentinel, "utf8")).toBe("preserve\n");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test("retains existing metadata for a different source commit", async () => {
  const f = await fixture();
  try {
    await mkdir(path.join(f.cwd, "openwiki"));
    const file = path.join(f.cwd, "openwiki", ".last-update.json");
    const contents = JSON.stringify({ gitHead: "a".repeat(40), note: "keep" });
    await writeFile(file, contents);
    await expect(finalizeWikiMetadata(f.cwd)).rejects.toThrow(/different source commit/);
    expect(await readFile(file, "utf8")).toBe(contents);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
