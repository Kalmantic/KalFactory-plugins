import type { PluginHandlerContext } from "@openkals/plugin/server";
import { readSelectedSquadHistory, type SelectedHistorySession } from "./history.server";

export async function handleSquadHistoryRead(
  input: { workspaceId: string; selected: SelectedHistorySession[] },
  context: PluginHandlerContext,
) {
  const hostId = context.host?.serverId;
  if (!hostId) throw new Error("The selected host cannot identify itself.");
  return readSelectedSquadHistory({
    hostId,
    workspaceId: input.workspaceId,
    selected: input.selected,
    readSession: async (agentId, limit) => {
      const handle = context.openkals.agents.ref(agentId);
      const current = await handle.refresh();
      const workspaceId = current?.agent.workspaceId ?? null;
      // Verify ownership before reading any timeline, not just after it returns.
      if (workspaceId !== input.workspaceId)
        throw new Error("A selected session no longer belongs to this workspace.");
      if (!handle.timeline) throw new Error("This host cannot read session history.");
      const page = await handle.timeline.refetch({
        direction: "tail",
        projection: "canonical",
        limit,
      });
      if (page.agent && page.agent.workspaceId !== input.workspaceId)
        throw new Error("A selected session changed workspace while its history was read.");
      return {
        agentId: page.agentId,
        workspaceId,
        title: current?.agent.title ?? null,
        entries: page.entries.map((entry) => ({
          seqStart: entry.seqStart,
          seqEnd: entry.seqEnd,
          timestamp: entry.timestamp,
          item:
            (entry.item.type === "user_message" || entry.item.type === "assistant_message") &&
            typeof entry.item.text === "string"
              ? { type: entry.item.type, text: entry.item.text }
              : { type: entry.item.type },
        })),
        hasOlder: page.hasOlder,
        gap: page.gap,
        error: page.error,
      };
    },
  });
}
