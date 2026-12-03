import { mkdtemp, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import {
  createCoworkerLibraryHandlers,
  handleCoworkerLibraryGet,
  handleCoworkerSave,
} from "./handlers.server";
import { CoworkerStore } from "./store.server";
import { coworkerAssetPutRpc, coworkerAssetReadRpc, coworkerSaveRpc } from "./rpc.shared";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function hostContext(home: string): PluginHandlerContext {
  return {
    get openkals(): PluginHandlerContext["openkals"] {
      throw new Error("No agent API is needed");
    },
    caller: null,
    host: {
      home,
      serverId: home,
      pluginId: "software-factory",
      installationId: "software-factory",
      packagedRuntime: null,
    },
  };
}

test("library RPCs use the connected host home and never share the process default library", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-library-hosts-"));
  roots.push(root);
  const global = path.join(root, "process-default"),
    a = path.join(root, "host-a"),
    b = path.join(root, "host-b");
  vi.stubEnv("OPENKALS_HOME", global);
  const first = await handleCoworkerLibraryGet({}, hostContext(a));
  const saved = await handleCoworkerSave(
    { expectedRevision: first.revision, coworker: { ...first.coworkers[0]!, name: "Host A only" } },
    hostContext(a),
  );
  expect(saved.ok).toBe(true);
  expect(
    JSON.parse(
      await readFile(path.join(a, "plugins/software-factory/coworkers/library.json"), "utf8"),
    ).coworkers[0].name,
  ).toBe("Host A only");
  expect((await handleCoworkerLibraryGet({}, hostContext(b))).revision).toBe(0);
  expect((await handleCoworkerLibraryGet({}, hostContext(b))).coworkers[0]!.name).not.toBe(
    "Host A only",
  );
  expect((await handleCoworkerLibraryGet({}, hostContext(a))).coworkers[0]!.name).toBe(
    "Host A only",
  );
  await expect(
    access(path.join(global, "plugins/software-factory/coworkers/library.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "coworker-rpc-"));
  roots.push(root);
  const store = new CoworkerStore(path.join(root, "library"), path.join(root, "files"));
  return { root, store, handlers: createCoworkerLibraryHandlers(store) };
}

test("typed saves preserve formatted fields and return actionable revision conflicts", async () => {
  const { handlers } = await fixture();
  const initial = await handlers.get();
  const coworker = {
    ...initial.coworkers[0]!,
    name: "My coworker",
    instructions: "## Read\n\n**Check** the [source](https://example.com).",
  };
  const saved = coworkerSaveRpc.output.parse(
    await handlers.save({ expectedRevision: initial.revision, coworker }),
  );
  expect(saved.ok).toBe(true);
  const conflict = coworkerSaveRpc.output.parse(
    await handlers.save({
      expectedRevision: initial.revision,
      coworker: { ...coworker, name: "Stale overwrite" },
    }),
  );
  expect(conflict).toMatchObject({ ok: false, code: "stale_revision" });
  expect((await handlers.get()).coworkers[0]).toEqual(coworker);
});

test("an extension that only resembles a dot cannot claim to be a PDF", async () => {
  const { handlers } = await fixture();
  const initial = await handlers.get();
  const coworker = {
    ...initial.coworkers[0]!,
    deliverables: [
      {
        id: "pdf",
        title: "Report",
        filename: "report．pdf",
        format: "pdf" as const,
        required: true,
      },
    ],
  };
  expect(await handlers.save({ expectedRevision: 0, coworker })).toMatchObject({
    ok: false,
    field: "deliverables.pdf.filename",
  });
  expect((await handlers.get()).revision).toBe(0);
});

test("RPC originals round trip exact bytes through a fresh store, including a template", async () => {
  const { root, handlers } = await fixture();
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 255, 128, 12]);
  const upload = await handlers.put(
    coworkerAssetPutRpc.input.parse({
      expectedRevision: 0,
      saveFolder: path.join(root, "files"),
      originalName: "Brief.docx",
      kind: "template",
      base64: bytes.toString("base64"),
    }),
  );
  expect(upload.ok).toBe(true);
  if (!upload.ok) throw new Error(upload.message);
  const reopened = createCoworkerLibraryHandlers(new CoworkerStore(path.join(root, "library")));
  const result = coworkerAssetReadRpc.output.parse(await reopened.read({ id: upload.asset.id }));
  expect(result).toMatchObject({ ok: true, base64: bytes.toString("base64") });
  expect(upload.asset.filePath).toContain("/Templates/");
  await rm(upload.asset.filePath);
  expect(await reopened.read({ id: upload.asset.id })).toMatchObject({
    ok: false,
    code: "asset_missing",
  });
});

test("bad base64 and unknown originals fail without changing the library", async () => {
  const { root, handlers } = await fixture();
  expect(
    await handlers.put({
      expectedRevision: 0,
      saveFolder: root,
      originalName: "file.txt",
      kind: "reference",
      base64: "YWJj!",
    }),
  ).toMatchObject({ ok: false, code: "invalid_asset", field: "references" });
  expect(await handlers.read({ id: "missing" })).toMatchObject({
    ok: false,
    code: "unknown_asset",
  });
  expect((await handlers.get()).assets).toEqual([]);
});
