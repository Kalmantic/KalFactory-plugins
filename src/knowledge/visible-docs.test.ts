import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { VISIBLE_FACTORY_DOCS } from "../factory-wiki-path.shared";
import { materializeVisibleFactoryDocs } from "./visible-docs.server";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("writes human-readable Factory docs in docs/ and leaves machine JSON hidden", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f01a-"));
  directories.push(cwd);
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "intent-contract.v1.json"),
    '{"keep":"machine"}\n',
  );
  await mkdir(path.join(cwd, "openwiki"), { recursive: true });
  await writeFile(path.join(cwd, "openwiki", "design.md"), "# Design\n\nKeep this.\n");
  await writeFile(path.join(cwd, "openwiki", "brief.md"), "# Brief\n\nOld OpenWiki brief.\n");

  await materializeVisibleFactoryDocs({
    cwd,
    goal: "Build a tested focus-list app",
    intent: {
      revision: 1,
      originalGoal: "Build a tested focus-list app",
      outcomes: [
        {
          id: "working_app",
          statement: "The app starts and serves its primary page.",
          observableEvidence: "A successful local browser check.",
        },
      ],
    },
    report: {
      verified: ["working_app"],
      pending: [],
      runSteps: ["npm start"],
    },
  });

  expect(await readFile(path.join(cwd, "openwiki", "design.md"), "utf8")).toBe(
    "# Design\n\nKeep this.\n",
  );
  expect(await readFile(path.join(cwd, "openwiki", "brief.md"), "utf8")).toBe(
    "# Brief\n\nOld OpenWiki brief.\n",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.brief), "utf8")).toContain(
    "focus-list",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.requirements), "utf8")).toContain(
    "working_app",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.design), "utf8")).toContain("# Recipe");
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.plan), "utf8")).toContain(
    "Project plan",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.tests), "utf8")).toContain(
    "working_app",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.verification), "utf8")).toContain(
    "working_app",
  );
  expect(await readFile(path.join(cwd, VISIBLE_FACTORY_DOCS.handoff), "utf8")).toContain(
    "npm start",
  );
  expect(await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8")).toBe(
    '{"keep":"machine"}\n',
  );
  const hiddenMarkdown = (await readdir(path.join(cwd, ".openfactory"))).filter((name) =>
    name.endsWith(".md"),
  );
  expect(hiddenMarkdown).toEqual([]);
});

test("does not overwrite an existing docs brief", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f01a-keep-"));
  directories.push(cwd);
  await mkdir(path.join(cwd, "docs"), { recursive: true });
  await writeFile(path.join(cwd, "docs", "brief.md"), "# Brief\n\nAuthor text.\n");
  await materializeVisibleFactoryDocs({ cwd, goal: "A different goal" });
  expect(await readFile(path.join(cwd, "docs", "brief.md"), "utf8")).toBe(
    "# Brief\n\nAuthor text.\n",
  );
});

test("upserts Maker and Checker findings onto docs/verification.md", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f10-verify-"));
  directories.push(cwd);
  await mkdir(path.join(cwd, "docs"), { recursive: true });
  await writeFile(
    path.join(cwd, "docs", "verification.md"),
    "# Verification summary\n\nAuthor notes.\n",
  );
  await materializeVisibleFactoryDocs({
    cwd,
    goal: "Keep tasks",
    report: {
      verified: ["Implementation"],
      pending: [],
      runSteps: ["npm start"],
      chains: [
        {
          id: "station_checking",
          label: "Implementation",
          makerName: "Creator Kai",
          makerProvider: "claude/opus",
          checkerName: "Reviewer Noor",
          checkerProvider: "codex/gpt-5.4",
          independence: "independent",
          bindingEvidence: "resolved",
          verdict: "accept",
          bounceCount: 1,
          excerpt: "Empty submit does not keep the task",
        },
      ],
      catches: [
        {
          gate: "Implementation",
          checkerName: "Reviewer Noor",
          checkerProvider: "codex/gpt-5.4",
          makerName: "Creator Kai",
          makerProvider: "claude/opus",
          summary: "Empty submit does not keep the task",
          outcome: "bounce",
        },
      ],
    },
  });
  const verification = await readFile(path.join(cwd, "docs", "verification.md"), "utf8");
  expect(verification).toContain("Author notes.");
  expect(verification).toContain("Claude → Codex");
  expect(verification).toContain("Empty submit does not keep the task");
  expect(verification).toContain("(resolved)");
});

test("concurrent materialization preserves author bytes and never replaces the recorded Game Plan", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-game-plan-visible-"));
  directories.push(cwd);
  await mkdir(path.join(cwd, "docs"));
  const approved = "# Game Plan\n\nFull approved source, evidence, and assumptions.\n";
  const author = Buffer.from([0xff, 0xfe]);
  await writeFile(path.join(cwd, "docs/brief.md"), approved);
  await writeFile(path.join(cwd, "docs/design.md"), author);
  await Promise.all([
    materializeVisibleFactoryDocs({ cwd, goal: "Short product outcome" }),
    materializeVisibleFactoryDocs({ cwd, goal: "Another short outcome" }),
  ]);
  expect(await readFile(path.join(cwd, "docs/brief.md"), "utf8")).toBe(approved);
  expect(await readFile(path.join(cwd, "docs/design.md"))).toEqual(author);
});
