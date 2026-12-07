import { afterEach, expect, test, vi } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import type { StationExecutor, StationRunRequest, StationRunResult } from "../ports.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  type NativeCheckpoint,
} from "./native-engine.server";

const assembly = () =>
  softwareApplicationPreset({
    packDigest: `sha256:${"ab".repeat(32)}`,
    defaultMakerProvider: "claude/claude-haiku-4-5",
    documentationProvider: "claude/claude-haiku-4-5",
    providerPool: ["claude/claude-haiku-4-5", "codex/gpt-6-luna"],
    resolvedProviderClasses: { claude: "anthropic-claude", codex: "openai-codex" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
const plan: FactoryPlan = {
  revision: 1,
  resolvedAssurance: "independent",
  stations: [
    {
      stationId: "station_maker",
      role: "implementation",
      skillId: "implementation",
      provider: "claude/claude-haiku-4-5",
      independenceClass: "anthropic-claude",
      providerPin: "required",
      authority: "write",
      parallelizable: false,
      reviewsOutput: null,
    },
    {
      stationId: "station_checker",
      role: "checking",
      skillId: "checking",
      provider: "codex/gpt-6-luna",
      independenceClass: "openai-codex",
      providerPin: "required",
      authority: "verify",
      parallelizable: false,
      reviewsOutput: "implementation",
    },
  ],
};
class Manual implements StationExecutor {
  requests: StationRunRequest[] = [];
  pending = new Map<string, (result: StationRunResult) => void>();
  async run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult> {
    this.requests.push(request);
    return new Promise((resolve) => {
      this.pending.set(request.stationId, resolve);
      signal.addEventListener(
        "abort",
        () =>
          resolve({
            stationId: request.stationId,
            rawText: "",
            exitStatus: "canceled",
            outcome: "blocked",
          }),
        { once: true },
      );
    });
  }
  async steer() {
    return { commandId: "unused", accepted: false };
  }
  finish(id: string, text: string) {
    const request = this.requests.filter((x) => x.stationId === id).at(-1)!;
    const resolve = this.pending.get(id);
    if (!resolve) throw Error("No pending station");
    this.pending.delete(id);
    resolve({
      stationId: id,
      rawText: text,
      exitStatus: "completed",
      outcome: "completed",
      resolvedBinding: {
        provider: request.provider,
        independenceClass: request.independenceClass!,
        agentId: `fixture-${id}`,
        generation: this.requests.filter((x) => x.stationId === id).length,
      },
    });
  }
}
async function until(predicate: () => boolean) {
  await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 1500, interval: 5 });
}
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((f) => f());
  vi.restoreAllMocks();
});

test("normal Factory runs have no automatic elapsed-time or attempt ceiling", async () => {
  const checkpoints = new Map<string, NativeCheckpoint>(),
    runner = new Manual();
  const engine = createNativeWorkflowEngine({ checkpoints });
  cleanup.push(() => detachNativeEngineRun(engine, "factory_untilcomplete"));
  await engine.start(
    { factoryId: "factory_untilcomplete", assembly: assembly(), plan },
    createEngineContext(runner),
  );
  await until(() => runner.requests.length === 1);
  expect(runner.requests[0]?.recoveryDeadline).toEqual({ kind: "unbounded" });
  expect(runner.requests[0]?.timeoutMs).toBeUndefined();
  expect(runner.requests[0]?.recoveryParentAttempts).toEqual({ kind: "unbounded" });
});

test("next-day legacy checkpoint continues only Checker with the completed Maker and exact pin", async () => {
  const checkpoints = new Map<string, NativeCheckpoint>(),
    runner = new Manual();
  const engine = createNativeWorkflowEngine({ checkpoints });
  cleanup.push(() => detachNativeEngineRun(engine, "factory_nextday"));
  await engine.start(
    { factoryId: "factory_nextday", assembly: assembly(), plan },
    createEngineContext(runner),
  );
  await until(() => runner.requests.length === 1);
  runner.finish("station_maker", '{"ok":true}');
  await until(() => runner.requests.length === 2);
  detachNativeEngineRun(engine, "factory_nextday");
  const saved = structuredClone(checkpoints.get("factory_nextday")!);
  delete (saved.assembly as { executionPolicyVersion?: number }).executionPolicyVersion;
  Object.assign(saved.assembly.limits, {
    maxGenerationsPerRole: 5,
    stationTimeoutMinutes: 45,
    maxWallTimeMinutes: 180,
  });
  const yesterday = Date.now() - 86400000;
  saved.recoveryDeadline = { kind: "recorded", at: yesterday };
  saved.tasks.forEach((task) => {
    task.recoveryDeadline = { kind: "recorded", at: yesterday };
  });
  const maker = structuredClone(saved.tasks[0]!);
  saved.tasks[1]!.attempts = 11;
  saved.tasks[1]!.generation = 11;
  checkpoints.set(saved.factoryId, saved);
  const next = new Manual();
  const handle = await engine.restore(
    { factoryId: saved.factoryId, epoch: 2 },
    createEngineContext(next),
  );
  await until(() => next.requests.length === 1);
  expect(next.requests.map((x) => x.stationId)).toEqual(["station_checker"]);
  expect(next.requests[0]).toMatchObject({
    provider: "codex/gpt-6-luna",
    providerPin: "required",
    recoveryDeadline: { kind: "unbounded" },
    recoveryParentAttempts: { kind: "unbounded" },
  });
  next.finish("station_checker", '{"verdict":"accept","blocking":[]}');
  await until(() => handle.snapshot().tasks.every((t) => t.status === "completed"));
  expect(checkpoints.get(saved.factoryId)?.tasks[0]).toEqual(maker);
});

