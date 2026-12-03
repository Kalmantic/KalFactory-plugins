import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { AgentRecoveryOwnerRequest } from "@openkals/plugin/server";
import { CoworkerStore } from "./store.server";
import { CoworkerRunStore } from "./run-store.server";
import {
  CoworkerRunService,
  type CoworkerRunPorts,
  type CoworkerAgentObservation,
} from "./run-service.server";
import { recoverCoworkerRun } from "./run-recovery.server";
import { handleAgentRecoveryOwner } from "./run-handlers.server";
import type { PluginHandlerContext } from "@openkals/plugin/server";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-quota-owner-"));
  roots.push(root);
  const origin = path.join(root, "origin");
  await mkdir(origin);
  const library = new CoworkerStore(path.join(root, "library"), path.join(root, "outputs"));
  const store = new CoworkerRunStore(path.join(root, "runs"));
  const observed: CoworkerAgentObservation = {
    id: "coworker-agent",
    workspaceId: "origin",
    model: "claude/haiku",
    status: "error",
    attentionReason: "error",
    lastError: "Usage limit reached",
  };
  let cancels = 0;
  const control = { rejectCancel: false };
  const ports: CoworkerRunPorts = {
    workspace: async () => ({ id: "origin", directory: origin }),
    models: async () => ({ models: ["claude/haiku", "codex/gpt-6-luna"], message: null }),
    createWorkspace: async () => ({ id: "origin", directory: origin }),
    createAgent: async () => ({ id: observed.id }),
    findAgents: async () => [observed],
    agent: async () => ({ ...observed }),
    lastResult: async () => ({ status: "error", error: observed.lastError }),
    cancel: async () => {
      if (control.rejectCancel) throw new Error("Pending recovery did not confirm stopping");
      cancels++;
      observed.status = "idle";
    },
  };
  const service = new CoworkerRunService(library, store, ports);
  const config = (await library.load()).coworkers[0]!;
  const launched = await service.launch({
    requestId: "original",
    originWorkspaceId: "origin",
    coworkerId: config.id,
    expectedRevision: 0,
    task: "Finish the original report.",
    saveFolder: path.join(root, "outputs"),
    model: "claude/haiku",
    additionalReferences: [],
  });
  await service.settle(launched.id);
  const run = await store.get(launched.id);
  if (!run) throw new Error("Missing run");
  await writeFile(path.join(run.directory, "Outputs", "partial.md"), "Unverified retained work");
  const input: Extract<AgentRecoveryOwnerRequest, { operation: "inspect" }> = {
    scope: "coworker",
    operation: "inspect",
    ownerId: run.id,
    agentId: observed.id,
    workspaceId: "origin",
    cwd: run.directory,
    sourceModel: "claude/haiku",
    failureId: "quota-failure-one",
    systemPromptSha256: createHash("sha256").update(run.systemPrompt).digest("hex"),
  };
  return {
    service,
    store,
    run,
    observed,
    input,
    cancels: () => cancels,
    control,
    reopen: () => new CoworkerRunService(library, new CoworkerRunStore(store.root), ports),
  };
}

test("owner admission retains the launch snapshot and records a separately acknowledged execution model", async () => {
  const f = await fixture();
  const ready = await recoverCoworkerRun(f.service, f.input);
  expect(ready.kind).toBe("ready");
  if (ready.kind !== "ready") throw new Error("Owner withheld admission");
  expect(ready.constraints).toMatchObject({
    goal: {
      kind: "recorded",
      id: f.run.id,
      revision: f.run.fingerprint,
      objective: f.run.task,
      status: "active",
    },
    pin: { kind: "preferred", binding: f.run.model },
  });
  const admit = {
    ...f.input,
    operation: "admit" as const,
    revision: ready.revision,
    targetModel: "codex/gpt-6-luna",
    requestId: "quota-recovery-one",
  };
  expect((await recoverCoworkerRun(f.service, admit)).kind).toBe("ready");
  expect((await f.store.get(f.run.id))?.recovery?.phase).toBe("admitted");
  expect((await f.store.get(f.run.id))?.executionModel).toBeUndefined();
  f.observed.model = "codex/gpt-6-luna";
  f.observed.status = "running";
  f.observed.attentionReason = null;
  await recoverCoworkerRun(f.service, {
    ...f.input,
    operation: "settle",
    outcome: "healed",
    targetModel: "codex/gpt-6-luna",
    message: "Continued on the confirmed replacement.",
  });
  const run = await f.store.get(f.run.id);
  expect(run?.model).toBe("claude/haiku");
  expect(run?.snapshot).toEqual(f.run.snapshot);
  expect(run?.executionModel).toBe("codex/gpt-6-luna");
  expect((await f.service.continue(f.run.id, [])).executionModel).toBe("codex/gpt-6-luna");
  expect(await readFile(path.join(f.run.directory, "Outputs", "partial.md"), "utf8")).toBe(
    "Unverified retained work",
  );
});

