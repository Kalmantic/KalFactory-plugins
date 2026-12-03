import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { unsupportedPersistedSchemaVersion } from "../contracts.shared";
import type { NativeCheckpoint } from "./native-engine.server";
import { NativeCheckpointSchema, type NativeCheckpointFile } from "./native-checkpoint.shared";

export const ENGINE_CHECKPOINT_FILE = "engine-checkpoint.json";
export const MANAGED_PI_CHECKPOINT_MARKER = "managed-pi-checkpoint.v1";
const MANAGED_PI_MARKER_CONTENT = "factory-managed-pi-v1\n";

/**
 * The legacy loader intentionally treats every failure as no checkpoint so
 * callers that can safely form a new run remain compatible. Recovery paths
 * that would dispatch against a saved Factory must distinguish absence from
 * unreadable bytes instead.
 */
export type NativeCheckpointInspection =
  | { kind: "absent" }
  | { kind: "managed_checkpoint_missing" }
  | { kind: "valid"; checkpoint: NativeCheckpointFile }
  | { kind: "invalid" }
  | { kind: "incompatible" };

export function persistNativeCheckpointSync(root: string, checkpoint: NativeCheckpoint): void {
  persistNativeCheckpoint(root, checkpoint, false);
}

/** Fail closed if both the file and its directory cannot be synchronized. */
export function persistNativeCheckpointDurablySync(
  root: string,
  checkpoint: NativeCheckpoint,
): void {
  if (!checkpoint.managedPiAttempts?.length)
    throw new Error("A durable Pi checkpoint requires an attempt.");
  persistNativeCheckpoint(root, checkpoint, true);
}

function persistNativeCheckpoint(
  root: string,
  checkpoint: NativeCheckpoint,
  durable: boolean,
): void {
  const parsed = NativeCheckpointSchema.parse(checkpoint);
  if (durable && !existsSync(root)) {
    throw new Error("The Factory checkpoint directory must exist before a durable Pi attempt.");
  }
  if (!durable) mkdirSync(root, { recursive: true });
  if (durable) ensureManagedPiMarker(root);
  const target = path.join(root, ENGINE_CHECKPOINT_FILE);
  const temp = `${target}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(parsed)}\n`);
  const handle = openSync(temp, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temp, target);
  if (durable) {
    const directory = openSync(root, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }
}

/** The marker is durable before the first spawn and is never automatically removed. */
function ensureManagedPiMarker(root: string): void {
  const marker = path.join(root, MANAGED_PI_CHECKPOINT_MARKER);
  try {
    const handle = openSync(marker, "wx", 0o600);
    try {
      writeFileSync(handle, MANAGED_PI_MARKER_CONTENT);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    const directory = openSync(root, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "EEXIST")
      throw error;
    if (!lstatSync(marker).isFile() || readFileSync(marker, "utf8") !== MANAGED_PI_MARKER_CONTENT) {
      throw new Error("The Factory Pi checkpoint marker is invalid.");
    }
  }
}

export function loadNativeCheckpointSync(root: string): NativeCheckpointFile | null {
  const target = path.join(root, ENGINE_CHECKPOINT_FILE);
  if (!existsSync(target)) {
    return null;
  }
  try {
    return NativeCheckpointSchema.parse(JSON.parse(readFileSync(target, "utf8")));
  } catch {
    return null;
  }
}

export async function loadNativeCheckpoint(root: string): Promise<NativeCheckpointFile | null> {
  try {
    const raw = await readFile(path.join(root, ENGINE_CHECKPOINT_FILE), "utf8");
    return NativeCheckpointSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function inspectNativeCheckpoint(root: string): Promise<NativeCheckpointInspection> {
  let raw: string;
  try {
    raw = await readFile(path.join(root, ENGINE_CHECKPOINT_FILE), "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      try {
        await lstat(path.join(root, MANAGED_PI_CHECKPOINT_MARKER));
        return { kind: "managed_checkpoint_missing" };
      } catch (markerError) {
        if (
          markerError &&
          typeof markerError === "object" &&
          "code" in markerError &&
          markerError.code === "ENOENT"
        )
          return { kind: "absent" };
        return { kind: "invalid" };
      }
    }
    return { kind: "invalid" };
  }
  let decoded: unknown;
  let markerPresent = false;
  try {
    const marker = path.join(root, MANAGED_PI_CHECKPOINT_MARKER);
    const stat = await lstat(marker);
    if (!stat.isFile() || (await readFile(marker, "utf8")) !== MANAGED_PI_MARKER_CONTENT)
      return { kind: "invalid" };
    markerPresent = true;
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT")
      return { kind: "invalid" };
  }
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { kind: "invalid" };
  }
  if (unsupportedPersistedSchemaVersion(decoded) !== null) {
    return { kind: "incompatible" };
  }
  try {
    const checkpoint = NativeCheckpointSchema.parse(decoded);
    if (markerPresent !== Boolean(checkpoint.managedPiAttempts?.length)) return { kind: "invalid" };
    return { kind: "valid", checkpoint };
  } catch {
    return { kind: "invalid" };
  }
}
