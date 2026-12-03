import { describe, expect, it, vi } from "vitest";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import { handleSquadHistoryRead } from "./handler.server";

describe("squad history ownership", () => {
  it("checks selected session ownership before opening its timeline", async () => {
    const refetch = vi.fn();
    const context = {
      host: { serverId: "host" },
      openkals: {
        agents: {
          ref: () => ({
            refresh: async () => ({ agent: { workspaceId: "other" } }),
            timeline: { refetch },
          }),
        },
      },
    } as unknown as PluginHandlerContext;
    await expect(
      handleSquadHistoryRead(
        { workspaceId: "current", selected: [{ agentId: "a", workspaceId: "current" }] },
        context,
      ),
    ).rejects.toThrow(/workspace/);
    expect(refetch).not.toHaveBeenCalled();
  });
  it("rejects a session that moves while the timeline is being read", async () => {
    const context = {
      host: { serverId: "host" },
      openkals: {
        agents: {
          ref: () => ({
            refresh: async () => ({ agent: { workspaceId: "current" } }),
            timeline: {
              refetch: async () => ({
                agentId: "a",
                agent: { workspaceId: "other" },
                entries: [],
                hasOlder: false,
                gap: false,
                error: null,
              }),
            },
          }),
        },
      },
    } as unknown as PluginHandlerContext;
    await expect(
      handleSquadHistoryRead(
        { workspaceId: "current", selected: [{ agentId: "a", workspaceId: "current" }] },
        context,
      ),
    ).rejects.toThrow(/changed workspace/);
  });
});
