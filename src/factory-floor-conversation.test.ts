import { describe, expect, test } from "vitest";
import { messagesFromTimeline, storyFromHandoffs } from "./factory-floor-conversation.client";

const entry = (seq: number, type: string, text: string) => ({
  seqStart: seq,
  timestamp: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
  item: { type, text },
});

describe("the Floor's conversation", () => {
  test("joins streamed pieces into one message and keeps what you said apart", () => {
    const messages = messagesFromTimeline([
      entry(1, "user_message", "Use cheaper models for checkers"),
      entry(2, "assistant_message", "Moving the "),
      entry(3, "assistant_message", "checkers to MiniMax."),
      entry(4, "tool_call", ""),
      entry(5, "assistant_message", "Done."),
    ]);
    expect(messages.map((m) => [m.who, m.text])).toEqual([
      ["you", "Use cheaper models for checkers"],
      ["factory", "Moving the checkers to MiniMax."],
      ["factory", "Done."],
    ]);
  });

  test("drops empty pieces", () => {
    expect(messagesFromTimeline([entry(1, "assistant_message", "   ")])).toEqual([]);
  });

  test("a prompt the Factory sent its Governor is not shown as yours", () => {
    const messages = messagesFromTimeline([
      {
        ...entry(1, "user_message", "You are the Factory Governor. A station stalled."),
        item: {
          type: "user_message",
          text: "You are the Factory Governor. A station stalled.",
          messageId: "factory:factory_1:governor:recovery",
        },
      },
      entry(2, "tool_call", ""),
      entry(3, "user_message", "Keep the checker on Gemini"),
    ]);
    expect(messages.map((m) => [m.who, m.text])).toEqual([["you", "Keep the checker on Gemini"]]);
  });

  test("a Governor decision reads as its reason, not its JSON", () => {
    const messages = messagesFromTimeline([
      entry(1, "assistant_message", '{"action":"continue","continueAs":"wait_provider",'),
      entry(2, "assistant_message", '"why":"The stall is a provider wait. Resume Kent."}'),
      entry(3, "tool_call", ""),
      entry(4, "assistant_message", '{"stations":[{"id":"station_maker"}]}'),
    ]);
    expect(messages.map((m) => m.text)).toEqual(["The stall is a provider wait. Resume Kent."]);
  });
});

describe("the run's story in the thread", () => {
  const names: Record<string, string> = { station_maker: "Maker", station_checker: "Checker" };
  const nameOf = (id: string) => names[id] ?? null;

  test("each dated hand-off is one line, in order", () => {
    const story = storyFromHandoffs(
      [
        {
          sourceStationId: "station_maker",
          targetStationId: "station_checker",
          acceptedAt: "2026-11-09T03:40:24.768Z",
        },
      ],
      nameOf,
    );
    expect(story).toEqual([
      expect.objectContaining({
        who: "event",
        text: "Maker handed its work to Checker",
        at: Date.parse("2026-11-09T03:40:24.768Z"),
      }),
    ]);
  });

  test("an undated or unknown hand-off says nothing", () => {
    expect(
      storyFromHandoffs(
        [
          { sourceStationId: "station_maker", targetStationId: "station_checker" },
          {
            sourceStationId: "station_x",
            targetStationId: "station_checker",
            acceptedAt: "2026-11-09T03:40:24Z",
          },
        ],
        nameOf,
      ),
    ).toEqual([]);
    expect(storyFromHandoffs(undefined, nameOf)).toEqual([]);
  });
});
