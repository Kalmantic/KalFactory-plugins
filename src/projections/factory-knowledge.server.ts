import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { STATION_CONTRACT_FILES } from "../execution/station-contracts.shared";
import {
  projectFactoryKnowledge,
  type FactoryKnowledge,
  type FactoryWikiDoc,
  type ProjectKnowledgeInput,
} from "./factory-knowledge.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { verificationBoard } from "./verification-board.shared";
import { unfinishedFloorTasks, workerStationTasks } from "./watch-squads.shared";
import { readBoundedText, readFactoryGamePlan } from "../knowledge/game-plan-publication.server";

const execFileAsync = promisify(execFile);
const REVIEW_RELATIVE = ".openfactory/architecture-review.v1.json";
const EVIDENCE_DIR = ".openfactory/evidence";
const PRODUCT_FILES = [
  "index.html",
  "server.js",
  "server.mjs",
  "package.json",
  "vite.config.ts",
] as const;

export async function loadFactoryKnowledge(
  cwd: string,
  snapshot: FactorySnapshot | null,
): Promise<FactoryKnowledge> {
  const gamePlan = await readFactoryGamePlan(cwd, snapshot?.factoryId ?? null);
  const [intent, experience, approach, architecture, architectureReview, documents, repositoryUrl] =
    await Promise.all([
      readJson(path.join(cwd, STATION_CONTRACT_FILES.discovery)),
      readJson(path.join(cwd, STATION_CONTRACT_FILES.design)),
      readJson(path.join(cwd, STATION_CONTRACT_FILES.approach)),
      readJson(path.join(cwd, STATION_CONTRACT_FILES.architecture)),
      readJson(path.join(cwd, REVIEW_RELATIVE)),
      readWikiDocs(cwd, gamePlan),
      readOriginRemote(cwd),
    ]);
  return projectFactoryKnowledge(
    knowledgeInput(snapshot, {
      intent,
      experience,
      approach,
      architecture,
      architectureReview,
      productFiles: listProductFiles(cwd),
      evidencePresent: listEvidence(cwd),
      gamePlan,
      repositoryUrl,
      ...documents,
    }),
  );
}

export function knowledgeInput(
  snapshot: FactorySnapshot | null,
  disk: {
    intent: unknown;
    experience: unknown;
    approach: unknown;
    architecture: unknown;
    architectureReview: unknown;
    productFiles: string[];
    evidencePresent: string[];
    wikiDocs: FactoryWikiDoc[];
    gamePlan?: FactoryWikiDoc | null;
    documentNotice?: string;
    repositoryUrl?: string | null;
  },
): ProjectKnowledgeInput {
  const board = verificationBoard(snapshot?.runReport);
  const tasks = snapshot?.watch.tasks ?? [];
  const workers = workerStationTasks(tasks);
  return {
    goal: snapshot?.goal ?? "",
    status: snapshot?.status ?? "",
    deliveryLabel: snapshot?.deliveryLabel ?? null,
    error: snapshot?.error ?? null,
    pendingQuestion: snapshot?.pendingDecision?.question ?? null,
    pendingDecisionId: snapshot?.pendingDecision?.id ?? null,
    lastBuilt: lastBuiltLabel(snapshot),
    stationsDone: workers.filter((task) => task.status === "completed").length,
    stationsTotal: workers.length,
    unfinishedLabels: unfinishedFloorTasks(tasks).map((task) => task.label),
    humanTabTitles: board.tabs.filter((tab) => tab.bucket === "human").map((tab) => tab.title),
    verifiedCount: board.verifiedCount,
    humanCount: board.humanCount,
    catchCount: snapshot?.runReport?.catchCount ?? 0,
    ...disk,
  };
}