test("Stop while the failed conversation is inactive also cancels pending recovery", async () => {
  const f = await fixture();
  const ready = await recoverCoworkerRun(f.service, f.input);
  if (ready.kind !== "ready") throw new Error("Expected owner readiness");
  await f.service.stop(f.run.id);
  expect(f.cancels()).toBe(1);
  expect(
    await recoverCoworkerRun(f.service, {
      ...f.input,
      operation: "admit",
      revision: ready.revision,
      targetModel: "codex/gpt-6-luna",
      requestId: "quota-recovery-one",
    }),
  ).toMatchObject({ kind: "blocked", reason: "canceled" });
});

test("an admitted continuation survives owner restart without granting replay", async () => {
  const f = await fixture();
  const ready = await recoverCoworkerRun(f.service, f.input);
  if (ready.kind !== "ready") throw new Error("Expected owner readiness");
  const admit = {
    ...f.input,
    operation: "admit" as const,
    revision: ready.revision,
    targetModel: "codex/gpt-6-luna",
    requestId: "quota-recovery-one",
  };
  await recoverCoworkerRun(f.service, admit);
  const revision = (await f.store.get(f.run.id))?.revision;
  expect((await recoverCoworkerRun(f.reopen(), admit)).kind).toBe("ready");
  expect((await f.store.get(f.run.id))?.revision).toBe(revision);
  expect(await recoverCoworkerRun(f.reopen(), f.input)).toMatchObject({
    kind: "blocked",
    reason: "owner_not_checked",
  });
});

test("an unconfirmed recovery cancellation never records a stopped coworker", async () => {
  const f = await fixture();
  f.control.rejectCancel = true;
  await expect(f.service.stop(f.run.id)).rejects.toMatchObject({ code: "stop_unconfirmed" });
  expect((await f.store.get(f.run.id))?.stopRequested).toBe(true);
  expect((await f.store.get(f.run.id))?.status).not.toBe("stopped");
});

async function admit(f: Awaited<ReturnType<typeof fixture>>) {
  const ready = await recoverCoworkerRun(f.service, f.input);
  if (ready.kind !== "ready") throw new Error("Expected owner readiness");
  await recoverCoworkerRun(f.service, {
    ...f.input,
    operation: "admit",
    revision: ready.revision,
    targetModel: "codex/gpt-6-luna",
    requestId: "quota-recovery-one",
  });
}

test("polling retains the recovery explanation while the previous provider still reports quota", async () => {
  const f = await fixture();
  await admit(f);
  const pending = await f.service.get(f.run.id);
  expect(pending.status).toBe("working");
  expect(pending.reason).toContain("Recovering from claude/haiku to codex/gpt-6-luna");
  expect(pending.outputs.some((output) => output.state === "verified")).toBe(false);
  await expect(f.service.continue(f.run.id, [])).rejects.toMatchObject({
    code: "recovery_pending",
  });
});

test("a late recovery acknowledgement cannot undo an acknowledged Stop", async () => {
  const f = await fixture();
  await admit(f);
  await f.service.stop(f.run.id);
  f.observed.model = "codex/gpt-6-luna";
  await recoverCoworkerRun(f.service, {
    ...f.input,
    operation: "settle",
    outcome: "healed",
    targetModel: "codex/gpt-6-luna",
    message: "Replacement started before Stop.",
  });
  expect((await f.service.get(f.run.id)).status).toBe("stopped");
  expect((await f.store.get(f.run.id))?.executionModel).toBe("codex/gpt-6-luna");
});

