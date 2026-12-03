import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import {
  createProjectEvidenceScanner,
  inspectProject,
  projectHasGit,
} from "./evidence-scanner.server";

const execFileAsync = promisify(execFile);

describe("project evidence scanner", () => {
  test("lists existing files and does not write", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-scan-"));
    await writeFile(path.join(cwd, "package.json"), "{}\n");
    const scanner = createProjectEvidenceScanner();
    const scanned = await scanner.scan({ cwd });
    expect(scanned.files).toContain("package.json");
    expect(await projectHasGit(cwd)).toBe(false);
    const evidence = await inspectProject(cwd);
    expect(evidence.blockWrites).toBe(false);
    expect(evidence.git).toBe(false);
    expect(evidence.proposedGoal).toBeNull();
  });

  test("damaged Factory config proposes recovery and blocks writes", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-scan-git-"));
    await execFileAsync("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "README.md"), "app\n");
    await execFileAsync("git", ["add", "README.md"], { cwd });
    await execFileAsync(
      "git",
      ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
      {
        cwd,
      },
    );
    const factoryDir = path.join(cwd, ".git", "openkals", "factories", "factory_deadbeef");
    await mkdir(factoryDir, { recursive: true });
    await writeFile(path.join(factoryDir, "snapshot.json"), "{broken");
    const evidence = await inspectProject(cwd);
    expect(evidence.git).toBe(true);
    expect(evidence.damaged).toBe(true);
    expect(evidence.blockWrites).toBe(true);
    expect(evidence.proposedGoal).toMatch(/damaged/i);
  });
});