function lastBuiltLabel(snapshot: FactorySnapshot | null): string | null {
  if (!snapshot) {
    return null;
  }
  const completed = workerStationTasks(snapshot.watch.tasks).filter(
    (task) => task.status === "completed",
  );
  if (completed.length === 0) {
    return null;
  }
  const endedAt = new Map<string, string>();
  for (const span of snapshot.watch.spans) {
    if (span.endedAt) {
      endedAt.set(span.stationId, span.endedAt);
    }
  }
  let picked = completed[completed.length - 1];
  let latest = endedAt.get(picked.id) ?? "";
  for (const task of completed) {
    const at = endedAt.get(task.id);
    if (at && at >= latest) {
      picked = task;
      latest = at;
    }
  }
  return picked.label;
}

const ORIGIN_TTL_MS = 60_000;
const ORIGIN_CACHE_LIMIT = 64;
const originRemotes = new Map<string, { at: number; value: string | null }>();

/**
 * The `origin` remote as git records it, read from local config only. The
 * snapshot is projected often, so one answer per folder is kept for a minute.
 */
async function readOriginRemote(cwd: string): Promise<string | null> {
  const cached = originRemotes.get(cwd);
  if (cached && Date.now() - cached.at < ORIGIN_TTL_MS) return cached.value;
  let value: string | null = null;
  try {
    const { stdout } = await execFileAsync("git", ["config", "--get", "remote.origin.url"], {
      cwd,
      timeout: 2_000,
      maxBuffer: 64 * 1024,
    });
    value = stdout.trim().slice(0, 2048) || null;
  } catch {
    value = null;
  }
  if (originRemotes.size >= ORIGIN_CACHE_LIMIT) originRemotes.clear();
  originRemotes.set(cwd, { at: Date.now(), value });
  return value;
}

function listProductFiles(cwd: string): string[] {
  const files: string[] = [];
  for (const name of PRODUCT_FILES) {
    if (existsSync(path.join(cwd, name))) {
      files.push(name);
    }
  }
  if (existsSync(path.join(cwd, "src", "features"))) {
    files.push("src/features");
  } else if (existsSync(path.join(cwd, "src"))) {
    files.push("src");
  }
  return files;
}

function listEvidence(cwd: string): string[] {
  const root = path.join(cwd, EVIDENCE_DIR);
  try {
    return readdirSync(root)
      .filter((entry) => entry !== ".DS_Store")
      .map((entry) => path.join(EVIDENCE_DIR, entry));
  } catch {
    return [];
  }
}

async function readWikiDocs(
  cwd: string,
  gamePlan: FactoryWikiDoc | null,
): Promise<{
  wikiDocs: FactoryWikiDoc[];
  documentNotice?: string;
}> {
  const wikiDocs: FactoryWikiDoc[] = [];
  let bytesLeft = 2 * 1024 * 1024 - Buffer.byteLength(gamePlan?.body ?? "");
  let count = gamePlan ? 1 : 0;
  let omitted = false;
  for (const folder of ["docs", "openwiki"] as const) {
    const root = path.join(cwd, folder);
    let names: string[];
    try {
      const info = await lstat(root);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        omitted = true;
        continue;
      }
      names = readdirSync(root)
        .filter((entry) => entry.endsWith(".md"))
        .sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const relative = `${folder}/${name}`;
      if (relative === gamePlan?.path) continue;
      if (count >= 128 || bytesLeft <= 0) {
        omitted = true;
        continue;
      }
      // Bound file-read attempts too: empty/unsafe pages must not bypass the cap.
      count++;
      try {
        const body = await readBoundedText(cwd, relative, Math.min(bytesLeft, 1024 * 1024));
        if (body === null) {
          omitted = true;
          continue;
        }
        if (body.trim()) {
          wikiDocs.push({ path: relative, body });
          bytesLeft -= Buffer.byteLength(body);
        }
      } catch {
        omitted = true;
      }
    }
  }
  return {
    wikiDocs,
    ...(omitted
      ? {
          documentNotice:
            "Some repository documents are not shown because they exceed the reading limit (128 pages, 2 MB total, or 1 MB each) or cannot be read safely.",
        }
      : {}),
  };
}

async function readJson(filePath: string): Promise<unknown> {
  const raw = await readText(filePath);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

async function readText(filePath: string): Promise<string | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return raw.trim() ? raw : null;
  } catch {
    return null;
  }
}
