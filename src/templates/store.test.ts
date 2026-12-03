import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { MAINTENANCE_TEMPLATE } from "./catalog.shared";
import { createFactoryTemplateStore, FactoryTemplateStoreError } from "./store.server";

describe("FactoryTemplateStore", () => {
  test("saves revisions atomically and restores them after a new store instance", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);
    const first = await store.save({
      ...MAINTENANCE_TEMPLATE,
      id: "my-maintenance.v1",
      revision: 0,
      name: "My maintenance",
      origin: { kind: "user", basedOn: "maintenance.v1" },
    });
    expect(first.revision).toBe(1);
    const second = await store.save({ ...first, description: "Updated draft" });
    expect(second.revision).toBe(2);

    const restored = await createFactoryTemplateStore(root).get(first.id);
    expect(restored).toEqual(second);
    const revisionFiles = await readFile(path.join(root, first.id, "draft.json"), "utf8");
    expect(JSON.parse(revisionFiles).revision).toBe(2);
  });

  test("rejects stale drafts and can clone then delete a user template", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);
    const clone = await store.clone("maintenance.v1", "Team maintenance");
    expect(clone.origin).toEqual({ kind: "user", basedOn: "maintenance.v1" });
    expect((await store.list()).some((template) => template.id === clone.id)).toBe(true);

    await expect(store.save({ ...clone, revision: 0 })).rejects.toMatchObject({
      code: "stale_template_revision",
    } satisfies Partial<FactoryTemplateStoreError>);
    await store.delete(clone.id);
    expect(await store.get(clone.id)).toBeNull();
  });

  test("keeps a corrupt template visible and restores its last verified revision as a copy", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);
    const saved = await store.clone("maintenance.v1", "Repairable maintenance");
    await writeFile(path.join(root, saved.id, "draft.json"), "{broken", "utf8");

    expect(await store.problems()).toEqual([
      {
        templateId: saved.id,
        displayName: "Repairable maintenance",
        health: "recoverable",
        message: "The current draft cannot be read. Revision 1 can be restored as a copy.",
        recoverableRevision: 1,
      },
    ]);
    expect((await store.list()).some((template) => template.id === saved.id)).toBe(false);

    const restored = await store.restoreAsCopy(saved.id);
    expect(restored).toMatchObject({
      revision: 1,
      name: "Repairable maintenance recovered",
      origin: { kind: "user", basedOn: "maintenance.v1" },
    });
    expect(await readFile(path.join(root, saved.id, "draft.json"), "utf8")).toBe("{broken");
  });

  test("reports an unsupported draft and lets the user delete it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);
    const templateId = "future-template.v1";
    const directory = path.join(root, templateId);
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "draft.json"),
      JSON.stringify({ schemaVersion: 99, id: templateId, name: "Future workflow" }),
      "utf8",
    );

    expect(await store.problems()).toEqual([
      {
        templateId,
        displayName: "Future workflow",
        health: "incompatible",
        message: "This template uses unsupported schema version 99.",
        recoverableRevision: null,
      },
    ]);

    await store.delete(templateId);
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("does not allocate an id already occupied by a damaged template folder", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const occupied = path.join(root, "reserved.v1");
    await mkdir(occupied, { recursive: true });
    await writeFile(path.join(occupied, "draft.json"), "{broken", "utf8");

    const cloned = await createFactoryTemplateStore(root).clone("maintenance.v1", "Reserved");

    expect(cloned.id).toBe("reserved-2.v1");
    expect(await readFile(path.join(occupied, "draft.json"), "utf8")).toBe("{broken");
  });

  test("serializes concurrent saves so one stale writer loses", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);
    const first = await store.clone("maintenance.v1", "Concurrent maintenance");

    const results = await Promise.allSettled([
      store.save({ ...first, description: "Writer one" }),
      store.save({ ...first, description: "Writer two" }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: { code: "stale_template_revision" },
    });
    expect((await store.get(first.id))?.revision).toBe(2);
  });

  test("allocates distinct ids for concurrent clones", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);

    const [first, second] = await Promise.all([
      store.clone("maintenance.v1", "Shared name"),
      store.clone("maintenance.v1", "Shared name"),
    ]);

    expect(new Set([first.id, second.id])).toEqual(new Set(["shared-name.v1", "shared-name-2.v1"]));
  });

  test("does not overwrite an occupied corrupt draft with revision zero", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const templateId = "occupied.v1";
    const directory = path.join(root, templateId);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "draft.json"), "{broken", "utf8");
    const store = createFactoryTemplateStore(root);

    await expect(
      store.save({
        ...MAINTENANCE_TEMPLATE,
        id: templateId,
        revision: 0,
        origin: { kind: "user", basedOn: "maintenance.v1" },
      }),
    ).rejects.toMatchObject({ code: "template_recovery_required" });
    expect(await readFile(path.join(directory, "draft.json"), "utf8")).toBe("{broken");
  });

  test("rejects invalid ids before restore can inspect the filesystem", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-templates-"));
    const store = createFactoryTemplateStore(root);

    await expect(store.restoreAsCopy("../outside.v1")).rejects.toMatchObject({
      code: "invalid_template_id",
    });
    await expect(store.get("../outside.v1")).rejects.toMatchObject({
      code: "invalid_template_id",
    });
  });
});
