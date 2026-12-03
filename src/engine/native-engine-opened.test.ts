import { expect, test } from "vitest";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { formTeam } from "../formation/form-team.shared";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { StationExecutor, WorkflowRunHandle, WorkflowEngine } from "../ports.shared";
import {
  createEngineContext,
  createNativeWorkflowEngine,
  detachNativeEngineRun,
  type NativeCheckpoint,
} from "./native-engine.server";

async function input() {
  const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
  const assembly = softwarePrPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "claude/opus",
    documentationProvider: "claude/opus",
    providerPool: ["claude/opus", "codex/gpt-5.5"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  const formed = formTeam({
    pack: pack.pack,
    assembly,
    bindings: [
      { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      { provider: "codex/gpt-5.5", independenceClass: "openai-codex", healthy: true },
    ],
  });
  return {
    factoryId: "opened_contract",
    assembly,
    plan: formed.plan,
    goal: "Controlled native engine opened ownership",
  };
}

function executor(journal: string[]): StationExecutor {
  return {
    async run(request) {
      journal.push("executor");
      return {
        stationId: request.stationId,
        rawText: "",
        exitStatus: "canceled",
        outcome: "blocked",
      };
    },
    async steer(request) {
      return { commandId: request.commandId, accepted: false };
    },
  };
}

test("start notifies once with the returned handle before executor admission", async () => {
  const journal: string[] = [],
    handles: WorkflowRunHandle[] = [];
  const engine = createNativeWorkflowEngine({
    onRunOpened(handle) {
      journal.push("opened");
      handles.push(handle);
      return undefined;
    },
  });
  const handle = await engine.start(await input(), createEngineContext(executor(journal)));
  try {
    expect(handles).toEqual([handle]);
    await expect
      .poll(() => journal.includes("executor"), { timeout: 1_000, interval: 5 })
      .toBe(true);
    expect(journal[0]).toBe("opened");
  } finally {
    detachNativeEngineRun(engine, "opened_contract");
    await handle.dispose();
  }
});

test("waiting-for-provider startup still notifies exactly once without executor work", async () => {
  const journal: string[] = [],
    handles: WorkflowRunHandle[] = [];
  const engine = createNativeWorkflowEngine({
    onRunOpened(handle) {
      journal.push("opened");
      handles.push(handle);
      return undefined;
    },
  });
  const request = await input();
  const handle = await engine.start(
    { ...request, plan: { ...request.plan, resolvedAssurance: "waiting_for_provider" } },
    createEngineContext(executor(journal)),
  );
  try {
    expect(handles).toEqual([handle]);
    expect(journal).toEqual(["opened"]);
  } finally {
    detachNativeEngineRun(engine, request.factoryId);
    await handle.dispose();
  }
});

test("restore notifies before enqueue and synchronous detach prevents executor admission", async () => {
  const request = await input(),
    checkpoints = new Map<string, NativeCheckpoint>(),
    journal: string[] = [];
  const first: WorkflowEngine = createNativeWorkflowEngine({
    checkpoints,
    onRunOpened() {
      detachNativeEngineRun(first, request.factoryId);
      return undefined;
    },
  });
  const initial = await first.start(request, createEngineContext(executor(journal)));
  const saved = structuredClone(checkpoints.get(request.factoryId)!);
  expect(saved.tasks.some((task) => task.status === "queued")).toBe(true);
  detachNativeEngineRun(first, request.factoryId);
  await initial.dispose();
  const controlJournal: string[] = [];
  const control = createNativeWorkflowEngine({
    checkpoints: new Map([[request.factoryId, structuredClone(saved)]]),
  });
  const controlHandle = await control.restore(
    { factoryId: request.factoryId, epoch: 2 },
    createEngineContext(executor(controlJournal)),
  );
  try {
    await expect
      .poll(() => controlJournal.includes("executor"), { timeout: 1_000, interval: 5 })
      .toBe(true);
  } finally {
    detachNativeEngineRun(control, request.factoryId);
    await controlHandle.dispose();
  }
  const handles: WorkflowRunHandle[] = [];
  const restored: WorkflowEngine = createNativeWorkflowEngine({
    checkpoints: new Map([[request.factoryId, structuredClone(saved)]]),
    onRunOpened(handle) {
      handles.push(handle);
      journal.push("opened");
      detachNativeEngineRun(restored, request.factoryId);
      return undefined;
    },
  });
  const handle = await restored.restore(
    { factoryId: request.factoryId, epoch: 2 },
    createEngineContext(executor(journal)),
  );
  const disposal = handle.dispose();
  try {
    expect(handles).toEqual([handle]);
    await disposal;
    expect(journal).toEqual(["opened"]);
  } finally {
    detachNativeEngineRun(restored, request.factoryId);
    await disposal;
  }
});

test("throwing opened notification detaches the run without enqueue and preserves its cleanup handle", async () => {
  const request = await input(),
    checkpoints = new Map<string, NativeCheckpoint>(),
    journal: string[] = [],
    handles: WorkflowRunHandle[] = [];
  let fail = true;
  const engine: WorkflowEngine = createNativeWorkflowEngine({
    checkpoints,
    onRunOpened(handle) {
      handles.push(handle);
      journal.push("opened");
      if (fail) throw new Error("Controlled registration failure");
      detachNativeEngineRun(engine, request.factoryId);
      return undefined;
    },
  });
  await expect(engine.start(request, createEngineContext(executor(journal)))).rejects.toThrow(
    "Controlled registration failure",
  );
  expect(handles).toHaveLength(1);
  await handles[0]!.dispose();
  expect(checkpoints.has(request.factoryId)).toBe(true);
  expect(journal).toEqual(["opened"]);
  fail = false;
  const next = await engine.start(request, createEngineContext(executor(journal)));
  const disposal = next.dispose();
  try {
    expect(next).toBe(handles[1]);
    await disposal;
    expect(journal).toEqual(["opened", "opened"]);
  } finally {
    detachNativeEngineRun(engine, request.factoryId);
    await disposal;
  }
});
