import path from "node:path";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { createFactoryTemplateStore } from "../templates/store.server";

/** Workspace ownership comes from the host registry, never the panel's project claim. */
export async function handleSquadPreview(
  input: { workspaceId: string; templateId: string },
  context: PluginHandlerContext,
) {
  try {
    if (!context.host?.home) throw new Error("The host cannot identify its template store.");
    let cursor: string | undefined;
    const seen = new Set<string>();
    let projectId: string | undefined;
    do {
      const page = await context.openkals.workspaces.list({
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      const workspace = page.entries.find(
        (entry) => entry.id === input.workspaceId && !entry.archivingAt,
      );
      if (workspace) {
        projectId = workspace.projectId;
        break;
      }
      const next = page.pageInfo?.hasMore ? page.pageInfo.nextCursor : null;
      if (!next || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    } while (cursor);
    if (!projectId) throw new Error("This workspace is unavailable or has no project.");
    const root = path.join(context.host.home, "plugins", "software-factory", "templates");
    const template = await createFactoryTemplateStore(root).get(input.templateId);
    if (!template || template.projectScope?.projectId !== projectId)
      throw new Error("This squad is unavailable in this project.");
    return { ok: true as const, template };
  } catch (error) {
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : "Unable to load this squad.",
    };
  }
}
