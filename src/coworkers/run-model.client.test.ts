import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { CoworkerStore } from "./store.server";
import { newCoworkerRun } from "./run-record.server";
import { openCoworkerRunModel, type CoworkerRunModelPorts } from "./run-model.client";
import type { CoworkerLaunch, CoworkerRun } from "./run-contracts.shared";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(select = true) {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-run-form-"));
  roots.push(root);
  const library = await new CoworkerStore(root, path.join(root, "documents")).load();
  const requests: CoworkerLaunch[] = [],
    navigations: string[] = [],
    history: CoworkerRun[] = [];
  let reject = false,
    nextRequest = 0;
  const ports: CoworkerRunModelPorts = {
    library: async () => structuredClone(library),
    models: async () => ({ ok: true, models: ["mock/ten-second-stream"], message: null }),
    list: async () => ({ ok: true, runs: history }),
    launch: async (input) => {
      requests.push(structuredClone(input));
      if (reject) throw new Error("Reply lost");
      const configuration = library.coworkers.find((item) => item.id === input.coworkerId)!;
      const run = newCoworkerRun(
        input,
        { sourceRevision: library.revision, configuration, assets: [] },
        [],
      );
      return { ok: true, run };
    },
    get: async () => ({ ok: true, run: history[0] }),
    stop: async () => ({ ok: true, run: history[0] }),
    navigate: (id) => {
      navigations.push(id);
    },
  };
  const model = openCoworkerRunModel("origin", ports, undefined, () => `request_${++nextRequest}`);
  await model.load();
  if (select) model.select(library.coworkers[0]!.id);
  return {
    library,
    requests,
    navigations,
    history,
    ports,
    model,
    reject(value: boolean) {
      reject = value;
    },
  };
}
test("empty task and unavailable model never launch, and validation preserves the draft", async () => {
  const f = await fixture();
  await f.model.launch();
  expect(f.requests).toHaveLength(0);
  expect(f.model.getState().error).toContain("Describe");
  f.model.edit({ task: "Research the market", model: "other/unavailable" });
  await f.model.launch();
  expect(f.requests).toHaveLength(0);
  expect(f.model.getState().task).toBe("Research the market");
  expect(f.model.getState().model).toBe("other/unavailable");
});
test("an uncertain launch freezes the exact request and retries it without starting a second run", async () => {
  const f = await fixture();
  f.model.edit({ task: "Create a report", model: "mock/ten-second-stream" });
  f.reject(true);
  await f.model.launch();
  f.model.edit({ task: "Changed task" });
  f.model.select(f.library.coworkers[1]!.id);
  expect(f.model.getState().task).toBe("Create a report");
  f.reject(false);
  await f.model.launch();
  expect(f.requests).toHaveLength(2);
  expect(f.requests[1]).toEqual(f.requests[0]);
  expect(f.model.getState().pendingLaunch).toBeNull();
  expect(f.model.getState().run?.task).toBe("Create a report");
});
test("switching coworkers and refreshing preserves task text and an explicitly unavailable model", async () => {
  const f = await fixture();
  f.model.edit({ task: "Keep my task" });
  f.model.select(f.library.coworkers[1]!.id);
  f.model.edit({ model: "old/pinned" });
  await f.model.load();
  expect(f.model.getState()).toMatchObject({
    task: "Keep my task",
    model: "old/pinned",
    selectedId: f.library.coworkers[1]!.id,
  });
});
test("a same-path sibling run never takes over the current workspace, and a returned owner ID controls navigation", async () => {
  const f = await fixture();
  f.model.edit({ task: "Create a report", model: "mock/ten-second-stream" });
  await f.model.launch();
  const run = f.model.getState().run!;
  f.history.push({ ...run, workspaceId: "different-workspace", revision: run.revision + 1 });
  f.model.newRun();
  await f.model.load();
  expect(f.model.getState().run).toBeNull();
  f.model.open(f.history[0]!);
  expect(f.navigations).toEqual(["different-workspace"]);
});
test("a late poll cannot overwrite a confirmed stop or restore a dismissed run", async () => {
  const f = await fixture();
  f.model.edit({ task: "Create a report", model: "mock/ten-second-stream" });
  await f.model.launch();
  const run = f.model.getState().run!;
  let reply!: (value: unknown) => void;
  f.model.replacePorts({
    ...f.ports,
    get: () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
    stop: async () => ({
      ok: true,
      run: { ...run, revision: run.revision + 2, status: "stopped" },
    }),
  });
  const poll = f.model.poll();
  await f.model.stop();
  reply({ ok: true, run: { ...run, revision: run.revision + 1 } });
  await poll;
  expect(f.model.getState().run?.status).toBe("stopped");
  const next = f.model.poll();
  f.model.newRun();
  reply({ ok: true, run });
  await next;
  expect(f.model.getState().run).toBeNull();
});

test("launch navigation happens once; later observations never steal workspace focus", async () => {
  const f = await fixture();
  f.model.edit({ task: "Create a report", model: "mock/ten-second-stream" });
  await f.model.launch();
  const run = f.model.getState().run!;
  f.history.push({ ...run, workspaceId: "run-workspace", revision: run.revision + 1 });
  await f.model.poll();
  await f.model.poll();
  expect(f.navigations).toEqual(["run-workspace"]);
  f.model.open(f.history[0]!);
  expect(f.navigations).toEqual(["run-workspace", "run-workspace"]);
});

test("a new tab requires an explicit coworker and retains the task while changing roles", async () => {
  const f = await fixture(false);
  expect(f.model.getState().selectedId).toBeNull();
  f.model.edit({ task: "Preserve my brief" });
  await f.model.launch();
  expect(f.requests).toHaveLength(0);
  expect(f.model.getState().error).toContain("Choose a coworker");
  f.model.select("coworker_approach");
  f.model.edit({ saveFolder: "/custom/output", model: "mock/ten-second-stream" });
  f.model.select("coworker_approach");
  expect(f.model.getState()).toMatchObject({
    task: "Preserve my brief",
    saveFolder: "/custom/output",
    model: "mock/ten-second-stream",
  });
});
test("a chooser never reopens a sibling run; a named run restores only its own conversation", async () => {
  const f = await fixture();
  f.model.edit({ task: "First report", model: "mock/ten-second-stream" });
  await f.model.launch();
  const first = { ...f.model.getState().run!, workspaceId: "origin" };
  f.history.push(first, { ...first, id: "coworker_run_" + "b".repeat(32), task: "Sibling report" });
  const chooser = openCoworkerRunModel("origin", f.ports, undefined, undefined, {
    restoreWorkspaceRun: false,
  });
  await chooser.load();
  expect(chooser.getState().run).toBeNull();
  const restored = openCoworkerRunModel("origin", f.ports, undefined, undefined, {
    runId: first.id,
  });
  await restored.load();
  expect(restored.getState().run?.task).toBe("First report");
});
