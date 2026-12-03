import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { checksumRecord } from "./checksum.shared";

const execFileAsync = promisify(execFile);

export const GIT_REMOTE_RECEIPT_RELATIVE = ".openfactory/git-remote-receipt.json";

export interface GitRemoteReceipt {
  schemaVersion: 1;
  factoryId: string;
  sequence: number;
  snapshotDigest: string;
  artifactRefs: string[];
  remote: string;
  verifiedAt: string;
}

export async function configuredRemote(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], { cwd });
    const url = stdout.trim();
    return url.length > 0 ? url : null;
  } catch {
    return null;
  }
}

export async function loadGitRemoteReceipt(cwd: string): Promise<GitRemoteReceipt | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(cwd, GIT_REMOTE_RECEIPT_RELATIVE), "utf8"));
    if (!raw || typeof raw !== "object") {
      return null;
    }
    const receipt = raw as GitRemoteReceipt;
    if (receipt.schemaVersion !== 1 || typeof receipt.factoryId !== "string") {
      return null;
    }
    return receipt;
  } catch {
    return null;
  }
}

export async function recoveryTierFor(
  cwd: string,
  factoryId: string,
  sequence: number,
): Promise<"local_only" | "device_loss_ready"> {
  const receipt = await loadGitRemoteReceipt(cwd);
  if (!receipt || receipt.factoryId !== factoryId || receipt.sequence !== sequence) {
    return "local_only";
  }
  return "device_loss_ready";
}

export async function artifactCommitFor(
  cwd: string,
  factoryId: string,
): Promise<string | undefined> {
  const artifactRef = `refs/openkals/factory/${factoryId}/artifact`;
  try {
    return await git(cwd, ["rev-parse", artifactRef]);
  } catch {
    try {
      return await git(cwd, ["rev-parse", "HEAD"]);
    } catch {
      return undefined;
    }
  }
}

export async function refreshGitRemoteRecovery(input: {
  cwd: string;
  factoryId: string;
  sequence: number;
  snapshot: unknown;
}): Promise<"local_only" | "device_loss_ready"> {
  const current = await recoveryTierFor(input.cwd, input.factoryId, input.sequence);
  if (current === "device_loss_ready") {
    return current;
  }
  const receipt = await loadGitRemoteReceipt(input.cwd);
  if (!receipt || receipt.factoryId !== input.factoryId) {
    return current;
  }
  const result = await replicateFactoryRemote({
    cwd: input.cwd,
    factoryId: input.factoryId,
    sequence: input.sequence,
    snapshot: input.snapshot,
    artifactCommit: await artifactCommitFor(input.cwd, input.factoryId),
  });
  return result.recoveryTier;
}

export async function replicateFactoryRemote(input: {
  cwd: string;
  factoryId: string;
  sequence: number;
  snapshot: unknown;
  artifactCommit?: string;
}): Promise<{
  recoveryTier: "local_only" | "device_loss_ready";
  receipt: GitRemoteReceipt | null;
}> {
  const remote = await configuredRemote(input.cwd);
  if (!remote) {
    return { recoveryTier: "local_only", receipt: null };
  }
  const artifactRef = `refs/openkals/factory/${input.factoryId}/artifact`;
  const recoveryRef = `refs/openkals/recovery/${input.factoryId}/snapshot`;
  const verifyRef = `refs/openkals/verify/${input.factoryId}/snapshot`;
  const artifactRefs = [recoveryRef];
  try {
    if (input.artifactCommit) {
      await git(input.cwd, ["update-ref", artifactRef, input.artifactCommit]);
      artifactRefs.unshift(artifactRef);
    }
    const snapshotPath = path.join(
      input.cwd,
      ".openfactory",
      `recovery-snapshot.${input.factoryId}.json`,
    );
    await mkdir(path.dirname(snapshotPath), { recursive: true });
    await writeFile(snapshotPath, `${JSON.stringify(input.snapshot)}\n`);
    const blob = await git(input.cwd, ["hash-object", "-w", snapshotPath]);
    await git(input.cwd, ["update-ref", recoveryRef, blob]);
    const pushRefs = artifactRefs.map((ref) => `+${ref}:${ref}`);
    await git(input.cwd, ["push", "origin", ...pushRefs]);
    await git(input.cwd, ["fetch", "origin", `+${recoveryRef}:${verifyRef}`]);
    const local = await git(input.cwd, ["rev-parse", recoveryRef]);
    const fetched = await git(input.cwd, ["rev-parse", verifyRef]);
    if (local !== fetched) {
      return { recoveryTier: "local_only", receipt: null };
    }
    const receipt: GitRemoteReceipt = {
      schemaVersion: 1,
      factoryId: input.factoryId,
      sequence: input.sequence,
      snapshotDigest: checksumRecord(input.snapshot),
      artifactRefs,
      remote,
      verifiedAt: new Date().toISOString(),
    };
    await mkdir(path.join(input.cwd, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(input.cwd, GIT_REMOTE_RECEIPT_RELATIVE),
      `${JSON.stringify(receipt, null, 2)}\n`,
    );
    return { recoveryTier: "device_loss_ready", receipt };
  } catch {
    return { recoveryTier: "local_only", receipt: null };
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}
