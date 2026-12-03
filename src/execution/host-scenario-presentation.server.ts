import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import type { HostScenarioEvidence } from "../projections/run-report.shared";
import type { ApprovedIntentV1 } from "./approved-intent.server";
import { ARTIFACT_IMAGE_MAX_BYTES } from "./artifact-image.shared";
import type { HostBrowserVerificationResult } from "./host-browser-verification.server";
import { inspectPng } from "./png-evidence.server";

const HOST_IMAGE_NAME = /^host-[a-f0-9]{16}-([a-f0-9]{64})-(\d+)x(\d+)\.png$/;

/** Receives only results admitted by the approved-intent/checkpoint validator. */
export async function materializeHostScenarioEvidence(input: {
  cwd: string;
  captureDigest: string;
  approvedIntent: Pick<ApprovedIntentV1, "intent">;
  checks: readonly { checkerStationId: string; result: HostBrowserVerificationResult }[];
}): Promise<HostScenarioEvidence[]> {
  if (!/^[a-f0-9]{40,64}$/.test(input.captureDigest))
    throw new Error("Invalid captured artifact identity.");
  const output: HostScenarioEvidence[] = [];
  const titles = new Map(
    input.approvedIntent.intent.outcomes.map((item) => [item.id, item.statement]),
  );
  for (const { checkerStationId, result } of input.checks) {
    const scoped: HostScenarioEvidence = {
      checkerStationId,
      acceptedOutcomeIds: [...titles.keys()],
      visual: [],
    };
    for (const scenario of result.receipt.scenarios) {
      const identity = createHash("sha256")
        .update(`${checkerStationId}\0${scenario.id}`)
        .digest("hex")
        .slice(0, 16);
      const title = `${titles.get(scenario.outcomeId) ?? scenario.outcomeId} (${scenario.viewport.width}×${scenario.viewport.height})`;
      try {
        const matches = result.evidence.screenshots.filter(
          (shot) => shot.scenarioId === scenario.id,
        );
        const shot = matches[0];
        if (
          matches.length !== 1 ||
          !shot ||
          !scenario.screenshot ||
          result.receipt.stationId !== checkerStationId ||
          result.receipt.captureDigest !== input.captureDigest ||
          scenario.status !== "passed" ||
          scenario.observations.length === 0 ||
          scenario.observations.some((item) => !item.passed) ||
          shot.path !== scenario.screenshot.path ||
          shot.sha256 !== scenario.screenshot.sha256 ||
          shot.bytes !== scenario.screenshot.bytes ||
          shot.width !== scenario.viewport.width ||
          shot.height !== scenario.viewport.height ||
          shot.width !== scenario.screenshot.width ||
          shot.height !== scenario.screenshot.height
        ) {
          throw new Error("Screenshot metadata does not match the validated scenario.");
        }
        const bytes = await readRegularImage(shot.path);
        if (
          bytes.length !== shot.bytes ||
          createHash("sha256").update(bytes).digest("hex") !== shot.sha256 ||
          !inspectPng(bytes, shot.width, shot.height).ok
        ) {
          throw new Error("The host screenshot bytes changed or are invalid.");
        }
        const directory = await confinedArtifactDirectory(input.cwd, input.captureDigest, true);
        const filename = `host-${identity}-${shot.sha256}-${shot.width}x${shot.height}.png`;
        const target = path.join(directory, filename);
        await copyWithoutReplacement(target, bytes);
        scoped.visual.push({
          id: `host:${checkerStationId}:${scenario.id}`,
          title,
          status: "verified",
          detail: `Host scenario ${scenario.id} passed every recorded observation for ${scenario.outcomeId}.`,
          path: path.posix.join(".openfactory", "artifacts", input.captureDigest, filename),
        });
      } catch (error) {
        // Presentation failure does not erase the independent receipt or claim a
        // missing image exists. The user can reopen to retry the retained evidence.
        scoped.visual.push({
          id: `host:${checkerStationId}:${scenario.id}`,
          title,
          status: "failed",
          detail: `Screenshot unavailable. Reopen Verification to retry. ${error instanceof Error && !("code" in error) ? error.message : "The saved image could not be read or copied."}`,
          path: null,
        });
      }
    }
    output.push(scoped);
  }
  return output;
}

export async function readHostScenarioImage(cwd: string, relative: string): Promise<Buffer | null> {
  const filename = path.posix.basename(relative);
  const match = HOST_IMAGE_NAME.exec(filename);
  if (!match) return null;
  const captureDigest = relative.split("/")[2] ?? "";
  const directory = await confinedArtifactDirectory(cwd, captureDigest, false);
  const bytes = await readRegularImage(path.join(directory, filename));
  const width = Number(match[2]);
  const height = Number(match[3]);
  if (
    width > 4096 ||
    height > 4096 ||
    createHash("sha256").update(bytes).digest("hex") !== match[1] ||
    !inspectPng(bytes, width, height).ok
  ) {
    throw new Error("The saved host screenshot no longer matches its verified image.");
  }
  return bytes;
}

async function confinedArtifactDirectory(
  cwd: string,
  digest: string,
  create: boolean,
): Promise<string> {
  if (!/^[a-f0-9]{40,64}$/.test(digest)) throw new Error("Invalid captured artifact identity.");
  let directory = await realpath(cwd);
  for (const segment of [".openfactory", "artifacts", digest]) {
    directory = path.join(directory, segment);
    if (create)
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(directory)) !== directory) {
      throw new Error("Host screenshot folders must stay inside the project without symlinks.");
    }
  }
  return directory;
}

async function readRegularImage(target: string): Promise<Buffer> {
  const entry = await lstat(target);
  if (!entry.isFile() || entry.isSymbolicLink())
    throw new Error("Screenshot must not be a symlink.");
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > ARTIFACT_IMAGE_MAX_BYTES)
      throw new Error("Screenshot is not a bounded regular image file.");
    const bytes = await handle.readFile();
    if (bytes.length > ARTIFACT_IMAGE_MAX_BYTES) throw new Error("Screenshot is too large.");
    return bytes;
  } finally {
    await handle.close();
  }
}

async function copyWithoutReplacement(target: string, bytes: Buffer): Promise<void> {
  try {
    const existing = await readRegularImage(target);
    if (!existing.equals(bytes))
      throw new Error(
        "An existing screenshot conflicts with the verified image; it was preserved.",
      );
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!(await readRegularImage(target)).equals(bytes))
      throw new Error("The saved screenshot conflicts with the verified image; it was preserved.");
  } finally {
    await unlink(temporary);
  }
}
