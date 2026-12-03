import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { FactoryId } from "../ids.shared";
import { StationIdSchema } from "../ids.shared";
import type { GitArtifactStore } from "../ports.shared";
import { createGitArtifactStore } from "./git-artifact.server";

const GitObjectIdSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);

export const SealedProductCaptureSchema = z
  .object({
    stationId: StationIdSchema,
    commit: GitObjectIdSchema,
    digest: GitObjectIdSchema,
  })
  .strict();

export type SealedProductCapture = z.infer<typeof SealedProductCaptureSchema>;

export type SealedArtifactValidation =
  | { ok: true; capture: SealedProductCapture }
  | { ok: false; finding: string };

export async function readSealedProductCapture(cwd: string): Promise<SealedProductCapture | null> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(cwd, ".openfactory", "module-captures.json"), "utf8"),
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const product = (parsed as Record<string, unknown>).$productCapture;
    const capture = SealedProductCaptureSchema.safeParse(product);
    return capture.success ? capture.data : null;
  } catch {
    return null;
  }
}

export async function validateSealedProductCapture(
  input: {
    cwd: string;
    factoryId: FactoryId;
    capture: SealedProductCapture;
    expectedRevision?: string;
  },
  createStore: (input: { repoRoot: string }) => Promise<GitArtifactStore> = createGitArtifactStore,
): Promise<SealedArtifactValidation> {
  return validateCapture(input, true, createStore);
}

export async function validateSealedProductCaptureReference(
  input: {
    cwd: string;
    factoryId: FactoryId;
    capture: SealedProductCapture;
    expectedRevision?: string;
  },
  createStore: (input: { repoRoot: string }) => Promise<GitArtifactStore> = createGitArtifactStore,
): Promise<SealedArtifactValidation> {
  return validateCapture(input, false, createStore);
}

async function validateCapture(
  input: {
    cwd: string;
    factoryId: FactoryId;
    capture: SealedProductCapture;
    expectedRevision?: string;
  },
  requireCurrentMatch: boolean,
  createStore: (input: { repoRoot: string }) => Promise<GitArtifactStore>,
): Promise<SealedArtifactValidation> {
  let store: GitArtifactStore | null = null;
  let result: SealedArtifactValidation;
  try {
    store = await createStore({ repoRoot: input.cwd });
    const captures = await store.listCaptures(input.factoryId);
    const referenced = captures.some(
      (capture) =>
        capture.commit === input.capture.commit &&
        (input.expectedRevision
          ? capture.revision === input.expectedRevision
          : stationRevisionMatches(capture.revision, input.capture.stationId)),
    );
    if (!referenced) {
      result = {
        ok: false,
        finding:
          "Verification needs refresh because the recorded Maker capture is not bound to this Factory.",
      };
    } else {
      const sealed = await store.openCheckerWorktree({ commit: input.capture.commit });
      const commitMatches = await store.verifyUnchanged({
        cwd: sealed.cwd,
        digest: input.capture.digest,
      });
      if (!commitMatches.unchanged) {
        result = {
          ok: false,
          finding:
            "Verification needs refresh because the recorded Maker capture metadata does not match its sealed artifact.",
        };
      } else if (!requireCurrentMatch) {
        result = { ok: true, capture: input.capture };
      } else {
        const currentMatches = await store.verifyUnchanged({
          cwd: input.cwd,
          digest: input.capture.digest,
        });
        result = currentMatches.unchanged
          ? { ok: true, capture: input.capture }
          : {
              ok: false,
              finding:
                "Verification needs refresh because the current product differs from the sealed Maker capture.",
            };
      }
    }
  } catch {
    result = {
      ok: false,
      finding:
        "Verification needs refresh because the sealed Maker capture could not be validated.",
    };
  }
  if (store) {
    try {
      await store.disposeFactory(input.factoryId);
    } catch {
      return {
        ok: false,
        finding:
          "Verification needs refresh because the sealed capture inspection could not be cleaned up.",
      };
    }
  }
  return result;
}

function stationRevisionMatches(revision: string, stationId: string): boolean {
  return (
    revision === `${stationId}-salvage` ||
    new RegExp(`^${escapeRegExp(stationId)}-[1-9][0-9]*$`).test(revision)
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
