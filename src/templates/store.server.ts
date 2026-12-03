import { createHash, randomBytes } from "node:crypto";
import { absorbTemplateInbox } from "./inbox.server";
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { VersionedIdSchema } from "../ids.shared";
import { builtinFactoryTemplate, BUILTIN_FACTORY_TEMPLATES } from "./catalog.shared";
import {
  FactoryTemplateV1Schema,
  type FactoryTemplateProblem,
  type FactoryTemplateV1,
} from "./template.shared";

export class FactoryTemplateStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FactoryTemplateStoreError";
    this.code = code;
  }
}

export interface FactoryTemplateStore {
  list(): Promise<FactoryTemplateV1[]>;
  problems(): Promise<FactoryTemplateProblem[]>;
  get(templateId: string): Promise<FactoryTemplateV1 | null>;
  save(template: FactoryTemplateV1): Promise<FactoryTemplateV1>;
  saveAsCopy(template: FactoryTemplateV1, name?: string): Promise<FactoryTemplateV1>;
  clone(templateId: string, name?: string): Promise<FactoryTemplateV1>;
  restoreAsCopy(templateId: string): Promise<FactoryTemplateV1>;
  delete(templateId: string): Promise<void>;
}

export function factoryTemplateStoreRoot(
  input: {
    env?: NodeJS.ProcessEnv;
    homedir?: string;
  } = {},
): string {
  const env = input.env ?? process.env;
  const homedir = input.homedir ?? os.homedir();
  const configured = env.OPENKALS_HOME?.trim();
  const home = !configured
    ? path.join(homedir, ".openkals")
    : configured === "~"
      ? homedir
      : configured.startsWith("~/")
        ? path.resolve(homedir, configured.slice(2))
        : path.resolve(configured);
  return path.join(home, "plugins", "software-factory", "templates");
}

