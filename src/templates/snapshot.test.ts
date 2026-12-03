import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { MAINTENANCE_TEMPLATE, PULL_REQUEST_TEMPLATE } from "./catalog.shared";
import {
  claimPendingFactoryTemplate,
  loadFactoryTemplateSnapshot,
  loadPendingFactoryTemplate,
  writeFactoryTemplateSnapshot,
  writePendingFactoryTemplate,
} from "./snapshot.server";

const execFileAsync = promisify(execFile);

describe("Factory template snapshots", () => {
  test("restores a claimed pending template after a failed first start", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-template-claim-"));
    await execFileAsync("git", ["init", "-b", "main"], { cwd });

    const pending = await writePendingFactoryTemplate(cwd, MAINTENANCE_TEMPLATE);
    const failedStart = await claimPendingFactoryTemplate(cwd);
    expect(failedStart?.pinned).toEqual(pending);
    expect(await loadPendingFactoryTemplate(cwd)).toBeNull();

    await failedStart?.rollback();
    expect(await loadPendingFactoryTemplate(cwd)).toEqual(pending);

    const successfulStart = await claimPendingFactoryTemplate(cwd);
    await successfulStart?.commit();
    expect(await loadPendingFactoryTemplate(cwd)).toBeNull();
  });

  test("does not overwrite a newer prepared template while rolling back a failed start", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-template-claim-"));
    await execFileAsync("git", ["init", "-b", "main"], { cwd });

    await writePendingFactoryTemplate(cwd, MAINTENANCE_TEMPLATE);
    const failedStart = await claimPendingFactoryTemplate(cwd);
    const newer = await writePendingFactoryTemplate(cwd, PULL_REQUEST_TEMPLATE);

    await failedStart?.rollback();
    expect(await loadPendingFactoryTemplate(cwd)).toEqual(newer);
  });

  test("pins a selected workspace template and an immutable run snapshot", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-template-snapshot-"));
    await execFileAsync("git", ["init", "-b", "main"], { cwd });
    const gitCommonDir = path.join(cwd, ".git");

    const pending = await writePendingFactoryTemplate(cwd, MAINTENANCE_TEMPLATE);
    expect(await loadPendingFactoryTemplate(cwd)).toEqual(pending);

    const factoryId = "factory_123abc";
    const pinned = await writeFactoryTemplateSnapshot({
      gitCommonDir,
      factoryId,
      template: MAINTENANCE_TEMPLATE,
    });
    expect(await loadFactoryTemplateSnapshot({ gitCommonDir, factoryId })).toEqual(pinned);
    expect(pinned.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });
});
