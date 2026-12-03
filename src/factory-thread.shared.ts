export interface ThreadLine {
  who: "you" | "thread";
  text: string;
}

export function goalFromThread(messages: readonly ThreadLine[], draft: string): string {
  const parts = messages
    .filter((message) => message.who === "you")
    .map((message) => message.text.trim())
    .filter(Boolean);
  const extra = draft.trim();
  if (extra) {
    parts.push(extra);
  }
  return parts.join("\n\n");
}
