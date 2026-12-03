import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { CoworkerStore } from "./store.server";
import { CoworkerRunStore } from "./run-store.server";
import {
  CoworkerRunService,
  type CoworkerRunPorts,
  type CoworkerAgentObservation,
} from "./run-service.server";
import type { CoworkerLaunch, CoworkerRun } from "./run-contracts.shared";
import { newCoworkerRun } from "./run-record.server";

const fixtures: Array<{ root: string; close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-runs-")),
    origin = path.join(root, "origin"),
    output = path.join(root, "documents");
  await mkdir(origin);
  const library = new CoworkerStore(path.join(root, "library"), output),
    store = new CoworkerRunStore(path.join(root, "runs"));
  const agents = new Map<string, CoworkerAgentObservation>(),
    creates: CoworkerRun[] = [],
    workspaces: CoworkerRun[] = [];
  const control: {
    rejectCreate?: boolean;
    loseReply?: boolean;
    createWait?: Promise<void>;
    createEntered?: () => void;
    rejectCancel?: boolean;
    observationWait?: Promise<void>;
    observationEntered?: () => void;
    canceled?: boolean;
  } = {};
  const ports: CoworkerRunPorts = {
    workspace: async (id) => (id === "origin" ? { id, directory: origin } : null),
    models: async () => ({ models: ["claude/claude-haiku-4-5"], message: null }),
    createWorkspace: async (run) => {
      workspaces.push(run);
      return { id: `workspace_${run.id}`, directory: run.directory };
    },
    createAgent: async (run) => {
      creates.push(structuredClone(run));
      if (control.rejectCreate) throw new Error("Create reply unavailable");
      const id = `agent_${creates.length}`;
      agents.set(id, {
        id,
        workspaceId: run.workspaceId,
        model: run.model,
        status: "running",
        attentionReason: null,
        lastError: null,
      });
      control.createEntered?.();
      await control.createWait;
      if (control.loseReply) throw new Error("Create acknowledgement lost");
      return { id };
    },
    findAgents: async () => [...agents.values()].map((agent) => ({ ...agent })),
    agent: async (id) => {
      const agent = agents.get(id);
      const captured = agent ? { ...agent } : null;
      const wait = control.observationWait;
      control.observationWait = undefined;
      control.observationEntered?.();
      await wait;
      return captured;
    },
    lastResult: async () => ({
      status: "idle",
      error: null,
      ...(control.canceled ? { canceledTurnId: "fixture-turn" } : {}),
    }),
    cancel: async (id) => {
      if (control.rejectCancel) throw new Error("Provider refused stop");
      agents.get(id)!.status = "idle";
      control.canceled = true;
    },
  };
  const services: CoworkerRunService[] = [],
    ids = new Set<string>();
  const reopen = () => {
    const service = new CoworkerRunService(library, new CoworkerRunStore(store.root), ports);
    services.push(service);
    return service;
  };
  const service = reopen(),
    first = (await library.load()).coworkers[0]!;
  const input: CoworkerLaunch = {
    requestId: "request_one",
    originWorkspaceId: "origin",
    coworkerId: first.id,
    expectedRevision: 0,
    task: "Produce a source-backed report.",
    saveFolder: output,
    model: "claude/claude-haiku-4-5",
    additionalReferences: [],
  };
  const launch = async (request = input, owner = service) => {
    const run = await owner.launch(request);
    ids.add(run.id);
    return run;
  };
  fixtures.push({
    root,
    close: async () => {
      for (const owner of services) for (const id of ids) await owner.settle(id);
    },
  });
  return {
    root,
    output,
    library,
    store,
    ports,
    service,
    input,
    launch,
    reopen,
    agents,
    creates,
    workspaces,
    control,
  };
}
async function finishedProgress(run: CoworkerRun) {
  await writeFile(
    path.join(run.directory, "progress.json"),
    JSON.stringify({
      version: 1,
      status: "done",
      summary: "Evidence captured",
      steps: run.snapshot.configuration.checklist.map((step) => ({
        id: step.id,
        status: "done",
        note: "Checked",
      })),
    }),
  );
}

