import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { expect, test, onTestFinished } from "vitest";
import { MAINTENANCE_TEMPLATE } from "./templates/catalog.shared";
import {
  handleFactoryTemplateClone,
  handleFactoryTemplateDelete,
  handleFactoryTemplateList,
  handleFactoryTemplateProblems,
  handleFactoryTemplateRestore,
  handleFactoryTemplateSave,
} from "./factory-handlers.server";

async function scopedHome() {
  const home = await mkdtemp(path.join(tmpdir(), "factory-template-home-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return { home, context: { host: { home } } as PluginHandlerContext };
}

test("all template handlers use the trusted selected home without leaking another host's templates", async () => {
  const first = await scopedHome();
  const second = await scopedHome();
  const template = {
    ...MAINTENANCE_TEMPLATE,
    id: "scoped-maintenance.v1",
    revision: 0,
    name: "First host draft",
    origin: { kind: "user" as const, basedOn: "maintenance.v1" },
  };
  const saved = await handleFactoryTemplateSave({ template }, first.context);
  expect(saved.ok).toBe(true);
  expect(
    (await handleFactoryTemplateList({}, first.context)).templates.some(
      (item) => item.template.id === template.id,
    ),
  ).toBe(true);
  expect(
    (await handleFactoryTemplateList({}, second.context)).templates.some(
      (item) => item.template.id === template.id,
    ),
  ).toBe(false);
  const cloned = await handleFactoryTemplateClone(
    { templateId: template.id, name: "First host copy" },
    first.context,
  );
  expect(cloned.ok).toBe(true);
  expect(
    (
      await handleFactoryTemplateClone(
        { templateId: template.id, name: "Wrong host copy" },
        second.context,
      )
    ).ok,
  ).toBe(false);
  await writeFile(
    path.join(first.home, "plugins/software-factory/templates", template.id, "draft.json"),
    "{broken",
  );
  expect((await handleFactoryTemplateProblems({}, first.context)).problems).toHaveLength(1);
  expect((await handleFactoryTemplateProblems({}, second.context)).problems).toEqual([]);
  expect((await handleFactoryTemplateRestore({ templateId: template.id }, second.context)).ok).toBe(
    false,
  );
  const restored = await handleFactoryTemplateRestore({ templateId: template.id }, first.context);
  expect(restored.ok).toBe(true);
  if (!cloned.template) throw new Error("Expected first-home clone");
  expect(
    (await handleFactoryTemplateDelete({ templateId: cloned.template.id }, first.context)).ok,
  ).toBe(true);
  expect(
    (await handleFactoryTemplateList({}, first.context)).templates.some(
      (item) => item.template.id === cloned.template!.id,
    ),
  ).toBe(false);
  expect(
    (await handleFactoryTemplateList({}, second.context)).templates.filter(
      (item) => !item.readonly,
    ),
  ).toEqual([]);
});

test("template requests in one home share a mutation lock and cannot both save the same revision", async () => {
  const { context } = await scopedHome();
  const saved = await handleFactoryTemplateSave(
    {
      template: {
        ...MAINTENANCE_TEMPLATE,
        id: "locked-maintenance.v1",
        revision: 0,
        origin: { kind: "user", basedOn: "maintenance.v1" },
      },
    },
    context,
  );
  if (!saved.template) throw new Error("Expected scoped template");
  const results = await Promise.all([
    handleFactoryTemplateSave({ template: { ...saved.template, name: "First writer" } }, context),
    handleFactoryTemplateSave({ template: { ...saved.template, name: "Second writer" } }, context),
  ]);
  expect(results.map((result) => result.ok)).toEqual([true, false]);
  expect(results[1]?.code).toBe("stale_template_revision");
});

test("a context missing trusted home fails instead of reading the ambient default store", async () => {
  expect(await handleFactoryTemplateList({}, {} as PluginHandlerContext)).toMatchObject({
    ok: false,
    code: "missing_host_home",
    templates: [],
  });
});
