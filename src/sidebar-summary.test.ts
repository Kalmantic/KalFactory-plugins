import { execFile } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "./assemblies/presets.shared";
import { createFactoryService } from "./factory-service.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "./harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { floorOverlayRelative } from "./projections/floor-overlay.shared";
import { factoryRoot } from "./recovery/git-common-dir.server";
import { loadFactory, writeSnapshotAtomic } from "./recovery/local-fs.server";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_GENERATION,
  FACTORY_LABEL_ROLE,
  FACTORY_LABEL_STATION_ID,
} from "./recovery/ledger-state.shared";
import { handleFactorySidebarSummary, readFactorySidebarSummary } from "./sidebar-summary.server";
import type { SidebarWorkerAgent } from "./sidebar-worker-status.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function repository(): Promise<{ cwd: string; gitCommonDir: string }> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-sidebar-summary-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  return { cwd, gitCommonDir: path.join(cwd, ".git") };
}

async function savedFactory(cwd: string, gitCommonDir: string, workspaceId: string) {
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const assembly = softwareApplicationPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const service = createFactoryService({ gitCommonDir, holderId: "sidebar-test", cwd });
  return service.start({
    goal: "Build a test application",
    cwd,
    workspaceId,
    packId: "software-application.v1",
    assembly,
    bindings: [
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
    ],
  });
}

async function runningFactory(cwd: string, gitCommonDir: string, workspaceId: string) {
  const run = await savedFactory(cwd, gitCommonDir, workspaceId);
  const loaded = await loadFactory(gitCommonDir, run.factoryId);
  await writeSnapshotAtomic(factoryRoot(gitCommonDir, run.factoryId), {
    ...loaded.snapshot!,
    status: "running",
    plan: {
      revision: 1,
      resolvedAssurance: "single_path",
      stations: [
        {
          stationId: "station_implementation",
          role: "implementation",
          name: "Implementation",
          skillId: "implementation",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          authority: "write",
          parallelizable: true,
          reviewsOutput: null,
        },
        {
          stationId: "station_checking",
          role: "checking",
          name: "Product check",
          skillId: "checking",
          provider: "claude/opus",
          independenceClass: "anthropic-claude",
          providerPin: "preferred",
          authority: "verify",
          parallelizable: true,
          reviewsOutput: null,
        },
      ],
    },
  });
  return run;
}

function listedWorker(
  factoryId: string,
  agentId: string,
  stationId: string,
  generation: string,
  workspaceId: string,
  attentionReason: "permission" | null = "permission",
): SidebarWorkerAgent {
  return {
    id: agentId,
    workspaceId,
    archivedAt: null,
    attentionReason,
    pendingPermissions: [],
    labels: {
      [FACTORY_LABEL_FACTORY_ID]: factoryId,
      [FACTORY_LABEL_STATION_ID]: stationId,
      [FACTORY_LABEL_GENERATION]: generation,
      [FACTORY_LABEL_ROLE]: "implementation",
    },
  } as unknown as SidebarWorkerAgent;
}