test("concurrent retries launch exactly one pinned conversation and preserve the captured configuration", async () => {
  const f = await fixture();
  const [left, right] = await Promise.all([f.launch(), f.launch()]);
  expect(left.id).toBe(right.id);
  await f.service.settle(left.id);
  expect(f.creates).toHaveLength(1);
  expect(f.workspaces).toHaveLength(0);
  expect(f.creates[0]).toMatchObject({
    model: f.input.model,
    task: f.input.task,
    workspaceId: "origin",
    sourceDirectory: path.join(f.root, "origin"),
  });
  for (const folder of ["Inputs", "Templates", "Outputs"])
    expect((await lstat(path.join(left.directory, folder))).isDirectory()).toBe(true);
  const library = await f.library.load();
  await f.library.save({
    expectedRevision: library.revision,
    coworker: { ...library.coworkers[0]!, instructions: "Later instructions", name: "Later name" },
  });
  const restored = await f.reopen().get(left.id);
  expect(restored.snapshot.configuration.name).toBe("Dan Shipper");
  expect(restored.systemPrompt).not.toContain("Later instructions");
  await f.launch();
  expect(f.creates).toHaveLength(1);
  await expect(f.service.launch({ ...f.input, task: "A different task" })).rejects.toMatchObject({
    code: "request_conflict",
  });
});
test.each(["empty task", "relative folder", "unsupported model"])(
  "invalid %s cannot start a worker or create a run",
  async (condition) => {
    const f = await fixture(),
      input = { ...f.input };
    if (condition === "empty task") input.task = "  ";
    if (condition === "relative folder") input.saveFolder = "relative";
    if (condition === "unsupported model") input.model = "claude/expensive-unconfirmed-model";
    await expect(f.service.launch(input)).rejects.toBeInstanceOf(Error);
    expect(f.creates).toHaveLength(0);
    expect(await f.store.list("origin")).toEqual([]);
  },
);
test("chat completion and structured done cannot complete a run with a missing required file", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  f.agents.get("agent_1")!.status = "idle";
  let result = await f.service.get(run.id);
  expect(result).toMatchObject({ status: "needs_input", progress: { state: "not_recorded" } });
  await finishedProgress(result);
  result = await f.service.get(run.id);
  expect(result).toMatchObject({ status: "needs_input", outputs: [{ state: "missing" }] });
  await writeFile(run.outputs[0]!.filePath, "# Real report\n\nEvidence and limitations.\n");
  result = await f.service.get(run.id);
  expect(result.status).toBe("completed");
  const original = await f.service.document(run.id, run.outputs[0]!.id);
  expect(Buffer.from(original.base64, "base64").toString()).toContain("Evidence and limitations");
  await rm(run.outputs[0]!.filePath);
  result = await f.service.get(run.id);
  expect(result.status).toBe("needs_input");
  expect(result.outputs[0]!.state).toBe("missing");
  await expect(f.service.document(run.id, run.outputs[0]!.id)).rejects.toMatchObject({
    code: "document_unavailable",
  });
});
test("unrecorded required steps and malformed progress withhold completion even with a real file", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  f.agents.get("agent_1")!.status = "idle";
  await writeFile(run.outputs[0]!.filePath, "# Report");
  await writeFile(
    path.join(run.directory, "progress.json"),
    JSON.stringify({ version: 1, status: "done", summary: "Done", steps: [] }),
  );
  expect((await f.service.get(run.id)).status).toBe("needs_input");
  await finishedProgress(run);
  expect((await f.service.get(run.id)).status).toBe("completed");
  await writeFile(path.join(run.directory, "progress.json"), "not recorded JSON");
  const result = await f.service.get(run.id);
  expect(result).toMatchObject({ status: "needs_input", progress: { state: "invalid" } });
  expect(result.progress.reported?.steps).toHaveLength(run.snapshot.configuration.checklist.length);
});
test("a renamed binary cannot satisfy a required Markdown document", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  f.agents.get("agent_1")!.status = "idle";
  await finishedProgress(run);
  await writeFile(run.outputs[0]!.filePath, Buffer.from([0x50, 0x4b, 0, 255]));
  expect(await f.service.get(run.id)).toMatchObject({
    status: "needs_input",
    outputs: [{ state: "invalid" }],
  });
});
test("references and templates retain their exact original bytes in independent run folders", async () => {
  const f = await fixture();
  let library = await f.library.load();
  const bytes = Buffer.from([0x50, 0x4b, 3, 4, 255, 0, 128]);
  const reference = await f.library.addAsset({
    expectedRevision: library.revision,
    saveFolder: f.output,
    originalName: "original.docx",
    kind: "reference",
    bytes,
  });
  library = reference.library;
  const template = await f.library.addAsset({
    expectedRevision: library.revision,
    saveFolder: f.output,
    originalName: "original.docx",
    kind: "template",
    bytes,
  });
  library = template.library;
  await f.library.save({
    expectedRevision: library.revision,
    coworker: {
      ...library.coworkers[0]!,
      references: [
        { assetId: reference.asset.id, kind: "reference" },
        { assetId: template.asset.id, kind: "template" },
      ],
    },
  });
  f.input.expectedRevision = (await f.library.load()).revision;
  const one = await f.launch();
  await f.service.settle(one.id);
  const two = await f.launch({ ...f.input, requestId: "request_two" });
  await f.service.settle(two.id);
  expect(one.directory).not.toBe(two.directory);
  for (const run of [one, two])
    for (const original of run.references) expect(await readFile(original.filePath)).toEqual(bytes);
  expect(one.references[0]!.filePath).toContain("/Inputs/");
  expect(one.references[1]!.filePath).toContain("/Templates/");
  expect((await f.reopen().get(one.id)).references).toEqual(one.references);
});
test("a failed run retains its progress, original conversation and partial documents after reopening storage", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  await finishedProgress(run);
  await writeFile(run.outputs[0]!.filePath, "# Partial report\n\nSaved before failure.");
  Object.assign(f.agents.get("agent_1")!, { status: "error", lastError: "Fixture failure" });
  const result = await f.reopen().get(run.id);
  expect(result).toMatchObject({
    status: "failed",
    reason: "Fixture failure",
    agentId: "agent_1",
    outputs: [{ state: "verified" }],
    progress: { state: "recorded" },
  });
  expect(f.creates).toHaveLength(1);
  expect((await f.service.document(run.id, run.outputs[0]!.id)).base64).toBe(
    Buffer.from("# Partial report\n\nSaved before failure.").toString("base64"),
  );
});
test("a rejected stop remains unconfirmed; a confirmed stop keeps partial work", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  await writeFile(run.outputs[0]!.filePath, "# Partial file");
  f.control.rejectCancel = true;
  await expect(f.service.stop(run.id)).rejects.toMatchObject({ code: "stop_unconfirmed" });
  expect(await f.service.get(run.id)).toMatchObject({
    status: "working",
    stopRequested: true,
    reason: expect.stringContaining("not acknowledged"),
  });
  f.control.rejectCancel = false;
  expect((await f.service.stop(run.id)).status).toBe("stopped");
  const restored = await f.reopen().get(run.id);
  expect(restored).toMatchObject({
    status: "stopped",
    agentId: "agent_1",
    outputs: [{ state: "verified" }],
  });
  expect(f.creates).toHaveLength(1);
});
test("lost create acknowledgement reconciles the durable existing owner without replaying create", async () => {
  const f = await fixture();
  f.control.loseReply = true;
  const run = await f.launch();
  await f.service.settle(run.id);
  expect((await f.store.get(run.id))?.phase).toBe("uncertain");
  const restored = await f.reopen().get(run.id);
  expect(restored).toMatchObject({ agentId: "agent_1", phase: "observing", status: "working" });
  await f.launch();
  expect(f.creates).toHaveLength(1);
});
test("a missing acknowledgement with no observable owner never admits a replacement", async () => {
  const f = await fixture();
  f.control.rejectCreate = true;
  const run = await f.launch();
  await f.service.settle(run.id);
  for (let attempt = 0; attempt < 3; attempt++)
    expect(await f.launch(f.input, f.reopen())).toMatchObject({
      phase: "uncertain",
      status: "needs_input",
      agentId: null,
    });
  expect(f.creates).toHaveLength(1);
  expect(await f.store.hasIntent(run.id, "agent")).toBe(true);
});
test("stale status observations cannot overwrite a confirmed stop", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.control.observationEntered = entered;
  f.control.observationWait = new Promise((resolve) => {
    release = resolve;
  });
  const read = f.service.get(run.id);
  try {
    await waiting;
    await f.service.stop(run.id);
  } finally {
    release();
  }
  expect((await read).status).toBe("stopped");
});
test("a linked output cannot export data from outside the retained run", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  f.agents.get("agent_1")!.status = "idle";
  await finishedProgress(run);
  const outside = path.join(f.root, "outside.txt");
  await writeFile(outside, "Outside fixture");
  await symlink(outside, run.outputs[0]!.filePath);
  expect(await f.service.get(run.id)).toMatchObject({
    status: "needs_input",
    outputs: [{ state: "not_checked" }],
  });
  await expect(f.service.document(run.id, run.outputs[0]!.id)).rejects.toMatchObject({
    code: "document_unavailable",
  });
});
test("captured settings and conversation ownership cannot be rewritten by later updates", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  const saved = (await f.store.get(run.id))!;
  await expect(
    f.store.update(run.id, saved.revision, { task: "Replace the original task" }),
  ).rejects.toMatchObject({ code: "immutable_run" });
  await expect(
    f.store.update(run.id, saved.revision, { agentId: "replacement" }),
  ).rejects.toMatchObject({ code: "run_owner_conflict" });
  expect((await f.reopen().get(run.id)).task).toBe(f.input.task);
});
test("filesystem creation claims have a single winner across store instances", async () => {
  const f = await fixture();
  const id = "coworker_run_01234567890123456789012345678901";
  const results = await Promise.all([
    f.store.claimIntent(id, "agent"),
    new CoworkerRunStore(f.store.root).claimIntent(id, "agent"),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await new CoworkerRunStore(f.store.root).hasIntent(id, "agent")).toBe(true);
});

test("a durable creation marker survives a lost main-record write without replaying dispatch", async () => {
  const f = await fixture(),
    library = await f.library.load(),
    snapshot = await f.library.capture(f.input.coworkerId);
  const run = newCoworkerRun(f.input, snapshot, library.assets);
  await f.store.create(run);
  await f.store.claimIntent(run.id, "agent");
  expect(await f.reopen().get(run.id)).toMatchObject({
    createIntent: true,
    phase: "uncertain",
    status: "needs_input",
    agentId: null,
  });
  await f.launch();
  expect(f.creates).toHaveLength(0);
});
test("another service can observe an in-flight owner but cannot launch a second conversation", async () => {
  const f = await fixture();
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.control.createEntered = entered;
  f.control.createWait = new Promise((resolve) => {
    release = resolve;
  });
  await f.launch();
  try {
    await waiting;
    expect(await f.launch(f.input, f.reopen())).toMatchObject({
      agentId: "agent_1",
      status: "working",
    });
    expect(f.creates).toHaveLength(1);
  } finally {
    release();
  }
});
test("an observed active writer cannot continue displaying a stale stopped state", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  await f.service.stop(run.id);
  f.agents.get("agent_1")!.status = "running";
  expect(await f.service.get(run.id)).toMatchObject({
    status: "working",
    reason: expect.stringContaining("active after stopping"),
  });
});