test("productive review repairs continue beyond the former five-generation ceiling", async () => {
  const runner = new Manual(),
    engine = createNativeWorkflowEngine();
  cleanup.push(() => detachNativeEngineRun(engine, "factory_manyrepairs"));
  const handle = await engine.start(
    { factoryId: "factory_manyrepairs", assembly: assembly(), plan },
    createEngineContext(runner),
  );
  for (let round = 0; round < 7; round++) {
    await until(() => runner.requests.length === round * 2 + 1);
    runner.finish("station_maker", '{"ok":true}');
    await until(() => runner.requests.length === round * 2 + 2);
    runner.finish(
      "station_checker",
      round === 6
        ? '{"verdict":"accept","blocking":[]}'
        : JSON.stringify({ verdict: "reject", blocking: [{ issue: `Fix finding ${round}` }] }),
    );
  }
  await until(() => handle.snapshot().tasks.every((t) => t.status === "completed"));
  expect(runner.requests.filter((x) => x.stationId === "station_maker")).toHaveLength(7);
});

test("explicit limits remain finite and are retained through restart", async () => {
  const selected = assembly();
  selected.limits.stationTimeoutMinutes = 2;
  selected.limits.maxWallTimeMinutes = 3;
  selected.limits.maxGenerationsPerRole = 1;
  const checkpoints = new Map<string, NativeCheckpoint>(),
    runner = new Manual();
  const engine = createNativeWorkflowEngine({ checkpoints });
  cleanup.push(() => detachNativeEngineRun(engine, "factory_chosenlimits"));
  const handle = await engine.start(
    { factoryId: "factory_chosenlimits", assembly: selected, plan },
    createEngineContext(runner),
  );
  await until(() => runner.requests.length === 1);
  const deadline = runner.requests[0]!.recoveryDeadline;
  expect(deadline?.kind).toBe("recorded");
  expect(runner.requests[0]?.timeoutMs).toBe(120000);
  expect(runner.requests[0]?.recoveryParentAttempts).toEqual({ limit: 1, used: 1 });
  runner.finish("station_maker", '{"ok":true}');
  await until(() => runner.requests.length === 2);
  runner.finish(
    "station_checker",
    '{"verdict":"reject","blocking":[{"issue":"Required control is missing"}]}',
  );
  await until(() => handle.snapshot().tasks.some((t) => t.status === "failed"));
  expect(runner.requests.filter((x) => x.stationId === "station_maker")).toHaveLength(1);
});

test("a user-paused Checker stays paused after next-day restore", async () => {
  const checkpoints = new Map<string, NativeCheckpoint>(),
    runner = new Manual();
  const engine = createNativeWorkflowEngine({ checkpoints });
  cleanup.push(() => detachNativeEngineRun(engine, "factory_pausednextday"));
  const handle = await engine.start(
    { factoryId: "factory_pausednextday", assembly: assembly(), plan },
    createEngineContext(runner),
  );
  await until(() => runner.requests.length === 1);
  runner.finish("station_maker", '{"ok":true}');
  await until(() => runner.requests.length === 2);
  await handle.command({
    id: "user-paused",
    kind: "pause_station",
    stationId: "station_checker",
    expectedGeneration: 1,
    expectedRevision: handle.snapshot().revision,
  });
  await until(() => handle.snapshot().tasks[1]?.status === "waiting");
  detachNativeEngineRun(engine, "factory_pausednextday");
  const before = structuredClone(checkpoints.get("factory_pausednextday")!);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400000);
  const next = new Manual();
  const restored = await engine.restore(
    { factoryId: before.factoryId, epoch: 2 },
    createEngineContext(next),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(next.requests).toHaveLength(0);
  expect(restored.snapshot().tasks[1]?.status).toBe("waiting");
  expect(checkpoints.get(before.factoryId)?.tasks[1]).toMatchObject({
    pausedBy: "you",
    controlState: "paused",
  });
});

test("Stop cancels the live Checker and prevents further automatic work", async () => {
  const runner = new Manual(),
    engine = createNativeWorkflowEngine();
  const handle = await engine.start(
    { factoryId: "factory_stopuntilcomplete", assembly: assembly(), plan },
    createEngineContext(runner),
  );
  await until(() => runner.requests.length === 1);
  runner.finish("station_maker", '{"ok":true}');
  await until(() => runner.requests.length === 2);
  await handle.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runner.requests.map((x) => x.stationId)).toEqual(["station_maker", "station_checker"]);
  expect(handle.snapshot().tasks[0]?.status).toBe("completed");
});

test("uncertain native-goal ownership stops blind retries without starting another writer", async () => {
  const runner = new Manual();
  const uncertain: StationExecutor = {
    steer: () => runner.steer(),
    run: async (request) => {
      runner.requests.push(request);
      return {
        stationId: request.stationId,
        rawText: JSON.stringify({
          ok: false,
          code: "native_goal_settlement_unconfirmed",
          message: "The prior native goal may still schedule work.",
        }),
        exitStatus: "failed",
        outcome: "failed",
      };
    },
  };
  const engine = createNativeWorkflowEngine();
  cleanup.push(() => detachNativeEngineRun(engine, "factory_uncertainowner"));
  const handle = await engine.start(
    { factoryId: "factory_uncertainowner", assembly: assembly(), plan },
    createEngineContext(uncertain),
  );
  await until(() => handle.snapshot().tasks[0]?.status === "failed");
  expect(runner.requests).toHaveLength(1);
});
