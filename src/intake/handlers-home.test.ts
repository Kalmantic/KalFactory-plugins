import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { openKalsApi } from "@openkals/client";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { afterEach, expect, test } from "vitest";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { createFactoryTemplateStore } from "../templates/store.server";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { handleFactoryIntakePrepare } from "./handlers.server";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function context(home?: string): PluginHandlerContext {
  return {
    openkals: {} as openKalsApi,
    ...(home === undefined ? {} : { host: { home } }),
  } as PluginHandlerContext;
}

test("intake resolves custom workflows only from the trusted selected host home", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-intake-selected-home-"));
  roots.push(root);
  const homeA = path.join(root, "home-a");
  const homeB = path.join(root, "home-b");
  const projects = path.join(root, "projects");
  await Promise.all([
    mkdir(homeA),
    mkdir(homeB),
    mkdir(path.join(projects, "already-exists"), { recursive: true }),
  ]);
  const template: FactoryTemplateV1 = {
    ...structuredClone(APP_MAKER_CHECKER_TEMPLATE),
    id: "selected-home-only.v1",
    revision: 0,
    name: "Selected home only",
    origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
  };
  const saved = await createFactoryTemplateStore(
    path.join(homeA, "plugins", "software-factory", "templates"),
  ).save(template);
  const input = {
    requestId: "selected-home-intake",
    shortGoal: "Resolve the selected workflow before preparing a project.",
    project: { kind: "new" as const, name: "already-exists", parentDirectory: projects },
    workflow: { kind: "catalog" as const, templateId: saved.id, revision: saved.revision },
  };

  await expect(handleFactoryIntakePrepare(input, context(homeA))).resolves.toMatchObject({
    ok: false,
    code: "target_exists",
  });
  await expect(handleFactoryIntakePrepare(input, context(homeB))).resolves.toMatchObject({
    ok: false,
    code: "intake_template_catalog_changed",
  });
  await expect(handleFactoryIntakePrepare(input, context())).resolves.toMatchObject({
    ok: false,
    code: "missing_host_home",
  });
});