test("verified completion can be restored after restart when a missing output is restored", async () => {
  const f = await fixture(),
    run = await f.launch();
  await f.service.settle(run.id);
  f.agents.get("agent_1")!.status = "idle";
  await finishedProgress(run);
  await writeFile(run.outputs[0]!.filePath, "# Completed report");
  expect((await f.service.get(run.id)).status).toBe("completed");
  f.agents.get("agent_1")!.status = "closed";
  await rm(run.outputs[0]!.filePath);
  expect((await f.reopen().get(run.id)).status).toBe("needs_input");
  await writeFile(run.outputs[0]!.filePath, "# Completed report");
  expect((await f.reopen().get(run.id)).status).toBe("completed");
});

test("explicit follow-up retains original bytes once and clears a stop without creating another conversation", async () => {
  const f = await fixture();
  const launched = await f.launch();
  await f.service.settle(launched.id);
  const run = await f.service.stop(launched.id);
  const sourcePath = path.join(f.root, "follow-up.txt");
  const bytes = Buffer.from("Original follow-up\r\n");
  await writeFile(sourcePath, bytes);
  const documents = [{ fileName: "follow-up.txt", sourcePath }];
  await f.service.continue(run.id, documents);
  const continued = await f.service.continue(run.id, documents);
  expect(continued.stopRequested).toBe(false);
  expect(f.creates).toHaveLength(1);
  expect(continued.references).toHaveLength(1);
  expect(continued.snapshot.configuration.references).toHaveLength(0);
  const retained = await f.service.original(run.id, continued.references[0]!.asset.id, "reference");
  expect(Buffer.from(retained.base64, "base64")).toEqual(bytes);
  expect(continued.references[0]!.filePath).toContain(path.join(run.directory, "Inputs"));
  await expect(
    f.service.continue(run.id, [{ fileName: "../escape.txt", sourcePath }]),
  ).rejects.toThrow("plain filename");
});

