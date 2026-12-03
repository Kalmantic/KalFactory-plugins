import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import { builderGraphPath } from "../builder/graph-io.server";
import { createFactoryService } from "../factory-service.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { factoryRoot } from "./git-common-dir.server";
import { FACTORY_RUN_METADATA_FILE, loadFactory } from "./local-fs.server";
import type { FactoryAssemblyV1 } from "../contracts.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<{ cwd: string; gitCommonDir: string }> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-ledger-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  const gitCommonDir = path.join(cwd, ".git");
  return { cwd, gitCommonDir };
}

const BINDINGS = [
  { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
];

async function validAssembly(): Promise<FactoryAssemblyV1> {
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  return softwareApplicationPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
}

async function startFactory(
  gitCommonDir: string,
  cwd: string,
  holderId = "process-a",
  workspaceId?: string,
) {
  const service = createFactoryService({ gitCommonDir, holderId, cwd });
  const snapshot = await service.start({
    goal: "Build an app that starts without crashing",
    cwd,
    workspaceId,
    packId: "software-application.v1",
    assembly: await validAssembly(),
    bindings: BINDINGS,
  });
  return { service, snapshot };
}

describe("Factory ledger", () => {
  test("a competing service cannot restore a Factory during initial publication", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    let announce!: (factoryId: string) => void;
    let release!: () => void;
    const entered = new Promise<string>((resolve) => {
      announce = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const creator = createFactoryService({
      gitCommonDir,
      holderId: "creator",
      cwd,
      afterInitialLease: async (factoryId) => {
        announce(factoryId);
        await ready;
      },
    });
    const starting = creator.start({
      goal: "Build an app",
      cwd,
      packId: "software-application.v1",
      assembly: await validAssembly(),
      bindings: BINDINGS,
    });
    const factoryId = await entered;
    const competitor = createFactoryService({ gitCommonDir, holderId: "competitor", cwd });
    await expect(competitor.snapshot(factoryId)).rejects.toMatchObject({
      code: "factory_transaction_busy",
    });
    release();
    expect((await starting).factoryId).toBe(factoryId);
    await creator.shutdown();
    expect((await competitor.snapshot(factoryId)).factoryId).toBe(factoryId);
    await competitor.shutdown();
  });
  test("create, snapshot, and reload recover the same state", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { snapshot } = await startFactory(gitCommonDir, cwd);
    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-reload", cwd });
    const restored = await reloaded.snapshot(snapshot.factoryId);
    expect(restored.factoryId).toBe(snapshot.factoryId);
    expect(restored.goal).toBe(snapshot.goal);
    expect(restored.revision).toBe(snapshot.revision);
    expect(restored.watch.tasks.length).toBeGreaterThan(0);
  });

  test("duplicate command is idempotent", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const command = {
      id: "cmd_accept",
      expectedRevision: snapshot.revision,
      kind: "accept_plan" as const,
    };
    const first = await service.command(snapshot.factoryId, command);
    const second = await service.command(snapshot.factoryId, command);
    expect({ ...second, workEstimate: null }).toEqual({ ...first, workEstimate: null });
    expect(second.workEstimate?.overallMinutes).toBe(first.workEstimate?.overallMinutes);
    expect((await service.ledger(snapshot.factoryId)).commandIds).toEqual([command.id]);
    expect(first.revision).toBe(snapshot.revision + 1);
  });

  test("concurrent duplicate commands append one accepted command", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const command = {
      id: "cmd_accept_concurrent",
      expectedRevision: snapshot.revision,
      kind: "accept_plan" as const,
    };

    const [first, second] = await Promise.all([
      service.command(snapshot.factoryId, command),
      service.command(snapshot.factoryId, command),
    ]);

    expect(first.revision).toBe(snapshot.revision + 1);
    expect(second.revision).toBe(snapshot.revision + 1);
    expect((await service.ledger(snapshot.factoryId)).commandIds).toEqual([command.id]);
  });

  test("an archived Factory ignores needs_attention until Restart", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const archived = await service.command(snapshot.factoryId, {
      id: "cmd_archive",
      expectedRevision: snapshot.revision,
      kind: "archive",
    });
    expect(archived.status).toBe("archived");
    const ignored = await service.updateStatus(
      snapshot.factoryId,
      "needs_attention",
      "dispatch_failed",
    );
    expect(ignored.status).toBe("archived");
    const ignoredRunning = await service.updateStatus(
      snapshot.factoryId,
      "running",
      "dispatch_accepted",
    );
    expect(ignoredRunning.status).toBe("archived");
    const restarted = await service.command(snapshot.factoryId, {
      id: "cmd_restart",
      expectedRevision: archived.revision,
      kind: "accept_plan",
    });
    expect(restarted.status).toBe("running");
  });

  test("persists an additive Builder graph, advances the revision, and restores it", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const initial = await service.builder({ factoryId: snapshot.factoryId });
    expect(initial.editable).toBe(true);
    expect(initial.state).not.toBeNull();
    const state = initial.state!;
    const saved = await service.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId: "builder_add_precedence",
      expectedRevision: snapshot.revision,
      planFingerprint: state.planFingerprint,
      customEdges: [{ from: state.nodes[0]!.id, to: state.nodes.at(-1)!.id }],
    });
    expect(saved.snapshot.revision).toBe(snapshot.revision + 1);
    expect(saved.state?.customEdges).toEqual([
      { from: state.nodes[0]!.id, to: state.nodes.at(-1)!.id },
    ]);
    const duplicate = await service.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId: "builder_add_precedence",
      expectedRevision: snapshot.revision,
      planFingerprint: state.planFingerprint,
      customEdges: [],
    });
    expect(duplicate.snapshot.revision).toBe(saved.snapshot.revision);
    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-builder-reload",
      cwd,
    });
    expect((await reloaded.builder({ factoryId: snapshot.factoryId })).state?.customEdges).toEqual(
      saved.state?.customEdges,
    );
  });

  test("stale revision is rejected", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    await expect(
      service.command(snapshot.factoryId, {
        id: "cmd_stale",
        expectedRevision: snapshot.revision - 1,
        kind: "accept_plan",
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });
  });

  test("Builder graph save is durable, idempotent, and locked after plan acceptance", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const initial = await service.builder({ factoryId: snapshot.factoryId });
    expect(initial.editable).toBe(true);
    expect(initial.state?.customEdges).toEqual([]);
    const from = initial.state?.nodes.find((node) => node.role === "discovery");
    const to = initial.state?.nodes.find((node) => node.role === "checking");
    expect(from).toBeDefined();
    expect(to).toBeDefined();
    const customEdges = [{ from: from?.id ?? "", to: to?.id ?? "" }];
    const commandId = "builder_durable";
    const saved = await service.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId,
      expectedRevision: initial.snapshot.revision,
      planFingerprint: initial.state?.planFingerprint ?? "",
      customEdges,
    });
    expect(saved.snapshot.revision).toBe(initial.snapshot.revision + 1);
    expect(saved.state?.customEdges).toEqual(customEdges);
    expect(saved.snapshot.watch.tasks.find((task) => task.id === to?.id)?.dependsOn).toContain(
      from?.id,
    );

    const duplicate = await service.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId,
      expectedRevision: initial.snapshot.revision,
      planFingerprint: initial.state?.planFingerprint ?? "",
      customEdges,
    });
    expect(duplicate.snapshot.revision).toBe(saved.snapshot.revision);

    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-builder-reload",
      cwd,
    });
    const restored = await reloaded.builder({ factoryId: snapshot.factoryId });
    expect(restored.state?.customEdges).toEqual(customEdges);
    await reloaded.command(snapshot.factoryId, {
      id: "cmd_accept_builder",
      expectedRevision: restored.snapshot.revision,
      kind: "accept_plan",
    });
    const locked = await reloaded.builder({ factoryId: snapshot.factoryId });
    expect(locked.editable).toBe(false);
    await expect(
      reloaded.saveBuilder({
        factoryId: snapshot.factoryId,
        commandId: "builder_too_late",
        expectedRevision: locked.snapshot.revision,
        planFingerprint: locked.state?.planFingerprint ?? "",
        customEdges: [],
      }),
    ).rejects.toMatchObject({ code: "not_editable" });
  });

  test("Builder rejects stale revisions and cyclic dependencies", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const initial = await service.builder({ factoryId: snapshot.factoryId });
    const first = initial.state?.nodes[0];
    const last = initial.state?.nodes.at(-1);
    expect(first).toBeDefined();
    expect(last).toBeDefined();

    await expect(
      service.saveBuilder({
        factoryId: snapshot.factoryId,
        commandId: "builder_stale",
        expectedRevision: initial.snapshot.revision - 1,
        planFingerprint: initial.state?.planFingerprint ?? "",
        customEdges: [],
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });

    await expect(
      service.saveBuilder({
        factoryId: snapshot.factoryId,
        commandId: "builder_cycle",
        expectedRevision: initial.snapshot.revision,
        planFingerprint: initial.state?.planFingerprint ?? "",
        customEdges: [{ from: last?.id ?? "", to: first?.id ?? "" }],
      }),
    ).rejects.toMatchObject({ code: "invalid_graph" });
  });

  test("Builder can replace a corrupt committed graph from the UI-safe state", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const initial = await service.builder({ factoryId: snapshot.factoryId });
    await service.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId: "builder_corrupt",
      expectedRevision: initial.snapshot.revision,
      planFingerprint: initial.state?.planFingerprint ?? "",
      customEdges: [],
    });
    const root = factoryRoot(gitCommonDir, snapshot.factoryId);
    await writeFile(builderGraphPath(root, "builder_corrupt"), "{broken\n");

    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-builder-repair",
      cwd,
    });
    const repair = await reloaded.builder({ factoryId: snapshot.factoryId });
    expect(repair.diagnostic?.code).toBe("builder_graph_corrupt");
    expect(repair.editable).toBe(true);
    expect(repair.state?.customEdges).toEqual([]);

    const fixed = await reloaded.saveBuilder({
      factoryId: snapshot.factoryId,
      commandId: "builder_repaired",
      expectedRevision: repair.snapshot.revision,
      planFingerprint: repair.state?.planFingerprint ?? "",
      customEdges: [],
    });
    expect(fixed.diagnostic).toBeNull();
    expect(fixed.snapshot.error).toBeNull();
  });

  test("split controller is epoch-fenced", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd, "process-a");
    const other = createFactoryService({ gitCommonDir, holderId: "process-b", cwd });
    await other.snapshot(snapshot.factoryId);
    await expect(
      service.command(snapshot.factoryId, {
        id: "cmd_fenced",
        expectedRevision: snapshot.revision,
        kind: "accept_plan",
      }),
    ).rejects.toMatchObject({ code: "epoch_fenced" });
    const fromB = await other.command(snapshot.factoryId, {
      id: "cmd_from_b",
      expectedRevision: snapshot.revision,
      kind: "accept_plan",
    });
    expect(fromB.revision).toBe(snapshot.revision + 1);
  });

  test("partial final journal record is truncated and prior state is recovered", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { snapshot } = await startFactory(gitCommonDir, cwd);
    const eventsPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "events.ndjson");
    await appendFile(eventsPath, '{"sequence":99,"factoryId":');
    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-trunc", cwd });
    const restored = await reloaded.snapshot(snapshot.factoryId);
    expect(restored.factoryId).toBe(snapshot.factoryId);
    expect(restored.goal).toBe(snapshot.goal);
  });

  test("corrupt middle event does not skip and requires a new linked Factory", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    await service.command(snapshot.factoryId, {
      id: "cmd_second",
      expectedRevision: snapshot.revision,
      kind: "accept_plan",
    });
    const eventsPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "events.ndjson");
    const raw = await readFile(eventsPath, "utf8");
    const lines = raw.trimEnd().split("\n");
    lines[0] = "{not-json";
    await writeFile(eventsPath, `${lines.join("\n")}\n`);
    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-corrupt", cwd });
    await expect(reloaded.snapshot(snapshot.factoryId)).rejects.toMatchObject({ code: "corrupt" });
    const preflight = await reloaded.preflight();
    expect(preflight.health).toBe("corrupt");
    expect(preflight.resume).toBe("new_linked");
  });

  test("a future snapshot schema version is incompatible, not corrupt, and cannot dispatch", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { snapshot } = await startFactory(gitCommonDir, cwd);
    const snapshotPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "snapshot.json");
    const original = await readFile(snapshotPath, "utf8");
    const parsed = JSON.parse(original) as Record<string, unknown>;
    const bytes = `${JSON.stringify({ ...parsed, schemaVersion: 3, extraFutureField: true })}\n`;
    await writeFile(snapshotPath, bytes);

    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-unsupported", cwd });
    await expect(reloaded.snapshot(snapshot.factoryId)).rejects.toMatchObject({
      code: "unsupported_pack",
    });
    const preflight = await reloaded.preflight();
    expect(preflight).toMatchObject({
      health: "unsupported_version",
      resume: "new_linked",
      damagedFactories: [
        { factoryId: snapshot.factoryId, health: "unsupported_version", ownership: "unknown" },
      ],
    });
    expect(await readFile(snapshotPath, "utf8")).toBe(bytes);
    expect((await loadFactory(gitCommonDir, snapshot.factoryId)).health).toBe(
      "unsupported_version",
    );
    expect(original).not.toBe(bytes);
  });

  test("workspace-scoped preflight of an incompatible bound ledger still offers a new run", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const workspaceId = "wks_unsupported";
    const { snapshot } = await startFactory(
      gitCommonDir,
      cwd,
      "process-bound-unsupported",
      workspaceId,
    );
    const snapshotPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "snapshot.json");
    const parsed = JSON.parse(await readFile(snapshotPath, "utf8")) as Record<string, unknown>;
    const bytes = `${JSON.stringify({ ...parsed, schemaVersion: 3 })}\n`;
    await writeFile(snapshotPath, bytes);

    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-unsupported-workspace",
      cwd,
    });
    const preflight = await reloaded.preflight(workspaceId, cwd);
    expect(preflight).toMatchObject({
      health: "unsupported_version",
      resume: "new_linked",
      factoryIds: [],
      damagedFactories: [
        { factoryId: snapshot.factoryId, health: "unsupported_version", ownership: "unknown" },
      ],
    });
    expect(await readFile(snapshotPath, "utf8")).toBe(bytes);
  });

  test("workspace-scoped preflight of a malformed bound ledger still offers a new run", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const workspaceId = "wks_corrupt";
    const { snapshot } = await startFactory(
      gitCommonDir,
      cwd,
      "process-bound-corrupt",
      workspaceId,
    );
    const snapshotPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "snapshot.json");
    const bytes = '{"schemaVersion":';
    await writeFile(snapshotPath, bytes);

    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-corrupt-workspace",
      cwd,
    });
    const preflight = await reloaded.preflight(workspaceId, cwd);
    expect(preflight).toMatchObject({
      health: "corrupt",
      resume: "new_linked",
      factoryIds: [],
      damagedFactories: [
        { factoryId: snapshot.factoryId, health: "corrupt", ownership: "unknown" },
      ],
    });
    expect(await readFile(snapshotPath, "utf8")).toBe(bytes);
  });

  test("preflight reports damaged history separately without moving or changing its evidence", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const corruptId = "factory_zz";
    const corruptRoot = factoryRoot(gitCommonDir, corruptId);
    await mkdir(corruptRoot, { recursive: true });
    await writeFile(path.join(corruptRoot, "events.ndjson"), "{not-json}\n");
    const evidencePath = path.join(corruptRoot, "captured-evidence.bin");
    const evidence = Buffer.from([0, 255, 12, 128, 42]);
    await writeFile(evidencePath, evidence);
    const directoriesBefore = await readdir(path.dirname(corruptRoot));

    const preflight = await service.preflight();

    expect(preflight).toMatchObject({ health: "corrupt", resume: "new_linked" });
    expect(preflight.factoryIds).toEqual([snapshot.factoryId]);
    expect(preflight.damagedFactories).toEqual([
      { factoryId: corruptId, health: "corrupt", ownership: "unknown" },
    ]);
    expect(preflight.quarantinePath).toBeNull();
    expect(await service.preflight()).toEqual(preflight);
    expect(await readdir(path.dirname(corruptRoot))).toEqual(directoriesBefore);
    await expect(readFile(path.join(corruptRoot, "events.ndjson"), "utf8")).resolves.toBe(
      "{not-json}\n",
    );
    await expect(readFile(evidencePath)).resolves.toEqual(evidence);
    expect((await service.snapshot(snapshot.factoryId)).revision).toBe(snapshot.revision);
  });

  test("preflight makes the latest usable run primary while retaining older saved runs", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const createdAt = [
      "2026-09-17T10:00:00.000Z",
      "2026-09-17T11:00:00.000Z",
      "2026-09-17T12:00:00.000Z",
    ];
    const service = createFactoryService({
      gitCommonDir,
      holderId: "process-saved-runs",
      cwd,
      now: () => {
        const next = createdAt.shift();
        if (!next) throw new Error("Unexpected Factory start");
        return next;
      },
    });
    const assembly = await validAssembly();
    const first = await service.start({
      goal: "Build the first saved app",
      cwd,
      workspaceId: "wks_saved_runs",
      packId: "software-application.v1",
      assembly,
      bindings: BINDINGS,
    });
    const archived = await service.command(first.factoryId, {
      id: "archive-first-run",
      expectedRevision: first.revision,
      kind: "archive",
    });
    const olderLive = await service.start({
      goal: "Build the second saved app",
      cwd,
      workspaceId: "wks_saved_runs",
      packId: "software-application.v1",
      assembly,
      bindings: BINDINGS,
    });
    const latestLive = await service.updateStatus(
      olderLive.factoryId,
      "needs_attention",
      "saved_run_attention",
    );
    const newestButLowerRevision = await service.start({
      goal: "Build the third saved app",
      cwd,
      workspaceId: "wks_saved_runs",
      packId: "software-application.v1",
      assembly,
      bindings: BINDINGS,
    });
    const olderRoot = factoryRoot(gitCommonDir, latestLive.factoryId);
    const olderSnapshotBefore = await readFile(path.join(olderRoot, "snapshot.json"));
    const olderLeaseBefore = await readFile(path.join(olderRoot, "lease.json"));

    const preflight = await service.preflight("wks_saved_runs", cwd);

    expect(preflight.factoryIds).toEqual([
      newestButLowerRevision.factoryId,
      latestLive.factoryId,
      archived.factoryId,
    ]);
    expect(preflight.primaryFactoryId).toBe(newestButLowerRevision.factoryId);
    expect(preflight.savedRuns).toEqual([
      {
        factoryId: newestButLowerRevision.factoryId,
        status: "forming",
        goal: "Build the third saved app",
        revision: newestButLowerRevision.revision,
        createdAt: "2026-09-17T12:00:00.000Z",
        chronology: "recorded",
      },
      {
        factoryId: latestLive.factoryId,
        status: "needs_attention",
        goal: "Build the second saved app",
        revision: latestLive.revision,
        createdAt: "2026-09-17T11:00:00.000Z",
        chronology: "recorded",
      },
      {
        factoryId: archived.factoryId,
        status: "archived",
        goal: "Build the first saved app",
        revision: archived.revision,
        createdAt: "2026-09-17T10:00:00.000Z",
        chronology: "recorded",
      },
    ]);
    expect(preflight.cleanupCandidateIds).toEqual([archived.factoryId]);
    expect(await readFile(path.join(olderRoot, "snapshot.json"))).toEqual(olderSnapshotBefore);
    expect(await readFile(path.join(olderRoot, "lease.json"))).toEqual(olderLeaseBefore);
    await expect(service.snapshot(archived.factoryId)).resolves.toMatchObject({
      goal: "Build the first saved app",
      status: "archived",
    });
    await expect(
      service.cleanupSavedRuns({
        workspaceId: "wks_saved_runs",
        cwd,
        runs: [
          {
            factoryId: archived.factoryId,
            expectedRevision: archived.revision - 1,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });

    const [receipt] = await service.cleanupSavedRuns({
      workspaceId: "wks_saved_runs",
      cwd,
      runs: [{ factoryId: archived.factoryId, expectedRevision: archived.revision }],
    });
    expect(receipt).toMatchObject({
      factoryId: archived.factoryId,
      reason: "saved_run_cleanup",
      workspaceId: "wks_saved_runs",
      revision: archived.revision,
      status: "archived",
      goal: "Build the first saved app",
    });
    const afterCleanup = await service.preflight("wks_saved_runs", cwd);
    expect(afterCleanup.factoryIds).toEqual([
      newestButLowerRevision.factoryId,
      latestLive.factoryId,
    ]);
    expect(afterCleanup.quarantinedRuns).toEqual([receipt]);
    await expect(
      service.restoreSavedRun({
        workspaceId: "wks_other",
        quarantineId: receipt!.quarantineId,
        expectedRevision: archived.revision,
      }),
    ).rejects.toMatchObject({ code: "saved_run_restore_unavailable" });
    await expect(
      service.restoreSavedRun({
        workspaceId: "wks_saved_runs",
        quarantineId: receipt!.quarantineId,
        expectedRevision: archived.revision - 1,
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });
    await service.restoreSavedRun({
      workspaceId: "wks_saved_runs",
      quarantineId: receipt!.quarantineId,
      expectedRevision: archived.revision,
    });
    expect((await service.preflight("wks_saved_runs", cwd)).factoryIds).toEqual([
      newestButLowerRevision.factoryId,
      latestLive.factoryId,
      archived.factoryId,
    ]);
    await expect(
      service.cleanupSavedRuns({
        workspaceId: "wks_saved_runs",
        cwd,
        runs: [
          { factoryId: archived.factoryId, expectedRevision: archived.revision },
          { factoryId: latestLive.factoryId, expectedRevision: latestLive.revision },
        ],
      }),
    ).rejects.toMatchObject({ code: "saved_run_not_cleanup_candidate" });
    await expect(service.snapshot(archived.factoryId)).resolves.toMatchObject({
      status: "archived",
    });
  });

  test("saved-run cleanup refuses the primary run and a run retained as provenance", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot: parent } = await startFactory(gitCommonDir, cwd);
    await service.bindExecutionWorkspace(parent.factoryId, "wks_provenance");
    const archivedParent = await service.command(parent.factoryId, {
      id: "archive-parent",
      expectedRevision: parent.revision,
      kind: "archive",
    });
    const child = await service.startLinked(archivedParent.factoryId);

    expect((await service.preflight("wks_provenance", cwd)).cleanupCandidateIds).toBeUndefined();
    await expect(
      service.cleanupSavedRuns({
        workspaceId: "wks_provenance",
        cwd,
        runs: [
          {
            factoryId: archivedParent.factoryId,
            expectedRevision: archivedParent.revision,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "saved_run_not_cleanup_candidate" });
    await expect(service.snapshot(archivedParent.factoryId)).resolves.toMatchObject({
      status: "archived",
    });
    await expect(service.snapshot(child.factoryId)).resolves.toMatchObject({
      linkedFromFactoryId: archivedParent.factoryId,
    });
  });

  test("legacy runs without chronology metadata remain readable without write-on-read", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const root = factoryRoot(gitCommonDir, snapshot.factoryId);
    await unlink(path.join(root, FACTORY_RUN_METADATA_FILE));
    const snapshotBefore = await readFile(path.join(root, "snapshot.json"));
    const leaseBefore = await readFile(path.join(root, "lease.json"));

    const preflight = await service.preflight();

    expect(preflight.primaryFactoryId).toBe(snapshot.factoryId);
    expect(preflight.savedRuns).toEqual([
      {
        factoryId: snapshot.factoryId,
        status: snapshot.status,
        goal: snapshot.goal,
        revision: snapshot.revision,
        createdAt: null,
        chronology: "legacy_unknown",
      },
    ]);
    expect(await readFile(path.join(root, "snapshot.json"))).toEqual(snapshotBefore);
    expect(await readFile(path.join(root, "lease.json"))).toEqual(leaseBefore);
  });

  test("missing config is absent and does not start work", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const service = createFactoryService({ gitCommonDir, holderId: "process-missing", cwd });
    const preflight = await service.preflight();
    expect(preflight).toMatchObject({ health: "absent", resume: "none", factoryIds: [] });
  });

  test("startLinked inherits goal and decisions without receipts or the parent id", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    const parentRoot = factoryRoot(gitCommonDir, snapshot.factoryId);
    await writeFile(path.join(parentRoot, "decisions", "choice.json"), '{"id":"audience"}\n');
    await writeFile(path.join(parentRoot, "receipts", "old.json"), '{"verified":true}\n');
    const linked = await service.startLinked(snapshot.factoryId);
    expect(linked.factoryId).not.toBe(snapshot.factoryId);
    expect(linked.linkedFromFactoryId).toBe(snapshot.factoryId);
    expect(linked.goal).toBe(snapshot.goal);
    expect(linked.status).toBe("forming");
    const copied = await readFile(
      path.join(factoryRoot(gitCommonDir, linked.factoryId), "decisions", "choice.json"),
      "utf8",
    );
    expect(copied).toBe('{"id":"audience"}\n');
    await expect(
      readFile(
        path.join(factoryRoot(gitCommonDir, linked.factoryId), "receipts", "old.json"),
        "utf8",
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("unsupported pack is rejected before persistence", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const service = createFactoryService({ gitCommonDir, holderId: "process-pack", cwd });
    await expect(
      service.start({
        goal: "nope",
        cwd,
        packId: "unknown.v1",
        assembly: await validAssembly(),
        bindings: BINDINGS,
      }),
    ).rejects.toMatchObject({ code: "unsupported_pack" });
    expect((await service.preflight()).health).toBe("absent");
  });

  test("incomplete assembly is rejected before persistence", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const service = createFactoryService({ gitCommonDir, holderId: "process-assembly", cwd });
    const assembly = await validAssembly();
    const incomplete = { ...assembly, limits: undefined };
    await expect(
      service.start({
        goal: "nope",
        cwd,
        packId: "software-application.v1",
        assembly: incomplete as unknown as FactoryAssemblyV1,
        bindings: BINDINGS,
      }),
    ).rejects.toMatchObject({ code: "incomplete_assembly" });
  });

  test("concurrent status and shutdown keep a readable snapshot and unique sequences", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { service, snapshot } = await startFactory(gitCommonDir, cwd);
    await Promise.allSettled([
      service.updateStatus(snapshot.factoryId, "needs_attention", "station_failed"),
      service.shutdown(),
    ]);
    const root = factoryRoot(gitCommonDir, snapshot.factoryId);
    const raw = await readFile(path.join(root, "snapshot.json"), "utf8");
    expect(() => JSON.parse(raw.split("\n")[0] ?? "")).not.toThrow();
    const events = (await readFile(path.join(root, "events.ndjson"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { sequence: number });
    const sequences = events.map((event) => event.sequence);
    expect(new Set(sequences).size).toBe(sequences.length);
    const reloaded = createFactoryService({
      gitCommonDir,
      holderId: "process-after-shutdown",
      cwd,
    });
    const restored = await reloaded.snapshot(snapshot.factoryId);
    expect(restored.factoryId).toBe(snapshot.factoryId);
  });

  test("snapshot load ignores trailing leftover bytes after the first line", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const { snapshot } = await startFactory(gitCommonDir, cwd);
    const snapshotPath = path.join(factoryRoot(gitCommonDir, snapshot.factoryId), "snapshot.json");
    const raw = await readFile(snapshotPath, "utf8");
    await writeFile(snapshotPath, `${raw.trimEnd()}\n_only"}\n`);
    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-trailing", cwd });
    const restored = await reloaded.snapshot(snapshot.factoryId);
    expect(restored.factoryId).toBe(snapshot.factoryId);
    expect(restored.goal).toBe(snapshot.goal);
  });
});