export function createFactoryTemplateStore(
  root = factoryTemplateStoreRoot(),
): FactoryTemplateStore {
  let mutationTail: Promise<void> = Promise.resolve();

  function withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationTail.then(operation, operation);
    mutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function getTemplate(templateId: string): Promise<FactoryTemplateV1 | null> {
    assertTemplateId(templateId);
    const builtin = builtinFactoryTemplate(templateId);
    if (builtin) return builtin;
    return readUserTemplate(root, templateId);
  }

  async function saveUnlocked(
    template: FactoryTemplateV1,
    options: { reservedDirectory?: boolean } = {},
  ): Promise<FactoryTemplateV1> {
    const parsed = FactoryTemplateV1Schema.parse(template);
    if (parsed.origin.kind !== "user") {
      throw new FactoryTemplateStoreError(
        "builtin_template_readonly",
        "Built-in templates must be duplicated before editing.",
      );
    }
    if (builtinFactoryTemplate(parsed.id)) {
      throw new FactoryTemplateStoreError(
        "template_id_reserved",
        `Template id ${parsed.id} is reserved by a built-in template.`,
      );
    }
    const current = await readUserTemplate(root, parsed.id);
    const currentRevision = current?.revision ?? 0;
    if (parsed.revision !== currentRevision) {
      throw new FactoryTemplateStoreError(
        "stale_template_revision",
        `Template ${parsed.id} expected revision ${parsed.revision}, current revision is ${currentRevision}.`,
      );
    }
    if (!current && !options.reservedDirectory) {
      await reserveExactTemplateDirectory(root, parsed.id);
    }
    const saved = FactoryTemplateV1Schema.parse({ ...parsed, revision: currentRevision + 1 });
    const digest = templateDigest(saved);
    const directory = templateDirectory(root, saved.id);
    await mkdir(path.join(directory, "revisions"), { recursive: true });
    await writeJsonAtomic(path.join(directory, "revisions", `${digest}.json`), saved);
    await writeJsonAtomic(path.join(directory, "draft.json"), saved);
    return saved;
  }

  async function saveCopyUnlocked(
    source: FactoryTemplateV1,
    requestedName?: string,
  ): Promise<FactoryTemplateV1> {
    const name = requestedName?.trim() || `${source.name} copy`;
    const id = await reserveNextTemplateId(root, name);
    const draft: FactoryTemplateV1 = {
      ...source,
      id,
      revision: 0,
      name,
      origin: {
        kind: "user",
        basedOn:
          source.origin.kind === "builtin" ? source.id : (source.origin.basedOn ?? source.id),
      },
      stations: source.stations.map((station) => ({
        ...station,
        binding: { ...station.binding },
        checks: [...station.checks],
        ...(station.modelChoice ? { modelChoice: { ...station.modelChoice } } : {}),
      })),
      dependencies: source.dependencies.map((dependency) => ({ ...dependency })),
      layout: Object.fromEntries(
        Object.entries(source.layout).map(([stationId, placement]) => [
          stationId,
          { ...placement },
        ]),
      ),
      defaultModelChoice: { ...source.defaultModelChoice },
      limits: { ...source.limits },
    };
    return await saveUnlocked(draft, { reservedDirectory: true });
  }

  // Templates dropped into the inbox (by the user or any agent) become user templates.
  async function absorbInbox() {
    return await absorbTemplateInbox({
      storeRoot: root,
      save: (template) => withMutationLock(() => saveUnlocked(template)),
    });
  }

  return {
    async list() {
      await absorbInbox();
      const users = await listUserTemplates(root);
      return [...BUILTIN_FACTORY_TEMPLATES, ...users];
    },
    async problems() {
      const inbox = await absorbInbox();
      const directories = await listTemplateDirectories(root);
      const problems = await Promise.all(
        directories.map((templateId) => inspectTemplateProblem(root, templateId)),
      );
      const rejected: FactoryTemplateProblem[] = inbox.problems.map((problem) => ({
        templateId: `${
          problem.file
            .replace(/^[0-9TZ-]+-/, "")
            .replace(/\.json$/i, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "inbox"
        }.v1`,
        displayName: problem.file,
        health: "incompatible",
        message: `Not imported from the template inbox: ${problem.reason}`,
        recoverableRevision: null,
      }));
      return [...problems, ...rejected]
        .filter((problem): problem is FactoryTemplateProblem => problem !== null)
        .sort((left, right) =>
          (left.displayName ?? left.templateId).localeCompare(
            right.displayName ?? right.templateId,
          ),
        );
    },
    async get(templateId) {
      return getTemplate(templateId);
    },
    async save(template) {
      return withMutationLock(() => saveUnlocked(template));
    },
    async clone(templateId, requestedName) {
      return withMutationLock(async () => {
        const source = await getTemplate(templateId);
        if (!source) {
          throw new FactoryTemplateStoreError(
            "template_not_found",
            `Factory template ${templateId} was not found.`,
          );
        }
        return await saveCopyUnlocked(source, requestedName);
      });
    },
    async saveAsCopy(template, requestedName) {
      return withMutationLock(async () => saveCopyUnlocked(template, requestedName));
    },
    async restoreAsCopy(templateId) {
      return withMutationLock(async () => {
        assertTemplateId(templateId);
        const problem = await inspectTemplateProblem(root, templateId);
        const source = await latestValidRevision(root, templateId);
        if (!problem || !source) {
          throw new FactoryTemplateStoreError(
            "template_not_recoverable",
            `Factory template ${templateId} has no verified revision to restore.`,
          );
        }
        const name = `${source.name} recovered`;
        const id = await reserveNextTemplateId(root, name);
        return saveUnlocked(
          {
            ...source,
            id,
            revision: 0,
            name,
            origin: {
              kind: "user",
              basedOn:
                source.origin.kind === "user" ? (source.origin.basedOn ?? source.id) : source.id,
            },
          },
          { reservedDirectory: true },
        );
      });
    },
    async delete(templateId) {
      return withMutationLock(async () => {
        assertTemplateId(templateId);
        if (builtinFactoryTemplate(templateId)) {
          throw new FactoryTemplateStoreError(
            "builtin_template_readonly",
            "Built-in templates cannot be deleted.",
          );
        }
        try {
          await access(templateDirectory(root, templateId));
        } catch (error) {
          if (!isNotFound(error)) throw error;
          throw new FactoryTemplateStoreError(
            "template_not_found",
            `Factory template ${templateId} was not found.`,
          );
        }
        await rm(templateDirectory(root, templateId), { recursive: true, force: false });
      });
    },
  };
}

