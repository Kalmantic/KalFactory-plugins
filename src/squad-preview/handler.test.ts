import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { createFactoryTemplateStore } from "../templates/store.server";
import { handleSquadPreview } from "./handler.server";

it("reads only a template belonging to the actual workspace project, with no mutations", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "squad-preview-"));
  try {
    const root = path.join(home, "plugins", "software-factory", "templates");
    const template = await createFactoryTemplateStore(root).save({
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "scoped.v1",
      revision: 0,
      origin: { kind: "user" },
      projectScope: { projectId: "project-a" },
    });
    const list = vi.fn(async ({ page }: { page?: { cursor?: string } }) =>
      page?.cursor
        ? {
            entries: [
              { id: "owned", projectId: "project-a" },
              { id: "other", projectId: "project-b" },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          }
        : { entries: [], pageInfo: { hasMore: true, nextCursor: "next" } },
    );
    const context = {
      host: { home },
      openkals: { workspaces: { list } },
    } as unknown as PluginHandlerContext;
    expect(
      await handleSquadPreview({ workspaceId: "owned", templateId: template.id }, context),
    ).toEqual({ ok: true, template });
    expect(
      await handleSquadPreview({ workspaceId: "other", templateId: template.id }, context),
    ).toMatchObject({ ok: false });
    expect(
      await handleSquadPreview({ workspaceId: "missing", templateId: template.id }, context),
    ).toMatchObject({ ok: false });
    expect(
      await handleSquadPreview(
        { workspaceId: "owned", templateId: "app-maker-checker.v1" },
        context,
      ),
    ).toMatchObject({ ok: false });
    expect(await createFactoryTemplateStore(root).get(template.id)).toEqual(template);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
