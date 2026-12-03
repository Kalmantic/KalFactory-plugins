import { lstat, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  CoworkerReportedProgressSchema,
  type CoworkerRun,
  type CoworkerOutput,
} from "./run-contracts.shared";
import { readCoworkerFile, missingFile } from "./run-store.server";
import { verifyCoworkerFormat, type CoworkerFormatResult } from "./document-format.server";

export const MAX_COWORKER_OUTPUT_BYTES = 8 * 1024 * 1024;
export async function assertCoworkerRunRoot(run: CoworkerRun) {
  const identity = run.rootIdentity;
  if (!identity) throw new Error("The run folder has not been prepared.");
  const info = await lstat(run.directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    String(info.dev) !== identity.device ||
    String(info.ino) !== identity.inode ||
    (await realpath(run.directory)) !== identity.realPath
  )
    throw new Error("The original run folder is unavailable or has been replaced.");
  return identity.realPath;
}
export async function readCoworkerRunFile(run: CoworkerRun, file: string, limit: number) {
  const root = await assertCoworkerRunRoot(run),
    relative = path.relative(run.directory, file);
  if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative))
    throw new Error("The document is outside this run folder.");
  const expected = path.join(root, relative);
  if ((await realpath(file)) !== expected)
    throw new Error("A run file or its folder was replaced by a link.");
  const bytes = await readCoworkerFile(file, limit);
  if ((await realpath(file)) !== expected)
    throw new Error("The run file changed while being read.");
  await assertCoworkerRunRoot(run);
  return bytes;
}
export class CoworkerRunEvidence {
  private formats = new Map<string, CoworkerFormatResult>();
  async progress(run: CoworkerRun): Promise<CoworkerRun["progress"]> {
    try {
      const bytes = await readCoworkerRunFile(
        run,
        path.join(run.directory, "progress.json"),
        512 * 1024,
      );
      const reported = CoworkerReportedProgressSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      const ids = new Set(run.snapshot.configuration.checklist.map((step) => step.id)),
        seen = new Set<string>();
      if (
        reported.steps.some((step) => !ids.has(step.id) || seen.has(step.id) || !seen.add(step.id))
      )
        throw new Error("Progress contains unknown or repeated checklist IDs.");
      return { state: "recorded", reported, message: null };
    } catch (error) {
      return {
        state: missingFile(error) ? "not_recorded" : "invalid",
        reported: run.progress.reported,
        message: missingFile(error)
          ? "Checklist progress has not been recorded."
          : "Latest checklist progress could not be verified. The last recorded progress is retained.",
      };
    }
  }
  async document(
    run: CoworkerRun,
    id: string,
  ): Promise<{ output: CoworkerOutput; bytes: Buffer | null }> {
    const document = run.snapshot.configuration.deliverables.find((item) => item.id === id);
    if (!document) throw new Error("That deliverable is not part of this run.");
    const filePath = path.join(run.directory, "Outputs", document.filename);
    const output: CoworkerOutput = {
      id,
      filePath,
      state: "not_checked",
      sizeBytes: null,
      sha256: null,
      message: null,
      checkedAt: new Date().toISOString(),
    };
    try {
      const bytes = await readCoworkerRunFile(run, filePath, MAX_COWORKER_OUTPUT_BYTES),
        sha256 = createHash("sha256").update(bytes).digest("hex"),
        key = `${document.format}:${sha256}`;
      let format = this.formats.get(key);
      if (!format) {
        format = await verifyCoworkerFormat(document.format, bytes);
        if (format.state !== "not_checked") {
          this.formats.set(key, format);
          if (this.formats.size > 256) this.formats.delete(this.formats.keys().next().value!);
        }
      }
      return { output: { ...output, ...format, sizeBytes: bytes.length, sha256 }, bytes };
    } catch (error) {
      return {
        output: {
          ...output,
          state: missingFile(error) ? "missing" : "not_checked",
          message: missingFile(error)
            ? "The output file is missing."
            : (error instanceof Error
                ? error.message
                : "The output file could not be checked."
              ).slice(0, 400),
        },
        bytes: null,
      };
    }
  }
  async inspect(run: CoworkerRun): Promise<Pick<CoworkerRun, "progress" | "outputs">> {
    const progress = await this.progress(run),
      outputs: CoworkerOutput[] = [],
      deadline = performance.now() + 7000;
    for (const document of run.snapshot.configuration.deliverables) {
      if (performance.now() >= deadline) {
        outputs.push({
          id: document.id,
          filePath: path.join(run.directory, "Outputs", document.filename),
          state: "not_checked",
          sizeBytes: null,
          sha256: null,
          message: "The document format check is pending. Check again to continue.",
          checkedAt: null,
        });
        continue;
      }
      outputs.push((await this.document(run, document.id)).output);
    }
    return { progress, outputs };
  }
}
export function coworkerCompletionGaps(run: CoworkerRun): string[] {
  const gaps: string[] = [];
  if (run.progress.state !== "recorded" || run.progress.reported?.status !== "done")
    gaps.push("Completion progress has not been recorded.");
  const steps = run.snapshot.configuration.checklist.filter(
    (step) =>
      step.required &&
      !run.progress.reported?.steps.some((item) => item.id === step.id && item.status === "done"),
  );
  if (steps.length)
    gaps.push(
      `${steps.length} required checklist ${steps.length === 1 ? "step is" : "steps are"} incomplete or not recorded.`,
    );
  const documents = run.snapshot.configuration.deliverables.filter(
    (document) =>
      document.required &&
      run.outputs.find((output) => output.id === document.id)?.state !== "verified",
  );
  if (documents.length)
    gaps.push(
      `Required documents need attention: ${documents
        .slice(0, 3)
        .map((document) => document.title)
        .join(", ")}${documents.length > 3 ? ` and ${documents.length - 3} more` : ""}.`,
    );
  return gaps;
}
