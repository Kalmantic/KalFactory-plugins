import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { factoryTemplateStoreRoot } from "../templates/store.server";
import type { StationSkill } from "./station-skills.shared";

/**
 * Reads the host Skills library the daemon owns (Settings → Skills). The daemon writes
 * `$OPENKALS_HOME/skills/library.json` and one folder per skill; the plugin only reads it.
 * The schema is loose on purpose: a newer daemon may add fields, and an unreadable entry is
 * skipped rather than failing the station.
 */
const LibraryEntrySchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    name: z.string().min(1).max(120),
    description: z.string().max(1024),
    enabled: z.boolean(),
  })
  .passthrough();
const LibrarySchema = z
  .object({ schemaVersion: z.literal(1), skills: z.array(z.unknown()).max(500) })
  .passthrough();

const MAX_STATION_SKILLS = 24;

export function openkalsHomeDirectory(): string {
  // templates root is $OPENKALS_HOME/plugins/software-factory/templates.
  return path.dirname(path.dirname(path.dirname(factoryTemplateStoreRoot())));
}

export function hostSkillsRoot(home = openkalsHomeDirectory()): string {
  return path.join(home, "skills");
}

async function isRegularFile(file: string): Promise<boolean> {
  try {
    const info = await lstat(file);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Enabled host skills with the absolute path of each SKILL.md, in library order. */
export async function loadEnabledHostSkills(root = hostSkillsRoot()): Promise<StationSkill[]> {
  let body: string;
  try {
    const manifest = path.join(root, "library.json");
    const info = await lstat(manifest);
    if (!info.isFile() || info.size > 1_000_000) return [];
    body = await readFile(manifest, "utf8");
  } catch {
    return [];
  }
  let library: z.infer<typeof LibrarySchema>;
  try {
    const parsed = LibrarySchema.safeParse(JSON.parse(body));
    if (!parsed.success) return [];
    library = parsed.data;
  } catch {
    return [];
  }
  const skills: StationSkill[] = [];
  for (const raw of library.skills) {
    if (skills.length >= MAX_STATION_SKILLS) break;
    const entry = LibraryEntrySchema.safeParse(raw);
    if (!entry.success || !entry.data.enabled) continue;
    const skillFile = path.join(root, entry.data.id, "SKILL.md");
    if (!(await isRegularFile(skillFile))) continue;
    skills.push({
      name: entry.data.name,
      description: entry.data.description,
      path: skillFile,
    });
  }
  return skills;
}
