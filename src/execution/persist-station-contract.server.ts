import { cp, mkdir, writeFile } from "node:fs/promises";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { SHAPE_WIKI_PAGE_PATHS } from "../factory-wiki-path.shared";
import { hasSubstantiveContentOutsideChecklist } from "../knowledge/station-checklist.shared";
import { extractBriefExactConstraints } from "../intake/brief-provenance.shared";
import { extractJsonObject } from "../policy/structured-result.shared";
import {
  STATION_CONTRACT_FILES,
  STATION_CONTRACT_RELATIVES,
  stationContractSchema,
} from "./station-contracts.shared";

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isReviewRole(role: string): boolean {
  return role === "approachReview" || role === "architectureReview";
}

function shouldPersist(parsed: Record<string, unknown>, role: string): boolean {
  if (parsed.ok === false) {
    return false;
  }
  if (!isReviewRole(role) && typeof parsed.verdict === "string") {
    return false;
  }
  return Object.keys(parsed).length > 0;
}

const REVIEW_OF_AUTHOR: Record<string, string> = {
  approach: "approachReview",
  architecture: "architectureReview",
};

const AUTHOR_OF_REVIEW: Record<string, string> = {
  approachReview: "approach",
  architectureReview: "architecture",
};

export type IdleStationContract =
  | { kind: "ready"; text: string }
  | { kind: "stale" }
  | { kind: "missing" };

/** Names the file a stale contract must rewrite, so a retry does not guess. */
export function staleContractFailure(role: string): { file?: string; message: string } {
  const file = STATION_CONTRACT_FILES[role];
  const review = REVIEW_OF_AUTHOR[role];
  const author = AUTHOR_OF_REVIEW[role];
  if (file && review) {
    return {
      file,
      message: `${file} is older than the blocking review in ${STATION_CONTRACT_FILES[review]}. Rewrite ${file} to address that review's findings.`,
    };
  }
  if (file && author) {
    return {
      file,
      message: `${file} is older than the revised ${STATION_CONTRACT_FILES[author]}. Review the revision and rewrite ${file}.`,
    };
  }
  return { ...(file ? { file } : {}), message: "The station contract is stale." };
}

export const DESIGN_STATION_POSTCONDITION_MESSAGE =
  "Design must write substantive non-checklist content to docs/design.md and a schema-valid .openfactory/experience-receipt.v1.json before Approach can start.";

export function stationArtifactPostcondition(
  role: string,
  cwd: string,
  reviewedBrief?: string,
): string | null {
  if (role === "discovery") {
    if (!reviewedBrief) return null;
    let exactConstraints: string | null;
    try {
      exactConstraints = extractBriefExactConstraints(reviewedBrief);
    } catch {
      return "Discovery cannot verify exact constraints because the reviewed Factory brief contains an invalid managed exact-constraints block.";
    }
    if (!exactConstraints) return null;
    const requirements = "docs/requirements.md";
    if (isSafeRegularWorkspaceFile(cwd, requirements)) {
      try {
        if (readFileSync(path.join(cwd, requirements), "utf8").includes(exactConstraints)) {
          return null;
        }
      } catch {
        // A file that changes between validation and read does not satisfy the postcondition.
      }
    }
    return `Discovery must copy this exact reviewed constraint span byte-for-byte into safe regular ${requirements}:\n${exactConstraints}`;
  }
  if (role !== "design") return null;
  try {
    const substantive =
      isSafeRegularWorkspaceFile(cwd, "docs/design.md") &&
      hasSubstantiveContentOutsideChecklist(
        readFileSync(path.join(cwd, "docs", "design.md"), "utf8"),
      );
    return substantive ? null : DESIGN_STATION_POSTCONDITION_MESSAGE;
  } catch {
    return DESIGN_STATION_POSTCONDITION_MESSAGE;
  }
}

