import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory, replayEvents } from "./recovery/local-fs.server";
import {
  APP_MAKER_CHECKER_TEMPLATE,
  MAINTENANCE_TEMPLATE,
  MARKETING_TEMPLATE,
} from "./templates/catalog.shared";
import {
  loadFactoryTemplateSnapshot,
  loadPendingFactoryTemplate,
  writePendingFactoryTemplate,
} from "./templates/snapshot.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-runtime-template-"));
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

describe("pending Factory templates", () => {
  test("rejects a concurrent start before it can bypass the prepared template", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);

    try {
      const firstStart = runtime.start({
        cwd,
        goal: "Build a tea timer",
        packId: "software-application.v1",
      });

      await expect(runtime.reloadGuard()).resolves.toMatchObject({ ok: false });
      await expect(
        runtime.start({
          cwd,
          goal: "Build an unrelated notes app",
          packId: "software-application.v1",
        }),
      ).rejects.toMatchObject({ code: "start_in_progress" });

      const started = await firstStart;
      expect(
        await loadFactoryTemplateSnapshot({
          gitCommonDir: await resolveGitCommonDir(cwd),
          factoryId: started.factoryId,
        }),
      ).toMatchObject({ template: { id: APP_MAKER_CHECKER_TEMPLATE.id } });
      await expect(runtime.preflight({ cwd })).resolves.toMatchObject({
        factoryIds: [started.factoryId],
        pendingPackId: null,
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("reports the prepared template pack until the first run claims it", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);

    try {
      expect(await runtime.preflight({ cwd })).toMatchObject({
        pendingPackId: "app-maker-checker.v1",
      });

      await runtime.start({
        cwd,
        goal: "Build a tea timer",
        packId: "software-application.v1",
      });

      expect(await runtime.preflight({ cwd })).toMatchObject({ pendingPackId: null });
    } finally {
      await runtime.shutdown();
    }
  });

  test("applies a prepared template once without hijacking the next new run", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    await writePendingFactoryTemplate(cwd, MAINTENANCE_TEMPLATE);

    try {
      const fromTemplate = await runtime.start({
        cwd,
        goal: "Fix the empty response",
        packId: "software-application.v1",
      });
      expect(fromTemplate.mode).toBe("pull_request");
      expect(await loadPendingFactoryTemplate(cwd)).toBeNull();
      expect(
        await loadFactoryTemplateSnapshot({
          gitCommonDir: await resolveGitCommonDir(cwd),
          factoryId: fromTemplate.factoryId,
        }),
      ).toMatchObject({ template: { id: MAINTENANCE_TEMPLATE.id } });

      const newRun = await runtime.start({
        cwd,
        goal: "Build a tea timer",
        packId: "software-application.v1",
      });
      expect(newRun.mode).toBe("greenfield_product");
    } finally {
      await runtime.shutdown();
    }
  });

  test("projects rough overall and per-station work for PR and Factory plans", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      for (const [template, packId, mode] of [
        [MAINTENANCE_TEMPLATE, "pull-request.v1", "pull_request"],
        [APP_MAKER_CHECKER_TEMPLATE, "software-application.v1", "greenfield_product"],
      ] as const) {
        await writePendingFactoryTemplate(cwd, template);
        const started = await runtime.start({ cwd, goal: `Test ${mode} estimate`, packId });
        const publicSnapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
        expect(publicSnapshot.mode).toBe(mode);
        expect(publicSnapshot.workEstimate?.overallMinutes).toBeGreaterThan(0);
        expect(publicSnapshot.workEstimate?.basis).toBe("heuristic");
        expect(publicSnapshot.workEstimate?.stations.map((station) => station.id)).toEqual(
          publicSnapshot.watch.tasks
            .filter((task) => task.role !== "governor")
            .map((task) => task.id),
        );
      }
    } finally {
      await runtime.shutdown();
    }
  });

  test("seals a required Host browser contract into the prepared plan", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    await writePendingFactoryTemplate(cwd, MAINTENANCE_TEMPLATE);

    try {
      const started = await runtime.start({
        cwd,
        goal: "Add a persistent session note without changing the product identity",
        packId: "pull-request.v1",
        hostBrowserEvidence: "required",
      });
      const loaded = await loadFactory(await resolveGitCommonDir(cwd), started.factoryId);
      if (loaded.health !== "valid" || !loaded.snapshot) {
        throw new Error("Expected a valid persisted Factory");
      }
      expect(replayEvents(loaded.snapshot, loaded.events)?.plan).toMatchObject({
        hostBrowserEvidence: "required",
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("keeps a prepared template pending when its first start fails", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const pending = await writePendingFactoryTemplate(cwd, MARKETING_TEMPLATE);

    try {
      await expect(
        runtime.start({
          cwd,
          goal: "Create a launch campaign",
          packId: "software-application.v1",
        }),
      ).rejects.toMatchObject({ code: "template_not_runnable" });
      expect(await loadPendingFactoryTemplate(cwd)).toEqual(pending);
    } finally {
      await runtime.shutdown();
    }
  });
});
