import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { createFactoryService } from "./factory-service.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { loadFactory } from "./recovery/local-fs.server";

const exec = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-workspace-isolation-"));
  roots.push(cwd);
  await exec("git", ["init"], { cwd });
  const gitCommonDir = path.join(cwd, ".git");
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const bindings = [
    { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
    { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  ];
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: bindings[0].provider,
    documentationProvider: bindings[0].provider,
    providerPool: bindings.map((item) => item.provider),
    resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({ cwd, gitCommonDir, holderId: "fixture" });
  const selected = await service.start({
    cwd,
    workspaceId: "wks_selected",
    goal: "Selected workspace Factory",
    packId: pack.pack.id,
    assembly,
    bindings,
  });
  const other = await service.start({
    cwd,
    workspaceId: "wks_other",
    goal: "Other workspace Factory",
    packId: pack.pack.id,
    assembly,
    bindings,
  });
  await service.command(other.factoryId, {
    id: "start-other",
    kind: "accept_plan",
    expectedRevision: other.revision,
  });
  const legacy = await service.start({
    cwd,
    goal: "Legacy unbound Factory",
    packId: pack.pack.id,
    assembly,
    bindings,
  });
  await service.shutdown();
  return { cwd, gitCommonDir, selected, other, legacy };
}

function host(
  cwd: string,
  createAgent = vi.fn(),
  refresh: () => Promise<{ workspaceDirectory?: string } | null> = async () => ({
    workspaceDirectory: cwd,
  }),
) {
  return {
    workspaces: {
      ref() {
        return { refresh };
      },
    },
    agents: {
      create: createAgent,
      async list() {
        return { entries: [] };
      },
      ref() {
        throw new Error("not used");
      },
    },
  } as unknown as openKalsApi;
}

describe("Factory workspace isolation", () => {
  test("preflight exposes only exact bindings and summarizes legacy runs without presenting others", async () => {
    const { cwd, selected, other, legacy } = await fixture();
    const createAgent = vi.fn();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(
      host(cwd, createAgent),
    );
    try {
      const preflight = await runtime.preflight({ cwd, workspaceId: "wks_selected" });
      expect(preflight.factoryIds).toEqual([selected.factoryId]);
      expect(preflight.unboundFactories).toEqual([
        {
          factoryId: legacy.factoryId,
          status: legacy.status,
          goal: legacy.goal,
          revision: legacy.revision,
        },
      ]);
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: other.factoryId,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: legacy.factoryId,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_unbound" });
      expect(createAgent).not.toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  });

  test("saved-run cleanup is scoped to the selected workspace", async () => {
    const { cwd, gitCommonDir } = await fixture();
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const bindings = [
      { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
      { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
    ];
    const service = createFactoryService({ cwd, gitCommonDir, holderId: "cleanup-fixture" });
    const oldRun = await service.start({
      cwd,
      workspaceId: "wks_selected",
      goal: "Older stopped run",
      packId: pack.pack.id,
      assembly: softwarePrPreset({
        packDigest: pack.digest,
        defaultMakerProvider: bindings[0].provider,
        documentationProvider: bindings[0].provider,
        providerPool: bindings.map((item) => item.provider),
        resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      bindings,
    });
    const archivedOldRun = await service.command(oldRun.factoryId, {
      id: "archive-old-selected-run",
      kind: "archive",
      expectedRevision: oldRun.revision,
    });
    await service.shutdown();

    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(host(cwd));
    try {
      await expect(
        runtime.cleanupSavedRuns({
          cwd,
          workspaceId: "wks_other",
          runs: [
            {
              factoryId: oldRun.factoryId,
              expectedRevision: archivedOldRun.revision,
            },
          ],
        }),
      ).rejects.toMatchObject({ code: "saved_run_not_cleanup_candidate" });
      const [receipt] = await runtime.cleanupSavedRuns({
        cwd,
        workspaceId: "wks_selected",
        runs: [
          {
            factoryId: oldRun.factoryId,
            expectedRevision: archivedOldRun.revision,
          },
        ],
      });
      expect(receipt).toMatchObject({
        factoryId: oldRun.factoryId,
        reason: "saved_run_cleanup",
      });
      const preserved = await runtime.preflight({ cwd, workspaceId: "wks_selected" });
      expect(preserved.factoryIds).not.toContain(oldRun.factoryId);
      expect(preserved.quarantinedRuns).toEqual([receipt]);
      await runtime.restoreSavedRun({
        cwd,
        workspaceId: "wks_selected",
        quarantineId: receipt!.quarantineId,
        expectedRevision: archivedOldRun.revision,
      });
      expect((await runtime.preflight({ cwd, workspaceId: "wks_selected" })).factoryIds).toContain(
        oldRun.factoryId,
      );
    } finally {
      await runtime.shutdown();
    }
  });

  test("legacy adoption is explicit, revision-fenced, and idempotent for the same workspace", async () => {
    const { cwd, legacy } = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(host(cwd));
    try {
      await expect(
        runtime.adoptWorkspace({
          cwd,
          workspaceId: "wks_selected",
          factoryId: legacy.factoryId,
          expectedRevision: legacy.revision - 1,
        }),
      ).rejects.toMatchObject({ code: "stale_revision" });

      const adopted = await runtime.adoptWorkspace({
        cwd,
        workspaceId: "wks_selected",
        factoryId: legacy.factoryId,
        expectedRevision: legacy.revision,
      });
      expect(adopted.factoryId).toBe(legacy.factoryId);
      expect(adopted.revision).toBe(legacy.revision);

      await expect(
        runtime.adoptWorkspace({
          cwd,
          workspaceId: "wks_selected",
          factoryId: legacy.factoryId,
          expectedRevision: legacy.revision - 1,
        }),
      ).resolves.toMatchObject({ factoryId: legacy.factoryId });
      await expect(
        runtime.adoptWorkspace({
          cwd,
          workspaceId: "wks_other",
          factoryId: legacy.factoryId,
          expectedRevision: legacy.revision,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });
    } finally {
      await runtime.shutdown();
    }
  });

  test("reports unidentified damaged history without poisoning an exact workspace or repairing it", async () => {
    const { cwd, selected } = await fixture();
    const gitCommonDir = path.join(cwd, ".git");
    const incompleteId = "factory_111111111111";
    const incompleteRoot = path.join(gitCommonDir, "openkals", "factories", incompleteId);
    await mkdir(incompleteRoot, { recursive: true });
    const truncated = '{"schemaVersion":1';
    await writeFile(path.join(incompleteRoot, "events.ndjson"), truncated);
    const malformedLeaseId = "factory_222222222222";
    const malformedLeaseRoot = path.join(gitCommonDir, "openkals", "factories", malformedLeaseId);
    await mkdir(malformedLeaseRoot, { recursive: true });
    await writeFile(path.join(malformedLeaseRoot, "lease.json"), "{bad");
    const missingLedgerId = "factory_333333333333";
    await mkdir(path.join(gitCommonDir, "openkals", "factories", missingLedgerId), {
      recursive: true,
    });

    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(host(cwd));
    try {
      const preflight = await runtime.preflight({ cwd, workspaceId: "wks_selected" });
      expect(preflight).toMatchObject({
        health: "valid",
        resume: "exact",
        factoryIds: [selected.factoryId],
      });
      expect(preflight.damagedFactories).toEqual(
        expect.arrayContaining([
          { factoryId: incompleteId, health: "incomplete", ownership: "unknown" },
          { factoryId: malformedLeaseId, health: "corrupt", ownership: "unknown" },
          { factoryId: missingLedgerId, health: "incomplete", ownership: "unknown" },
        ]),
      );
      expect(await readFile(path.join(incompleteRoot, "events.ndjson"), "utf8")).toBe(truncated);
      expect(await readFile(path.join(malformedLeaseRoot, "lease.json"), "utf8")).toBe("{bad");
    } finally {
      await runtime.shutdown();
    }
  });

  test("bound UI operations require their exact workspace and never adopt legacy history", async () => {
    const { cwd, selected, legacy } = await fixture();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost(host(cwd));
    try {
      await expect(runtime.snapshot({ cwd, factoryId: selected.factoryId })).rejects.toMatchObject({
        code: "execution_workspace_required",
      });
      await expect(runtime.builder({ cwd, factoryId: selected.factoryId })).rejects.toMatchObject({
        code: "execution_workspace_required",
      });
      await expect(runtime.seats({ cwd, factoryId: selected.factoryId })).rejects.toMatchObject({
        code: "execution_workspace_required",
      });
      await expect(runtime.run({ cwd, factoryId: selected.factoryId })).rejects.toMatchObject({
        code: "execution_workspace_required",
      });
      await expect(
        runtime.command({
          cwd,
          factoryId: selected.factoryId,
          command: {
            id: "must-not-archive-without-workspace",
            kind: "archive",
            expectedRevision: selected.revision,
          },
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_required" });
      await expect(
        runtime.stationControls({
          cwd,
          workspaceId: "wks_selected",
          factoryId: legacy.factoryId,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_unbound" });
      expect(
        (await loadFactory(path.join(cwd, ".git"), legacy.factoryId)).snapshot
          ?.executionWorkspaceId,
      ).toBeNull();
    } finally {
      await runtime.shutdown();
    }
  });

  test("snapshot keeps the overlay when the host workspace list throws", async () => {
    const { cwd, selected } = await fixture();
    const bindLines: string[] = [];
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      logBind: (line) => bindLines.push(line),
    }).withHost(
      host(cwd, vi.fn(), async () => {
        throw new Error("workspaces.list timed out");
      }),
    );
    try {
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
        }),
      ).resolves.toMatchObject({ factoryId: selected.factoryId });
      await expect(
        runtime.command({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
          command: {
            id: "archive-through-list-miss",
            kind: "archive",
            expectedRevision: selected.revision,
          },
        }),
      ).resolves.toMatchObject({
        factoryId: selected.factoryId,
        status: "archived",
      });
      expect(bindLines.some((line) => line.includes('"kind":"lookup_skipped"'))).toBe(true);
      expect(bindLines.some((line) => line.includes('"op":"snapshot"'))).toBe(true);
      expect(bindLines.some((line) => line.includes('"kind":"lookup_failed"'))).toBe(false);
      expect(bindLines.some((line) => line.includes('"op":"command"'))).toBe(true);
      expect(bindLines.join("\n")).not.toContain(cwd);
    } finally {
      await runtime.shutdown();
    }
  });

  test("snapshot keeps the overlay when the host workspace list has no directory", async () => {
    const { cwd, selected } = await fixture();
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      logBind: () => {},
    }).withHost(host(cwd, vi.fn(), async () => null));
    try {
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
        }),
      ).resolves.toMatchObject({ factoryId: selected.factoryId });
      await expect(runtime.preflight({ cwd, workspaceId: "wks_selected" })).resolves.toMatchObject({
        factoryIds: [selected.factoryId],
      });
    } finally {
      await runtime.shutdown();
    }
  });

  test("snapshot fails when the Factory project directory is gone", async () => {
    const { cwd, selected } = await fixture();
    const bindLines: string[] = [];
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      logBind: (line) => bindLines.push(line),
    }).withHost(host(cwd));
    try {
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
        }),
      ).resolves.toMatchObject({ factoryId: selected.factoryId });
      await rm(cwd, { recursive: true, force: true });
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
        }),
      ).rejects.toMatchObject({
        code: "execution_workspace_missing",
        message: "The selected openKals workspace directory is no longer available",
      });
      expect(bindLines.some((line) => line.includes('"kind":"directory_gone"'))).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });

  test("snapshot still rejects when the listed workspace points at a different folder", async () => {
    const { cwd, selected } = await fixture();
    const other = await mkdtemp(path.join(tmpdir(), "factory-workspace-other-"));
    roots.push(other);
    const bindLines: string[] = [];
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      logBind: (line) => bindLines.push(line),
    }).withHost(host(cwd, vi.fn(), async () => ({ workspaceDirectory: other })));
    try {
      await expect(
        runtime.snapshot({
          cwd,
          workspaceId: "wks_selected",
          factoryId: selected.factoryId,
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });
      expect(bindLines.some((line) => line.includes('"kind":"mismatch"'))).toBe(true);
      expect(bindLines.join("\n")).not.toContain(other);
    } finally {
      await runtime.shutdown();
    }
  });
});