test("an observation during a stop command cannot discard the requested stop", async () => {
  const f = await fixture();
  const launched = await f.launch();
  await f.service.settle(launched.id);
  const run = (await f.store.get(launched.id))!;
  f.agents.get(run.agentId!)!.status = "idle";
  let release!: () => void, entered!: () => void;
  const observing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.control.observationWait = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.control.observationEntered = entered;
  const stop = f.service.stop(run.id);
  await observing;
  await f.store.update(run.id, run.revision, { observationError: "Concurrent observation" });
  release();
  expect(await stop).toMatchObject({ status: "stopped", stopRequested: true });
  expect(await f.store.get(run.id)).toMatchObject({ status: "stopped", stopRequested: true });
});

test("two coworkers share the selected project, retain separate files, and restore their ownership", async () => {
  const f = await fixture();
  const left = await f.launch();
  await f.service.settle(left.id);
  const right = await f.launch({
    ...f.input,
    requestId: "request_second",
    coworkerId: "coworker_approach",
  });
  await f.service.settle(right.id);
  expect(f.creates).toHaveLength(2);
  expect(f.workspaces).toHaveLength(0);
  expect(f.creates.map((run) => run.workspaceId)).toEqual(["origin", "origin"]);
  expect(f.creates.map((run) => run.sourceDirectory)).toEqual([
    path.join(f.root, "origin"),
    path.join(f.root, "origin"),
  ]);
  expect(left.directory).not.toBe(right.directory);
  expect(left.outputs[0]?.filePath).not.toBe(right.outputs[0]?.filePath);
  expect(left.systemPrompt).toContain(path.join(f.root, "origin"));
  const restored = await f.reopen().get(right.id);
  expect(restored.workspaceId).toBe("origin");
  expect(restored.sourceDirectory).toBe(path.join(f.root, "origin"));
  await expect(
    f.store.update(restored.id, restored.revision, { sourceDirectory: "/other/project" }),
  ).rejects.toMatchObject({ code: "immutable_run" });
});

test.each([
  { model: "claude/unconfirmed-model", code: "model_changed" },
  { model: null, code: "model_not_recorded" },
])("continuation withholds an unconfirmed conversation model ($code)", async ({ model, code }) => {
  const f = await fixture();
  const launched = await f.launch();
  await f.service.settle(launched.id);
  const run = await f.service.get(launched.id);
  await f.service.stop(run.id);
  f.agents.get("agent_1")!.model = model;
  const attachment = path.join(f.root, "direction.txt");
  await writeFile(attachment, "Retain this direction");
  const before = await f.store.get(run.id);
  await expect(
    f.service.continue(run.id, [{ fileName: "direction.txt", sourcePath: attachment }]),
  ).rejects.toMatchObject({ code });
  const after = await f.store.get(run.id);
  expect(after?.stopRequested).toBe(true);
  expect(after?.revision).toBe(before?.revision);
  expect(after?.references).toEqual(before?.references);
  expect(f.creates).toHaveLength(1);
  f.agents.get("agent_1")!.model = run.model;
  const confirmed = await f.service.continue(run.id, []);
  expect(confirmed.stopRequested).toBe(false);
  expect(confirmed.agentId).toBe(run.agentId);
  expect(confirmed.model).toBe(run.model);
});
