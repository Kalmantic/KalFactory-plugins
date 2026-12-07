/**
 * The template inbox: a folder anyone (the user, or any agent asked to "adopt
 * this team") can drop a team template JSON into. The next time templates are
 * listed, each file is filled in, validated and saved as a user template; a
 * file that does not fit stays as a problem that says why.
 *
 * It sits beside the store, `<home>/plugins/software-factory/template-inbox/`.
 */
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FactoryTemplateV1 } from "./template.shared";
import { FactoryTemplateV1Schema } from "./template.shared";

export const TEMPLATE_INBOX_DIRECTORY = "template-inbox";

export function templateInboxRoot(storeRoot: string): string {
  return path.join(path.dirname(storeRoot), TEMPLATE_INBOX_DIRECTORY);
}

export interface InboxProblem {
  file: string;
  reason: string;
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "team"
  );
}

/**
 * What an agent usually leaves out of a hand-written template: the bookkeeping
 * fields. The team itself (stations, their order and the review path) must be
 * there; the validator owns those rules.
 */
export function completeTemplateDraft(raw: unknown, fileName: string): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const draft = { ...(raw as Record<string, unknown>) };
  const name =
    typeof draft.name === "string" && draft.name.trim()
      ? draft.name.trim()
      : path.basename(fileName, ".json");
  draft.schemaVersion ??= 1;
  draft.name = name;
  draft.id ??= `${slug(name)}.v1`;
  draft.revision = 0;
  draft.description ??= "";
  // An imported team is the user's, but what it was based on picks the pack it is checked and
  // run against: a team based on a pull-request template is not a whole application.
  const basedOn = (draft.origin as { basedOn?: unknown } | undefined)?.basedOn;
  draft.origin =
    typeof basedOn === "string" && basedOn ? { kind: "user", basedOn } : { kind: "user" };
  draft.executionProfile ??= "software-delivery.v1";
  draft.target ??= "existing_workspace";
  draft.defaultModelChoice ??= { mode: "auto" };
  draft.dependencies ??= [];
  draft.limits ??= { maxConcurrentStations: 4, stationTimeoutMinutes: null };
  draft.executionPolicyVersion ??= 1;
  if (!draft.layout && Array.isArray(draft.stations)) {
    draft.layout = Object.fromEntries(
      (draft.stations as Array<{ id?: unknown }>).flatMap((station, index) =>
        typeof station?.id === "string" ? [[station.id, { column: index, order: 0 }]] : [],
      ),
    );
  }
  return draft;
}

/**
 * Import every JSON in the inbox. Saved files move to `imported/`, the rest to
 * `rejected/` with a `.problem.txt` beside them, so nothing is read twice.
 */
export async function absorbTemplateInbox(input: {
  storeRoot: string;
  save: (template: FactoryTemplateV1) => Promise<FactoryTemplateV1>;
}): Promise<{ imported: string[]; problems: InboxProblem[] }> {
  const inbox = templateInboxRoot(input.storeRoot);
  let files: string[];
  try {
    files = (await readdir(inbox)).filter((file) => file.toLowerCase().endsWith(".json"));
  } catch {
    return { imported: [], problems: await rejectedProblems(inbox) };
  }
  const imported: string[] = [];
  for (const file of files) {
    const source = path.join(inbox, file);
    try {
      const raw = JSON.parse(await readFile(source, "utf8")) as unknown;
      const parsed = FactoryTemplateV1Schema.safeParse(completeTemplateDraft(raw, file));
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .slice(0, 6)
            .map((issue) => `${issue.path.join(".") || "template"}: ${issue.message}`)
            .join("; "),
        );
      }
      const saved = await input.save(parsed.data);
      await moveTo(inbox, "imported", file);
      imported.push(saved.id);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await moveTo(inbox, "rejected", file);
      await writeFile(path.join(inbox, "rejected", `${file}.problem.txt`), `${reason}\n`, "utf8");
    }
  }
  return { imported, problems: await rejectedProblems(inbox) };
}

async function moveTo(inbox: string, folder: "imported" | "rejected", file: string) {
  await mkdir(path.join(inbox, folder), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await rename(path.join(inbox, file), path.join(inbox, folder, `${stamp}-${file}`));
}

async function rejectedProblems(inbox: string): Promise<InboxProblem[]> {
  try {
    const folder = path.join(inbox, "rejected");
    const notes = (await readdir(folder)).filter((file) => file.endsWith(".problem.txt"));
    return await Promise.all(
      notes.map(async (note) => ({
        file: note.replace(/\.problem\.txt$/, ""),
        reason: (await readFile(path.join(folder, note), "utf8")).trim(),
      })),
    );
  } catch {
    return [];
  }
}