test("a canceled recovery receipt does not invent an acknowledged Stop", async () => {
  const f = await fixture();
  await admit(f);
  f.control.rejectCancel = true;
  await expect(f.service.stop(f.run.id)).rejects.toMatchObject({ code: "stop_unconfirmed" });
  await recoverCoworkerRun(f.service, {
    ...f.input,
    operation: "settle",
    outcome: "uncertain",
    reason: "canceled",
    targetModel: "codex/gpt-6-luna",
    message: "Startup acknowledgement was lost.",
  });
  const run = await f.service.get(f.run.id);
  expect(run.status).toBe("needs_input");
  expect(run.reason).toContain("Stopping was not acknowledged");
});

test("a newer terminal failure supersedes an old pending receipt without replaying it", async () => {
  const f = await fixture();
  await admit(f);
  f.observed.model = "codex/gpt-6-luna";
  const next = { ...f.input, sourceModel: "codex/gpt-6-luna", failureId: "quota-failure-two" };
  const ready = await recoverCoworkerRun(f.service, next);
  expect(ready.kind).toBe("ready");
  if (ready.kind !== "ready") throw new Error("Expected newer failure readiness");
  await recoverCoworkerRun(f.service, {
    ...next,
    operation: "admit",
    revision: ready.revision,
    targetModel: "pi/minimax/MiniMax-M3.1-Flash",
    requestId: "quota-recovery-two",
  });
  await recoverCoworkerRun(f.service, {
    ...f.input,
    operation: "settle",
    outcome: "healed",
    targetModel: "codex/gpt-6-luna",
    message: "Stale earlier acknowledgement.",
  });
  expect((await f.store.get(f.run.id))?.recovery).toMatchObject({
    failureId: "quota-failure-two",
    phase: "admitted",
    targetModel: "pi/minimax/MiniMax-M3.1-Flash",
  });
});

test.each([undefined, false, true])(
  "a UI or older host caller (%s) cannot grant automatic work",
  async (canSteer) => {
    const f = await fixture();
    const context: PluginHandlerContext = {
      get openkals(): PluginHandlerContext["openkals"] {
        throw new Error("The host API must not be reached");
      },
      caller:
        canSteer === undefined
          ? undefined
          : {
              sessionId: "browser",
              clientId: "browser",
              identity: null,
              isOwner: canSteer,
              canSteer,
            },
    };
    expect(await handleAgentRecoveryOwner(f.input, context)).toMatchObject({
      kind: "blocked",
      reason: "owner_not_checked",
    });
  },
);

test("the original creation acknowledgement can settle while recovery is loading its run", async () => {
  const f = await fixture();
  const gate = () => {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };
  const creating = gate(),
    acknowledge = gate(),
    loaded = gate(),
    returnLoaded = gate();
  f.service.ports.createAgent = async () => {
    creating.release();
    await acknowledge.promise;
    return { id: f.observed.id };
  };
  // Agent history may lag the original create response; only its captured ACK
  // identifies the conversation until history catches up.
  f.service.ports.findAgents = async () => [];
  const launch = await f.service.launch({
    requestId: "delayed-create",
    originWorkspaceId: "origin",
    coworkerId: f.run.snapshot.configuration.id,
    expectedRevision: 0,
    task: "Continue after an immediate quota failure.",
    saveFolder: f.run.saveFolder,
    model: "claude/haiku",
    additionalReferences: [],
  });
  await creating.promise;
  const input = {
    ...f.input,
    ownerId: launch.id,
    cwd: launch.directory,
    systemPromptSha256: createHash("sha256").update(launch.systemPrompt).digest("hex"),
  };
  const get = f.store.get.bind(f.store);
  let hold = true;
  f.store.get = async (id) => {
    const run = await get(id);
    if (hold && id === launch.id) {
      hold = false;
      loaded.release();
      await returnLoaded.promise;
    }
    return run;
  };
  const recovery = recoverCoworkerRun(f.service, input);
  await loaded.promise;
  acknowledge.release();
  await f.service.settle(launch.id);
  returnLoaded.release();
  expect(await recovery).toMatchObject({ kind: "ready" });
  expect((await f.store.get(launch.id))?.agentId).toBe(f.observed.id);
});
