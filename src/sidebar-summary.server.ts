import { executionLimits } from "./execution-limits.shared";
import path from "node:path";
import { opendir, realpath, stat } from "node:fs/promises";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import type { output as ZodOutput } from "zod";
import { factorySidebarSummaryRpc } from "./factory-rpc.shared";
import { occupyingFactoryLabel } from "./harness/machine-instances.shared";
import {
  FLOOR_OVERLAY_RELATIVE,
  FloorOverlaySchema,
  floorOverlayRelative,
  type FloorOverlay,
} from "./projections/floor-overlay.shared";
import { factoriesRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import {
  LedgerError,
  loadFactory,
  readTextFileLimited,
  replayEvents,
} from "./recovery/local-fs.server";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_GENERATION,
  FACTORY_LABEL_ROLE,
  FACTORY_LABEL_STATION_ID,
} from "./recovery/ledger-state.shared";
import { sidebarWorkerAgents, type SidebarWorkerAgent } from "./sidebar-worker-status.server";

type Summary = ZodOutput<typeof factorySidebarSummaryRpc.output>;
type SummaryError = Summary["errors"][number];
type Workspace = Awaited<
  ReturnType<NonNullable<PluginHandlerContext["openkals"]>["workspaces"]["list"]>
>["entries"][number];

const MAX_REPOSITORIES = 32;
const MAX_FACTORIES = 64;
const MAX_DIRECTORIES = 128;
const MAX_PHYSICAL_ENTRIES = 512;
const MAX_SCAN_MS = 12_000;
const MAX_LIVE_OBSERVATION_MS = 2_000;
const MAX_CONCURRENT_LIVE_OBSERVATIONS = 4;
const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;
const MAX_LEASE_BYTES = 64 * 1024;
const MAX_OVERLAY_BYTES = 1024 * 1024;
const WORKSPACE_PAGE_LIMIT = 200;
const MAX_WORKSPACE_PAGES = 3;

type LiveStateReader = (
  factoryId: string,
  cwd: string,
  status: Summary["rows"][number]["status"],
) => Promise<{ engineAttached: boolean; occupiesSlot: boolean | null }>;
type AttentionAgent = Pick<
  SidebarWorkerAgent,
  "id" | "workspaceId" | "archivedAt" | "labels" | "attentionReason"
> & { pendingPermissions?: unknown };
type AttentionAgentReader = (factoryId: string) => Promise<AttentionAgent[] | null>;
type PlannedStation = { stationId: string; stationLabel: string };

function hasPendingPermission(agent: AttentionAgent): boolean {
  return (
    agent.attentionReason === "permission" ||
    (Array.isArray(agent.pendingPermissions) && agent.pendingPermissions.length > 0)
  );
}

function currentPermissionTargets(
  agents: AttentionAgent[],
  factoryId: string,
  workspaceId: string,
  stations: PlannedStation[],
): { targets: Summary["rows"][number]["attentionAgents"]; invalidIdentity: boolean } {
  const stationById = new Map(stations.map((station) => [station.stationId, station]));
  const candidates: Array<{ agent: AttentionAgent; station: PlannedStation; generation: number }> =
    [];
  let invalidIdentity = false;
  for (const agent of agents) {
    const labels = agent.labels ?? {};
    if (
      agent.workspaceId !== workspaceId ||
      labels[FACTORY_LABEL_FACTORY_ID] !== factoryId ||
      labels[FACTORY_LABEL_ROLE] === "governor" ||
      !agent.id
    ) {
      continue;
    }
    const station = stationById.get(labels[FACTORY_LABEL_STATION_ID] ?? "");
    if (!station) continue;
    const rawGeneration = labels[FACTORY_LABEL_GENERATION];
    const generation = Number(rawGeneration);
    if (!rawGeneration || !/^[1-9]\d*$/.test(rawGeneration) || !Number.isSafeInteger(generation)) {
      if (!agent.archivedAt && hasPendingPermission(agent)) {
        invalidIdentity = true;
      }
      continue;
    }
    candidates.push({ agent, station, generation });
  }
  const latestByStation = new Map<string, number>();
  for (const { station, generation } of candidates) {
    latestByStation.set(
      station.stationId,
      Math.max(latestByStation.get(station.stationId) ?? 0, generation),
    );
  }
  const latestCandidatesByStation = new Map<string, number>();
  for (const { station, generation } of candidates) {
    if (generation !== latestByStation.get(station.stationId)) continue;
    latestCandidatesByStation.set(
      station.stationId,
      (latestCandidatesByStation.get(station.stationId) ?? 0) + 1,
    );
  }
  const targets = candidates
    .filter(
      ({ agent, station, generation }) =>
        !agent.archivedAt &&
        generation === latestByStation.get(station.stationId) &&
        latestCandidatesByStation.get(station.stationId) === 1 &&
        hasPendingPermission(agent),
    )
    .map(({ agent, station }) => ({
      agentId: agent.id,
      stationId: station.stationId,
      stationLabel: station.stationLabel,
    }))
    .sort(
      (left, right) =>
        left.stationId.localeCompare(right.stationId) || left.agentId.localeCompare(right.agentId),
    );
  if (
    candidates.some(
      ({ agent, station, generation }) =>
        !agent.archivedAt &&
        generation === latestByStation.get(station.stationId) &&
        (latestCandidatesByStation.get(station.stationId) ?? 0) > 1 &&
        hasPendingPermission(agent),
    )
  ) {
    invalidIdentity = true;
  }
  return { targets, invalidIdentity };
}

