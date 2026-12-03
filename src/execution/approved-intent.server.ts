import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { FactoryIdSchema } from "../ids.shared";
import { factoryRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { IntentContractV1Schema, type IntentContractV1 } from "./station-contracts.shared";
import { briefSection } from "../intake/brief-review.shared";

export const APPROVED_INTENT_FILE = "approved-intent.v1.json";
export const CANONICAL_INTENT_RELATIVE = path.join(".openfactory", "intent-contract.v1.json");

export const ApprovedIntentV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    factoryId: FactoryIdSchema,
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    intent: IntentContractV1Schema,
  })
  .strict();

export type ApprovedIntentV1 = z.output<typeof ApprovedIntentV1Schema>;

export function intentContractDigest(intent: IntentContractV1): `sha256:${string}` {
  const parsed = IntentContractV1Schema.parse(intent);
  return `sha256:${createHash("sha256").update(JSON.stringify(parsed)).digest("hex")}`;
}

export async function pinApprovedIntent(input: {
  cwd: string;
  factoryId: string;
  intent: IntentContractV1;
  digest: string;
}): Promise<ApprovedIntentV1> {
  const record = await pinApprovedIntentRecord(input);
  await materializeApprovedIntent({ cwd: input.cwd, approved: record });
  return record;
}

/** Pins the reviewed record without writing product files for a forming Factory. */
export async function pinApprovedIntentRecord(input: {
  cwd: string;
  factoryId: string;
  intent: IntentContractV1;
  digest: string;
}): Promise<ApprovedIntentV1> {
  const intent = IntentContractV1Schema.parse(input.intent);
  if (intentContractDigest(intent) !== input.digest) {
    throw new Error("Approved Factory intent digest does not match its reviewed contract.");
  }
  const record = ApprovedIntentV1Schema.parse({
    schemaVersion: 1,
    factoryId: input.factoryId,
    digest: input.digest,
    intent,
  });
  const root = factoryRoot(await resolveGitCommonDir(input.cwd), input.factoryId);
  await mkdir(root, { recursive: true });
  const existing = await readApprovedIntentFileForWrite(path.join(root, APPROVED_INTENT_FILE));
  if (existing && (existing.digest !== record.digest || existing.factoryId !== record.factoryId)) {
    throw new Error("This Factory is already bound to a different reviewed intent contract.");
  }
  await atomicWrite(path.join(root, APPROVED_INTENT_FILE), jsonBytes(record));
  return record;
}

export type ApprovedIntentInspection =
  | { kind: "ok"; record: ApprovedIntentV1 }
  | { kind: "missing" }
  | { kind: "damaged"; message: string }
  | { kind: "mismatched"; message: string };

export function reviewedContinuationIntent(goal: string): IntentContractV1 {
  const originalGoal = goal.trim() || "Continue this app.";
  return {
    revision: 1,
    originalGoal,
    outcomes: [
      {
        id: "reviewed_goal",
        statement: continuationOutcomeStatement(originalGoal),
        observableEvidence: "The delivered app starts locally and matches this reviewed goal.",
      },
    ],
  };
}

function continuationOutcomeStatement(goal: string): string {
  const fromBrief = briefSection(goal, "Outcome") ?? briefSection(goal, "Outcomes") ?? goal;
  const statement = fromBrief.trim() || "Continue this app.";
  if (statement.length <= 2000) return statement;
  return `${statement.slice(0, 1997).trimEnd()}...`;
}

export async function inspectApprovedIntent(input: {
  cwd: string;
  factoryId: string;
}): Promise<ApprovedIntentInspection> {
  try {
    const root = factoryRoot(await resolveGitCommonDir(input.cwd), input.factoryId);
    const file = path.join(root, APPROVED_INTENT_FILE);
    let info;
    try {
      info = await lstat(file);
    } catch (error) {
      if (isEnoent(error)) return { kind: "missing" };
      return { kind: "damaged", message: "The reviewed intent record could not be read." };
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 512 * 1024) {
      return { kind: "damaged", message: "The reviewed intent record is not a safe regular file." };
    }
    let parsed: ApprovedIntentV1;
    try {
      parsed = ApprovedIntentV1Schema.parse(JSON.parse(await readFile(file, "utf8")));
    } catch {
      return { kind: "damaged", message: "The reviewed intent record is invalid." };
    }
    if (parsed.factoryId !== input.factoryId) {
      return {
        kind: "mismatched",
        message: "The reviewed intent record belongs to a different Factory.",
      };
    }
    if (intentContractDigest(parsed.intent) !== parsed.digest) {
      return {
        kind: "mismatched",
        message: "The reviewed intent record does not match its digest.",
      };
    }
    return { kind: "ok", record: parsed };
  } catch {
    return { kind: "damaged", message: "The reviewed intent record could not be read." };
  }
}

export async function loadApprovedIntent(input: {
  cwd: string;
  factoryId: string;
}): Promise<ApprovedIntentV1 | null> {
  const inspected = await inspectApprovedIntent(input);
  return inspected.kind === "ok" ? inspected.record : null;
}

function isEnoent(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

/**
 * A caller may heal only a missing record. A present record is provenance, so
 * write paths refuse unsafe or damaged bytes instead of replacing them.
 */
async function readApprovedIntentFileForWrite(file: string): Promise<ApprovedIntentV1 | null> {
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 512 * 1024) {
    throw new Error("Existing approved Factory intent record is not a safe regular file.");
  }
  let existing: ApprovedIntentV1;
  try {
    existing = ApprovedIntentV1Schema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    throw new Error("Existing approved Factory intent record is invalid.");
  }
  if (intentContractDigest(existing.intent) !== existing.digest) {
    throw new Error("Existing approved Factory intent record has an invalid digest.");
  }
  return existing;
}

export async function materializeApprovedIntent(input: {
  cwd: string;
  approved: ApprovedIntentV1;
}): Promise<void> {
  const approved = ApprovedIntentV1Schema.parse(input.approved);
  if (intentContractDigest(approved.intent) !== approved.digest) {
    throw new Error("Approved Factory intent is damaged.");
  }
  const root = path.resolve(input.cwd);
  const directory = path.join(root, ".openfactory");
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error("Factory project root is not a safe directory.");
  }
  const directoryInfo = await lstat(directory).catch(() => null);
  if (directoryInfo && (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink())) {
    throw new Error("Factory intent directory is not safe.");
  }
  await mkdir(directory, { recursive: true });
  await atomicWrite(path.join(root, CANONICAL_INTENT_RELATIVE), jsonBytes(approved.intent));
}

async function atomicWrite(file: string, bytes: Buffer): Promise<void> {
  const existing = await lstat(file).catch(() => null);
  if (existing?.isSymbolicLink() || (existing && !existing.isFile())) {
    throw new Error("Factory intent path is not a regular file.");
  }
  const temp = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  let handle;
  try {
    handle = await open(temp, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, file);
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}
