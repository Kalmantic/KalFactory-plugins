import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { inspectProject, projectHasGit } from "./governor/evidence-scanner.server";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory } from "./recovery/local-fs.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { recoveryDecision } from "./governor/decisions.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-recover-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

describe("corrupted contract recovery", () => {
  test("keeps the product goal without deleting unidentified damaged history", async () => {
    const cwd = await gitRepo();
    const broken = path.join(cwd, ".git", "openkals", "factories", "factory_deadbeef");
    await mkdir(broken, { recursive: true });
    await writeFile(path.join(broken, "snapshot.json"), "{broken");
    await writeFile(path.join(broken, "events.ndjson"), "{not-json\n");
    expect((await inspectProject(cwd)).damaged).toBe(true);
    const runtime = createFactoryRuntime({ skipLiveModes: true });
    const started = await runtime.start({
      cwd,
      goal: "Build a tea steep timer with start-steep and keep-last",
      packId: "software-application.v1",
    });
    expect(started.goal).toContain("tea steep timer");
    expect(started.goal).not.toMatch(/damaged/i);
    expect(started.pendingDecision?.id).toBe("confirm_recovery");
    expect(started.status).toBe("needs_attention");
    const confirmed = await runtime.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: "cmd_confirm_recovery",
        expectedRevision: started.revision,
        kind: "confirm_recovery",
      },
    });
    expect(confirmed.factoryId).toBe(started.factoryId);
    expect(confirmed.status).toBe("running");
    expect(confirmed.pendingDecision?.id).not.toBe("confirm_recovery");
    const gitCommonDir = await resolveGitCommonDir(cwd);
    expect((await loadFactory(gitCommonDir, "factory_deadbeef")).health).toBe("corrupt");
    expect((await inspectProject(cwd)).damaged).toBe(true);
    await runtime.shutdown();
  });

  test("explicit control-plane recovery starts a new run without changing the damaged running history", async () => {
    const cwd = await gitRepo();
    const brief = "Build a tea steep timer with start-steep and keep-last";
    const source = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const started = await source.start({
      cwd,
      goal: brief,
      packId: "software-application.v1",
    });
    const running = await source.command({
      cwd,
      factoryId: started.factoryId,
      command: {
        id: "cmd_accept_source_plan",
        expectedRevision: started.revision,
        kind: "accept_plan",
      },
    });
    expect(running.status).toBe("running");
    await source.shutdown();

    const gitCommonDir = await resolveGitCommonDir(cwd);
    const damagedFactoryRoot = factoryRoot(gitCommonDir, started.factoryId);
    const snapshotPath = path.join(damagedFactoryRoot, "snapshot.json");
    const originalSnapshotBytes = await readFile(snapshotPath, "utf8");
    const projectBytes = await readFile(path.join(cwd, "README.md"), "utf8");
    const damagedBytes = '{"schemaVersion":';
    await writeFile(snapshotPath, damagedBytes);

    const recovery = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      await expect(recovery.preflight({ cwd })).resolves.toMatchObject({
        health: "corrupt",
        resume: "new_linked",
        damagedFactories: [
          { factoryId: started.factoryId, health: "corrupt", ownership: "unknown" },
        ],
      });
      expect(await readFile(snapshotPath, "utf8")).toBe(damagedBytes);
      expect(originalSnapshotBytes).not.toBe(damagedBytes);

      // The caller retains the reviewed brief; recovery never tries to parse it from corrupt bytes.
      const replacement = await recovery.start({
        cwd,
        goal: brief,
        packId: "software-application.v1",
      });
      expect(replacement.factoryId).not.toBe(started.factoryId);
      expect(replacement.goal).toBe(brief);
      expect(replacement.status).toBe("needs_attention");
      expect(replacement.pendingDecision?.id).toBe("confirm_recovery");
      expect(await readFile(path.join(cwd, "README.md"), "utf8")).toBe(projectBytes);
      await expect(access(damagedFactoryRoot)).resolves.toBeUndefined();
      expect(await readFile(snapshotPath, "utf8")).toBe(damagedBytes);

      const confirmed = await recovery.command({
        cwd,
        factoryId: replacement.factoryId,
        command: {
          id: "cmd_confirm_new_control_plane_recovery",
          expectedRevision: replacement.revision,
          kind: "confirm_recovery",
        },
      });
      expect(confirmed.factoryId).toBe(replacement.factoryId);
      expect(confirmed.goal).toBe(brief);
      expect(confirmed.status).toBe("running");
      expect(confirmed.pendingDecision?.id).not.toBe("confirm_recovery");
      expect(await readFile(path.join(cwd, "README.md"), "utf8")).toBe(projectBytes);
      await expect(access(damagedFactoryRoot)).resolves.toBeUndefined();
      expect(await readFile(snapshotPath, "utf8")).toBe(damagedBytes);
      expect((await loadFactory(gitCommonDir, started.factoryId)).health).toBe("corrupt");
    } finally {
      await recovery.shutdown();
    }
  });

  test("an incompatible but valid snapshot cannot resume and keeps its bytes", async () => {
    const cwd = await gitRepo();
    const brief = "Build a tea steep timer with start-steep and keep-last";
    const source = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const started = await source.start({
      cwd,
      goal: brief,
      packId: "software-application.v1",
    });
    await source.shutdown();

    const gitCommonDir = await resolveGitCommonDir(cwd);
    const damagedFactoryRoot = factoryRoot(gitCommonDir, started.factoryId);
    const snapshotPath = path.join(damagedFactoryRoot, "snapshot.json");
    const originalSnapshotBytes = await readFile(snapshotPath, "utf8");
    const projectBytes = await readFile(path.join(cwd, "README.md"), "utf8");
    const parsed = JSON.parse(originalSnapshotBytes) as Record<string, unknown>;
    // Version 2 is a current ledger format: it carries review metadata. A
    // genuinely future version is what must stay on disk without dispatching.
    const incompatibleBytes = `${JSON.stringify({ ...parsed, schemaVersion: 3 })}\n`;
    await writeFile(snapshotPath, incompatibleBytes);

    const recovery = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      await expect(recovery.preflight({ cwd })).resolves.toMatchObject({
        health: "unsupported_version",
        resume: "new_linked",
        damagedFactories: [
          { factoryId: started.factoryId, health: "unsupported_version", ownership: "unknown" },
        ],
      });
      expect(await readFile(snapshotPath, "utf8")).toBe(incompatibleBytes);

      const replacement = await recovery.start({
        cwd,
        goal: brief,
        packId: "software-application.v1",
      });
      expect(replacement.factoryId).not.toBe(started.factoryId);
      expect(replacement.goal).toBe(brief);
      expect(replacement.status).toBe("needs_attention");
      expect(replacement.pendingDecision?.id).toBe("confirm_recovery");
      expect(await readFile(path.join(cwd, "README.md"), "utf8")).toBe(projectBytes);
      expect(await readFile(snapshotPath, "utf8")).toBe(incompatibleBytes);
      expect((await loadFactory(gitCommonDir, started.factoryId)).health).toBe(
        "unsupported_version",
      );

      const confirmed = await recovery.command({
        cwd,
        factoryId: replacement.factoryId,
        command: {
          id: "cmd_confirm_incompatible_recovery",
          expectedRevision: replacement.revision,
          kind: "confirm_recovery",
        },
      });
      expect(confirmed.factoryId).toBe(replacement.factoryId);
      expect(confirmed.status).toBe("running");
      expect(await readFile(snapshotPath, "utf8")).toBe(incompatibleBytes);
    } finally {
      await recovery.shutdown();
    }
  });

  test("Recover opens Git on a gitless folder and continues without a missing-repo error", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-recover-gitless-"));
    directories.push(cwd);
    await writeFile(path.join(cwd, "README.md"), "old app\n");
    expect(await projectHasGit(cwd)).toBe(false);
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a tea steep timer with start-steep and keep-last",
        packId: "software-application.v1",
      });
      expect(await projectHasGit(cwd)).toBe(true);
      await writeFloorOverlay(
        cwd,
        {
          factoryId: started.factoryId,
          error: "this folder does not have git initialized",
          pendingDecision: recoveryDecision(
            "Initialize a git repository so Factory can persist a ledger. No product writes yet.",
          ),
        },
        started.factoryId,
      );
      const recovered = await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `cmd_recover_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "recover",
        },
      });
      expect(recovered.error ?? "").not.toMatch(/git initialized|git repository/i);
      expect(recovered.factoryId).toBe(started.factoryId);
      expect(await projectHasGit(cwd)).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });
});
