import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveOpenKalsHome } from "../plugin-root.server";
import {
  defaultMachineSettings,
  normalizeMachineSettings,
  suggestFactorySlots,
  type LiveFactoryBinding,
  type MachineSettings,
} from "./machine-instances.shared";

export function machineSettingsPath(
  lookup: { env?: NodeJS.ProcessEnv; homedir?: string } = {},
): string {
  return path.join(resolveOpenKalsHome(lookup), "plugins", "software-factory", "machine.json");
}

let mutationTail: Promise<void> = Promise.resolve();

function withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(operation, operation);
  mutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function loadMachineSettings(
  lookup: { env?: NodeJS.ProcessEnv; homedir?: string } = {},
): Promise<MachineSettings> {
  const file = machineSettingsPath(lookup);
  try {
    return normalizeMachineSettings(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return defaultMachineSettings();
  }
}

export async function saveMachineSettings(
  settings: Pick<MachineSettings, "maxParallelInstances" | "slots"> & Partial<MachineSettings>,
  lookup: { env?: NodeJS.ProcessEnv; homedir?: string; live?: readonly LiveFactoryBinding[] } = {},
): Promise<MachineSettings> {
  return withMutationLock(async () => {
    const current = await loadMachineSettings(lookup);
    const next = normalizeMachineSettings({
      agentAccess: settings.agentAccess ?? current.agentAccess,
      thinking: settings.thinking ?? current.thinking,
      accessNoticeSeen: settings.accessNoticeSeen ?? current.accessNoticeSeen,
      maxParallelInstances: settings.maxParallelInstances,
      slots: suggestFactorySlots({
        max: settings.maxParallelInstances,
        existing: settings.slots.length > 0 ? settings.slots : current.slots,
        live: lookup.live ?? [],
      }),
    });
    const file = machineSettingsPath(lookup);
    await atomicWrite(file, `${JSON.stringify(next)}\n`);
    return next;
  });
}

async function atomicWrite(file: string, body: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, body, { encoding: "utf8", flag: "wx" });
  await rename(temporary, file);
}
