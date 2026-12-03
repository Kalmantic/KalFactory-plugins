import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  assertFactoryPrSourceCurrent,
  assertPreparedPrHead,
  readFactoryPrSource,
} from "./pr-source.server";

const execFileAsync = promisify(execFile);

test("reads bounded PR source, rejects a changed GitHub snapshot, and checks the exact local head", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-pr-source-"));
  const bin = path.join(cwd, "bin");
  const originalPath = process.env.PATH;
  const originalFixture = process.env.FACTORY_PR_TEST_FIXTURE;
  await mkdir(bin);
  const executable = path.join(bin, "gh");
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fixture = JSON.parse(process.env.FACTORY_PR_TEST_FIXTURE || "{}");
const args = process.argv.slice(2);
if (args[0] === "api") {
  const endpoint = args[1];
  if (endpoint.endsWith("/pulls/39")) process.stdout.write(JSON.stringify(fixture.details));
  else if (endpoint.includes("/issues/39/comments")) process.stdout.write(JSON.stringify(fixture.issueComments));
  else if (endpoint.includes("/pulls/39/comments")) process.stdout.write(JSON.stringify(fixture.reviewComments));
  else if (endpoint.includes("/pulls/39/reviews")) process.stdout.write(JSON.stringify(fixture.reviews));
  else process.exit(2);
} else if (args[0] === "pr" && args[1] === "diff") {
  process.stdout.write(fixture.diff);
} else process.exit(2);
`,
  );
  await chmod(executable, 0o755);
  const project = {
    kind: "pull_request" as const,
    cwd,
    projectId: "project_ledger",
    pullRequest: {
      number: 39,
      url: "https://github.com/example/ledger/pull/39",
      title: "Add a ledger CSV export",
    },
  };
  const fixture = {
    details: {
      number: 39,
      html_url: project.pullRequest.url,
      title: project.pullRequest.title,
      body: "Export current ledger rows as CSV.",
      head: { sha: "a".repeat(40), ref: "ledger-csv" },
      base: { sha: "b".repeat(40), ref: "main" },
      state: "open",
    },
    issueComments: [],
    reviewComments: [
      {
        id: 7,
        body: "Should the CSV include archived rows?",
        created_at: "2026-10-10T12:00:00Z",
        path: "src/ledger.ts",
        line: 12,
        user: { login: "reviewer" },
      },
    ],
    reviews: [],
    diff: "diff --git a/src/ledger.ts b/src/ledger.ts\n+exportCsv();\n",
  };
  process.env.PATH = `${bin}${path.delimiter}${originalPath ?? ""}`;
  process.env.FACTORY_PR_TEST_FIXTURE = JSON.stringify(fixture);
  try {
    const source = await readFactoryPrSource(project);
    expect(source.headOid).toBe("a".repeat(40));
    expect(source.text).toContain("Should the CSV include archived rows?");
    expect(source.text).toContain("+exportCsv();");
    await expect(assertFactoryPrSourceCurrent(project, source)).resolves.toBeUndefined();

    process.env.FACTORY_PR_TEST_FIXTURE = JSON.stringify({
      ...fixture,
      details: { ...fixture.details, body: "Export current and archived ledger rows as CSV." },
    });
    await expect(assertFactoryPrSourceCurrent(project, source)).rejects.toMatchObject({
      code: "intake_pr_changed",
    });

    await execFileAsync("git", ["init", "--quiet", cwd]);
    await execFileAsync("git", [
      "-C",
      cwd,
      "-c",
      "user.name=PR Test",
      "-c",
      "user.email=pr@test.invalid",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "seed",
    ]);
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "HEAD"]);
    await expect(assertPreparedPrHead(cwd, stdout.trim())).resolves.toBeUndefined();
    await expect(assertPreparedPrHead(cwd, source.headOid)).rejects.toMatchObject({
      code: "intake_pr_checkout_stale",
    });
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalFixture === undefined) delete process.env.FACTORY_PR_TEST_FIXTURE;
    else process.env.FACTORY_PR_TEST_FIXTURE = originalFixture;
    await rm(cwd, { recursive: true, force: true });
  }
});
