import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { FactoryServiceError } from "../factory-service.server";
import { resolveGitCommonDir } from "../recovery/git-common-dir.server";
import {
  FactoryIntakeIdSchema,
  FactoryIntakeStateSchema,
  type FactoryIntakeState,
} from "./contracts.shared";

export interface FactoryIntakePersistence {
  load(cwd: string, intakeId: string): Promise<FactoryIntakeState | null>;
  loadCurrent(cwd: string): Promise<FactoryIntakeState | null>;
  save(state: FactoryIntakeState): Promise<void>;
}

export const fileFactoryIntakePersistence: FactoryIntakePersistence = {
  async load(cwd, intakeId) {
    FactoryIntakeIdSchema.parse(intakeId);
    const root = await storageRoot(cwd);
    return await readState(path.join(root, "records", `${intakeId}.json`));
  },

  async loadCurrent(cwd) {
    const root = await storageRoot(cwd);
    const pointer = path.join(root, "by-cwd", `${cwdKey(cwd)}.json`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(pointer, "utf8"));
    } catch (error) {
      if (isMissing(error)) return null;
      throw corrupt();
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("intakeId" in parsed) ||
      typeof parsed.intakeId !== "string"
    ) {
      throw corrupt();
    }
    const intakeId = FactoryIntakeIdSchema.safeParse(parsed.intakeId);
    if (!intakeId.success) throw corrupt();
    const state = await readState(path.join(root, "records", `${intakeId.data}.json`));
    if (!state) throw corrupt();
    if (path.resolve(state.cwd) !== path.resolve(cwd)) throw corrupt();
    return state;
  },

  async save(state) {
    const parsed = FactoryIntakeStateSchema.parse(state);
    const root = await storageRoot(parsed.cwd);
    const record = path.join(root, "records", `${parsed.id}.json`);
    const pointer = path.join(root, "by-cwd", `${cwdKey(parsed.cwd)}.json`);
    await atomicWrite(record, `${JSON.stringify(parsed)}\n`);
    await atomicWrite(pointer, `${JSON.stringify({ intakeId: parsed.id })}\n`);
  },
};

async function storageRoot(cwd: string): Promise<string> {
  const common = await resolveGitCommonDir(cwd);
  return path.join(common, "openkals", "intakes");
}

async function readState(file: string): Promise<FactoryIntakeState | null> {
  try {
    return FactoryIntakeStateSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (isMissing(error)) return null;
    throw corrupt();
  }
}

async function atomicWrite(file: string, body: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, body, { encoding: "utf8", flag: "wx" });
  await rename(temporary, file);
}

function cwdKey(cwd: string): string {
  return createHash("sha256").update(path.resolve(cwd)).digest("hex");
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function corrupt(): FactoryServiceError {
  return new FactoryServiceError(
    "intake_state_corrupt",
    "This Factory brief state is unreadable. Keep the project unchanged and ask for recovery.",
  );
}
