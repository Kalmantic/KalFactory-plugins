import type { FactoryAssemblyV1 } from "../contracts.shared";
export const PULL_REQUEST_MODE = "pull_request" as const;
export const PULL_REQUEST_PRIMARY_OUTCOME = "review_ready_change" as const;

export type PrSizeClass = "small" | "medium" | "large" | "unknown";

export interface PrDiffMeasure {
  sizeClass: PrSizeClass;
  files: number;
  insertions: number;
  deletions: number;
}

const SMALL_FILES = 8;
const SMALL_CHURN = 300;
const MEDIUM_FILES = 30;
const MEDIUM_CHURN = 1500;

export function pullRequestLimits(): FactoryAssemblyV1["limits"] {
  return {
    maxPlanRevisions: null,
    maxGenerationsPerRole: null,
    maxStallCycles: null,
    maxConcurrentStations: 1,
    maxConcurrentWriters: 1,
    stationTimeoutMinutes: null,
    maxWallTimeMinutes: null,
  };
}

export function classifyPrSize(input: {
  files: number;
  insertions: number;
  deletions: number;
}): PrSizeClass {
  const churn = input.insertions + input.deletions;
  const empty = input.files === 0 && churn === 0;
  if (empty) {
    return "unknown";
  }
  const small = input.files <= SMALL_FILES && churn <= SMALL_CHURN;
  if (small) {
    return "small";
  }
  const medium = input.files <= MEDIUM_FILES && churn <= MEDIUM_CHURN;
  if (medium) {
    return "medium";
  }
  return "large";
}

export function measureFromNumstat(stdout: string): PrDiffMeasure {
  let files = 0;
  let insertions = 0;
  let deletions = 0;
  const rows = stdout.split(/\r?\n/);
  for (const row of rows) {
    const parsed = parseNumstatRow(row);
    if (!parsed) {
      continue;
    }
    files += 1;
    insertions += parsed.insertions;
    deletions += parsed.deletions;
  }
  return {
    files,
    insertions,
    deletions,
    sizeClass: classifyPrSize({ files, insertions, deletions }),
  };
}

export function prSizeLine(measure: PrDiffMeasure): string {
  if (measure.sizeClass === "unknown") {
    return "PR size: unknown. No local diff yet. Stay in the pull request's scope.";
  }
  const stats = `${String(measure.files)} files, +${String(measure.insertions)}/-${String(measure.deletions)}`;
  if (measure.sizeClass === "small") {
    return `PR size: small (${stats}). Keep discovery brief. Stay inside that diff.`;
  }
  if (measure.sizeClass === "large") {
    return `PR size: large (${stats}). Name the risky files. Do not expand the change.`;
  }
  return `PR size: medium (${stats}). Stay inside that diff.`;
}

export function applyPrSizeLine(goal: string, line: string): string {
  if (/(?:^|\n)PR size:/.test(goal)) {
    return goal;
  }
  return `${goal}\n${line}`;
}

export function withoutGeneratedPrSizeLine(goal: string): string {
  const trimmed = goal.trim();
  const lineStart = trimmed.lastIndexOf("\n");
  if (lineStart < 0) return trimmed;
  const line = trimmed.slice(lineStart + 1);
  const stats = /^PR size: (small|medium|large) \((\d+) files, \+(\d+)\/-(\d+)\)/.exec(line);
  const generated =
    stats?.[1] && stats[2] && stats[3] && stats[4]
      ? prSizeLine({
          sizeClass: stats[1] as Exclude<PrSizeClass, "unknown">,
          files: Number(stats[2]),
          insertions: Number(stats[3]),
          deletions: Number(stats[4]),
        })
      : prSizeLine({ sizeClass: "unknown", files: 0, insertions: 0, deletions: 0 });
  return line === generated ? trimmed.slice(0, lineStart).trim() : trimmed;
}

function parseNumstatRow(row: string): { insertions: number; deletions: number } | null {
  const match = /^(\d+|-)\t(\d+|-)\t.+$/.exec(row);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  const binary = match[1] === "-" || match[2] === "-";
  if (binary) {
    return { insertions: 0, deletions: 0 };
  }
  return { insertions: Number(match[1]), deletions: Number(match[2]) };
}
