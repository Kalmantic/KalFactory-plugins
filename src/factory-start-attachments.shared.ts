import { z } from "zod";

export const FactoryStartAttachmentSchema = z
  .object({
    fileName: z.string().min(1).max(200),
    sourcePath: z.string().min(1).optional(),
    body: z.string().max(1_048_576).optional(),
  })
  .strict();

export type FactoryStartAttachment = z.infer<typeof FactoryStartAttachmentSchema>;

const WIKI_DEST: Record<string, string> = {
  "requirements.md": "docs/requirements.md",
  "business-requirements.md": "docs/requirements.md",
  "test-cases.md": "docs/test-cases.md",
  "tests.md": "docs/test-cases.md",
  "design.md": "docs/design.md",
  "brief.md": "docs/brief.md",
  "plan.md": "docs/plan.md",
  "verification.md": "docs/verification.md",
  "handoff.md": "docs/handoff.md",
};

export function sanitizeStartAttachmentName(fileName: string): string {
  const base = fileName.replaceAll("\\", "/").split("/").pop()?.trim() ?? "";
  const safe = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return safe || "spec.md";
}

export function relativeStartAttachmentPath(fileName: string): string {
  const safe = sanitizeStartAttachmentName(fileName);
  const wiki = WIKI_DEST[safe.toLowerCase()];
  if (wiki) {
    return wiki;
  }
  return `specs/${safe}`;
}

export function goalWithAttachedSpecs(goal: string, relatives: readonly string[]): string {
  if (relatives.length === 0) {
    return goal;
  }
  const list = relatives.map((path) => `- ${path}`).join("\n");
  return `${goal.trim()}\n\nAttached requirement files:\n${list}\nTreat these as the product spec. Do not replace the jobs they name.`;
}
