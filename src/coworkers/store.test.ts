import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { CoworkerStore } from "./store.server";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-library-"));
  roots.push(root);
  const home = path.join(root, "coworkers");
  const output = path.join(root, "documents");
  return {
    root,
    output,
    store: new CoworkerStore(home, output),
    reopen: () => new CoworkerStore(home, output),
  };
}

test("save and reopen formatted instructions, ordered steps and real document format choices", async () => {
  const { store, reopen } = await fixture();
  const library = await store.load();
  const first = library.coworkers[0]!;
  const instructions =
    "## Outcome\n\nKeep **facts** and [sources](https://example.com) distinct.\n\n- Read\n- Report\n";
  const edited = {
    ...first,
    name: "My reporting coworker",
    instructions,
    checklist: [...first.checklist].reverse(),
    deliverables: [
      {
        id: "md",
        title: "Report",
        filename: "report.md",
        format: "markdown" as const,
        required: true,
      },
      {
        id: "word",
        title: "Word report",
        filename: "report.docx",
        format: "word" as const,
        required: true,
      },
      {
        id: "pdf",
        title: "PDF report",
        filename: "report.pdf",
        format: "pdf" as const,
        required: false,
      },
    ],
  };
  await store.save({ expectedRevision: 0, coworker: edited });
  const restored = await reopen().load();
  expect(restored.revision).toBe(1);
  expect(restored.coworkers.find((coworker) => coworker.id === first.id)).toEqual(edited);
});

test("captured configuration stays independent of later edits and caller mutations", async () => {
  const { store, reopen } = await fixture();
  const initial = (await store.load()).coworkers[0]!;
  await store.save({ expectedRevision: 0, coworker: initial });
  const captured = await store.capture(initial.id);
  await store.save({
    expectedRevision: 1,
    coworker: { ...initial, name: "Changed", instructions: "A later task" },
  });
  expect(captured.configuration.name).toBe(initial.name);
  expect(captured.configuration.instructions).toBe(initial.instructions);
  captured.configuration.checklist[0]!.text = "Caller mutation";
  expect((await reopen().load()).coworkers[0]!.checklist[0]!.text).toBe(initial.checklist[0]!.text);
});