describe("saved Factory sidebar summary", () => {
  test("a running Factory exposes the exact permission-waiting station agents", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const implementation = listedWorker(
      run.factoryId,
      "agent_implementation",
      "station_implementation",
      "2",
      "workspace_running",
    );
    const checking = listedWorker(
      run.factoryId,
      "agent_checking",
      "station_checking",
      "1",
      "workspace_running",
    );
    Reflect.set(checking, "pendingPermissions", [{}]);
    checking.attentionReason = null;
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_running", workspaceDirectory: repo.cwd }],
      undefined,
      undefined,
      undefined,
      async () => [implementation, checking],
    );
    expect(result.coverage, JSON.stringify(result.errors)).toBe("complete");
    expect(result.rows[0]).toMatchObject({
      status: "running",
      attentionAgents: [
        {
          agentId: "agent_checking",
          stationId: "station_checking",
          stationLabel: "Product check",
        },
        {
          agentId: "agent_implementation",
          stationId: "station_implementation",
          stationLabel: "Implementation",
        },
      ],
    });
  });

  test("old generations, another Factory, another workspace, and archived agents cannot become targets", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const stale = listedWorker(
      run.factoryId,
      "agent_stale",
      "station_implementation",
      "1",
      "workspace_running",
    );
    const current = listedWorker(
      run.factoryId,
      "agent_current",
      "station_implementation",
      "2",
      "workspace_running",
      null,
    );
    const otherFactory = listedWorker(
      "factory_elsewhere",
      "agent_other_factory",
      "station_checking",
      "1",
      "workspace_running",
    );
    const otherWorkspace = listedWorker(
      run.factoryId,
      "agent_other_workspace",
      "station_checking",
      "2",
      "workspace_elsewhere",
    );
    const archived = listedWorker(
      run.factoryId,
      "agent_archived",
      "station_checking",
      "3",
      "workspace_running",
    );
    archived.archivedAt = new Date().toISOString();
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_running", workspaceDirectory: repo.cwd }],
      undefined,
      undefined,
      undefined,
      async () => [stale, current, otherFactory, otherWorkspace, archived],
    );
    expect(result.coverage, JSON.stringify(result.errors)).toBe("complete");
    expect(result.rows[0]?.attentionAgents).toEqual([]);
  });

  test("an archived newer generation prevents an older permission wait from opening", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const stalePermission = listedWorker(
      run.factoryId,
      "agent_generation_one",
      "station_implementation",
      "1",
      "workspace_running",
    );
    const newerArchived = listedWorker(
      run.factoryId,
      "agent_generation_two",
      "station_implementation",
      "2",
      "workspace_running",
      null,
    );
    newerArchived.archivedAt = new Date().toISOString();
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_running", workspaceDirectory: repo.cwd }],
      undefined,
      undefined,
      undefined,
      async () => [stalePermission, newerArchived],
    );
    expect(result.coverage, JSON.stringify(result.errors)).toBe("complete");
    expect(result.rows[0]?.attentionAgents).toEqual([]);
  });

  test("an archived and a live permission agent at the same latest generation are ambiguous", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const livePermission = listedWorker(
      run.factoryId,
      "agent_live",
      "station_implementation",
      "2",
      "workspace_running",
    );
    const archivedPeer = listedWorker(
      run.factoryId,
      "agent_archived_peer",
      "station_implementation",
      "2",
      "workspace_running",
      null,
    );
    archivedPeer.archivedAt = new Date().toISOString();
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_running", workspaceDirectory: repo.cwd }],
      undefined,
      undefined,
      undefined,
      async () => [livePermission, archivedPeer],
    );
    expect(result.coverage).toBe("partial");
    expect(result.rows[0]?.attentionAgents).toEqual([]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "agent_attention_unavailable" }),
    );
  });

  test("invalid and ambiguous agent identities never promise direct navigation", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const first = listedWorker(
      run.factoryId,
      "agent_one",
      "station_implementation",
      "2",
      "workspace_running",
    );
    const duplicate = listedWorker(
      run.factoryId,
      "agent_two",
      "station_implementation",
      "2",
      "workspace_running",
    );
    const invalid = listedWorker(
      run.factoryId,
      "agent_invalid",
      "station_checking",
      "02",
      "workspace_running",
    );
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_running", workspaceDirectory: repo.cwd }],
      undefined,
      undefined,
      undefined,
      async () => [first, duplicate, invalid],
    );
    expect(result.coverage).toBe("partial");
    expect(result.rows[0]?.attentionAgents).toEqual([]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "agent_attention_unavailable" }),
    );
  });

  test("incomplete agent observation is partial, and a terminal Factory ignores leftover waits", async () => {
    const repo = await repository();
    const run = await runningFactory(repo.cwd, repo.gitCommonDir, "workspace_running");
    const workspaces = [{ id: "workspace_running", workspaceDirectory: repo.cwd }];
    const incomplete = await readFactorySidebarSummary(
      workspaces,
      undefined,
      undefined,
      undefined,
      async () => null,
    );
    expect(incomplete.coverage).toBe("partial");
    expect(incomplete.rows[0]?.attentionAgents).toEqual([]);
    expect(incomplete.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "agent_attention_unavailable" }),
    );

    const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(factoryRoot(repo.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      status: "verified",
    });
    let agentReads = 0;
    const terminal = await readFactorySidebarSummary(
      workspaces,
      undefined,
      undefined,
      undefined,
      async () => {
        agentReads += 1;
        return [
          listedWorker(
            run.factoryId,
            "agent_leftover",
            "station_implementation",
            "2",
            "workspace_running",
          ),
        ];
      },
    );
    expect(agentReads).toBe(0);
    expect(terminal.rows[0]?.attentionAgents).toEqual([]);
  });

  test("reports persisted live and verified states without inventing activity time", async () => {
    const live = await repository();
    const verified = await repository();
    const liveRun = await savedFactory(live.cwd, live.gitCommonDir, "workspace_live");
    const verifiedRun = await savedFactory(
      verified.cwd,
      verified.gitCommonDir,
      "workspace_verified",
    );
    const loaded = await loadFactory(verified.gitCommonDir, verifiedRun.factoryId);
    expect(loaded.snapshot).not.toBeNull();
    await writeSnapshotAtomic(factoryRoot(verified.gitCommonDir, verifiedRun.factoryId), {
      ...loaded.snapshot!,
      status: "verified",
    });

    const result = await readFactorySidebarSummary([
      { id: "workspace_live", workspaceDirectory: live.cwd },
      { id: "workspace_verified", workspaceDirectory: verified.cwd },
    ]);
    expect(result.coverage, JSON.stringify(result.errors)).toBe("complete");
    expect(result.rows).toHaveLength(2);
    expect(result.rows.find((row) => row.factoryId === liveRun.factoryId)).toMatchObject({
      workspaceId: "workspace_live",
      status: liveRun.status,
      mode: "greenfield_product",
      revision: liveRun.revision,
      engineAttached: false,
      occupiesSlot: false,
      lastActivityAt: null,
    });
    expect(result.rows.find((row) => row.factoryId === verifiedRun.factoryId)).toMatchObject({
      workspaceId: "workspace_verified",
      status: "verified",
      lastActivityAt: null,
    });
  });

  test("non-Git directories are skipped without creating files", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-sidebar-plain-"));
    directories.push(cwd);
    const before = await readdir(cwd);
    const result = await readFactorySidebarSummary([{ id: "plain", workspaceDirectory: cwd }]);
    expect(result).toMatchObject({ coverage: "complete", rows: [], errors: [] });
    expect(await readdir(cwd)).toEqual(before);
  });

  test("corrupt history keeps good rows and declares partial coverage without repair", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_good");
    const damagedRoot = factoryRoot(repo.gitCommonDir, "factory_damaged");
    await mkdir(damagedRoot, { recursive: true });
    const damagedSnapshot = path.join(damagedRoot, "snapshot.json");
    await writeFile(damagedSnapshot, "{broken\n");
    const before = await readFile(damagedSnapshot, "utf8");

    const result = await readFactorySidebarSummary([
      { id: "workspace_good", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows.map((row) => row.factoryId)).toEqual([run.factoryId]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: "factory_damaged", code: "ledger_unavailable" }),
    );
    expect(await readFile(damagedSnapshot, "utf8")).toBe(before);
  });

  test("a truncated journal is reported and left unchanged", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_truncated");
    const journal = path.join(factoryRoot(repo.gitCommonDir, run.factoryId), "events.ndjson");
    await appendFile(journal, "{truncated");
    const before = await readFile(journal, "utf8");

    const result = await readFactorySidebarSummary([
      { id: "workspace_truncated", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows.map((row) => row.factoryId)).toEqual([run.factoryId]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "ledger_unavailable" }),
    );
    expect(await readFile(journal, "utf8")).toBe(before);
  });

  test("pending decisions are shown only while the saved lifecycle requires attention", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_decision");
    const root = factoryRoot(repo.gitCommonDir, run.factoryId);
    const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(root, { ...loaded.snapshot!, status: "needs_attention" });
    await writeFloorOverlay(
      repo.cwd,
      {
        pendingDecision: {
          id: "accept_gap",
          question: "Proceed with this gap?",
          whyNow: "A person must decide",
          options: [{ id: "yes", label: "Proceed", tradeoff: "Leaves a gap" }],
          recommendation: "Proceed",
          allowsFreeText: true,
        },
      },
      run.factoryId,
    );
    const workspaces = [{ id: "workspace_decision", workspaceDirectory: repo.cwd }];
    expect((await readFactorySidebarSummary(workspaces)).rows[0]).toMatchObject({
      status: "needs_attention",
      pendingDecisionId: "accept_gap",
      pendingDecisionQuestion: "Proceed with this gap?",
    });

    await writeSnapshotAtomic(root, { ...loaded.snapshot!, status: "verified" });
    expect((await readFactorySidebarSummary(workspaces)).rows[0]).toMatchObject({
      status: "verified",
      pendingDecisionId: null,
      pendingDecisionQuestion: null,
    });
  });

  test("a checkout alias does not duplicate a saved Factory", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_original");
    const alias = `${repo.cwd}-alias`;
    directories.push(alias);
    await symlink(repo.cwd, alias, "dir");
    const result = await readFactorySidebarSummary([
      { id: "workspace_original", workspaceDirectory: repo.cwd },
      { id: "workspace_alias", workspaceDirectory: alias },
    ]);
    expect(result.coverage).toBe("complete");
    expect(result.rows.map((row) => row.factoryId)).toEqual([run.factoryId]);
  });

  test("a saved source workspace never becomes a false Floor navigation target", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_source");
    const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(factoryRoot(repo.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      sourceWorkspaceId: "workspace_source",
      executionWorkspaceId: null,
    });

    const result = await readFactorySidebarSummary(
      [{ id: "workspace_source", workspaceDirectory: repo.cwd }],
      undefined,
      async () => ({ engineAttached: true, occupiesSlot: true }),
    );
    expect(result.rows[0]).toMatchObject({
      workspaceId: null,
      engineAttached: true,
      occupiesSlot: true,
    });
  });

  test("failed live observation leaves slot occupancy unknown rather than Working", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_live");
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_live", workspaceDirectory: repo.cwd }],
      undefined,
      async () => {
        throw new Error("Host agent catalog unavailable");
      },
    );
    expect(result.coverage).toBe("partial");
    expect(result.rows[0]).toMatchObject({ engineAttached: false, occupiesSlot: null });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "live_state_unavailable" }),
    );
  });

  test("unobserved attached worker occupancy makes coverage partial", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_live");
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_live", workspaceDirectory: repo.cwd }],
      undefined,
      async () => ({ engineAttached: true, occupiesSlot: null }),
    );
    expect(result.coverage).toBe("partial");
    expect(result.rows[0]).toMatchObject({ engineAttached: true, occupiesSlot: null });
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "live_state_unavailable" }),
    );
  });

  test("an unowned legacy decision cannot be assigned to multiple saved Factories", async () => {
    const repo = await repository();
    const first = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_first");
    const second = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_second");
    for (const run of [first, second]) {
      const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
      await writeSnapshotAtomic(factoryRoot(repo.gitCommonDir, run.factoryId), {
        ...loaded.snapshot!,
        status: "needs_attention",
      });
    }
    await writeFloorOverlay(repo.cwd, {
      pendingDecision: {
        id: "accept_gap",
        question: "Approve another Factory?",
        whyNow: "A person must decide",
        options: [{ id: "yes", label: "Approve", tradeoff: "Accepts risk" }],
        recommendation: "Approve",
        allowsFreeText: true,
      },
    });

    const result = await readFactorySidebarSummary([
      { id: "workspace_first", workspaceDirectory: repo.cwd },
      { id: "workspace_second", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((row) => row.pendingDecisionId === null)).toBe(true);
  });

  test("execution workspace in another repository or archived cannot open this Floor", async () => {
    const first = await repository();
    const second = await repository();
    const run = await savedFactory(first.cwd, first.gitCommonDir, "workspace_first");
    const loaded = await loadFactory(first.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(factoryRoot(first.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      executionWorkspaceId: "workspace_elsewhere",
    });
    const result = await readFactorySidebarSummary([
      { id: "workspace_first", workspaceDirectory: first.cwd },
      { id: "workspace_elsewhere", workspaceDirectory: second.cwd },
    ]);
    expect(result.rows[0]?.workspaceId).toBeNull();

    await writeSnapshotAtomic(factoryRoot(first.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      executionWorkspaceId: "workspace_first",
    });
    const archived = await readFactorySidebarSummary([
      { id: "workspace_first", workspaceDirectory: first.cwd, status: "archived" },
      { id: "workspace_other_active", workspaceDirectory: first.cwd },
      { id: "workspace_elsewhere", workspaceDirectory: second.cwd },
    ]);
    expect(archived.rows).toHaveLength(1);
    expect(archived.rows[0]?.workspaceId).toBeNull();
  });

  test("oversize ledger bytes are reported without reading the whole file", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_large");
    const snapshotPath = path.join(factoryRoot(repo.gitCommonDir, run.factoryId), "snapshot.json");
    await writeFile(snapshotPath, "x".repeat(1024 * 1024 + 1));
    const result = await readFactorySidebarSummary([
      { id: "workspace_large", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows).toEqual([]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "ledger_too_large" }),
    );
  });

  test("nonmatching directory entries are physically capped", async () => {
    const repo = await repository();
    const root = path.join(repo.gitCommonDir, "openkals", "factories");
    for (let index = 0; index < 513; index += 1) {
      await mkdir(path.join(root, `unrelated-${index}`), { recursive: true });
    }
    const result = await readFactorySidebarSummary([
      { id: "workspace_many", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows).toEqual([]);
    expect(result.errors).toContainEqual(expect.objectContaining({ code: "scan_limit" }));
  });

  test("one observation deadline bounds all live rows together", async () => {
    const repo = await repository();
    await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_first");
    await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_second");
    const started = Date.now();
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_first", workspaceDirectory: repo.cwd }],
      undefined,
      () => new Promise(() => {}),
    );
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.coverage).toBe("partial");
    expect(result.rows).toHaveLength(2);
    expect(result.rows.every((row) => row.occupiesSlot === null)).toBe(true);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ code: "live_state_unavailable" }),
    );
  });

  test("live observations never fan out more than four concurrent catalog reads", async () => {
    const repo = await repository();
    for (let index = 0; index < 6; index += 1) {
      await savedFactory(repo.cwd, repo.gitCommonDir, `workspace_${index}`);
    }
    let active = 0;
    let peak = 0;
    const result = await readFactorySidebarSummary(
      [{ id: "workspace_0", workspaceDirectory: repo.cwd }],
      undefined,
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return { engineAttached: true, occupiesSlot: false };
      },
    );
    expect(result.rows).toHaveLength(6);
    expect(peak).toBeLessThanOrEqual(4);
    expect(result.coverage).toBe("complete");
  });

  test("workspace pagination includes a Factory on the next page", async () => {
    const plain = await mkdtemp(path.join(tmpdir(), "factory-sidebar-page-"));
    directories.push(plain);
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_201");
    const context = {
      openkals: {
        workspaces: {
          async list(options?: { page?: { cursor?: string } }) {
            return options?.page?.cursor
              ? {
                  entries: [{ id: "workspace_201", workspaceDirectory: repo.cwd }],
                  pageInfo: { hasMore: false, nextCursor: null },
                }
              : {
                  entries: Array.from({ length: 200 }, (_, index) => ({
                    id: `workspace_${index}`,
                    workspaceDirectory: plain,
                  })),
                  pageInfo: { hasMore: true, nextCursor: "page_2" },
                };
          },
        },
        agents: {
          async list() {
            return { entries: [], pageInfo: { hasMore: false, nextCursor: null } };
          },
        },
      },
    } as unknown as PluginHandlerContext;
    const result = await handleFactorySidebarSummary({}, context);
    expect(result.coverage).toBe("complete");
    expect(result.rows.map((row) => row.factoryId)).toEqual([run.factoryId]);
  });

  test("missing pagination metadata cannot assert complete inventory", async () => {
    const repo = await repository();
    const context = {
      openkals: {
        workspaces: {
          async list() {
            return { entries: [{ id: "workspace_first", workspaceDirectory: repo.cwd }] };
          },
        },
      },
    } as unknown as PluginHandlerContext;
    const result = await handleFactorySidebarSummary({}, context);
    expect(result.coverage).toBe("partial");
    expect(result.errors).toContainEqual(
      expect.objectContaining({ code: "workspace_list_failed" }),
    );
  });

  test("a stuck workspace page is bounded before the scan starts", async () => {
    const context = {
      openkals: {
        workspaces: { list: () => new Promise(() => {}) },
      },
    } as unknown as PluginHandlerContext;
    const started = Date.now();
    const result = await handleFactorySidebarSummary({}, context, undefined, Date.now() + 40);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.coverage).toBe("unavailable");
    expect(result.errors).toContainEqual(
      expect.objectContaining({ code: "workspace_list_failed" }),
    );
  });

  test("an invalid overlay reports partial coverage instead of an approval zero", async () => {
    const repo = await repository();
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_decision");
    const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(factoryRoot(repo.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      status: "needs_attention",
    });
    const overlayPath = path.join(repo.cwd, floorOverlayRelative(run.factoryId));
    await mkdir(path.dirname(overlayPath), { recursive: true });
    await writeFile(overlayPath, "{invalid");

    const result = await readFactorySidebarSummary([
      { id: "workspace_decision", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "overlay_unavailable" }),
    );
    expect(result.rows[0]).toMatchObject({ pendingDecisionId: null });
    expect(await readFile(overlayPath, "utf8")).toBe("{invalid");
  });

  test("rejects a saved cwd that points outside its repository", async () => {
    const first = await repository();
    const second = await repository();
    const run = await savedFactory(first.cwd, first.gitCommonDir, "workspace_first");
    const loaded = await loadFactory(first.gitCommonDir, run.factoryId);
    await writeSnapshotAtomic(factoryRoot(first.gitCommonDir, run.factoryId), {
      ...loaded.snapshot!,
      cwd: second.cwd,
    });

    const result = await readFactorySidebarSummary([
      { id: "workspace_first", workspaceDirectory: first.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.rows).toEqual([]);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ factoryId: run.factoryId, code: "snapshot_repo_mismatch" }),
    );
  });

  test("same Factory id in separate repositories remains two distinct records", async () => {
    const first = await repository();
    const second = await repository();
    const firstRun = await savedFactory(first.cwd, first.gitCommonDir, "workspace_first");
    const secondRun = await savedFactory(second.cwd, second.gitCommonDir, "workspace_second");
    const sharedId = "factory_shared";
    for (const [repo, run, workspaceId] of [
      [first, firstRun, "workspace_first"],
      [second, secondRun, "workspace_second"],
    ] as const) {
      const loaded = await loadFactory(repo.gitCommonDir, run.factoryId);
      const root = factoryRoot(repo.gitCommonDir, sharedId);
      await mkdir(root, { recursive: true });
      await writeSnapshotAtomic(root, {
        ...loaded.snapshot!,
        factoryId: sharedId,
        sourceWorkspaceId: workspaceId,
        executionWorkspaceId: workspaceId,
      });
    }

    const result = await readFactorySidebarSummary([
      { id: "workspace_first", workspaceDirectory: first.cwd },
      { id: "workspace_second", workspaceDirectory: second.cwd },
    ]);
    expect(result.coverage).toBe("complete");
    expect(result.rows.filter((row) => row.factoryId === sharedId)).toHaveLength(2);
  });

  test("lists the run that was written last when there are more saved runs than it reads", async () => {
    const repo = await repository();
    const root = path.join(repo.gitCommonDir, "openkals", "factories");
    const longAgo = new Date("2020-01-01T00:00:00Z");
    // Ids are random, so a new run can sort or list anywhere among the old ones.
    for (let index = 0; index < 70; index += 1) {
      const old = path.join(root, `factory_${index < 35 ? "0" : "z"}old${index}`);
      await mkdir(old, { recursive: true });
      await utimes(old, longAgo, longAgo);
    }
    const run = await savedFactory(repo.cwd, repo.gitCommonDir, "workspace_newest");

    const result = await readFactorySidebarSummary([
      { id: "workspace_newest", workspaceDirectory: repo.cwd },
    ]);
    expect(result.rows.map((row) => row.factoryId)).toEqual([run.factoryId]);
    expect(result.coverage).toBe("partial");
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "scan_limit",
        message: "Factory sidebar lists the 64 most recently written of 71 saved Factories",
      }),
    );
  });

  test("caps saved Factory journal reads and reports partial scan coverage", async () => {
    const repo = await repository();
    const root = path.join(repo.gitCommonDir, "openkals", "factories");
    for (let index = 0; index < 65; index += 1) {
      await mkdir(path.join(root, `factory_extra${index}`), { recursive: true });
    }

    const result = await readFactorySidebarSummary([
      { id: "workspace_many", workspaceDirectory: repo.cwd },
    ]);
    expect(result.coverage).toBe("partial");
    expect(result.errors.filter((error) => error.code === "ledger_unavailable")).toHaveLength(64);
    expect(result.errors).toContainEqual(expect.objectContaining({ code: "scan_limit" }));
  });
});
