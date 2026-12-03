import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import {
  acknowledgeManagedPiCreation,
  acknowledgeManagedPiDispatch,
  acknowledgeManagedPiHandoffPause,
  confirmManagedPiHandoff,
  prepareManagedPiDispatch,
  prepareManagedPiHandoff,
  reserveManagedPiAttempt,
  settleManagedPiTurn,
} from "../engine/managed-pi-attempt.shared";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { StationExecutor, StationRunRequest } from "../ports.shared";
import { createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { readStationWorkspace, writeStationWorkspace } from "./station-workspace.server";

const factoryId = "factory_retainedhandoff",
  stationId = "station_implementation";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "factory-retained-handoff-"));
  const repo = path.join(root, "repo");
  await mkdir(repo);
  await initEmptyGitDirectory(repo);
  git(repo, "config", "user.email", "factory@test");
  git(repo, "config", "user.name", "Factory");
  const artifacts = await createGitArtifactStore({ repoRoot: repo });
  const comparison = await artifacts.capture({
    cwd: repo,
    revision: `shape-${stationId}`,
    factoryId,
  });
  const { cwd } = await artifacts.openGenerationWorktree({
    factoryId,
    generationId: "original",
    base: comparison.commit,
  });
  await writeStationWorkspace(cwd, { version: 1, factoryId, stationId, generation: 1, comparison });
  await writeFile(path.join(cwd, "partial.txt"), "Existing committed work must survive.\n");
  git(cwd, "add", "partial.txt");
  git(cwd, "commit", "-m", "Native writer committed its partial work");
  let directory: string | undefined = cwd;
  let attempt = reserveManagedPiAttempt({
    version: 1,
    factoryId,
    stationId,
    engineGeneration: 1,
    providerGeneration: 1,
    provider: "pi/fixture/cheap",
    authority: "write",
    attemptId: "attempt-original",
    goalId: "goal-original",
    objectiveDigest: "a".repeat(64),
  });
  const goal = {
    version: 1 as const,
    goalId: attempt.goalId,
    generation: 1,
    objectiveDigest: attempt.objectiveDigest,
    sessionId: "session-source",
    status: "active" as const,
    revision: 0,
    visibility: "branch-visible" as const,
  };
  attempt = acknowledgeManagedPiCreation(attempt, "agent-original", goal);
  attempt = prepareManagedPiDispatch(attempt, "dispatch-original", "b".repeat(64));
  attempt = acknowledgeManagedPiDispatch(attempt, "dispatch-original", "turn-source");
  attempt = settleManagedPiTurn(attempt, "dispatch-original", "turn-source");
  attempt = prepareManagedPiHandoff(
    attempt,
    {
      failureId: "quota-source",
      sourceRequestId: "request-source",
      targetBinding: "codex/gpt-6-luna",
      pauseCommandId: "pause-source",
    },
    {
      version: 1,
      dispatchId: "dispatch-original",
      goalId: attempt.goalId,
      generation: 1,
      turnId: "turn-source",
      outcome: "failed",
    },
  );
  attempt = acknowledgeManagedPiHandoffPause(attempt, { ...goal, status: "paused", revision: 1 });
  attempt = confirmManagedPiHandoff(attempt, {
    sourceStopped: true,
    sourceSessionId: goal.sessionId,
    sourceGoalRevision: 1,
    agentId: "agent-original",
    targetBinding: "codex/gpt-6-luna",
    providerGeneration: 2,
    requestId: "request-successor",
  });
  const run = vi.fn<StationExecutor["run"]>(async (request) => ({
    stationId: request.stationId,
    rawText: '{"ok":true}',
    exitStatus: "completed",
    outcome: "completed",
    generation: 2,
    binding: "codex/gpt-6-luna",
  }));
  const recover = vi.fn<NonNullable<StationExecutor["recoverManagedPiAttempts"]>>(
    async (requests) => requests.map((row) => row.attempt),
  );
  const inner: StationExecutor = {
    run,
    recoverManagedPiAttempts: recover,
    managedPiRecoveryDirectory: () => directory ?? null,
    async steer() {
      return { commandId: "unused", accepted: false };
    },
  };
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const bound = createBoundStationExecutor({
    inner,
    artifacts,
    pack: pack.pack,
    packRoot: pack.root,
    factoryId,
    repoRoot: repo,
    knowledge: {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    },
  });
  return {
    root,
    repo,
    cwd,
    artifacts,
    comparison,
    attempt,
    bound,
    run,
    recover,
    directory: (value: string | undefined) => {
      directory = value;
    },
  };
}

