import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import type { NativeCheckpointFile } from "../engine/native-checkpoint.shared";
import type { StationRunRequest } from "../ports.shared";
import {
  createContextHandoffRecorder,
  captureSourceDigest,
  currentContextHandoffs,
  loadContextHandoffs,
  sha256,
} from "./context-handoffs.server";

const factoryId = "factory_context_handoff01";
const execFileAsync = promisify(execFile);
const request = {
  stationId: "station_target",
  skillId: "target",
  provider: "codex/gpt-5.4",
  prompt: "work",
  outputSchema: {},
} as StationRunRequest;
const source = {
  sourceStationId: "station_source",
  sourceGeneration: 1,
  targetStationId: "station_target",
  targetGeneration: 1,
  sourceKind: "contract" as const,
  sourcePath: ".openfactory/approach.v1.json",
  sourceDigest: sha256('{"ok":true}'),
  summary: "approach contract staged at .openfactory/approach.v1.json.",
};
const send = {
  targetAgentId: "agent_target",
  targetProvider: "codex/gpt-5.4" as const,
  targetAgentGeneration: 1,
  targetMessageId: "factory:context:target:g1",
};

function checkpoint(
  sourceGeneration = 1,
  targetGeneration = 1,
  sourceProviderGeneration = 1,
): NativeCheckpointFile {
  return {
    factoryId,
    tasks: [
      {
        id: "station_source",
        generation: sourceGeneration,
        dependsOn: [],
        status: "completed",
        lastRawText: '{"ok":true}',
        lastResultGeneration: sourceGeneration,
        resolvedBinding: {
          agentId: "agent_source",
          provider: "claude/opus",
          independenceClass: "claude",
          generation: sourceProviderGeneration,
        },
      },
      {
        id: "station_target",
        generation: targetGeneration,
        dependsOn: ["station_source"],
        status: "started",
      },
    ],
  } as NativeCheckpointFile;
}

test("persists only after accepted initial send and projects current staged bytes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-context-receipts-"));
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-context-repo-"));
  await mkdir(path.join(repoRoot, ".openfactory"));
  await writeFile(path.join(repoRoot, source.sourcePath), '{"ok":true}');
  const recorder = createContextHandoffRecorder({
    root,
    factoryId,
    now: () => new Date("2026-10-11T00:00:00.000Z"),
  });
  recorder.register(request, [source]);
  expect(await loadContextHandoffs(root, factoryId)).toEqual([]);
  await recorder.accepted(request, send);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint() }),
  ).toMatchObject([{ ...source, ...send, acceptedAt: "2026-10-11T00:00:00.000Z" }]);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint(2) }),
  ).toEqual([]);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint(1, 2) }),
  ).toEqual([]);
  const staleResult = checkpoint();
  staleResult.tasks[0]!.lastRawText = '{"ok":false}';
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: staleResult }),
  ).toEqual([]);
  await writeFile(path.join(repoRoot, source.sourcePath), '{"ok":false}');
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint() }),
  ).toEqual([]);
});

test("a captured tree is current only while its exact Factory ref and tree digest survive", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-capture-receipts-"));
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-capture-repo-"));
  await initEmptyGitDirectory(repoRoot);
  const commit = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot })
  ).stdout.trim();
  const tree = (
    await execFileAsync("git", ["rev-parse", `${commit}^{tree}`], { cwd: repoRoot })
  ).stdout.trim();
  await mkdir(path.join(repoRoot, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(repoRoot, ".openfactory", "module-captures.json"),
    JSON.stringify({ station_source: { commit, digest: tree } }),
  );
  const ref = `refs/openkals/factory/${factoryId}/station_source-1`;
  await execFileAsync("git", ["update-ref", ref, commit], { cwd: repoRoot });
  const recorder = createContextHandoffRecorder({ root, factoryId });
  recorder.register(request, [
    {
      ...source,
      sourceKind: "capture",
      sourcePath: `git:${commit}`,
      sourceDigest: captureSourceDigest(commit, tree),
    },
  ]);
  await recorder.accepted(request, send);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint() }),
  ).toHaveLength(1);
  await execFileAsync("git", ["update-ref", "-d", ref], { cwd: repoRoot });
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint() }),
  ).toEqual([]);
});

test("capture ref follows provider generation when an engine retry uses a different number", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-capture-retry-receipts-"));
  const repoRoot = await mkdtemp(path.join(tmpdir(), "factory-capture-retry-repo-"));
  await initEmptyGitDirectory(repoRoot);
  const commit = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot })
  ).stdout.trim();
  const tree = (
    await execFileAsync("git", ["rev-parse", `${commit}^{tree}`], { cwd: repoRoot })
  ).stdout.trim();
  await mkdir(path.join(repoRoot, ".openfactory"));
  await writeFile(
    path.join(repoRoot, ".openfactory", "module-captures.json"),
    JSON.stringify({ station_source: { commit, digest: tree } }),
  );
  await execFileAsync(
    "git",
    ["update-ref", `refs/openkals/factory/${factoryId}/station_source-7`, commit],
    { cwd: repoRoot },
  );
  const recorder = createContextHandoffRecorder({ root, factoryId });
  recorder.register(request, [
    {
      ...source,
      sourceGeneration: 2,
      sourceKind: "capture",
      sourcePath: `git:${commit}`,
      sourceDigest: captureSourceDigest(commit, tree),
    },
  ]);
  await recorder.accepted(request, send);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint(2, 1, 7) }),
  ).toHaveLength(1);
  expect(
    await currentContextHandoffs({ root, repoRoot, factoryId, checkpoint: checkpoint(2, 1, 8) }),
  ).toEqual([]);
});

test("corrupt and foreign receipt files fail closed; concurrent writes retain both edges", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-context-file-"));
  await writeFile(path.join(root, "context-handoffs.v1.json"), "{broken");
  expect(await loadContextHandoffs(root, factoryId)).toEqual([]);
  const recorder = createContextHandoffRecorder({ root, factoryId });
  const restoredRecorder = createContextHandoffRecorder({ root, factoryId });
  const second = { ...source, sourceStationId: "station_other" };
  const secondRequest = { ...request, stationId: "station_other_target" };
  recorder.register(request, [source]);
  restoredRecorder.register(secondRequest, [
    { ...second, targetStationId: secondRequest.stationId },
  ]);
  await Promise.all([
    recorder.accepted(request, send),
    restoredRecorder.accepted(secondRequest, { ...send, targetMessageId: "other" }),
  ]);
  expect(await loadContextHandoffs(root, factoryId)).toHaveLength(2);
  expect(await loadContextHandoffs(root, "factory_foreign")).toEqual([]);
  const raw = JSON.parse(await readFile(path.join(root, "context-handoffs.v1.json"), "utf8"));
  expect(raw.schemaVersion).toBe(1);
  expect(raw.factoryId).toBe(factoryId);
});

test("receipt write failure never propagates into a running station", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-context-unwritable-"));
  const blocked = path.join(root, "not-a-directory");
  await writeFile(blocked, "occupied");
  const recorder = createContextHandoffRecorder({ root: blocked, factoryId });
  recorder.register(request, [source]);
  await expect(recorder.accepted(request, send)).resolves.toBeUndefined();
});
