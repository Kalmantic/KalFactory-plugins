import { execFile } from "node:child_process";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { readSafeRegularFile } from "./context-handoffs.server";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ArchitectureContractSchema } from "../contracts.shared";
import { sanitizeModuleId } from "../governor/split-writers.shared";
import { StationIdSchema } from "../ids.shared";

export const INTEGRATION_INPUTS_FILE = ".openfactory/integration-inputs.v1.json";
const execFileAsync = promisify(execFile);
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const SourceSchema = z
  .object({
    stationId: StationIdSchema,
    commit: objectId,
    digest: objectId,
  })
  .strict();
const InputsSchema = z
  .object({
    version: z.literal(1),
    factoryId: z.string().min(1),
    stationId: StationIdSchema,
    sources: z.array(SourceSchema).min(1),
  })
  .strict();

const WorkspaceSchema = z
  .object({
    version: z.literal(1),
    inputs: InputsSchema,
    baseline: z.object({ commit: objectId, digest: objectId }).strict(),
    reusable: z.boolean(),
  })
  .strict();
const INTEGRATION_WORKSPACE_FILE = ".openfactory/integration-workspace.v1.json";
export type IntegrationWorkspaceRecord = z.output<typeof WorkspaceSchema>;

export type IntegrationSource = z.output<typeof SourceSchema>;
export type IntegrationInputs = z.output<typeof InputsSchema>;
type Capture = { commit: string; digest: string };
type CaptureRef = { revision: string; commit: string };

export function sameIntegrationInputs(a: IntegrationInputs, b: IntegrationInputs): boolean {
  return (
    a.factoryId === b.factoryId &&
    a.stationId === b.stationId &&
    a.sources.length === b.sources.length &&
    a.sources.every((source, index) => {
      const other = b.sources[index];
      return (
        other?.stationId === source.stationId &&
        other.commit === source.commit &&
        other.digest === source.digest
      );
    })
  );
}

export async function writeIntegrationInputs(
  cwd: string,
  inputs: IntegrationInputs,
): Promise<void> {
  const target = path.join(cwd, INTEGRATION_INPUTS_FILE);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(inputs, null, 2)}\n`);
}

export async function readIntegrationInputs(cwd: string): Promise<IntegrationInputs | null> {
  const bytes = await readSafeRegularFile(cwd, INTEGRATION_INPUTS_FILE);
  if (!bytes) return null;
  const parsed = InputsSchema.safeParse(parseJson(bytes.toString("utf8")));
  return parsed.success ? parsed.data : null;
}

export async function readIntegrationWorkspace(
  cwd: string,
): Promise<IntegrationWorkspaceRecord | null> {
  const bytes = await readSafeRegularFile(cwd, INTEGRATION_WORKSPACE_FILE);
  if (!bytes) return null;
  const parsed = WorkspaceSchema.safeParse(parseJson(bytes.toString("utf8")));
  return parsed.success ? parsed.data : null;
}

/** Preserve the original comparison tree before a native turn can mutate this directory. */
export async function writeIntegrationWorkspace(
  cwd: string,
  input: IntegrationWorkspaceRecord,
): Promise<void> {
  const record = WorkspaceSchema.parse(input);
  const target = path.join(cwd, INTEGRATION_WORKSPACE_FILE),
    directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const stage = path.join(directory, `.integration-workspace-${randomUUID()}.tmp`);
  try {
    const file = await open(stage, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(record)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(stage, target);
    const folder = await open(directory, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  } finally {
    await rm(stage, { force: true });
  }
}

/** A mutable checkpoint cannot nominate another Factory/station's Git object. */
export async function validateIntegrationCapture(input: {
  repoRoot: string;
  stationId: string;
  capture: Capture;
  refs: readonly CaptureRef[];
}): Promise<Capture | null> {
  const { capture, stationId } = input;
  if (
    !objectId.safeParse(capture.commit).success ||
    !objectId.safeParse(capture.digest).success ||
    !input.refs.some(
      (ref) =>
        ref.commit === capture.commit &&
        (ref.revision === `${stationId}-salvage` ||
          ref.revision === `${stationId}-retained-${capture.commit}` ||
          (ref.revision.startsWith(`${stationId}-`) &&
            /^\d+$/.test(ref.revision.slice(stationId.length + 1)))),
    )
  ) {
    return null;
  }
  try {
    const digest = await gitObject(input.repoRoot, [
      "rev-parse",
      "--verify",
      `${capture.commit}^{tree}`,
    ]);
    // Ref-only hydration in older checkpoints records the commit as the digest.
    // Resolve it from the owned immutable object; never accept another tree hash.
    return capture.digest === digest || capture.digest === capture.commit
      ? { commit: capture.commit, digest }
      : null;
  } catch {
    return null;
  }
}

export async function matchesCapturedIntegrationInputs(input: {
  repoRoot: string;
  capture: Capture;
  inputs: IntegrationInputs;
}): Promise<boolean> {
  try {
    return await inspectCapturedIntegrationInputs(input);
  } catch {
    return false;
  }
}

async function inspectCapturedIntegrationInputs(input: {
  repoRoot: string;
  capture: Capture;
  inputs: IntegrationInputs;
}): Promise<boolean> {
  const marker = await capturedFile(input.repoRoot, input.capture.commit, INTEGRATION_INPUTS_FILE);
  if (marker !== null) {
    const parsed = InputsSchema.safeParse(parseJson(marker));
    return parsed.success && sameIntegrationInputs(parsed.data, input.inputs);
  }
  // COMPAT(integration-capture-inputs): added in v0.79.1, remove after 2027-03-08.
  // Older Integration captures can prove inputs from their own captured metadata,
  // never the mutable Factory root. Missing proof means construct from current inputs.
  const legacy = parseJson(
    await capturedFile(input.repoRoot, input.capture.commit, ".openfactory/module-captures.json"),
  );
  if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) return false;
  const entries = Object.entries(legacy).filter(([id]) => id.startsWith("station_implementation"));
  if (entries.length !== input.inputs.sources.length) return false;
  const sources = input.inputs.sources;
  if (
    !sources.every((source) => {
      const value = entries.find(([id]) => id === source.stationId)?.[1];
      const parsed = SourceSchema.safeParse({
        ...(value && typeof value === "object" ? value : {}),
        stationId: source.stationId,
      });
      return (
        parsed.success &&
        parsed.data.commit === source.commit &&
        parsed.data.digest === source.digest
      );
    })
  )
    return false;
  if (sources.length === 1 && sources[0]?.stationId === "station_implementation") return true;
  const architecture = ArchitectureContractSchema.safeParse(
    parseJson(
      await capturedFile(
        input.repoRoot,
        input.capture.commit,
        ".openfactory/architecture-contract.v1.json",
      ),
    ),
  );
  return (
    architecture.success &&
    architecture.data.integrationOrder.length === sources.length &&
    architecture.data.integrationOrder.every(
      (id, index) => sources[index]?.stationId === `station_implementation_${sanitizeModuleId(id)}`,
    )
  );
}

function parseJson(text: string | null): unknown {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

async function capturedFile(
  repoRoot: string,
  commit: string,
  relative: string,
): Promise<string | null> {
  const entry = await gitObject(repoRoot, ["ls-tree", "--name-only", commit, "--", relative]);
  if (!entry) return null;
  return gitObject(repoRoot, ["show", `${commit}:${relative}`]);
}

async function gitObject(cwd: string, args: string[]): Promise<string> {
  return (
    await execFileAsync("git", args, { cwd, maxBuffer: 256 * 1024, timeout: 10_000 })
  ).stdout.trim();
}
