import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createOpenWikiProvider, resolveCli } from "./openwiki.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const fixtureCli = fileURLToPath(new URL("../fixtures/openwiki-cli.mjs", import.meta.url));

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-wiki-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "wiki\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    {
      cwd,
    },
  );
  return cwd;
}

describe("OpenWiki knowledge provider", () => {
  test("fixture CLI writes an in-root wiki pinned to HEAD", async () => {
    const cwd = await gitRepo();
    const wiki = createOpenWikiProvider({ cliPath: fixtureCli });
    await wiki.generate({ cwd }, new AbortController().signal);
    const listed = await wiki.list({ cwd });
    expect(listed.some((item) => item.path.includes(".last-update.json"))).toBe(true);
  });

  test("rejects a stale gitHead", async () => {
    const cwd = await gitRepo();
    const bad = path.join(cwd, "bad-cli.mjs");
    await writeFile(
      bad,
      `import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
if (process.argv[2] === "--version") { process.stdout.write("openwiki 0.3.3\\n"); process.exit(0); }
await mkdir(path.join(process.argv[3], "openwiki"), { recursive: true });
await writeFile(path.join(process.argv[3], "openwiki", ".last-update.json"), JSON.stringify({ gitHead: "deadbeef" }));
`,
    );
    const wiki = createOpenWikiProvider({ cliPath: bad });
    await expect(wiki.generate({ cwd }, new AbortController().signal)).rejects.toMatchObject({
      code: "openwiki_stale",
    });
  });

  test("rejects writes that escape openwiki/", async () => {
    const cwd = await gitRepo();
    const bad = path.join(cwd, "escape-cli.mjs");
    await writeFile(
      bad,
      `import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
if (process.argv[2] === "--version") { process.stdout.write("openwiki 0.3.3\\n"); process.exit(0); }
const cwd = process.argv[3];
const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
await mkdir(path.join(cwd, "openwiki"), { recursive: true });
await writeFile(path.join(cwd, "openwiki", ".last-update.json"), JSON.stringify({ gitHead }));
await writeFile(path.join(cwd, "escaped.txt"), "nope");
`,
    );
    const wiki = createOpenWikiProvider({ cliPath: bad });
    await expect(wiki.generate({ cwd }, new AbortController().signal)).rejects.toMatchObject({
      code: "openwiki_escaped",
    });
  });

  test("ignores product files that were already uncommitted before generate", async () => {
    const cwd = await gitRepo();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    const wiki = createOpenWikiProvider({ cliPath: fixtureCli });
    await wiki.generate({ cwd }, new AbortController().signal);
    const listed = await wiki.list({ cwd });
    expect(listed.some((item) => item.path.includes(".last-update.json"))).toBe(true);
  });

  test("missing CLI is openwiki_missing and is not replaced by another wiki", async () => {
    const previous = process.env.OPENWIKI_BIN;
    const previousPath = process.env.PATH;
    delete process.env.OPENWIKI_BIN;
    process.env.PATH = "/tmp/factory-no-openwiki";
    try {
      await expect(resolveCli()).rejects.toMatchObject({ code: "openwiki_missing" });
    } finally {
      process.env.PATH = previousPath;
      if (previous) {
        process.env.OPENWIKI_BIN = previous;
      }
    }
  });

  test("finds openwiki on PATH when OPENWIKI_BIN is unset", async () => {
    const cwd = await gitRepo();
    const bin = path.join(cwd, "openwiki");
    await writeFile(
      bin,
      `#!/usr/bin/env node
if (process.argv[2] === "--version") { process.stdout.write("openwiki 0.3.3\\n"); process.exit(0); }
`,
    );
    const { chmod } = await import("node:fs/promises");
    await chmod(bin, 0o755);
    const previous = process.env.OPENWIKI_BIN;
    const previousPath = process.env.PATH;
    delete process.env.OPENWIKI_BIN;
    process.env.PATH = `${cwd}${path.delimiter}${previousPath ?? ""}`;
    try {
      expect(await resolveCli()).toBe(bin);
    } finally {
      process.env.PATH = previousPath;
      if (previous) {
        process.env.OPENWIKI_BIN = previous;
      }
    }
  });

  test("runs pinned OpenWiki with --print --init instead of generate", async () => {
    const cwd = await gitRepo();
    await writeFile(
      path.join(cwd, "package.json"),
      `${JSON.stringify({ name: "openwiki", version: "0.3.3" })}\n`,
    );
    const cli = path.join(cwd, "cli.js");
    await writeFile(
      cli,
      `import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
if (!process.argv.includes("--print") || !process.argv.includes("--init")) {
  process.stderr.write("expected --print --init\\n");
  process.exit(1);
}
const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
await mkdir(path.join(process.cwd(), "openwiki"), { recursive: true });
await writeFile(path.join(process.cwd(), "openwiki", ".last-update.json"), JSON.stringify({ gitHead }));
`,
    );
    const wiki = createOpenWikiProvider({ cliPath: cli });
    await wiki.generate({ cwd }, new AbortController().signal);
    const listed = await wiki.list({ cwd });
    expect(listed.some((item) => item.path.includes(".last-update.json"))).toBe(true);
  });

  test("runs a real CLI script with OPENWIKI_NODE instead of the current process", async () => {
    const cwd = await gitRepo();
    await writeFile(
      path.join(cwd, "package.json"),
      `${JSON.stringify({ name: "openwiki", version: "0.3.3" })}\n`,
    );
    const cli = path.join(cwd, "cli.js");
    await writeFile(
      cli,
      `import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
if (process.execPath !== process.env.OPENWIKI_NODE) {
  process.stderr.write("expected OPENWIKI_NODE\\n");
  process.exit(1);
}
const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
await mkdir(path.join(process.cwd(), "openwiki"), { recursive: true });
await writeFile(path.join(process.cwd(), "openwiki", ".last-update.json"), JSON.stringify({ gitHead }));
`,
    );
    const previous = process.env.OPENWIKI_NODE;
    process.env.OPENWIKI_NODE = process.execPath;
    try {
      const wiki = createOpenWikiProvider({ cliPath: cli });
      await wiki.generate({ cwd }, new AbortController().signal);
    } finally {
      if (previous) {
        process.env.OPENWIKI_NODE = previous;
      } else {
        delete process.env.OPENWIKI_NODE;
      }
    }
  });
});
