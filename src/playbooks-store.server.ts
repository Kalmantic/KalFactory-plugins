import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { validatePlaybookV1, type PlaybookV1 } from "./playbooks.shared";

/**
 * Stored playbooks live as one YAML file per playbook under the workspace's
 * `.openfactory/playbooks/`, so they are git-diffable and survive worktree
 * copies. Writes are validated first and land atomically via rename.
 */
const PLAYBOOKS_DIR = path.join(".openfactory", "playbooks");

function playbookFileName(id: string): string {
  // The id pattern is pinned by the schema; reject anything that could escape
  // the playbooks directory.
  if (!/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)?$/.test(id)) {
    throw new Error(`Invalid playbook id: ${id}`);
  }
  return path.join(PLAYBOOKS_DIR, `${id}.yaml`);
}

export async function savePlaybook(
  cwd: string,
  playbook: PlaybookV1,
): Promise<{ relativePath: string }> {
  const target = path.join(cwd, playbookFileName(playbook.id));
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(temp, stringifyYaml(playbook), "utf8");
  await rename(temp, target);
  return { relativePath: path.relative(cwd, target) };
}

export interface StoredPlaybookSummary {
  id: string;
  name: string;
  description: string | undefined;
  stepCount: number;
}

export async function listPlaybooks(cwd: string): Promise<StoredPlaybookSummary[]> {
  const dir = path.join(cwd, PLAYBOOKS_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const summaries: StoredPlaybookSummary[] = [];
  for (const name of names) {
    if (!name.endsWith(".yaml")) continue;
    let parsed: unknown;
    try {
      parsed = parseYaml(await readFile(path.join(dir, name), "utf8"));
    } catch {
      continue;
    }
    const result = validatePlaybookV1(parsed);
    if (!result.ok) continue;
    summaries.push({
      id: result.playbook.id,
      name: result.playbook.name,
      description: result.playbook.description,
      stepCount: result.playbook.steps.length,
    });
  }
  summaries.sort((left, right) => left.id.localeCompare(right.id));
  return summaries;
}

export async function readPlaybook(cwd: string, id: string): Promise<PlaybookV1 | null> {
  const filePath = path.join(cwd, playbookFileName(id));
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch {
    return null;
  }
  const result = validatePlaybookV1(parsed);
  return result.ok ? result.playbook : null;
}