const detachedLiveState: LiveStateReader = async () => ({
  engineAttached: false,
  occupiesSlot: false,
});

async function withinDeadline<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Factory sidebar scan timed out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Factory sidebar scan timed out")), remaining);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

interface ListedFactory {
  id: string;
  /** When the run's folder last changed: every checkpoint and snapshot write lands in it. */
  touchedMs: number;
}

/** Every saved run in one repository, within the scan's budget of directory entries. */
async function listFactories(
  commonDir: string,
  remainingEntries: number,
): Promise<{ factories: ListedFactory[]; truncated: boolean; entriesRead: number }> {
  const root = factoriesRoot(commonDir);
  let directory: Awaited<ReturnType<typeof opendir>>;
  try {
    directory = await opendir(root);
  } catch (error) {
    if (isNotFound(error)) return { factories: [], truncated: false, entriesRead: 0 };
    throw error;
  }
  const ids: string[] = [];
  let truncated = false;
  let entriesRead = 0;
  for await (const entry of directory) {
    entriesRead += 1;
    if (entriesRead > remainingEntries) {
      truncated = true;
      break;
    }
    if (entry.isDirectory() && /^factory_[a-z0-9]+$/.test(entry.name)) ids.push(entry.name);
  }
  const factories = await Promise.all(
    ids.map(async (id) => ({
      id,
      touchedMs: await stat(path.join(root, id)).then(
        (found) => found.mtimeMs,
        () => 0,
      ),
    })),
  );
  return { factories, truncated, entriesRead: Math.min(entriesRead, remainingEntries) };
}

interface ScannedRepository {
  cwd: string;
  commonDir: string;
  factories: ListedFactory[];
}

/**
 * The runs the scan reads when there are more than it may: the most recently written, across
 * every repository. Ids are random and a folder lists in no useful order, so any other pick
 * can leave out the run that is working now, and Factory Medic watches only what is listed.
 */
function newestFactories(repositories: readonly ScannedRepository[], limit: number) {
  const all = repositories.flatMap((repository) =>
    repository.factories.map((factory) => ({ repository, factory })),
  );
  const keep = new Map<ScannedRepository, Set<string>>();
  for (const { repository, factory } of all
    .sort((left, right) => right.factory.touchedMs - left.factory.touchedMs)
    .slice(0, limit)) {
    const ids = keep.get(repository) ?? new Set<string>();
    keep.set(repository, ids.add(factory.id));
  }
  return { keep, dropped: Math.max(0, all.length - limit) };
}

async function readOverlayFile(filePath: string): Promise<FloorOverlay | undefined> {
  let raw: string;
  try {
    raw = await readTextFileLimited(filePath, MAX_OVERLAY_BYTES);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
  const parsed = FloorOverlaySchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`Invalid saved Factory overlay at ${filePath}`);
  return parsed.data;
}

