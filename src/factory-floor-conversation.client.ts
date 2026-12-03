/**
 * The Floor's conversation: what the coordinator said and what you told it,
 * read from the coordinator agent's own timeline. The dock shows the latest;
 * opened, it shows them all, with the run's events between them.
 */
import { useEffect, useRef, useState } from "react";
import { useopenKals } from "@openkals/plugin";

export interface FloorMessage {
  id: string;
  who: "factory" | "you" | "event";
  text: string;
  /** Milliseconds since the epoch; orders messages and events together. */
  at: number;
}

interface TimelineEntry {
  seqStart: number;
  timestamp: string;
  item: { type: string; text?: unknown; messageId?: unknown };
}

/** Prompts the Factory itself sends its agents carry this message id prefix. */
const FACTORY_MESSAGE_PREFIX = "factory:";

const POLL_MS = 8_000;
const KEEP = 40;

/** Assistant text streams in pieces; consecutive pieces are one message. */
export function messagesFromTimeline(entries: readonly TimelineEntry[]): FloorMessage[] {
  const out: FloorMessage[] = [];
  let open: FloorMessage | null = null;
  for (const entry of entries) {
    const text = typeof entry.item.text === "string" ? entry.item.text : "";
    const at = Date.parse(entry.timestamp) || 0;
    if (entry.item.type === "assistant_message") {
      if (open) {
        open.text += text;
      } else {
        open = { id: `m${String(entry.seqStart)}`, who: "factory", text, at };
        out.push(open);
      }
      continue;
    }
    open = null;
    const fromFactory =
      typeof entry.item.messageId === "string" &&
      entry.item.messageId.startsWith(FACTORY_MESSAGE_PREFIX);
    if (entry.item.type === "user_message" && text.trim() && !fromFactory) {
      out.push({ id: `u${String(entry.seqStart)}`, who: "you", text, at });
    }
  }
  return out
    .map((message) => ({ ...message, text: readableText(message.text) }))
    .filter((message) => message.text.length > 0)
    .slice(-KEEP);
}

/**
 * The Governor answers with structured JSON. The Floor shows a decision's
 * reason, and says nothing for JSON with no sentence in it.
 */
function readableText(raw: string): string {
  const text = raw.trim();
  if (!text.startsWith("{")) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const record = parsed as Record<string, unknown>;
  for (const key of ["why", "summary", "message"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

interface HandoffRecord {
  sourceStationId?: unknown;
  targetStationId?: unknown;
  acceptedAt?: unknown;
}

/**
 * The run's own story, from what the snapshot records with a time: each hand-off, when the
 * next station accepted the work. Nothing is dated that the run did not date, so a run opened
 * later still shows how its work moved, and never an invented history.
 */
export function storyFromHandoffs(
  handoffs: readonly HandoffRecord[] | undefined,
  nameOf: (stationId: string) => string | null,
): FloorMessage[] {
  const out: FloorMessage[] = [];
  for (const handoff of handoffs ?? []) {
    if (typeof handoff.sourceStationId !== "string") continue;
    if (typeof handoff.targetStationId !== "string") continue;
    const at = typeof handoff.acceptedAt === "string" ? Date.parse(handoff.acceptedAt) : NaN;
    if (!Number.isFinite(at)) continue;
    const from = nameOf(handoff.sourceStationId);
    const to = nameOf(handoff.targetStationId);
    if (!from || !to) continue;
    out.push({
      id: `h${handoff.sourceStationId}>${handoff.targetStationId}@${String(at)}`,
      who: "event",
      text: `${from} handed its work to ${to}`,
      at,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function useCoordinatorMessages(agentId: string | null): FloorMessage[] {
  // The host API by reference: its identity may change between renders, the agent's does not.
  const api = useopenKals();
  const openkals = useRef(api);
  openkals.current = api;
  const [messages, setMessages] = useState<FloorMessage[]>([]);
  useEffect(() => {
    setMessages((prev) => (prev.length === 0 ? prev : []));
    if (!agentId) return;
    let alive = true;
    const read = async () => {
      try {
        const timeline = openkals.current.agents.ref(agentId).timeline;
        if (!timeline) return;
        const page = await timeline.refetch({ direction: "tail", limit: 120 });
        if (!alive) return;
        const next = messagesFromTimeline(page.entries);
        // Only a change re-renders the dock.
        setMessages((prev) =>
          prev.length === next.length && prev.at(-1)?.text === next.at(-1)?.text ? prev : next,
        );
      } catch {
        // A host that cannot read the timeline leaves the dock with the run's events only.
      }
    };
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [agentId]);
  return messages;
}
