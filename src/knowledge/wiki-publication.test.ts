import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { publishGeneratedWiki, publishMissingWikiPages } from "./wiki-publication.server";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "factory-wiki-publish-"));
  const sourceCwd = path.join(root, "source");
  const destinationCwd = path.join(root, "destination");
  await mkdir(sourceCwd);
  await mkdir(destinationCwd);
  execFileSync("git", ["init", "-q"], { cwd: sourceCwd });
  await writeFile(path.join(sourceCwd, "README.md"), "source\n");
  execFileSync("git", ["add", "README.md"], { cwd: sourceCwd });
  execFileSync(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-qm", "source"],
    { cwd: sourceCwd },
  );
  const gitHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: sourceCwd,
    encoding: "utf8",
  }).trim();
  await mkdir(path.join(sourceCwd, "openwiki", "guide"), { recursive: true });
  await writeFile(path.join(sourceCwd, "openwiki", "overview.md"), "# Overview\n");
  await writeFile(path.join(sourceCwd, "openwiki", "guide", "start.md"), "# Start\n");
  const metadata = JSON.stringify({ gitHead, status: "complete" }) + "\n";
  await writeFile(path.join(sourceCwd, "openwiki", ".last-update.json"), metadata);
  return { root, sourceCwd, destinationCwd, gitHead, metadata };
}

test("publishes nested pages and the exact source metadata, and retries without rewriting", async () => {
  const f = await fixture();
  try {
    expect(await publishGeneratedWiki(f)).toEqual({
      files: ["guide/start.md", "overview.md"],
      gitHead: f.gitHead,
    });
    expect(
      await readFile(path.join(f.destinationCwd, "openwiki", "guide", "start.md"), "utf8"),
    ).toBe("# Start\n");
    expect(
      await readFile(path.join(f.destinationCwd, "openwiki", ".last-update.json"), "utf8"),
    ).toBe(f.metadata);
    expect(await publishGeneratedWiki(f)).toEqual({
      files: ["guide/start.md", "overview.md"],
      gitHead: f.gitHead,
    });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("publishes missing Maker Wiki pages without replacing project-owned pages", async () => {
  const f = await fixture();
  try {
    await mkdir(path.join(f.destinationCwd, "openwiki"), { recursive: true });
    await writeFile(path.join(f.destinationCwd, "openwiki", "overview.md"), "user edits\n");

    const result = await publishMissingWikiPages({
      sourceCwd: f.sourceCwd,
      destinationCwd: f.destinationCwd,
    });

    expect(result.files).toEqual(["guide/start.md"]);
    expect(await readFile(path.join(f.destinationCwd, "openwiki", "overview.md"), "utf8")).toBe(
      "user edits\n",
    );
    expect(
      await readFile(path.join(f.destinationCwd, "openwiki", "guide", "start.md"), "utf8"),
    ).toBe("# Start\n");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("publishes nested binary assets without changing their bytes", async () => {
  const f = await fixture();
  try {
    const asset = Buffer.from([0, 1, 255, 42]);
    await mkdir(path.join(f.sourceCwd, "openwiki", "images"));
    await writeFile(path.join(f.sourceCwd, "openwiki", "images", "diagram.png"), asset);
    const result = await publishGeneratedWiki(f);
    expect(result.files).toContain("images/diagram.png");
    expect(
      await readFile(path.join(f.destinationCwd, "openwiki", "images", "diagram.png")),
    ).toEqual(asset);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a different destination page aborts before publishing or replacing any page or metadata", async () => {
  const f = await fixture();
  try {
    await mkdir(path.join(f.destinationCwd, "openwiki"));
    await writeFile(path.join(f.destinationCwd, "openwiki", "overview.md"), "user edits\n");
    await expect(publishGeneratedWiki(f)).rejects.toThrow(/different/);
    expect(await readFile(path.join(f.destinationCwd, "openwiki", "overview.md"), "utf8")).toBe(
      "user edits\n",
    );
    await expect(
      readFile(path.join(f.destinationCwd, "openwiki", "guide", "start.md")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(path.join(f.destinationCwd, "openwiki", ".last-update.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test.each(["source-page", "destination-root", "destination-page"])(
  "rejects %s symbolic links without changing their target",
  async (kind) => {
    const f = await fixture();
    try {
      const outside = path.join(f.root, "outside");
      await mkdir(outside);
      await writeFile(path.join(outside, "sentinel"), "untouched\n");
      if (kind === "source-page")
        await symlink(
          path.join(outside, "sentinel"),
          path.join(f.sourceCwd, "openwiki", "escape.md"),
        );
      if (kind === "destination-root")
        await symlink(outside, path.join(f.destinationCwd, "openwiki"));
      if (kind === "destination-page") {
        await mkdir(path.join(f.destinationCwd, "openwiki"));
        await symlink(
          path.join(outside, "sentinel"),
          path.join(f.destinationCwd, "openwiki", "overview.md"),
        );
      }
      await expect(publishGeneratedWiki(f)).rejects.toThrow();
      expect(await readFile(path.join(outside, "sentinel"), "utf8")).toBe("untouched\n");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

test("rejects stale source metadata and leaves the destination untouched", async () => {
  const f = await fixture();
  try {
    await writeFile(
      path.join(f.sourceCwd, "openwiki", ".last-update.json"),
      JSON.stringify({ gitHead: "a".repeat(40) }),
    );
    await expect(publishGeneratedWiki(f)).rejects.toThrow(/source commit/);
    await expect(
      readFile(path.join(f.destinationCwd, "openwiki", "overview.md")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("concurrent different publications never overwrite one another", async () => {
  const left = await fixture();
  const right = await fixture();
  try {
    await writeFile(
      path.join(right.sourceCwd, "openwiki", "guide", "start.md"),
      "different content\n",
    );
    const results = await Promise.allSettled([
      publishGeneratedWiki(left),
      publishGeneratedWiki({ sourceCwd: right.sourceCwd, destinationCwd: left.destinationCwd }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled").length).toBeLessThanOrEqual(1);
    expect(results.some((result) => result.status === "rejected")).toBe(true);
    const page = await readFile(
      path.join(left.destinationCwd, "openwiki", "guide", "start.md"),
      "utf8",
    );
    expect(["# Start\n", "different content\n"]).toContain(page);
  } finally {
    await rm(left.root, { recursive: true, force: true });
    await rm(right.root, { recursive: true, force: true });
  }
});