/** Unlike the display loader, this read must distinguish absent from damaged data. */
async function readSidebarOverlay(
  cwd: string,
  factoryId: string,
): Promise<FloorOverlay | undefined> {
  const named = await readOverlayFile(path.join(cwd, floorOverlayRelative(factoryId)));
  if (named) {
    if (named.factoryId && named.factoryId !== factoryId) {
      throw new Error("Named Factory overlay belongs to another Factory");
    }
    return named;
  }
  const legacy = await readOverlayFile(path.join(cwd, FLOOR_OVERLAY_RELATIVE));
  // An unowned legacy overlay can belong to any of several runs in this cwd.
  return legacy?.factoryId === factoryId ? legacy : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Unknown read error";
}

function isNotGit(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const stderr = Reflect.get(error, "stderr");
  return typeof stderr === "string" && /not a git repository/i.test(stderr);
}

function candidateDirectories(workspace: Workspace): string[] {
  return [workspace.workspaceDirectory, workspace.directory, workspace.projectRootPath].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

/** Read persisted Factory facts without starting, repairing, or claiming a run. */
export async function readFactorySidebarSummary(
  workspaces: Workspace[],
  observedAt = new Date().toISOString(),
  observeLiveState: LiveStateReader = detachedLiveState,
  scanDeadline = Date.now() + MAX_SCAN_MS,
  readAttentionAgents?: AttentionAgentReader,
): Promise<Summary> {
  const rows: Summary["rows"] = [];
  const errors: SummaryError[] = [];
  const seenDirectories = new Set<string>();
  const seenCommonDirs = new Set<string>();
  let scannedPhysicalEntries = 0;
  const repositories: ScannedRepository[] = [];
  const workspacesById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const plannedStations: PlannedStation[][] = [];
  const workspaceCommonDirs = new Map<string, Promise<string | null>>();
  async function validExecutionWorkspaceId(id: string | null, commonDir: string) {
    if (!id) return null;
    const workspace = workspacesById.get(id);
    if (!workspace || workspace.status === "archived" || workspace.archivingAt) return null;
    let candidate = workspaceCommonDirs.get(id);
    if (!candidate) {
      const directory = candidateDirectories(workspace)[0];
      candidate = directory
        ? resolveGitCommonDir(path.resolve(directory)).catch(() => null)
        : Promise.resolve(null);
      workspaceCommonDirs.set(id, candidate);
    }
    return (await candidate) === commonDir ? id : null;
  }

  workspaceLoop: for (const workspace of workspaces) {
    if (Date.now() >= scanDeadline) {
      errors.push({
        cwd: null,
        factoryId: null,
        code: "scan_limit",
        message: "Factory sidebar scan timed out",
      });
      break;
    }
    if (workspace.status === "archived" || workspace.archivingAt) continue;
    for (const directory of candidateDirectories(workspace)) {
      if (Date.now() >= scanDeadline) {
        errors.push({
          cwd: null,
          factoryId: null,
          code: "scan_limit",
          message: "Factory sidebar scan timed out",
        });
        break workspaceLoop;
      }
      const cwd = path.resolve(directory);
      if (seenDirectories.has(cwd)) continue;
      if (seenDirectories.size >= MAX_DIRECTORIES) {
        errors.push({
          cwd,
          factoryId: null,
          code: "scan_limit",
          message: `Factory sidebar checks at most ${MAX_DIRECTORIES} workspace directories`,
        });
        break workspaceLoop;
      }
      seenDirectories.add(cwd);

      let commonDir: string;
      try {
        commonDir = await withinDeadline(resolveGitCommonDir(cwd), scanDeadline);
      } catch (error) {
        if (isNotGit(error)) continue;
        errors.push({
          cwd,
          factoryId: null,
          code: "git_unavailable",
          message: errorMessage(error),
        });
        continue;
      }
      if (seenCommonDirs.has(commonDir)) continue;
      if (seenCommonDirs.size >= MAX_REPOSITORIES) {
        errors.push({
          cwd,
          factoryId: null,
          code: "scan_limit",
          message: `Factory sidebar scans at most ${MAX_REPOSITORIES} repositories`,
        });
        break workspaceLoop;
      }
      seenCommonDirs.add(commonDir);

      try {
        const listed = await withinDeadline(
          listFactories(commonDir, MAX_PHYSICAL_ENTRIES - scannedPhysicalEntries),
          scanDeadline,
        );
        scannedPhysicalEntries += listed.entriesRead;
        if (listed.truncated) {
          errors.push({
            cwd,
            factoryId: null,
            code: "scan_limit",
            message: `Factory sidebar scan reached its ${MAX_PHYSICAL_ENTRIES}-directory-entry limit`,
          });
        }
        repositories.push({ cwd, commonDir, factories: listed.factories });
      } catch (error) {
        errors.push({
          cwd,
          factoryId: null,
          code: "factory_list_failed",
          message: errorMessage(error),
        });
      }
    }
  }

  const newest = newestFactories(repositories, MAX_FACTORIES);
  if (newest.dropped > 0) {
    errors.push({
      cwd: null,
      factoryId: null,
      code: "scan_limit",
      message: `Factory sidebar lists the ${MAX_FACTORIES} most recently written of ${MAX_FACTORIES + newest.dropped} saved Factories`,
    });
  }
  factoryLoop: for (const repository of repositories) {
    const { cwd, commonDir } = repository;
    const factoryIds = repository.factories
      .map((factory) => factory.id)
      .filter((id) => newest.keep.get(repository)?.has(id))
      .sort();
    for (const factoryId of factoryIds) {
      if (Date.now() >= scanDeadline) {
        errors.push({
          cwd,
          factoryId: null,
          code: "scan_limit",
          message: "Factory sidebar scan timed out",
        });
        break factoryLoop;
      }
      try {
        const loaded = await withinDeadline(
          loadFactory(commonDir, factoryId, {
            repairTruncatedTail: false,
            maxLeaseBytes: MAX_LEASE_BYTES,
            maxSnapshotBytes: MAX_SNAPSHOT_BYTES,
            maxJournalBytes: MAX_JOURNAL_BYTES,
          }),
          scanDeadline,
        );
        if (loaded.health !== "valid") {
          errors.push({
            cwd,
            factoryId,
            code: "ledger_unavailable",
            message: `Saved Factory ledger is ${loaded.health}`,
          });
          continue;
        }
        const snapshot = replayEvents(loaded.snapshot, loaded.events);
        if (!snapshot) {
          errors.push({
            cwd,
            factoryId,
            code: "ledger_unavailable",
            message: "Saved Factory snapshot is absent",
          });
          continue;
        }
        if (loaded.truncatedFinal) {
          errors.push({
            cwd,
            factoryId,
            code: "ledger_unavailable",
            message: "Saved Factory journal has a truncated final event",
          });
        }
        let snapshotRecordedCommonDir: string;
        try {
          snapshotRecordedCommonDir = await withinDeadline(
            realpath(snapshot.gitCommonDir),
            scanDeadline,
          );
        } catch (error) {
          errors.push({
            cwd,
            factoryId,
            code: "snapshot_repo_mismatch",
            message: `Saved Factory repository is unavailable: ${errorMessage(error)}`,
          });
          continue;
        }
        if (snapshot.factoryId !== factoryId || snapshotRecordedCommonDir !== commonDir) {
          errors.push({
            cwd,
            factoryId,
            code: "snapshot_repo_mismatch",
            message: "Saved Factory identity does not match its repository",
          });
          continue;
        }
        let snapshotCommonDir: string;
        try {
          if (!path.isAbsolute(snapshot.cwd)) {
            throw new Error("Saved Factory cwd is not absolute");
          }
          snapshotCommonDir = await withinDeadline(resolveGitCommonDir(snapshot.cwd), scanDeadline);
        } catch (error) {
          errors.push({
            cwd: snapshot.cwd,
            factoryId,
            code: "snapshot_repo_mismatch",
            message: `Saved Factory cwd is unavailable: ${errorMessage(error)}`,
          });
          continue;
        }
        if (snapshotCommonDir !== commonDir) {
          errors.push({
            cwd: snapshot.cwd,
            factoryId,
            code: "snapshot_repo_mismatch",
            message: "Saved Factory cwd belongs to another repository",
          });
          continue;
        }

        let overlay: FloorOverlay | undefined;
        try {
          overlay = await withinDeadline(readSidebarOverlay(snapshot.cwd, factoryId), scanDeadline);
        } catch (error) {
          errors.push({
            cwd: snapshot.cwd,
            factoryId,
            code: "overlay_unavailable",
            message: errorMessage(error),
          });
        }
        if (
          (snapshot.status === "needs_attention" || snapshot.status === "waiting_for_provider") &&
          !overlay?.pendingDecision
        ) {
          errors.push({
            cwd: snapshot.cwd,
            factoryId,
            code: "overlay_unavailable",
            message: "Attention decision is unavailable in the saved Factory overlay",
          });
        }
        const pendingDecision =
          snapshot.status === "needs_attention" || snapshot.status === "waiting_for_provider"
            ? (overlay?.pendingDecision ?? null)
            : null;
        const stageActive =
          snapshot.status === "forming" ||
          snapshot.status === "running" ||
          snapshot.status === "needs_attention" ||
          snapshot.status === "waiting_for_provider";
        const station = stageActive
          ? snapshot.plan?.stations.find(
              (candidate) => candidate.stationId === overlay?.activeStationId,
            )
          : null;
        const workspaceId = await withinDeadline(
          validExecutionWorkspaceId(snapshot.executionWorkspaceId, commonDir),
          scanDeadline,
        );
        const name = occupyingFactoryLabel({ cwd: snapshot.cwd, goal: snapshot.goal });
        rows.push({
          factoryId,
          workspaceId,
          cwd: snapshot.cwd,
          name,
          revision: snapshot.revision,
          status: snapshot.status,
          mode: snapshot.assembly.mode ?? null,
          engineAttached: false,
          occupiesSlot: null,
          pendingDecisionId: pendingDecision?.id ?? null,
          pendingDecisionQuestion: pendingDecision?.question ?? null,
          stageLabel: station?.name ?? station?.role ?? null,
          lastActivityAt: null,
          runUntilComplete: executionLimits(snapshot.assembly).maxWallTimeMinutes === null,
          attentionAgents: [],
        });
        plannedStations.push(
          stageActive
            ? (snapshot.plan?.stations.map((candidate) => ({
                stationId: candidate.stationId,
                stationLabel: candidate.name ?? candidate.role,
              })) ?? [])
            : [],
        );
      } catch (error) {
        errors.push({
          cwd,
          factoryId,
          code:
            error instanceof LedgerError && error.code === "too_large"
              ? "ledger_too_large"
              : "ledger_unavailable",
          message: errorMessage(error),
        });
      }
    }
  }

  const liveResults: Array<PromiseSettledResult<Awaited<ReturnType<LiveStateReader>>>> = [];
  const attentionResults: Array<PromiseSettledResult<Awaited<ReturnType<AttentionAgentReader>>>> =
    [];
  let nextLiveIndex = 0;
  let stopObserving = false;
  async function observeWorker(): Promise<void> {
    while (!stopObserving) {
      const index = nextLiveIndex++;
      if (index >= rows.length) return;
      const row = rows[index]!;
      await Promise.all([
        (async () => {
          try {
            liveResults[index] = {
              status: "fulfilled",
              value: await observeLiveState(row.factoryId, row.cwd, row.status),
            };
          } catch (error) {
            liveResults[index] = { status: "rejected", reason: error };
          }
        })(),
        (async () => {
          if (!readAttentionAgents || !row.workspaceId || plannedStations[index]?.length === 0) {
            return;
          }
          try {
            attentionResults[index] = {
              status: "fulfilled",
              value: await readAttentionAgents(row.factoryId),
            };
          } catch (error) {
            attentionResults[index] = { status: "rejected", reason: error };
          }
        })(),
      ]);
    }
  }
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const observed = await Promise.race([
      Promise.all(
        Array.from({ length: Math.min(MAX_CONCURRENT_LIVE_OBSERVATIONS, rows.length) }, () =>
          observeWorker(),
        ),
      ),
      new Promise<null>((resolve) => {
        liveTimer = setTimeout(() => resolve(null), MAX_LIVE_OBSERVATION_MS);
      }),
    ]);
    stopObserving = true;
    if (observed === null) {
      errors.push({
        cwd: null,
        factoryId: null,
        code: "live_state_unavailable",
        message: "Live Factory observation timed out",
      });
    }
    liveResults.forEach((result, index) => {
      if (!result) return;
      const row = rows[index]!;
      if (result.status === "fulfilled") {
        row.engineAttached = result.value.engineAttached;
        row.occupiesSlot = result.value.occupiesSlot;
        if (result.value.occupiesSlot === null) {
          errors.push({
            cwd: row.cwd,
            factoryId: row.factoryId,
            code: "live_state_unavailable",
            message: "Live worker occupancy could not be observed",
          });
        }
      } else {
        errors.push({
          cwd: row.cwd,
          factoryId: row.factoryId,
          code: "live_state_unavailable",
          message: errorMessage(result.reason),
        });
      }
    });
    rows.forEach((row, index) => {
      if (!readAttentionAgents || !row.workspaceId || plannedStations[index]?.length === 0) return;
      const result = attentionResults[index];
      if (!result || result.status === "rejected" || result.value === null) {
        errors.push({
          cwd: row.cwd,
          factoryId: row.factoryId,
          code: "agent_attention_unavailable",
          message:
            result?.status === "rejected"
              ? errorMessage(result.reason)
              : "Factory agent attention could not be observed completely",
        });
        return;
      }
      const projected = currentPermissionTargets(
        result.value,
        row.factoryId,
        row.workspaceId,
        plannedStations[index]!,
      );
      row.attentionAgents = projected.targets;
      if (projected.invalidIdentity) {
        errors.push({
          cwd: row.cwd,
          factoryId: row.factoryId,
          code: "agent_attention_unavailable",
          message: "A permission-waiting Factory agent has an invalid or ambiguous identity",
        });
      }
    });
  } finally {
    if (liveTimer) clearTimeout(liveTimer);
  }

  return {
    schemaVersion: 1,
    coverage: errors.length > 0 ? "partial" : "complete",
    observedAt,
    rows,
    errors,
  };
}

