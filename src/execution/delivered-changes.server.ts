import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  isSkillPath,
  projectChangedFiles,
  SKILL_FILES_LIMIT,
  type ChangedFile,
  type RunChangedFiles,
  type RunSkillFile,
} from "../projections/run-report.shared";

const execFileAsync = promisify(execFile);

/** Far enough back to pass every station capture and agent commit in a run. */
const RUN_HISTORY_REACH = 500;

/**
 * Every file the run changed, for the Output tab: the delivered capture
 * against the run's start. The start is the nearest first-parent
 * `factory shape-…` capture, the repository as it was when the first writer
 * opened. Uses the same git approach as the handoff ledger's per-station list
 * in `bound-executor.server.ts`. Null when the start is out of reach or git
 * fails, so the report never claims a list it could not work out.
 */
export async function deliveredChanges(
  repoRoot: string,
  commit: string,
): Promise<RunChangedFiles | null> {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) return null;
  try {
    const base = await runStartCommit(repoRoot, commit);
    if (!base) return null;
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--name-status", "--no-renames", "-z", base, commit],
      { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 },
    );
    return projectChangedFiles({ base, commit, entries: parseNameStatus(stdout) });
  } catch {
    return null;
  }
}

async function runStartCommit(repoRoot: string, commit: string): Promise<string | null> {
  const { stdout } = await execFileAsync(
    "git",
    ["log", "--first-parent", "-n", String(RUN_HISTORY_REACH), "--format=%H%x09%s", commit],
    { cwd: repoRoot },
  );
  for (const line of stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    if (line.slice(tab + 1).startsWith("factory shape-")) return line.slice(0, tab);
  }
  return null;
}

/**
 * Everything one station changed since it began, not only its last capture: an agent can commit
 * its own work, and the capture then holds only the rest. The start is the nearest first-parent
 * capture another station made (the run's shape, an upstream station or an integration base);
 * with none in reach, the change is unknown. Null when git cannot read the capture.
 */
export async function stationChangedFiles(
  repoRoot: string,
  stationId: string,
  commit: string,
): Promise<ChangedFile[] | null> {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) return null;
  try {
    const start = await stationStartCommit(repoRoot, stationId, commit);
    if (!start) return null;
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--name-status", "--no-renames", "-z", start, commit],
      { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 },
    );
    return parseNameStatus(stdout);
  } catch {
    return null;
  }
}

/** This station's own captures (`factory <stationId>-…`) and its agent's commits are skipped. */
async function stationStartCommit(
  repoRoot: string,
  stationId: string,
  commit: string,
): Promise<string | null> {
  const { stdout } = await execFileAsync(
    "git",
    ["log", "--first-parent", "-n", "200", "--format=%H%x09%s", commit],
    { cwd: repoRoot },
  );
  const own = `factory ${stationId}-`;
  for (const line of stdout.split("\n").slice(1)) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const subject = line.slice(tab + 1);
    if (subject.startsWith("factory ") && !subject.startsWith(own)) return line.slice(0, tab);
  }
  return null;
}

/**
 * The skill files stations wrote: each station's capture against where it began, filtered to
 * skill paths. A skill file in the run's diff that no station capture names is kept without a
 * station. Empty when no station wrote one.
 */
export async function stationSkillFiles(input: {
  repoRoot: string;
  captures: ReadonlyArray<{ stationId: string; commit: string }>;
  changed?: RunChangedFiles | null;
}): Promise<RunSkillFile[] | null> {
  if (input.captures.length === 0 && !input.changed) return null;
  const files: RunSkillFile[] = [];
  const seen = new Set<string>();
  for (const capture of input.captures) {
    const changed = await stationChangedFiles(input.repoRoot, capture.stationId, capture.commit);
    if (!changed) return null;
    for (const file of changed) {
      if (!isSkillPath(file.path)) continue;
      seen.add(file.path);
      files.push({ path: file.path, status: file.status, stationId: capture.stationId });
    }
  }
  for (const file of input.changed?.files ?? []) {
    if (seen.has(file.path) || !isSkillPath(file.path)) continue;
    files.push({ path: file.path, status: file.status });
  }
  return files.slice(0, SKILL_FILES_LIMIT);
}

function parseNameStatus(stdout: string): ChangedFile[] {
  const parts = stdout.split("\0");
  const entries: ChangedFile[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const code = parts[index]?.charAt(0);
    const relative = parts[index + 1];
    if (!code || !relative) continue;
    entries.push({
      path: relative,
      status: code === "A" ? "added" : code === "D" ? "deleted" : "modified",
    });
  }
  return entries;
}
