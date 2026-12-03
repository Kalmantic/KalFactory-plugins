import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { appMakerCheckerPreset } from "./assemblies/presets.shared";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("Simple app verification upgrade policy", () => {
  test("rejects the legacy upgrade in every status before consuming its command or revision", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-upgrade-policy-"));
    directories.push(cwd);
    // The Factory transaction lock lives in the repository's git common dir.
    await execFileAsync("git", ["init"], { cwd });
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const bindings = [
      {
        provider: "codex/gpt-5.4" as const,
        independenceClass: "openai-codex",
        healthy: true,
      },
      {
        provider: "claude/opus" as const,
        independenceClass: "anthropic-claude",
        healthy: true,
      },
    ];
    const assembly = appMakerCheckerPreset({
      packDigest: pack.digest,
      defaultMakerProvider: bindings[0].provider,
      documentationProvider: bindings[0].provider,
      providerPool: bindings.map((binding) => binding.provider),
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    const service = createFactoryService({
      cwd,
      gitCommonDir: path.join(cwd, ".git"),
      holderId: "upgrade-policy",
    });
    const started = await service.start({
      cwd,
      goal: "Build a small app",
      packId: pack.pack.id,
      assembly,
      bindings,
    });
    expect(started.status).toBe("forming");
    const beforeForming = await service.ledger(started.factoryId);
    await expect(
      service.command(started.factoryId, {
        id: "legacy-upgrade-forming",
        expectedRevision: started.revision + 100,
        kind: "upgrade_verification",
      }),
    ).rejects.toMatchObject({ code: "trusted_verification_required" });
    expect(await service.ledger(started.factoryId)).toEqual(beforeForming);

    const delivered = await service.updateStatus(
      started.factoryId,
      "delivered_single_path",
      "fixture_delivery",
    );
    expect(delivered.legacyUpgradeVerificationAvailable).toBe(false);
    const before = await service.ledger(delivered.factoryId);

    await expect(
      service.command(delivered.factoryId, {
        id: "legacy-upgrade",
        expectedRevision: delivered.revision,
        kind: "upgrade_verification",
      }),
    ).rejects.toMatchObject({ code: "trusted_verification_required" });
    expect(await service.ledger(delivered.factoryId)).toEqual(before);
    expect((await service.ledger(delivered.factoryId)).commandIds).not.toContain("legacy-upgrade");
    expect((await service.ledger(delivered.factoryId)).commandIds).not.toContain(
      "legacy-upgrade-forming",
    );
    await service.shutdown();
  });
});