export async function handleFactorySidebarSummary(
  _input: ZodOutput<typeof factorySidebarSummaryRpc.input>,
  context?: PluginHandlerContext,
  observeLiveState: LiveStateReader = detachedLiveState,
  scanDeadline = Date.now() + MAX_SCAN_MS,
  readAttentionAgents?: AttentionAgentReader,
): Promise<Summary> {
  const observedAt = new Date().toISOString();
  try {
    if (!context?.openkals) throw new Error("Factory host API is unavailable");
    const entries: Workspace[] = [];
    let cursor: string | undefined;
    let paginationError: string | null = null;
    const seenCursors = new Set<string>();
    for (let pageIndex = 0; pageIndex < MAX_WORKSPACE_PAGES; pageIndex += 1) {
      let page: Awaited<ReturnType<typeof context.openkals.workspaces.list>>;
      try {
        page = await withinDeadline(
          context.openkals.workspaces.list({
            page: { limit: WORKSPACE_PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
          }),
          scanDeadline,
        );
      } catch (error) {
        if (pageIndex === 0) throw error;
        paginationError = `Workspace page could not be read: ${errorMessage(error)}`;
        break;
      }
      entries.push(...page.entries);
      if (!page.pageInfo) {
        paginationError = "Workspace pagination is unavailable";
        break;
      }
      if (!page.pageInfo.hasMore) break;
      const next = page.pageInfo.nextCursor;
      if (!next || seenCursors.has(next) || pageIndex === MAX_WORKSPACE_PAGES - 1) {
        paginationError = `Factory sidebar reads at most ${MAX_WORKSPACE_PAGES} workspace pages`;
        break;
      }
      seenCursors.add(next);
      cursor = next;
    }
    const summary = await readFactorySidebarSummary(
      entries,
      observedAt,
      observeLiveState,
      scanDeadline,
      readAttentionAgents ??
        ((factoryId) =>
          sidebarWorkerAgents(context.openkals!, factoryId, { includeArchived: true })),
    );
    if (!paginationError) return summary;
    return {
      ...summary,
      coverage: "partial",
      errors: [
        ...summary.errors,
        { cwd: null, factoryId: null, code: "workspace_list_failed", message: paginationError },
      ],
    };
  } catch (error) {
    return {
      schemaVersion: 1,
      coverage: "unavailable",
      observedAt,
      rows: [],
      errors: [
        { cwd: null, factoryId: null, code: "workspace_list_failed", message: errorMessage(error) },
      ],
    };
  }
}
