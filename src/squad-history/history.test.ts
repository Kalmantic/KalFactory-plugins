import { describe, expect, it, vi } from "vitest";
import { readSelectedSquadHistory, type HistoryPage } from "./history.server";

function page(agentId: string, workspaceId = "w"): HistoryPage {
  return {
    agentId,
    workspaceId,
    title: "Review",
    error: null,
    hasOlder: false,
    gap: false,
    entries: [
      {
        seqStart: 1,
        seqEnd: 1,
        timestamp: "2026-10-01T00:00:00Z",
        item: { type: "user_message", text: "Review security" },
      },
      {
        seqStart: 2,
        seqEnd: 2,
        timestamp: "2026-10-01T00:00:01Z",
        item: { type: "tool_call", text: "secret tool output" },
      },
    ],
  };
}

describe("selected squad history", () => {
  it("reads only selected sessions and returns auditable message citations", async () => {
    const readSession = vi.fn(async (id: string) => page(id));
    const result = await readSelectedSquadHistory({
      hostId: "host",
      workspaceId: "w",
      selected: [{ agentId: "a", workspaceId: "w" }],
      readSession,
    });
    expect(readSession).toHaveBeenCalledExactlyOnceWith("a", 40);
    expect(result.excerpts).toHaveLength(1);
    expect(result.excerpts[0]).toMatchObject({
      speaker: "user",
      text: "Review security",
      citation: {
        hostId: "host",
        agentId: "a",
        workspaceId: "w",
        sequenceStart: 1,
        sequenceEnd: 1,
      },
    });
    expect(result.excerpts[0]?.citation.excerptSha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it("does not read anything for empty, duplicate, or out-of-scope selection", async () => {
    const readSession = vi.fn(async (id: string) => page(id));
    for (const selected of [
      [],
      [{ agentId: "a", workspaceId: "other" }],
      [
        { agentId: "a", workspaceId: "w" },
        { agentId: "a", workspaceId: "w" },
      ],
    ]) {
      await expect(
        readSelectedSquadHistory({ hostId: "host", workspaceId: "w", selected, readSession }),
      ).rejects.toThrow();
    }
    expect(readSession).not.toHaveBeenCalled();
  });
  it("rejects changed ownership and reports incomplete timelines", async () => {
    await expect(
      readSelectedSquadHistory({
        hostId: "host",
        workspaceId: "w",
        selected: [{ agentId: "a", workspaceId: "w" }],
        readSession: async () => page("a", "other"),
      }),
    ).rejects.toThrow();
    const result = await readSelectedSquadHistory({
      hostId: "host",
      workspaceId: "w",
      selected: [{ agentId: "a", workspaceId: "w" }],
      readSession: async () => ({ ...page("a"), hasOlder: true }),
    });
    expect(result.incompleteAgentIds).toEqual(["a"]);
  });
  it("bounds excerpts and marks a session incomplete when text is truncated", async () => {
    const source = page("a");
    source.entries = Array.from({ length: 3 }, (_, index) => ({
      seqStart: index + 1,
      seqEnd: index + 1,
      timestamp: "2026-10-01T00:00:00Z",
      item: { type: "user_message", text: "x".repeat(1500) },
    }));
    const result = await readSelectedSquadHistory({
      hostId: "host",
      workspaceId: "w",
      selected: [{ agentId: "a", workspaceId: "w" }],
      readSession: async () => source,
    });
    expect(result.excerpts.map((item) => item.text.length)).toEqual([1200, 1200]);
    expect(result.incompleteAgentIds).toEqual(["a"]);
  });
});
