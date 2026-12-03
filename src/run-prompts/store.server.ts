import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { factoryTemplateStoreRoot } from "../templates/store.server";
import {
  RUN_PROMPT_KINDS,
  RUN_PROMPT_MAX_LENGTH,
  RunPromptConfigurationSchema,
  RunPromptResetInputSchema,
  RunPromptSaveInputSchema,
  RunPromptsViewSchema,
  type RunPromptConfiguration,
  type RunPromptKind,
  type RunPromptResetInput,
  type RunPromptSaveInput,
  type RunPromptsView,
} from "./contracts.shared";
import { RUN_PROMPT_DEFAULTS } from "./defaults.shared";

export class RunPromptStoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RunPromptStoreError";
  }
}

const mutations = new Map<string, Promise<void>>();

export function runPromptStoreFile(): string {
  return path.join(path.dirname(factoryTemplateStoreRoot()), "run-prompts.json");
}

function emptyConfiguration(): RunPromptConfiguration {
  return { schemaVersion: 1, revision: 0, overrides: {} };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function loadRunPromptConfiguration(
  file = runPromptStoreFile(),
): Promise<RunPromptConfiguration> {
  let body: string;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw new RunPromptStoreError("invalid_configuration", "Run prompts must be a regular file.");
    if (info.size > 64_000)
      throw new RunPromptStoreError(
        "invalid_configuration",
        "Run prompts exceed the supported size.",
      );
    body = await readFile(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return emptyConfiguration();
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new RunPromptStoreError(
      "invalid_configuration",
      "Run prompts contain invalid JSON. The file has not been changed.",
    );
  }
  const parsed = RunPromptConfigurationSchema.safeParse(value);
  if (!parsed.success)
    throw new RunPromptStoreError(
      "invalid_configuration",
      "Run prompts are damaged. Reset them or restore the saved file.",
    );
  for (const kind of RUN_PROMPT_KINDS) {
    const text = parsed.data.overrides[kind];
    if (text !== undefined && text.length > RUN_PROMPT_MAX_LENGTH[kind])
      throw new RunPromptStoreError(
        "invalid_configuration",
        "A saved run prompt exceeds its length limit.",
      );
  }
  return parsed.data;
}

export function runPromptsView(config: RunPromptConfiguration): RunPromptsView {
  return RunPromptsViewSchema.parse({
    schemaVersion: 1,
    revision: config.revision,
    prompts: RUN_PROMPT_KINDS.map((kind) => {
      const override = config.overrides[kind];
      return {
        kind,
        text: override ?? RUN_PROMPT_DEFAULTS[kind],
        defaultText: RUN_PROMPT_DEFAULTS[kind],
        custom: override !== undefined,
        maxLength: RUN_PROMPT_MAX_LENGTH[kind],
      };
    }),
  });
}

export async function getRunPrompts(file = runPromptStoreFile()): Promise<RunPromptsView> {
  return runPromptsView(await loadRunPromptConfiguration(file));
}

async function withMutation<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = mutations.get(file) ?? Promise.resolve();
  const result = previous.then(operation);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  mutations.set(file, settled);
  try {
    return await result;
  } finally {
    if (mutations.get(file) === settled) mutations.delete(file);
  }
}

async function persist(file: string, config: RunPromptConfiguration): Promise<RunPromptsView> {
  const valid = RunPromptConfigurationSchema.parse(config);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(valid, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return runPromptsView(valid);
}

function assertRevision(config: RunPromptConfiguration, expectedRevision: number): void {
  if (config.revision !== expectedRevision)
    throw new RunPromptStoreError(
      "stale_revision",
      "Run prompts changed elsewhere. Reload the settings and try again.",
    );
}

function withoutKind(
  overrides: RunPromptConfiguration["overrides"],
  kind: RunPromptKind,
): RunPromptConfiguration["overrides"] {
  const next = { ...overrides };
  delete next[kind];
  return next;
}

export async function saveRunPrompt(
  input: RunPromptSaveInput,
  file = runPromptStoreFile(),
): Promise<RunPromptsView> {
  const request = RunPromptSaveInputSchema.parse(input);
  const text = request.text.trim();
  if (!text) throw new RunPromptStoreError("empty_prompt", "A run prompt cannot be empty.");
  if (text.length > RUN_PROMPT_MAX_LENGTH[request.kind])
    throw new RunPromptStoreError(
      "prompt_too_long",
      `This prompt is limited to ${RUN_PROMPT_MAX_LENGTH[request.kind]} characters.`,
    );
  return withMutation(file, async () => {
    const config = await loadRunPromptConfiguration(file);
    assertRevision(config, request.expectedRevision);
    // Saving the default text clears the override, so later default changes still reach it.
    const overrides =
      text === RUN_PROMPT_DEFAULTS[request.kind]
        ? withoutKind(config.overrides, request.kind)
        : { ...config.overrides, [request.kind]: text };
    return persist(file, { ...config, revision: config.revision + 1, overrides });
  });
}

export async function resetRunPrompt(
  input: RunPromptResetInput,
  file = runPromptStoreFile(),
): Promise<RunPromptsView> {
  const request = RunPromptResetInputSchema.parse(input);
  return withMutation(file, async () => {
    let config: RunPromptConfiguration;
    try {
      config = await loadRunPromptConfiguration(file);
    } catch (error) {
      // A damaged file can still be reset; the reset rewrites it from defaults.
      if (!(error instanceof RunPromptStoreError)) throw error;
      return persist(file, { ...emptyConfiguration(), revision: request.expectedRevision + 1 });
    }
    assertRevision(config, request.expectedRevision);
    return persist(file, {
      ...config,
      revision: config.revision + 1,
      overrides: withoutKind(config.overrides, request.kind),
    });
  });
}

/**
 * The text the runtime uses. A missing or damaged store falls back to the Factory defaults so a
 * bad settings file never stops a run; the settings page reports the damage instead.
 */
export async function resolveRunPrompts(
  file = runPromptStoreFile(),
): Promise<Record<RunPromptKind, string>> {
  let config: RunPromptConfiguration;
  try {
    config = await loadRunPromptConfiguration(file);
  } catch (error) {
    console.warn(
      `factory.prompts fallback=default reason=${error instanceof RunPromptStoreError ? error.code : "read_failed"}`,
    );
    config = emptyConfiguration();
  }
  return {
    brief: config.overrides.brief ?? RUN_PROMPT_DEFAULTS.brief,
    verification: config.overrides.verification ?? RUN_PROMPT_DEFAULTS.verification,
    handoff: config.overrides.handoff ?? RUN_PROMPT_DEFAULTS.handoff,
  };
}
