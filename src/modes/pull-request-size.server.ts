import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  applyPrSizeLine,
  measureFromNumstat,
  prSizeLine,
  type PrDiffMeasure,
} from "./pull-request.shared";
import { isPullRequestPackId } from "../packs/pack.shared";

const execFileAsync = promisify(execFile);
const MERGE_BASE_CANDIDATES = ["origin/main", "origin/master", "main", "master"] as const;

export async function measureLocalDiff(cwd: string): Promise<PrDiffMeasure> {
  try {
    const base = await mergeBase(cwd);
    if (!base) {
      return measureFromNumstat("");
    }
    const stdout = await gitStdout(cwd, ["diff", "--numstat", `${base}...HEAD`]);
    return measureFromNumstat(stdout);
  } catch (error) {
    if (error instanceof Error) {
      return measureFromNumstat("");
    }
    throw error;
  }
}

export async function goalWithLocalPrSize(input: {
  packId: string;
  goal: string;
  cwd: string;
}): Promise<string> {
  if (!isPullRequestPackId(input.packId)) {
    return input.goal;
  }
  const measure = await measureLocalDiff(input.cwd);
  return applyPrSizeLine(input.goal, prSizeLine(measure));
}

async function mergeBase(cwd: string): Promise<string | null> {
  for (const branch of MERGE_BASE_CANDIDATES) {
    const sha = await mergeBaseWith(cwd, branch);
    if (sha) {
      return sha;
    }
  }
  return null;
}

async function mergeBaseWith(cwd: string, branch: string): Promise<string | null> {
  try {
    const sha = await gitStdout(cwd, ["merge-base", "HEAD", branch]);
    if (sha.length === 0) {
      return null;
    }
    return sha;
  } catch (error) {
    if (error instanceof Error) {
      return null;
    }
    throw error;
  }
}

async function gitStdout(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd, encoding: "utf8" });
  return result.stdout.trim();
}
