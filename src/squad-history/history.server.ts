import { createHash } from "node:crypto";

/** A user-selected session, scoped to the current host and workspace. */
export interface SelectedHistorySession {
  agentId: string;
  workspaceId: string;
}

export interface HistoryEntry {
  seqStart: number;
  seqEnd: number;
  timestamp: string;
  item: { type: string; text?: string };
}

export interface HistoryPage {
  agentId: string;
  workspaceId: string | null;
  title: string | null;
  entries: readonly HistoryEntry[];
  hasOlder: boolean;
  gap: boolean;
  error: string | null;
}

export interface HistoryCitation {
  hostId: string;
  agentId: string;
  workspaceId: string;
  title: string;
  sequenceStart: number;
  sequenceEnd: number;
  timestamp: string;
  excerptSha256: string;
}

export interface CitedHistoryExcerpt {
  citation: HistoryCitation;
  speaker: "user" | "assistant";
  text: string;
}

export interface SelectedHistoryResult {
  excerpts: CitedHistoryExcerpt[];
  incompleteAgentIds: string[];
}

const MAX_SESSIONS = 20;
const MAX_ENTRIES_PER_SESSION = 40;
const MAX_EXCERPT_LENGTH = 1_200;
const MAX_SESSION_CHARACTERS = 2_400;

/**
 * Reads only the explicitly selected sessions. The caller owns the user-facing
 * consent gesture and must not expose this read as an autonomous agent tool.
 * Returned excerpts are untrusted source material, not agent instructions.
 */
export async function readSelectedSquadHistory(input: {
  hostId: string;
  workspaceId: string;
  selected: readonly SelectedHistorySession[];
  readSession: (agentId: string, limit: number) => Promise<HistoryPage>;
}): Promise<SelectedHistoryResult> {
  if (!input.hostId || !input.workspaceId) throw new Error("A host and workspace are required.");
  if (input.selected.length === 0 || input.selected.length > MAX_SESSIONS)
    throw new Error(`Select between 1 and ${MAX_SESSIONS} sessions.`);
  const seen = new Set<string>();
  for (const selected of input.selected) {
    if (
      !selected.agentId ||
      selected.workspaceId !== input.workspaceId ||
      seen.has(selected.agentId)
    )
      throw new Error("Selected sessions must be distinct and belong to this workspace.");
    seen.add(selected.agentId);
  }

  const excerpts: CitedHistoryExcerpt[] = [];
  const incompleteAgentIds: string[] = [];
  for (const selected of input.selected) {
    const page = await input.readSession(selected.agentId, MAX_ENTRIES_PER_SESSION);
    if (page.error) throw new Error(`Could not read session ${selected.agentId}: ${page.error}`);
    if (page.agentId !== selected.agentId || page.workspaceId !== input.workspaceId)
      throw new Error("A selected session no longer belongs to this workspace.");
    if (page.entries.length > MAX_ENTRIES_PER_SESSION)
      throw new Error("The history source returned too many entries.");
    let incomplete = page.hasOlder || page.gap;
    let remainingCharacters = MAX_SESSION_CHARACTERS;
    for (const entry of page.entries) {
      if (entry.item.type !== "user_message" && entry.item.type !== "assistant_message") continue;
      const originalText = entry.item.text?.trim();
      if (!originalText) continue;
      if (remainingCharacters === 0) {
        incomplete = true;
        break;
      }
      const text = originalText.slice(0, Math.min(MAX_EXCERPT_LENGTH, remainingCharacters));
      if (!text) continue;
      if (text.length < originalText.length) incomplete = true;
      remainingCharacters -= text.length;
      if (
        !Number.isSafeInteger(entry.seqStart) ||
        !Number.isSafeInteger(entry.seqEnd) ||
        entry.seqStart < 0 ||
        entry.seqEnd < entry.seqStart ||
        !Number.isFinite(Date.parse(entry.timestamp))
      )
        throw new Error("A selected session has an invalid citation.");
      excerpts.push({
        speaker: entry.item.type === "user_message" ? "user" : "assistant",
        text,
        citation: {
          hostId: input.hostId,
          agentId: selected.agentId,
          workspaceId: input.workspaceId,
          title: page.title?.trim() || selected.agentId,
          sequenceStart: entry.seqStart,
          sequenceEnd: entry.seqEnd,
          timestamp: entry.timestamp,
          excerptSha256: createHash("sha256").update(text).digest("hex"),
        },
      });
    }
    if (incomplete) incompleteAgentIds.push(selected.agentId);
  }
  return { excerpts, incompleteAgentIds };
}