test("two clients cannot overwrite a newer coworker configuration", async () => {
  const { store, reopen } = await fixture();
  const first = (await store.load()).coworkers[0]!;
  const results = await Promise.allSettled([
    store.save({ expectedRevision: 0, coworker: { ...first, name: "First editor" } }),
    reopen().save({ expectedRevision: 0, coworker: { ...first, name: "Second editor" } }),
  ]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(results[1]).toMatchObject({ reason: { code: "stale_revision" } });
  expect((await reopen().load()).coworkers[0]!.name).toBe("First editor");
});

test.each([
  "blank name",
  "wrong format",
  "path traversal",
  "duplicate filenames",
  "duplicate steps",
])("invalid %s keeps the saved configuration", async (condition) => {
  const { store } = await fixture();
  const first = (await store.load()).coworkers[0]!;
  await store.save({ expectedRevision: 0, coworker: first });
  const before = await readFile(store.file);
  const edited = structuredClone(first);
  if (condition === "blank name") edited.name = "  ";
  if (condition === "wrong format") edited.deliverables[0]!.format = "word";
  if (condition === "path traversal") edited.deliverables[0]!.filename = "../report.md";
  if (condition === "duplicate filenames")
    edited.deliverables.push({ ...edited.deliverables[0]!, id: "other" });
  if (condition === "duplicate steps") edited.checklist.push({ ...edited.checklist[0]! });
  await expect(store.save({ expectedRevision: 1, coworker: edited })).rejects.toMatchObject({
    code: "invalid_configuration",
  });
  expect(await readFile(store.file)).toEqual(before);
});

test("a duplicate has its own identity and editable name without changing the original", async () => {
  const { store } = await fixture();
  const original = (await store.load()).coworkers[0]!;
  const duplicated = await store.duplicate(original.id, 0, "Another Dan");
  const copy = duplicated.coworkers.at(-1)!;
  expect(copy.id).not.toBe(original.id);
  expect(copy.name).toBe("Another Dan");
  expect(duplicated.coworkers.find((coworker) => coworker.id === original.id)).toEqual(original);
});

test("reference and template uploads retain their original names and exact bytes after restart", async () => {
  const { store, reopen, output } = await fixture();
  const reference = Buffer.from([0, 255, 10, 20, 30]);
  const template = Buffer.from([80, 75, 3, 4, 0, 120, 0, 255]);
  const first = await store.addAsset({
    expectedRevision: 0,
    saveFolder: output,
    originalName: "same-name.docx",
    kind: "reference",
    bytes: reference,
  });
  const second = await store.addAsset({
    expectedRevision: 1,
    saveFolder: output,
    originalName: "same-name.docx",
    kind: "template",
    bytes: template,
  });
  expect(first.asset.filePath).not.toBe(second.asset.filePath);
  expect(first.asset.filePath).toContain(path.join("Inputs", first.asset.id));
  expect(second.asset.filePath).toContain(path.join("Templates", second.asset.id));
  const coworker = second.library.coworkers[0]!;
  await store.save({
    expectedRevision: 2,
    coworker: {
      ...coworker,
      references: [
        { assetId: first.asset.id, kind: "reference" },
        { assetId: second.asset.id, kind: "template" },
      ],
    },
  });
  expect(Buffer.from(await reopen().readAsset(first.asset.id))).toEqual(reference);
  expect(Buffer.from(await reopen().readAsset(second.asset.id))).toEqual(template);
  const captured = await reopen().capture(coworker.id);
  expect(captured.assets.map((asset) => asset.originalName)).toEqual([
    "same-name.docx",
    "same-name.docx",
  ]);
  expect(captured.configuration.references.map((asset) => asset.kind)).toEqual([
    "reference",
    "template",
  ]);
});

test("missing or modified originals remain recorded and are never treated as readable inputs", async () => {
  const { store, output } = await fixture();
  const { asset } = await store.addAsset({
    expectedRevision: 0,
    saveFolder: output,
    originalName: "notes.md",
    kind: "reference",
    bytes: Buffer.from("original"),
  });
  await writeFile(asset.filePath, "modified");
  await expect(store.readAsset(asset.id)).rejects.toMatchObject({ code: "asset_changed" });
  await rm(asset.filePath);
  await expect(store.readAsset(asset.id)).rejects.toMatchObject({ code: "asset_missing" });
  expect((await store.load()).assets).toEqual([asset]);
});

test("a damaged settings file is reported without replacing saved work with samples", async () => {
  const { store } = await fixture();
  await mkdir(store.root, { recursive: true });
  await writeFile(store.file, "{broken");
  await expect(store.load()).rejects.toMatchObject({ code: "invalid_library" });
  expect(await readFile(store.file, "utf8")).toBe("{broken");
});

test.each(["../escape.docx", "folder\\escape.pdf", "", "bad\u0000name.md"])(
  "invalid upload name %j never writes outside the asset folder",
  async (originalName) => {
    const { store, output } = await fixture();
    await expect(
      store.addAsset({
        expectedRevision: 0,
        saveFolder: output,
        originalName,
        kind: "reference",
        bytes: Buffer.from("original"),
      }),
    ).rejects.toMatchObject({ code: "invalid_asset" });
    expect((await store.load()).revision).toBe(0);
    expect((await store.load()).assets).toEqual([]);
  },
);

test("a configuration cannot invent an uploaded reference", async () => {
  const { store } = await fixture();
  const coworker = (await store.load()).coworkers[0]!;
  await expect(
    store.save({
      expectedRevision: 0,
      coworker: { ...coworker, references: [{ assetId: "unknown-original", kind: "reference" }] },
    }),
  ).rejects.toMatchObject({ code: "unknown_asset", field: "references" });
  expect((await store.load()).revision).toBe(0);
});
