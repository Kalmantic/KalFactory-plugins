import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { openCoworkerForm } from "./form-model.client";
import { createCoworkerLibraryHandlers } from "./handlers.server";
import { CoworkerStore } from "./store.server";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-form-"));
  roots.push(root);
  const store = new CoworkerStore(path.join(root, "library"), path.join(root, "files"));
  const ports = createCoworkerLibraryHandlers(store),
    model = openCoworkerForm(ports, () => "new_item");
  await model.refresh();
  return { root, store, ports, model };
}
test("editing, ordered steps, duplicate and save reopen through the real storage boundary", async () => {
  const { model, store } = await fixture();
  model.change("name", "My named coworker");
  model.addStep();
  const steps = model.getState().draft!.checklist;
  steps.at(-1)!.text = "Verify documents";
  model.change("checklist", steps);
  model.moveStep("new_item", -1);
  expect(await model.save()).toBe(true);
  expect((await store.load()).coworkers[0]!.name).toBe("My named coworker");
  expect(model.getState()).toMatchObject({ dirty: false, notice: "Saved for future launches." });
  const first = model.getState().draft!;
  model.duplicate();
  expect(model.getState().draft?.id).toBeUndefined();
  expect(await model.save()).toBe(true);
  expect((await store.load()).coworkers).toHaveLength(13);
  expect(model.getState().draft?.id).not.toBe(first.id);
});
test("validation and failed Save while leaving keep every edit and the navigation decision", async () => {
  const { model } = await fixture();
  model.change("name", "");
  model.change("instructions", "Keep **this** draft");
  const leave = model.requestLeave();
  await model.resolvePending("save");
  expect(model.getState()).toMatchObject({
    dirty: true,
    pending: { kind: "leave" },
    draft: { name: "", instructions: "Keep **this** draft" },
    error: { field: "name" },
  });
  await model.resolvePending("keep");
  expect(await leave).toBe(false);
  model.change("name", "Ready");
  const nextLeave = model.requestLeave();
  await model.resolvePending("save");
  expect(await nextLeave).toBe(true);
  expect(model.getState().dirty).toBe(false);
});
test("switching coworkers offers Save / Discard / Keep editing without changing the draft prematurely", async () => {
  const { model } = await fixture();
  const first = model.getState().draft!,
    second = model.getState().library!.coworkers[1]!;
  model.change("description", "Unsaved purpose");
  model.select(second.id);
  expect(model.getState().draft?.id).toBe(first.id);
  await model.resolvePending("keep");
  expect(model.getState().draft?.description).toBe("Unsaved purpose");
  model.select(second.id);
  await model.resolvePending("discard");
  expect(model.getState()).toMatchObject({ dirty: false, draft: { id: second.id } });
});
test("background refresh and another editor cannot silently replace or rebase a dirty draft", async () => {
  const { model, ports } = await fixture();
  const first = model.getState().draft!;
  model.change("instructions", "My unsaved instructions");
  await ports.save({ expectedRevision: 0, coworker: { ...first, name: "Other editor" } });
  await model.refresh();
  expect(model.getState().draft?.instructions).toBe("My unsaved instructions");
  expect(await model.save()).toBe(false);
  expect(model.getState().error?.code).toBe("stale_revision");
  await model.recoverAsCopy();
  expect(model.getState().draft?.id).toBeUndefined();
  expect(await model.save()).toBe(true);
  const library = await ports.get();
  expect(library.coworkers[0]!.name).toBe("Other editor");
  expect(library.coworkers.at(-1)!.instructions).toBe("My unsaved instructions");
});
test("reference uploads advance only their own revision and preserve unfinished text", async () => {
  const { model, store } = await fixture();
  model.change("name", "Unfinished name");
  await model.upload(
    { originalName: "brief.txt", base64: Buffer.from("Original brief").toString("base64") },
    "reference",
  );
  expect(model.getState()).toMatchObject({ dirty: true, draft: { name: "Unfinished name" } });
  expect(await model.save()).toBe(true);
  const saved = (await store.load()).coworkers[0]!;
  expect(await store.readAsset(saved.references[0]!.assetId)).toEqual(
    Buffer.from("Original brief"),
  );
});
test("closing the form suppresses late load replies", async () => {
  const { ports } = await fixture();
  let reply!: (value: unknown) => void;
  const model = openCoworkerForm({
    ...ports,
    get: () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  });
  const request = model.refresh();
  model.close();
  reply(await ports.get());
  await request;
  expect(model.getState().library).toBeNull();
});

test("conflict reload reads the latest host version before asking to discard the draft", async () => {
  const { model, ports } = await fixture();
  const first = model.getState().draft!;
  model.change("name", "My draft");
  await ports.save({ expectedRevision: 0, coworker: { ...first, name: "New host version" } });
  expect(await model.save()).toBe(false);
  await model.reloadSaved();
  expect(model.getState().draft?.name).toBe("My draft");
  await model.resolvePending("discard");
  expect(model.getState().draft?.name).toBe("New host version");
  model.change("description", "After reload");
  expect(await model.save()).toBe(true);
});

test("an unavailable host cannot turn conflict recovery into a copy of stale saved data", async () => {
  const { model, ports } = await fixture();
  model.change("instructions", "Keep this work");
  const id = model.getState().draft!.id;
  model.replacePorts({
    ...ports,
    get: async () => {
      throw new Error("Host disconnected");
    },
  });
  await model.recoverAsCopy();
  expect(model.getState()).toMatchObject({
    draft: { id, instructions: "Keep this work" },
    dirty: true,
    error: { message: "Host disconnected" },
  });
});

test("tags keep an unfinished comma while producing the saved tag list", async () => {
  const { model } = await fixture();
  model.changeTags("research, ");
  expect(model.getState()).toMatchObject({ tagsText: "research, ", draft: { tags: ["research"] } });
  model.changeTags("research, weekly");
  expect(await model.save()).toBe(true);
  expect(model.getState().draft?.tags).toEqual(["research", "weekly"]);
});

test("a delayed file picker owns its coworker and cannot write after the form closes", async () => {
  const { model, ports } = await fixture();
  const first = model.getState().draft!.id;
  let reply!: (files: Array<{ originalName: string; base64: string }>) => void;
  const picker = model.chooseFiles(
    "reference",
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  model.select(model.getState().library!.coworkers[1]!.id);
  expect(model.getState().draft?.id).toBe(first);
  expect(await model.requestLeave()).toBe(false);
  model.close();
  reply([{ originalName: "late.txt", base64: Buffer.from("Late picker").toString("base64") }]);
  await picker;
  expect((await ports.get()).assets).toEqual([]);
});

test("effect cleanup and reattachment cannot leave the form stuck loading", async () => {
  const { ports } = await fixture();
  let firstReply!: (value: unknown) => void;
  let reads = 0;
  const model = openCoworkerForm({
    ...ports,
    get: () =>
      ++reads === 1
        ? new Promise((resolve) => {
            firstReply = resolve;
          })
        : ports.get(),
  });
  model.attach();
  const firstLoad = model.refresh();
  model.close();
  model.attach();
  await model.refresh();
  firstReply(await ports.get());
  await firstLoad;
  expect(model.getState()).toMatchObject({
    phase: "ready",
    busy: false,
    draft: { name: "Dan Shipper" },
  });
});
