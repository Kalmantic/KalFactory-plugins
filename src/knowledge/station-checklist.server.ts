import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { IntentContractV1Schema } from "../execution/station-contracts.shared";
import {
  splitManagedChecklist,
  stationChecklistPages,
  type StationChecklistOutcome,
  type StationChecklistPage,
} from "./station-checklist.shared";

export async function persistStationRoleChecklist(input: {
  cwd: string;
  role?: string;
  stationId?: string;
  packId?: string;
  outcomes?: StationChecklistOutcome[];
}): Promise<void> {
  const outcomes = input.outcomes ?? (await readIntentOutcomes(input.cwd));
  const pages = stationChecklistPages({ ...input, outcomes });
  if (pages.length === 0) {
    return;
  }
  for (const page of pages) {
    await ensureChecklistPage(input.cwd, page);
  }
}

export async function readIntentOutcomes(
  cwd: string,
): Promise<StationChecklistOutcome[] | undefined> {
  try {
    const raw = await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8");
    const parsed = IntentContractV1Schema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return undefined;
    }
    return parsed.data.outcomes;
  } catch {
    return undefined;
  }
}

async function ensureChecklistPage(cwd: string, page: StationChecklistPage): Promise<void> {
  const target = path.join(cwd, page.relative);
  let body = "";
  try {
    body = await readFile(target, "utf8");
  } catch {
    if (page.items.length === 0) {
      return;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${heading(page.title)}\n\n${renderChecklist(unchecked(page.items))}`);
    return;
  }
  const next = mergeChecklist(body, page.items);
  if (next !== body) {
    await writeFile(target, next);
  }
}

function heading(title: string): string {
  return `# ${title}`;
}

function unchecked(items: string[]): { checked: boolean; text: string }[] {
  return items.map((text) => ({ checked: false, text }));
}

function renderChecklist(items: { checked: boolean; text: string }[]): string {
  const rows = items.map((item) => `- [${item.checked ? "x" : " "}] ${item.text}`).join("\n");
  return `## Checklist\n\n${rows}\n`;
}

function mergeChecklist(body: string, items: string[]): string {
  const parsed = splitManagedChecklist(body);
  if (!parsed) {
    if (items.length === 0) {
      return body.endsWith("\n") ? body : `${body}\n`;
    }
    const trimmed = body.replace(/\s*$/, "");
    return `${trimmed}\n\n${renderChecklist(unchecked(items))}`;
  }
  const existingKeys = new Set(parsed.items.map((item) => normalize(item.text)));
  const merged = [...parsed.items];
  for (const text of items) {
    if (!existingKeys.has(normalize(text))) {
      merged.push({ checked: false, text });
      existingKeys.add(normalize(text));
    }
  }
  return `${parsed.prefix}${renderChecklist(merged)}${parsed.suffix}`;
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