export function templateDigest(template: FactoryTemplateV1): string {
  return createHash("sha256").update(canonicalJson(template)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function listUserTemplates(root: string): Promise<FactoryTemplateV1[]> {
  const entries = await listTemplateDirectories(root);
  const templates = await Promise.all(
    entries.map((templateId) => readUserTemplate(root, templateId)),
  );
  return templates
    .filter((template): template is FactoryTemplateV1 => template !== null)
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function listTemplateDirectories(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && FactoryTemplateV1Schema.shape.id.safeParse(entry.name).success,
    )
    .map((entry) => entry.name);
}

async function inspectTemplateProblem(
  root: string,
  templateId: string,
): Promise<FactoryTemplateProblem | null> {
  assertTemplateId(templateId);
  const draftPath = path.join(templateDirectory(root, templateId), "draft.json");
  let raw: string | null = null;
  let decoded: unknown = null;
  try {
    raw = await readFile(draftPath, "utf8");
    decoded = JSON.parse(raw);
  } catch (error) {
    if (!isNotFound(error) && !(error instanceof SyntaxError)) throw error;
    // A digest-verified revision can still be restored explicitly below.
  }
  const parsed = FactoryTemplateV1Schema.safeParse(decoded);
  if (parsed.success && parsed.data.origin.kind === "user" && parsed.data.id === templateId) {
    return null;
  }

  const revision = await latestValidRevision(root, templateId);
  const schemaVersion =
    decoded && typeof decoded === "object" && "schemaVersion" in decoded
      ? (decoded as { schemaVersion?: unknown }).schemaVersion
      : null;
  const incompatible = typeof schemaVersion === "number" && schemaVersion !== 1;
  const displayName = revision?.name ?? displayNameFromUnknown(decoded);
  return {
    templateId,
    displayName,
    health: incompatible ? "incompatible" : revision ? "recoverable" : "corrupt",
    message: incompatible
      ? `This template uses unsupported schema version ${String(schemaVersion)}.`
      : revision
        ? `The current draft cannot be read. Revision ${revision.revision} can be restored as a copy.`
        : raw === null
          ? "The template draft is missing or unreadable."
          : "The template draft is corrupt and has no verified revision.",
    recoverableRevision: revision?.revision ?? null,
  };
}

async function latestValidRevision(
  root: string,
  templateId: string,
): Promise<FactoryTemplateV1 | null> {
  assertTemplateId(templateId);
  const revisionRoot = path.join(templateDirectory(root, templateId), "revisions");
  let entries;
  try {
    entries = await readdir(revisionRoot, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map(async (entry) => {
        let raw: string;
        try {
          raw = await readFile(path.join(revisionRoot, entry.name), "utf8");
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
        try {
          const decoded: unknown = JSON.parse(raw);
          const parsed = FactoryTemplateV1Schema.safeParse(decoded);
          if (
            !parsed.success ||
            parsed.data.origin.kind !== "user" ||
            parsed.data.id !== templateId ||
            entry.name !== `${templateDigest(parsed.data)}.json`
          ) {
            return null;
          }
          return parsed.data;
        } catch {
          return null;
        }
      }),
  );
  return (
    candidates
      .filter((candidate): candidate is FactoryTemplateV1 => candidate !== null)
      .sort((left, right) => right.revision - left.revision)[0] ?? null
  );
}

function displayNameFromUnknown(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("name" in value)) return null;
  const name = (value as { name?: unknown }).name;
  return typeof name === "string" && name.trim().length > 0 ? name.trim() : null;
}

async function readUserTemplate(
  root: string,
  templateId: string,
): Promise<FactoryTemplateV1 | null> {
  assertTemplateId(templateId);
  let raw: string;
  try {
    raw = await readFile(path.join(templateDirectory(root, templateId), "draft.json"), "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = FactoryTemplateV1Schema.safeParse(decoded);
  return parsed.success && parsed.data.origin.kind === "user" && parsed.data.id === templateId
    ? parsed.data
    : null;
}

function templateDirectory(root: string, templateId: string): string {
  return path.join(root, templateId);
}

async function reserveNextTemplateId(root: string, name: string): Promise<string> {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "factory-template";
  await mkdir(root, { recursive: true });
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const id = `${slug}${suffix === 1 ? "" : `-${suffix}`}.v1`;
    try {
      await mkdir(templateDirectory(root, id));
      return id;
    } catch (error) {
      if (isAlreadyExists(error)) continue;
      throw error;
    }
  }
  throw new FactoryTemplateStoreError("template_id_exhausted", "Could not allocate a template id.");
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

async function reserveExactTemplateDirectory(root: string, templateId: string): Promise<void> {
  await mkdir(root, { recursive: true });
  try {
    await mkdir(templateDirectory(root, templateId));
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
    throw new FactoryTemplateStoreError(
      "template_recovery_required",
      `Template ${templateId} already has stored data. Restore or delete it before reusing this id.`,
    );
  }
}

function assertTemplateId(templateId: string): void {
  if (!VersionedIdSchema.safeParse(templateId).success) {
    throw new FactoryTemplateStoreError("invalid_template_id", "Template id is invalid.");
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "EEXIST"
  );
}