export function readStationContract(role: string, cwd: string): string | null {
  const relative = STATION_CONTRACT_FILES[role];
  if (!relative) {
    return null;
  }
  const dest = path.join(cwd, relative);
  if (!isSafeRegularWorkspaceFile(cwd, relative)) {
    return null;
  }
  try {
    const text = readFileSync(dest, "utf8");
    const parsed: unknown = JSON.parse(text);
    if (
      !isJsonObject(parsed) ||
      !shouldPersist(parsed, role) ||
      !matchesStationContract(role, parsed)
    ) {
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

function contractMtimeMs(role: string, cwd: string): number | null {
  const relative = STATION_CONTRACT_FILES[role];
  if (!relative) {
    return null;
  }
  const dest = path.join(cwd, relative);
  if (!isSafeRegularWorkspaceFile(cwd, relative)) {
    return null;
  }
  try {
    return statSync(dest).mtimeMs;
  } catch {
    return null;
  }
}

function reviewBlocks(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (!isJsonObject(parsed)) {
    return false;
  }
  if (
    parsed.verdict === "reject" ||
    parsed.verdict === "bounce" ||
    parsed.verdict === "changes_requested" ||
    parsed.verdict === "block" ||
    parsed.status === "reject" ||
    parsed.decision === "reject"
  ) {
    return true;
  }
  return Array.isArray(parsed.blocking) && parsed.blocking.length > 0;
}

export function idleStationContract(role: string, cwd: string): IdleStationContract {
  const text = readStationContract(role, cwd);
  if (!text || stationArtifactPostcondition(role, cwd)) {
    return { kind: "missing" };
  }
  if (role === "design") {
    const designReceiptMtime = contractMtimeMs("design", cwd);
    const intentMtime = contractMtimeMs("discovery", cwd);
    if (designReceiptMtime !== null && intentMtime !== null && designReceiptMtime < intentMtime) {
      return { kind: "missing" };
    }
  }
  const reviewRole = REVIEW_OF_AUTHOR[role];
  if (reviewRole) {
    const reviewText = readStationContract(reviewRole, cwd);
    const authorMtime = contractMtimeMs(role, cwd);
    const reviewMtime = contractMtimeMs(reviewRole, cwd);
    if (
      reviewText &&
      reviewBlocks(reviewText) &&
      authorMtime !== null &&
      reviewMtime !== null &&
      reviewMtime >= authorMtime
    ) {
      return { kind: "stale" };
    }
    return { kind: "ready", text };
  }
  const authorRole = AUTHOR_OF_REVIEW[role];
  if (authorRole) {
    const authorMtime = contractMtimeMs(authorRole, cwd);
    const reviewMtime = contractMtimeMs(role, cwd);
    if (authorMtime !== null && reviewMtime !== null && authorMtime > reviewMtime) {
      return { kind: "stale" };
    }
    return { kind: "ready", text };
  }
  return { kind: "ready", text };
}

export async function persistStationContract(input: {
  role: string;
  cwd: string;
  rawText: string;
}): Promise<string | null> {
  const relative = STATION_CONTRACT_FILES[input.role];
  if (!relative) {
    return null;
  }
  const dest = path.join(input.cwd, relative);
  if (existsSync(dest) && !isSafeRegularWorkspaceFile(input.cwd, relative)) {
    return null;
  }
  if (existsSync(dest) && idleStationContract(input.role, input.cwd).kind === "ready") {
    return relative;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(input.rawText));
  } catch {
    return null;
  }
  if (
    !isJsonObject(parsed) ||
    !shouldPersist(parsed, input.role) ||
    !matchesStationContract(input.role, parsed)
  ) {
    return null;
  }
  if (!hasSafeWorkspaceParents(input.cwd, relative)) {
    return null;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, `${JSON.stringify(parsed, null, 2)}\n`);
  return relative;
}

function isSafeRegularWorkspaceFile(cwd: string, relative: string): boolean {
  if (!hasSafeWorkspaceParents(cwd, relative)) return false;
  try {
    const info = lstatSync(path.join(cwd, relative));
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function hasSafeWorkspaceParents(cwd: string, relative: string): boolean {
  const normalized = relative.replaceAll("\\", "/");
  if (
    normalized !== path.posix.normalize(normalized) ||
    path.posix.isAbsolute(normalized) ||
    normalized.startsWith("../")
  ) {
    return false;
  }
  let parent = cwd;
  for (const segment of normalized.split("/").slice(0, -1)) {
    parent = path.join(parent, segment);
    try {
      const info = lstatSync(parent);
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      return false;
    }
  }
  return true;
}

function matchesStationContract(role: string, value: Record<string, unknown>): boolean {
  const schema = stationContractSchema(role);
  return !schema || schema.safeParse(value).success;
}

export async function seedStationContracts(fromRoot: string, toRoot: string): Promise<void> {
  if (fromRoot === toRoot) {
    return;
  }
  for (const relative of [...STATION_CONTRACT_RELATIVES, ...SHAPE_WIKI_PAGE_PATHS]) {
    const source = path.join(fromRoot, relative);
    const dest = path.join(toRoot, relative);
    if (!existsSync(source) || existsSync(dest)) {
      continue;
    }
    const role = Object.entries(STATION_CONTRACT_FILES).find(
      ([, contractRelative]) => contractRelative === relative,
    )?.[0];
    if (role && !readStationContract(role, fromRoot)) {
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(source, dest);
  }
}
