import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  FactoryBuilderGraphSchema,
  isBuilderCommandId,
  type FactoryBuilderGraph,
} from "./graph.shared";

const BUILDER_GRAPH_DIRECTORY = "builder-graphs";

export function builderGraphPath(factoryRoot: string, commandId: string): string {
  if (!isBuilderCommandId(commandId)) {
    throw new Error(`Invalid Factory Builder command id: ${commandId}`);
  }
  return path.join(factoryRoot, BUILDER_GRAPH_DIRECTORY, `${commandId}.json`);
}

export async function writeBuilderGraph(
  factoryRoot: string,
  graph: FactoryBuilderGraph,
): Promise<void> {
  const parsed = FactoryBuilderGraphSchema.parse(graph);
  const target = builderGraphPath(factoryRoot, parsed.commandId);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(parsed)}\n`);
  await rename(temp, target);
}

export async function loadBuilderGraph(
  factoryRoot: string,
  commandId: string,
): Promise<FactoryBuilderGraph | null> {
  try {
    const raw = await readFile(builderGraphPath(factoryRoot, commandId), "utf8");
    return FactoryBuilderGraphSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

export function activeBuilderCommandId(commandIds: readonly string[]): string | null {
  for (let index = commandIds.length - 1; index >= 0; index -= 1) {
    const commandId = commandIds[index];
    if (isBuilderCommandId(commandId)) {
      return commandId;
    }
  }
  return null;
}

export async function loadActiveBuilderGraph(
  factoryRoot: string,
  commandIds: readonly string[],
): Promise<FactoryBuilderGraph | null> {
  const commandId = activeBuilderCommandId(commandIds);
  return commandId ? loadBuilderGraph(factoryRoot, commandId) : null;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
