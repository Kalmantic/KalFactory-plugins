import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { materializeStartAttachments } from "./factory-start-attachments.server";

const execFileAsync = promisify(execFile);

describe("materializeStartAttachments", () => {
  test("copies attached specs into the Factory tree and commits them", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-attach-"));
    await execFileAsync("git", ["init"], { cwd });
    await execFileAsync("git", ["commit", "--allow-empty", "-m", "init"], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
    const incoming = path.join(cwd, "incoming.md");
    await writeFile(incoming, "# Requirements\n## Jobs\nBrew tea.\n");
    const written = await materializeStartAttachments(cwd, [
      { fileName: "requirements.md", sourcePath: incoming },
      { fileName: "jobs.md", body: "Keep the last brew after reload.\n" },
    ]);
    expect(written).toEqual(["docs/requirements.md", "specs/jobs.md"]);
    expect(await readFile(path.join(cwd, "docs", "requirements.md"), "utf8")).toContain("Brew tea");
    expect(await readFile(path.join(cwd, "specs", "jobs.md"), "utf8")).toContain("last brew");
    const log = await execFileAsync("git", ["log", "-1", "--pretty=%s"], { cwd });
    expect(log.stdout.trim()).toBe("factory attached specs");
  });
});