test("unfinished handoff reuses the original committed writer directory and pre-turn comparison", async () => {
  const f = await fixture();
  try {
    const before = await readStationWorkspace(f.cwd);
    const worktrees = git(f.repo, "worktree", "list", "--porcelain");
    const journal = structuredClone(f.attempt);
    await f.bound.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]);
    const request: StationRunRequest = {
      factoryId,
      stationId,
      role: "implementation",
      skillId: "implementation",
      authority: "write",
      provider: "codex/gpt-6-luna",
      prompt: "Preserve the existing work",
      outputSchema: {},
      targetTaskGeneration: 1,
      managedPiRecoveryAttemptId: f.attempt.attemptId,
    };
    const result = await f.bound.run(request, new AbortController().signal);
    expect(result.exitStatus, result.rawText).toBe("completed");
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.run.mock.calls[0]![0].cwd).toBe(f.cwd);
    expect(git(f.repo, "worktree", "list", "--porcelain")).toBe(worktrees);
    expect(await readStationWorkspace(f.cwd)).toEqual(before);
    expect(f.attempt).toEqual(journal);
    expect(await readFile(path.join(f.cwd, "partial.txt"), "utf8")).toBe(
      "Existing committed work must survive.\n",
    );
    const capture = f.bound.lastCapture();
    expect(capture).not.toBeNull();
    expect(capture!.digest).not.toBe(f.comparison.digest);
    expect(git(f.repo, "show", `${capture!.commit}:partial.txt`)).toBe(
      "Existing committed work must survive.",
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test.each([
  "missing directory",
  "relative directory",
  "outside Factory",
  "different repository",
  "missing comparison",
  "changed comparison",
  "missing read cleanup",
] as const)(
  "unfinished handoff with %s preserves work and never runs the station",
  async (kind) => {
    const f = await fixture();
    try {
      const partial = await readFile(path.join(f.cwd, "partial.txt"));
      const record = path.join(f.cwd, ".openfactory/station-workspace.v1.json");
      if (kind === "missing directory") f.directory(undefined);
      if (kind === "relative directory") f.directory("relative/worktree");
      if (kind === "outside Factory") f.directory(f.root);
      if (kind === "different repository") {
        const other = path.join(f.repo, "other-repository");
        await mkdir(other);
        await initEmptyGitDirectory(other);
        f.directory(other);
      }
      if (kind === "missing comparison") await rm(record);
      if (kind === "changed comparison") {
        const before = await readStationWorkspace(f.cwd);
        await writeStationWorkspace(f.cwd, {
          ...before!,
          comparison: { ...before!.comparison, digest: "0".repeat(40) },
        });
      }
      if (kind === "missing read cleanup") f.attempt.authority = "read";
      const refs = await f.artifacts.listCaptures(factoryId);
      await expect(
        f.bound.recoverManagedPiAttempts!([{ attempt: f.attempt, status: "handoff_pending" }]),
      ).rejects.toThrow();
      expect(f.run).not.toHaveBeenCalled();
      expect(await readFile(path.join(f.cwd, "partial.txt"))).toEqual(partial);
      expect(await f.artifacts.listCaptures(factoryId)).toEqual(refs);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
