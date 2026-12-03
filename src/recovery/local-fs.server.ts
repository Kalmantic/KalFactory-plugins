import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { FactoryEventSchema, unsupportedPersistedSchemaVersion } from "../contracts.shared";
import { checksumRecord } from "./checksum.shared";
import { factoriesRoot, factoryRoot, quarantineRoot } from "./git-common-dir.server";
import {
  FactoryLeaseSchema,
  FactoryQuarantineReceiptSchema,
  FactoryRunMetadataSchema,
  LedgerSnapshotSchema,
  LinkedReviewReservationSchema,
  type FactoryQuarantineReceipt,
  type FactoryRunMetadata,
  type FactoryLease,
  type LedgerSnapshot,
} from "./ledger-state.shared";
import type { FactoryConfigurationHealth } from "../contracts.shared";
import type { FactoryId } from "../ids.shared";

const LedgerEventSchema = FactoryEventSchema.extend({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
});
type LedgerEvent = z.infer<typeof LedgerEventSchema>;

export class LedgerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

export interface LoadedFactory {
  snapshot: LedgerSnapshot | null;
  events: LedgerEvent[];
  lease: FactoryLease | null;
  health: FactoryConfigurationHealth;
  truncatedFinal: boolean;
}

export interface LoadFactoryOptions {
  repairTruncatedTail?: boolean;
  maxSnapshotBytes?: number;
  maxJournalBytes?: number;
  maxLeaseBytes?: number;
}

/** Optional hard byte bound for observational readers; normal ledger reads are unchanged. */
export async function readTextFileLimited(filePath: string, maxBytes?: number): Promise<string> {
  if (maxBytes === undefined) return readFile(filePath, "utf8");
  const handle = await open(filePath, "r");
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const length = Math.min(64 * 1024, maxBytes + 1 - total);
      if (length <= 0)
        throw new LedgerError("too_large", `Saved Factory file exceeds ${maxBytes} bytes`);
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new LedgerError("too_large", `Saved Factory file exceeds ${maxBytes} bytes`);
      }
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    await handle.close();
  }
}

export interface LocalFsStore {
  gitCommonDir: string;
  holderId: string;
}

export type FactoryQuarantineReason = FactoryQuarantineReceipt["reason"];

export const FACTORY_RUN_METADATA_FILE = "run-metadata.v1.json";
const FACTORY_QUARANTINE_RECEIPT_FILE = "receipt.v1.json";

export async function ensureFactoryDirs(gitCommonDir: string, factoryId: string): Promise<string> {
  const root = factoryRoot(gitCommonDir, factoryId);
  await mkdir(path.join(root, "decisions"), { recursive: true });
  await mkdir(path.join(root, "receipts"), { recursive: true });
  return root;
}

export function eventChecksum(event: Omit<LedgerEvent, "checksum">): string {
  return checksumRecord(event);
}

export function withChecksum(event: Omit<LedgerEvent, "checksum">): LedgerEvent {
  return { ...event, checksum: eventChecksum(event) };
}

async function fsyncFile(filePath: string): Promise<void> {
  const handle = await open(filePath, "r+");
  await handle.sync();
  await handle.close();
}

async function fsyncDir(dirPath: string): Promise<void> {
  const handle = await open(dirPath, "r");
  await handle.sync();
  await handle.close();
}

export async function writeSnapshotAtomic(root: string, snapshot: LedgerSnapshot): Promise<void> {
  const parsed = LedgerSnapshotSchema.parse(snapshot);
  assertLedgerSnapshotVersion(parsed);
  const target = path.join(root, "snapshot.json");
  const temp = `${target}.${parsed.sequence}.${randomBytes(8).toString("hex")}.tmp`;
  const bytes = `${JSON.stringify(parsed)}\n`;
  await writeFile(temp, bytes);
  await fsyncFile(temp);
  await rename(temp, target);
  await fsyncDir(root);
}

