import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  FactoryMedicDetailSchema,
  FactoryMedicLineSchema,
  type FactoryMedicDetail,
  type FactoryMedicLine,
} from "./contracts.shared";

// R29: Factory Medic tells the run it acted. The Factory keeps Medic's last lines next to the
// run's own files and shows the latest on the Floor (R24). Medic keeps its full ledger itself.

const KEEP = 20;
const HEALING_SHOWN_MS = 30 * 60_000;
const HEALED_SHOWN_MS = 10 * 60_000;

const MedicRecordFileSchema = z
  .object({
    /** When you last pressed Heal on the Floor. */
    requestedAt: z.string().min(1).optional(),
    entries: z.array(
      FactoryMedicLineSchema.extend({
        id: z.string().min(1),
        detail: FactoryMedicDetailSchema.optional(),
      }).strict(),
    ),
  })
  .strict();

export function medicRecordRelative(factoryId: string): string {
  return `.openfactory/medic.${factoryId}.json`;
}

type MedicRecordFile = z.infer<typeof MedicRecordFileSchema>;

async function readRecordFile(cwd: string, factoryId: string): Promise<MedicRecordFile> {
  try {
    const parsed = MedicRecordFileSchema.safeParse(
      JSON.parse(await readFile(path.join(cwd, medicRecordRelative(factoryId)), "utf8")),
    );
    return parsed.success ? parsed.data : { entries: [] };
  } catch {
    return { entries: [] };
  }
}

async function readEntries(cwd: string, factoryId: string) {
  return (await readRecordFile(cwd, factoryId)).entries;
}

async function writeRecordFile(cwd: string, factoryId: string, record: MedicRecordFile) {
  const file = path.join(cwd, medicRecordRelative(factoryId));
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${String(process.pid)}.tmp`;
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await rename(temp, file);
}

/** The Floor's Heal button: Medic reads the time from the run's health and acts at once. */
export async function requestMedicHeal(cwd: string, factoryId: string, at: string): Promise<void> {
  const record = await readRecordFile(cwd, factoryId);
  const entries = [
    ...record.entries,
    {
      id: `request_${at}`,
      at,
      line: "You asked Medic to look at this run.",
      state: "healing" as const,
    },
  ].slice(-KEEP);
  await writeRecordFile(cwd, factoryId, { requestedAt: at, entries });
}

export async function readMedicRequest(cwd: string, factoryId: string): Promise<string | null> {
  return (await readRecordFile(cwd, factoryId)).requestedAt ?? null;
}

export async function appendMedicRecord(
  cwd: string,
  factoryId: string,
  entry: FactoryMedicLine & { id: string; detail?: FactoryMedicDetail },
): Promise<void> {
  const record = await readRecordFile(cwd, factoryId);
  const entries = record.entries.filter((existing) => existing.id !== entry.id);
  entries.push(entry);
  await writeRecordFile(cwd, factoryId, { ...record, entries: entries.slice(-KEEP) });
}

/**
 * The one line the Floor shows: a heal in progress, a fresh "healed", or an ask while the run
 * still waits on a decision. Old lines and asks the user already answered show nothing.
 */
export function currentMedicLine(
  entries: readonly FactoryMedicLine[],
  input: { now: number; decisionPending: boolean },
): FactoryMedicLine | null {
  const latest = entries.at(-1);
  if (!latest) return null;
  const age = input.now - Date.parse(latest.at);
  if (!Number.isFinite(age)) return null;
  if (latest.state === "needs_you") return input.decisionPending ? latest : null;
  if (latest.state === "healing") return age <= HEALING_SHOWN_MS ? latest : null;
  return age <= HEALED_SHOWN_MS ? latest : null;
}

export async function readMedicLine(
  cwd: string,
  factoryId: string,
  input: { now: number; decisionPending: boolean },
): Promise<FactoryMedicLine | null> {
  const line = currentMedicLine(await readEntries(cwd, factoryId), input);
  return line ? { line: line.line, state: line.state, at: line.at } : null;
}

/** The run's Medic records as written, for the diagnostics package; null when there are none. */
export async function readMedicRecordText(cwd: string, factoryId: string): Promise<string | null> {
  try {
    return await readFile(path.join(cwd, medicRecordRelative(factoryId)), "utf8");
  } catch {
    return null;
  }
}
