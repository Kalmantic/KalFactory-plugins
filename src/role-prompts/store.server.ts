import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { factoryTemplateStoreRoot } from "../templates/store.server";
import {
  ROLE_PROMPT_ROLES,
  RolePromptConfigurationSchema,
  RolePromptResetInputSchema,
  RolePromptSaveInputSchema,
  RolePromptSnapshotSchema,
  type RolePromptConfiguration,
  type RolePromptResetInput,
  type RolePromptSaveInput,
  type RolePromptSnapshot,
} from "./contracts.shared";
import { defaultRolePromptConfiguration } from "./defaults.shared";

export class RolePromptStoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RolePromptStoreError";
  }
}

const mutations = new Map<string, Promise<void>>();

export function rolePromptStoreFile(): string {
  return path.join(path.dirname(factoryTemplateStoreRoot()), "role-prompts.json");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function validateConfiguration(value: unknown): RolePromptConfiguration {
  const parsed = RolePromptConfigurationSchema.safeParse(value);
  if (!parsed.success)
    throw new RolePromptStoreError(
      "invalid_configuration",
      "Role prompt settings are damaged. Restore the saved settings before creating a new Factory.",
    );
  const config = parsed.data;
  const ids = new Set(config.profiles.map((profile) => profile.id));
  const names = new Set(
    config.profiles.map((profile) => profile.name.normalize("NFKC").toLowerCase()),
  );
  if (ids.size !== config.profiles.length || names.size !== config.profiles.length) {
    throw new RolePromptStoreError(
      "invalid_configuration",
      "Role prompt settings contain duplicate profiles.",
    );
  }
  const defaults = defaultRolePromptConfiguration();
  for (const role of ROLE_PROMPT_ROLES) {
    const builtin = config.profiles.find((profile) => profile.id === role);
    const expected = defaults.profiles.find((profile) => profile.id === role);
    const assignments = config.activeByRole.filter((assignment) => assignment.role === role);
    const active = config.profiles.find((profile) => profile.id === assignments[0]?.profileId);
    if (
      !builtin?.builtin ||
      builtin.role !== role ||
      builtin.name !== expected?.name ||
      assignments.length !== 1 ||
      active?.role !== role
    ) {
      throw new RolePromptStoreError(
        "invalid_configuration",
        "Role prompt settings have an invalid station assignment.",
      );
    }
  }
  const invalidCustom = config.profiles.some(
    (profile) => !profile.builtin && !profile.id.startsWith("custom_"),
  );
  const invalidBuiltin = config.profiles.some(
    (profile) => profile.builtin && profile.id !== profile.role,
  );
  if (invalidCustom || invalidBuiltin)
    throw new RolePromptStoreError(
      "invalid_configuration",
      "Role prompt settings have an invalid profile identity.",
    );
  return config;
}

export async function loadRolePromptConfiguration(
  file = rolePromptStoreFile(),
): Promise<RolePromptConfiguration> {
  let body: string;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw new RolePromptStoreError(
        "invalid_configuration",
        "Role prompt settings must be a regular file.",
      );
    if (info.size > 128_000)
      throw new RolePromptStoreError(
        "invalid_configuration",
        "Role prompt settings exceed the supported size.",
      );
    body = await readFile(file, "utf8");
  } catch (error) {
    if (isMissing(error)) return defaultRolePromptConfiguration();
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new RolePromptStoreError(
      "invalid_configuration",
      "Role prompt settings contain invalid JSON. The file has not been changed.",
    );
  }
  return validateConfiguration(value);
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

async function persist(
  file: string,
  config: RolePromptConfiguration,
): Promise<RolePromptConfiguration> {
  const valid = validateConfiguration(config);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(valid, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
  return valid;
}

function assertRevision(config: RolePromptConfiguration, expectedRevision: number): void {
  if (config.revision !== expectedRevision)
    throw new RolePromptStoreError(
      "stale_revision",
      "Role prompts changed elsewhere. Reload the settings and try again.",
    );
}

export async function saveRolePromptProfile(
  input: RolePromptSaveInput,
  file = rolePromptStoreFile(),
): Promise<RolePromptConfiguration> {
  const request = RolePromptSaveInputSchema.parse(input);
  return withMutation(file, async () => {
    const config = await loadRolePromptConfiguration(file);
    assertRevision(config, request.expectedRevision);
    const existing = config.profiles.find((profile) => profile.id === request.profile.id);
    if (request.profile.id && !existing)
      throw new RolePromptStoreError(
        "unknown_profile",
        "That role profile no longer exists. Reload settings.",
      );
    if (
      existing?.builtin &&
      (existing.role !== request.profile.role || existing.name !== request.profile.name)
    )
      throw new RolePromptStoreError(
        "immutable_role",
        "A built-in station type and name cannot be changed. Add a custom role instead.",
      );
    const name = request.profile.name.normalize("NFKC").toLowerCase();
    if (
      config.profiles.some(
        (profile) =>
          profile.id !== existing?.id && profile.name.normalize("NFKC").toLowerCase() === name,
      )
    )
      throw new RolePromptStoreError("duplicate_name", "That role name already exists.");
    const wasActive = config.activeByRole.some(
      (assignment) => assignment.profileId === existing?.id,
    );
    if (wasActive && existing?.role !== request.profile.role)
      throw new RolePromptStoreError(
        "active_role_binding",
        "An active role cannot change its station type. Add a new profile instead.",
      );
    const tags = [...new Map(request.profile.tags.map((tag) => [tag.toLowerCase(), tag])).values()];
    const profile = {
      ...request.profile,
      id: existing?.id ?? `custom_${randomBytes(12).toString("hex")}`,
      tags,
      builtin: existing?.builtin ?? false,
    };
    const profiles = config.profiles.filter((entry) => entry.id !== profile.id);
    profiles.push(profile);
    if (profiles.length > 40)
      throw new RolePromptStoreError(
        "profile_limit",
        "The role library supports up to 40 profiles.",
      );
    const activeByRole = config.activeByRole.map((assignment) => {
      if (request.activate && assignment.role === profile.role)
        return { role: profile.role, profileId: profile.id };
      if (!request.activate && !profile.builtin && assignment.profileId === profile.id)
        return { role: profile.role, profileId: profile.role };
      return assignment;
    });
    return persist(file, { ...config, revision: config.revision + 1, profiles, activeByRole });
  });
}

export async function resetRolePromptProfile(
  input: RolePromptResetInput,
  file = rolePromptStoreFile(),
): Promise<RolePromptConfiguration> {
  const request = RolePromptResetInputSchema.parse(input);
  return withMutation(file, async () => {
    const config = await loadRolePromptConfiguration(file);
    assertRevision(config, request.expectedRevision);
    const defaultProfile = defaultRolePromptConfiguration().profiles.find(
      (profile) => profile.id === request.profileId,
    );
    if (!defaultProfile)
      throw new RolePromptStoreError(
        "not_builtin",
        "Only built-in role profiles have a Factory default.",
      );
    const profiles = config.profiles.map((profile) =>
      profile.id === request.profileId ? defaultProfile : profile,
    );
    return persist(file, { ...config, revision: config.revision + 1, profiles });
  });
}

export async function captureRolePromptSnapshot(
  file = rolePromptStoreFile(),
): Promise<RolePromptSnapshot> {
  const config = await loadRolePromptConfiguration(file);
  const profiles = config.activeByRole.map((assignment) => {
    const profile = config.profiles.find((entry) => entry.id === assignment.profileId);
    if (!profile)
      throw new RolePromptStoreError(
        "invalid_configuration",
        "The selected role profile is unavailable.",
      );
    return profile;
  });
  return RolePromptSnapshotSchema.parse({ schemaVersion: 1, revision: config.revision, profiles });
}
