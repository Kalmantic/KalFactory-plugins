#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const command = process.argv[2];
if (command === "--version") {
  process.stdout.write("openwiki 0.3.3\n");
  process.exit(0);
}

if (command !== "generate") {
  process.stderr.write("usage: openwiki-cli --version | generate <cwd>\n");
  process.exit(1);
}

const cwd = process.argv[3] ?? process.cwd();
const gitHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
await mkdir(path.join(cwd, "openwiki"), { recursive: true });
await writeFile(
  path.join(cwd, "openwiki", ".last-update.json"),
  `${JSON.stringify({ gitHead, updatedAt: "1970-01-01T00:00:00.000Z", version: "0.0.1" })}\n`,
);
await writeFile(path.join(cwd, "openwiki", "index.md"), "# Factory wiki\n");