export async function writeFactoryRunMetadata(
  root: string,
  factoryId: FactoryId,
  createdAt = new Date().toISOString(),
): Promise<FactoryRunMetadata> {
  const metadata = FactoryRunMetadataSchema.parse({
    schemaVersion: 1,
    factoryId,
    createdAt,
  });
  const target = path.join(root, FACTORY_RUN_METADATA_FILE);
  try {
    await writeFile(target, `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: "wx" });
    await fsyncFile(target);
    await fsyncDir(root);
    return metadata;
  } catch (error) {
    if (!isAlreadyExists(error)) {
      throw error;
    }
    const existing = FactoryRunMetadataSchema.parse(JSON.parse(await readFile(target, "utf8")));
    if (existing.factoryId !== factoryId) {
      throw new LedgerError(
        "run_metadata_mismatch",
        "Factory run metadata belongs to another Factory",
      );
    }
    return existing;
  }
}

export async function readFactoryRunMetadata(root: string): Promise<FactoryRunMetadata | null> {
  try {
    return FactoryRunMetadataSchema.parse(
      JSON.parse(await readFile(path.join(root, FACTORY_RUN_METADATA_FILE), "utf8")),
    );
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

export async function writeLease(root: string, lease: FactoryLease): Promise<void> {
  const parsed = FactoryLeaseSchema.parse(lease);
  const target = path.join(root, "lease.json");
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(parsed)}\n`);
  await fsyncFile(temp);
  await rename(temp, target);
  await fsyncDir(root);
}

export async function appendEvent(root: string, event: LedgerEvent): Promise<void> {
  const parsed = LedgerEventSchema.parse(event);
  if (parsed.checksum !== eventChecksum(omitChecksum(parsed))) {
    throw new LedgerError("checksum_mismatch", "Refusing to append an event with a bad checksum");
  }
  const filePath = path.join(root, "events.ndjson");
  const line = `${JSON.stringify(parsed)}\n`;
  const handle = await open(filePath, "a");
  await handle.write(line);
  await handle.sync();
  await handle.close();
  await fsyncDir(root);
}

export async function acquireLease(
  root: string,
  holderId: string,
  nextEpoch: number,
): Promise<FactoryLease> {
  const lease: FactoryLease = {
    holderId,
    epoch: nextEpoch,
    acquiredAt: new Date().toISOString(),
  };
  await writeLease(root, lease);
  return lease;
}

export async function readLease(root: string, maxBytes?: number): Promise<FactoryLease | null> {
  try {
    const raw = await readTextFileLimited(path.join(root, "lease.json"), maxBytes);
    return FactoryLeaseSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

export async function assertWriter(root: string, holderId: string, epoch: number): Promise<void> {
  const lease = await readLease(root);
  if (!lease || lease.holderId !== holderId || lease.epoch !== epoch) {
    throw new LedgerError("epoch_fenced", "This controller no longer holds the Factory lease");
  }
}

export async function quarantineFile(
  gitCommonDir: string,
  sourcePath: string,
  digest: string,
): Promise<{ receiptId: string; path: string }> {
  const dir = quarantineRoot(gitCommonDir);
  await mkdir(dir, { recursive: true });
  const receiptId = `quarantine_${randomUUID()}`;
  const dest = path.join(dir, `${receiptId}.bin`);
  const bytes = await readFile(sourcePath);
  await writeFile(dest, bytes, { mode: 0o600, flag: "wx" });
  await chmod(dest, 0o600);
  await writeFile(`${dest}.meta.json`, `${JSON.stringify({ digest, sourcePath, receiptId })}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  return { receiptId, path: dest };
}

export async function quarantineFactory(
  gitCommonDir: string,
  factoryId: FactoryId,
  reason: FactoryQuarantineReason,
  details: Pick<FactoryQuarantineReceipt, "workspaceId" | "revision" | "status" | "goal"> = {
    workspaceId: null,
    revision: null,
    status: null,
    goal: null,
  },
): Promise<FactoryQuarantineReceipt> {
  const root = factoryRoot(gitCommonDir, factoryId);
  const destinationRoot = path.join(quarantineRoot(gitCommonDir), "factories");
  await mkdir(destinationRoot, { recursive: true });
  const quarantineId = `quarantine_${randomUUID()}`;
  const destination = path.join(destinationRoot, quarantineId);
  await mkdir(destination);
  const receipt = FactoryQuarantineReceiptSchema.parse({
    schemaVersion: 1,
    factoryId,
    quarantineId,
    reason,
    quarantinedAt: new Date().toISOString(),
    ...details,
  });
  const receiptPath = path.join(destination, FACTORY_QUARANTINE_RECEIPT_FILE);
  await writeFile(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: "wx" });
  await fsyncFile(receiptPath);
  await fsyncDir(destination);
  try {
    await rename(root, path.join(destination, "run"));
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  await fsyncDir(factoriesRoot(gitCommonDir));
  await fsyncDir(destination);
  await fsyncDir(destinationRoot);
  return receipt;
}

export async function listQuarantinedFactories(
  gitCommonDir: string,
): Promise<FactoryQuarantineReceipt[]> {
  const root = path.join(quarantineRoot(gitCommonDir), "factories");
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  const receipts = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        try {
          const receipt = FactoryQuarantineReceiptSchema.parse(
            JSON.parse(
              await readFile(path.join(root, entry.name, FACTORY_QUARANTINE_RECEIPT_FILE), "utf8"),
            ),
          );
          if (receipt.quarantineId !== entry.name) return null;
          const run = await stat(path.join(root, entry.name, "run"));
          return run.isDirectory() ? receipt : null;
        } catch {
          return null;
        }
      }),
  );
  return receipts
    .filter((receipt): receipt is FactoryQuarantineReceipt => receipt !== null)
    .sort((left, right) => right.quarantinedAt.localeCompare(left.quarantinedAt));
}

export async function quarantineDamagedFactory(
  gitCommonDir: string,
  factoryId: FactoryId,
): Promise<void> {
  await quarantineFactory(gitCommonDir, factoryId, "damaged");
}

export async function restoreQuarantinedFactory(
  gitCommonDir: string,
  quarantineId: string,
): Promise<FactoryQuarantineReceipt> {
  const parsedId = FactoryQuarantineReceiptSchema.shape.quarantineId.safeParse(quarantineId);
  if (!parsedId.success)
    throw new LedgerError("invalid_quarantine_id", "Invalid Factory quarantine receipt");
  const sourceRoot = path.join(quarantineRoot(gitCommonDir), "factories", quarantineId);
  const receipt = FactoryQuarantineReceiptSchema.parse(
    JSON.parse(await readFile(path.join(sourceRoot, FACTORY_QUARANTINE_RECEIPT_FILE), "utf8")),
  );
  if (receipt.quarantineId !== quarantineId) {
    throw new LedgerError(
      "quarantine_receipt_mismatch",
      "Factory quarantine receipt does not match",
    );
  }
  const restoredRoot = factoryRoot(gitCommonDir, receipt.factoryId);
  try {
    await stat(restoredRoot);
    throw new LedgerError(
      "restore_target_exists",
      "A Factory with this id already exists; recovery storage was left unchanged",
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  await rename(path.join(sourceRoot, "run"), restoredRoot);
  await fsyncDir(restoredRoot);
  await fsyncDir(factoriesRoot(gitCommonDir));
  await rm(sourceRoot, { recursive: true });
  await fsyncDir(path.join(quarantineRoot(gitCommonDir), "factories"));
  return receipt;
}

export async function quarantineDamagedFactoriesExcept(
  gitCommonDir: string,
  keepFactoryId: string,
): Promise<void> {
  const ids = await listFactoryIds(gitCommonDir);
  for (const id of ids) {
    if (id === keepFactoryId) {
      continue;
    }
    const loaded = await loadFactory(gitCommonDir, id, { repairTruncatedTail: false });
    if (
      loaded.health === "corrupt" ||
      loaded.health === "incomplete" ||
      loaded.health === "unsupported_version"
    ) {
      await quarantineDamagedFactory(gitCommonDir, id);
    }
  }
}

export async function listFactoryIds(gitCommonDir: string): Promise<FactoryId[]> {
  const root = factoriesRoot(gitCommonDir);
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("factory_"))
      .map((entry) => entry.name as FactoryId);
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }
}

export async function loadFactory(
  gitCommonDir: string,
  factoryId: string,
  options: LoadFactoryOptions = {},
): Promise<LoadedFactory> {
  const root = factoryRoot(gitCommonDir, factoryId);
  const lease = await readLease(root, options.maxLeaseBytes);
  try {
    const snapshot = await readSnapshot(root, options.maxSnapshotBytes);
    const journal = await readJournal(root, options);
    if (journal.health === "corrupt") {
      return {
        snapshot: null,
        events: [],
        lease,
        health: "corrupt",
        truncatedFinal: journal.truncatedFinal,
      };
    }
    if (journal.health === "unsupported_version") {
      return {
        snapshot,
        events: journal.events,
        lease,
        health: "unsupported_version",
        truncatedFinal: journal.truncatedFinal,
      };
    }
    if (!snapshot && journal.events.length === 0 && !journal.truncatedFinal) {
      return { snapshot: null, events: [], lease, health: "absent", truncatedFinal: false };
    }
    return {
      snapshot,
      events: journal.events,
      lease,
      health: snapshot ? "valid" : "incomplete",
      truncatedFinal: journal.truncatedFinal,
    };
  } catch (error) {
    if (error instanceof LedgerError && error.code === "unsupported_version") {
      return {
        snapshot: null,
        events: [],
        lease,
        health: "unsupported_version",
        truncatedFinal: false,
      };
    }
    if (error instanceof LedgerError && (error.code === "corrupt" || error.code === "incomplete")) {
      return { snapshot: null, events: [], lease, health: "corrupt", truncatedFinal: false };
    }
    throw error;
  }
}

export function replayEvents(
  snapshot: LedgerSnapshot | null,
  events: LedgerEvent[],
): LedgerSnapshot | null {
  let current = snapshot;
  const start = snapshot?.sequence ?? 0;
  for (const event of events) {
    if (event.sequence <= start) {
      continue;
    }
    current = applyEvent(current, event);
  }
  return current;
}

function applyEvent(snapshot: LedgerSnapshot | null, event: LedgerEvent): LedgerSnapshot {
  if (!snapshot) {
    throw new LedgerError("incomplete", "Cannot replay events without a snapshot base");
  }
  if (event.sequence !== snapshot.sequence + 1) {
    throw new LedgerError(
      "event_gap",
      `Expected sequence ${snapshot.sequence + 1}, got ${event.sequence}`,
    );
  }
  const isRevisionedCommand =
    event.kind === "command_accepted" || event.kind === "builder_graph_saved";
  const commandIds = isRevisionedCommand
    ? [...snapshot.commandIds, event.idempotencyKey]
    : snapshot.commandIds;
  const revision = isRevisionedCommand ? snapshot.revision + 1 : snapshot.revision;
  const status = typeof event.payload?.status === "string" ? event.payload.status : snapshot.status;
  return {
    ...snapshot,
    schemaVersion: event.schemaVersion === 2 ? 2 : snapshot.schemaVersion,
    epoch: event.epoch,
    sequence: event.sequence,
    revision,
    commandIds,
    status: LedgerSnapshotSchema.shape.status.parse(status),
    ...(event.payload?.runContract
      ? { runContract: LedgerSnapshotSchema.shape.runContract.parse(event.payload.runContract) }
      : {}),
    ...(event.kind === "execution_workspace_bound"
      ? {
          executionWorkspaceId: LedgerSnapshotSchema.shape.executionWorkspaceId.parse(
            event.payload?.executionWorkspaceId,
          ),
        }
      : {}),
    ...(event.kind === "review_promoted"
      ? { reviewPromotion: LedgerSnapshotSchema.shape.reviewPromotion.parse(event.payload) }
      : {}),
    ...(event.kind === "linked_review_reserved"
      ? {
          linkedReviewReservations: [
            ...(snapshot.linkedReviewReservations ?? []),
            LinkedReviewReservationSchema.parse(event.payload),
          ],
        }
      : {}),
  };
}

function parseLeadingJson(raw: string): unknown {
  const start = raw.trimStart();
  const newline = start.indexOf("\n");
  return JSON.parse(newline === -1 ? start : start.slice(0, newline));
}

async function readSnapshot(root: string, maxBytes?: number): Promise<LedgerSnapshot | null> {
  let raw: string;
  try {
    raw = await readTextFileLimited(path.join(root, "snapshot.json"), maxBytes);
  } catch (error) {
    if (error instanceof LedgerError && error.code === "too_large") throw error;
    if (isNotFound(error)) {
      return null;
    }
    throw new LedgerError("corrupt", "Factory snapshot failed schema validation");
  }
  let decoded: unknown;
  try {
    decoded = parseLeadingJson(raw);
  } catch {
    throw new LedgerError("corrupt", "Factory snapshot failed schema validation");
  }
  if (unsupportedLedgerSnapshotVersion(decoded) !== null) {
    throw new LedgerError("unsupported_version", "Factory configuration version is unsupported");
  }
  try {
    const parsed = LedgerSnapshotSchema.parse(decoded);
    assertLedgerSnapshotVersion(parsed);
    return parsed;
  } catch {
    throw new LedgerError("corrupt", "Factory snapshot failed schema validation");
  }
}

function unsupportedLedgerSnapshotVersion(value: unknown): number | null {
  if (value && typeof value === "object" && Reflect.get(value, "schemaVersion") === 2) {
    return unsupportedPersistedSchemaVersion({ ...value, schemaVersion: 1 });
  }
  return unsupportedPersistedSchemaVersion(value);
}

function assertLedgerSnapshotVersion(snapshot: LedgerSnapshot): void {
  if (
    snapshot.schemaVersion === 1 &&
    (snapshot.reviewBranch ||
      snapshot.reviewWorkspaceOwnership ||
      snapshot.reviewPromotion ||
      snapshot.linkedReviewReservations)
  ) {
    throw new LedgerError("corrupt", "Review metadata requires a version 2 Factory ledger.");
  }
}

async function readJournal(
  root: string,
  options: LoadFactoryOptions,
): Promise<{
  events: LedgerEvent[];
  health: "valid" | "corrupt" | "unsupported_version";
  truncatedFinal: boolean;
}> {
  const filePath = path.join(root, "events.ndjson");
  let raw: string;
  try {
    raw = await readTextFileLimited(filePath, options.maxJournalBytes);
  } catch (error) {
    if (isNotFound(error)) {
      return { events: [], health: "valid", truncatedFinal: false };
    }
    throw error;
  }

  const hadTrailingNewline = raw.endsWith("\n");
  const lines = raw.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }

  const events: LedgerEvent[] = [];
  let truncatedFinal = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const isLast = index === lines.length - 1;
    if (line.trim() === "") {
      if (isLast) {
        continue;
      }
      return { events: [], health: "corrupt", truncatedFinal: false };
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(line);
    } catch {
      if (isLast && !hadTrailingNewline) {
        truncatedFinal = true;
        const kept = `${lines.slice(0, index).join("\n")}${index > 0 ? "\n" : ""}`;
        if (options.repairTruncatedTail !== false) {
          await writeFile(filePath, kept);
          await fsyncFile(filePath);
        }
        break;
      }
      return { events: [], health: "corrupt", truncatedFinal: false };
    }
    const parsed = LedgerEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      if (unsupportedPersistedSchemaVersion(parsedJson) !== null) {
        return { events, health: "unsupported_version", truncatedFinal: false };
      }
      return { events: [], health: "corrupt", truncatedFinal: false };
    }
    if (parsed.data.checksum !== eventChecksum(omitChecksum(parsed.data))) {
      return { events: [], health: "corrupt", truncatedFinal: false };
    }
    if (events.at(-1)?.schemaVersion === 2 && parsed.data.schemaVersion === 1) {
      return { events, health: "unsupported_version", truncatedFinal: false };
    }
    events.push(parsed.data);
  }
  return { events, health: "valid", truncatedFinal };
}

function omitChecksum(event: LedgerEvent): Omit<LedgerEvent, "checksum"> {
  const { checksum: _checksum, ...rest } = event;
  return rest;
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

function isAlreadyExists(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "EEXIST");
}
