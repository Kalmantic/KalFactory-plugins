import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ZodError } from "zod";
import { factoryTemplateStoreRoot } from "../templates/store.server";
import { loadRolePromptConfiguration } from "../role-prompts/store.server";
import { defaultCoworkerLibrary } from "./defaults.shared";
import {
  CoworkerConfigurationSchema,
  CoworkerLibrarySchema,
  CoworkerSaveSchema,
  type CoworkerAsset,
  type CoworkerConfiguration,
  type CoworkerDraft,
  type CoworkerLibrary,
  type CoworkerSave,
  type CoworkerSnapshot,
} from "./contracts.shared";

const MAX_LIBRARY_BYTES = 8 * 1024 * 1024;
export const MAX_COWORKER_ASSET_BYTES = 8 * 1024 * 1024;
const mutations = new Map<string, Promise<void>>();

export class CoworkerStoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "CoworkerStoreError";
  }
}

export function coworkerStoreRoot(): string {
  return path.join(path.dirname(factoryTemplateStoreRoot()), "coworkers");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function requireText(value: string, field: string): void {
  if (!value.trim())
    throw new CoworkerStoreError("invalid_configuration", `${field} is required.`, field);
}

function absoluteFolder(folder: string): string {
  const trimmed = folder.trim();
  if (!path.isAbsolute(trimmed))
    throw new CoworkerStoreError(
      "invalid_configuration",
      "Choose an absolute save folder on this host.",
      "saveFolder",
    );
  return path.resolve(trimmed);
}

function validFilename(filename: string): boolean {
  return (
    filename.length > 0 &&
    filename.length <= 240 &&
    filename !== "." &&
    filename !== ".." &&
    !filename.includes("/") &&
    !filename.includes("\\") &&
    Array.from(filename).every((character) => character.charCodeAt(0) >= 32)
  );
}

function invalidInput(error: ZodError): CoworkerStoreError {
  const issue = error.issues[0];
  const field = issue?.path
    .map(String)
    .join(".")
    .replace(/^coworker\./, "");
  return new CoworkerStoreError(
    "invalid_configuration",
    issue?.message ?? "Invalid coworker configuration.",
    field,
  );
}

function validateCoworker(coworker: CoworkerConfiguration): CoworkerConfiguration {
  const parsed = CoworkerConfigurationSchema.safeParse(coworker);
  if (!parsed.success) throw invalidInput(parsed.error);
  const valid = parsed.data;
  for (const field of ["name", "role", "instructions"] as const) requireText(valid[field], field);
  if (valid.model !== null) requireText(valid.model, "model");
  absoluteFolder(valid.saveFolder);
  if (
    new Set(valid.references.map((reference) => `${reference.kind}:${reference.assetId}`)).size !==
    valid.references.length
  )
    throw new CoworkerStoreError(
      "invalid_configuration",
      "The same reference or template is listed more than once.",
      "references",
    );
  const steps = new Set<string>();
  for (const step of valid.checklist) {
    requireText(step.text, `checklist.${step.id}`);
    if (steps.has(step.id))
      throw new CoworkerStoreError(
        "invalid_configuration",
        "Checklist step IDs must be unique.",
        "checklist",
      );
    steps.add(step.id);
  }
  const documents = new Set<string>();
  const documentIds = new Set<string>();
  const extensions = { markdown: ".md", word: ".docx", pdf: ".pdf" } as const;
  for (const document of valid.deliverables) {
    requireText(document.title, `deliverables.${document.id}.title`);
    const filename = document.filename.normalize("NFKC").toLowerCase();
    if (
      !validFilename(document.filename) ||
      !document.filename.toLowerCase().endsWith(extensions[document.format])
    )
      throw new CoworkerStoreError(
        "invalid_configuration",
        "Use a filename matching the selected document format.",
        `deliverables.${document.id}.filename`,
      );
    if (documents.has(filename) || documentIds.has(document.id))
      throw new CoworkerStoreError(
        "invalid_configuration",
        "Deliverables need unique IDs and filenames.",
        "deliverables",
      );
    documents.add(filename);
    documentIds.add(document.id);
  }
  return valid;
}

function validateLibrary(value: unknown): CoworkerLibrary {
  const library = CoworkerLibrarySchema.parse(value);
  for (const coworker of library.coworkers) validateCoworker(coworker);
  if (
    new Set(library.coworkers.map((entry) => entry.id)).size !== library.coworkers.length ||
    new Set(library.assets.map((entry) => entry.id)).size !== library.assets.length
  )
    throw new CoworkerStoreError("invalid_library", "AI CoWorker settings contain duplicate IDs.");
  return library;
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

export class CoworkerStore {
  readonly file: string;
  constructor(
    readonly root = coworkerStoreRoot(),
    readonly defaultSaveFolder = path.join(homedir(), "Documents", "AI CoWorkers"),
  ) {
    this.file = path.join(root, "library.json");
  }

  async load(): Promise<CoworkerLibrary> {
    let body: string;
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_LIBRARY_BYTES)
        throw new CoworkerStoreError(
          "invalid_library",
          "AI CoWorker settings must be a regular file within the supported size.",
        );
      body = await readFile(this.file, "utf8");
    } catch (error) {
      if (!isMissing(error)) throw error;
      const roles = await loadRolePromptConfiguration(
        path.join(path.dirname(this.root), "role-prompts.json"),
      );
      return validateLibrary(defaultCoworkerLibrary(roles, this.defaultSaveFolder));
    }
    try {
      return validateLibrary(JSON.parse(body));
    } catch (error) {
      if (error instanceof CoworkerStoreError) throw error;
      throw new CoworkerStoreError(
        "invalid_library",
        "AI CoWorker settings are damaged. The saved file has not been changed.",
      );
    }
  }

  private async persist(library: CoworkerLibrary): Promise<CoworkerLibrary> {
    const valid = validateLibrary(library);
    const body = `${JSON.stringify(valid, null, 2)}\n`;
    if (Buffer.byteLength(body) > MAX_LIBRARY_BYTES)
      throw new CoworkerStoreError(
        "library_limit",
        "AI CoWorker settings exceed the supported size.",
      );
    await mkdir(this.root, { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
    return valid;
  }

  private assertRevision(library: CoworkerLibrary, expectedRevision: number): void {
    if (library.revision !== expectedRevision)
      throw new CoworkerStoreError(
        "stale_revision",
        "AI CoWorkers changed elsewhere. Reload before saving; keep your edits.",
      );
  }

  private saveDraft(library: CoworkerLibrary, draft: CoworkerDraft): CoworkerLibrary {
    if (draft.id && !library.coworkers.some((coworker) => coworker.id === draft.id))
      throw new CoworkerStoreError("unknown_coworker", "That coworker no longer exists.");
    const coworker = validateCoworker({
      ...draft,
      id: draft.id ?? `coworker_${randomUUID()}`,
      name: draft.name.trim(),
      role: draft.role.trim(),
      saveFolder: absoluteFolder(draft.saveFolder),
    });
    for (const reference of coworker.references) {
      if (!library.assets.some((asset) => asset.id === reference.assetId))
        throw new CoworkerStoreError(
          "unknown_asset",
          "A reference or template is unavailable. Restore it or remove it before saving.",
          "references",
        );
    }
    const index = library.coworkers.findIndex((entry) => entry.id === coworker.id);
    const coworkers = [...library.coworkers];
    if (index === -1) coworkers.push(coworker);
    else coworkers[index] = coworker;
    return { ...library, revision: library.revision + 1, coworkers };
  }

  async save(input: CoworkerSave): Promise<CoworkerLibrary> {
    const parsed = CoworkerSaveSchema.safeParse(input);
    if (!parsed.success) throw invalidInput(parsed.error);
    const request = parsed.data;
    return withMutation(this.file, async () => {
      const library = await this.load();
      this.assertRevision(library, request.expectedRevision);
      return this.persist(this.saveDraft(library, request.coworker));
    });
  }

  async duplicate(id: string, expectedRevision: number, name?: string): Promise<CoworkerLibrary> {
    return withMutation(this.file, async () => {
      const library = await this.load();
      this.assertRevision(library, expectedRevision);
      const original = library.coworkers.find((coworker) => coworker.id === id);
      if (!original)
        throw new CoworkerStoreError("unknown_coworker", "That coworker no longer exists.");
      const { id: _id, ...draft } = structuredClone(original);
      return this.persist(
        this.saveDraft(library, { ...draft, name: name ?? `${original.name} copy` }),
      );
    });
  }

  async capture(id: string): Promise<CoworkerSnapshot> {
    const library = await this.load();
    const configuration = library.coworkers.find((coworker) => coworker.id === id);
    if (!configuration)
      throw new CoworkerStoreError("unknown_coworker", "That coworker no longer exists.");
    const assets = configuration.references.map(({ assetId }) => {
      const asset = library.assets.find((entry) => entry.id === assetId);
      if (!asset)
        throw new CoworkerStoreError("unknown_asset", "A configured reference is unavailable.");
      return asset;
    });
    return structuredClone({ sourceRevision: library.revision, configuration, assets });
  }

  async addAsset(input: {
    expectedRevision: number;
    saveFolder: string;
    originalName: string;
    kind: "reference" | "template";
    bytes: Uint8Array;
  }): Promise<{ asset: CoworkerAsset; library: CoworkerLibrary }> {
    if (!validFilename(input.originalName) || input.bytes.byteLength > MAX_COWORKER_ASSET_BYTES)
      throw new CoworkerStoreError(
        "invalid_asset",
        "Choose a filename without path separators and a file of at most 8 MiB.",
      );
    const saveFolder = absoluteFolder(input.saveFolder);
    return withMutation(this.file, async () => {
      const library = await this.load();
      this.assertRevision(library, input.expectedRevision);
      const id = `asset_${randomUUID()}`;
      const parent = path.join(
        saveFolder,
        ".ai-coworker-assets",
        input.kind === "template" ? "Templates" : "Inputs",
      );
      await mkdir(parent, { recursive: true });
      const directory = path.join(parent, id);
      await mkdir(directory);
      const bytes = Buffer.from(input.bytes);
      const asset: CoworkerAsset = {
        id,
        originalName: input.originalName,
        filePath: path.join(directory, input.originalName),
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      try {
        await writeFile(asset.filePath, bytes, { flag: "wx", mode: 0o600 });
        const next = await this.persist({
          ...library,
          revision: library.revision + 1,
          assets: [...library.assets, asset],
        });
        return { asset, library: next };
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      }
    });
  }

  async readAsset(id: string): Promise<Uint8Array> {
    const library = await this.load();
    const asset = library.assets.find((entry) => entry.id === id);
    if (!asset)
      throw new CoworkerStoreError("unknown_asset", "That reference or template is not recorded.");
    try {
      const info = await lstat(asset.filePath);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size !== asset.sizeBytes ||
        info.size > MAX_COWORKER_ASSET_BYTES
      )
        throw new CoworkerStoreError(
          "asset_changed",
          "The original reference or template has changed. Upload it again before using it.",
        );
      const bytes = await readFile(asset.filePath);
      if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256)
        throw new CoworkerStoreError(
          "asset_changed",
          "The original reference or template has changed. Upload it again before using it.",
        );
      return bytes;
    } catch (error) {
      if (isMissing(error))
        throw new CoworkerStoreError(
          "asset_missing",
          "The original reference or template is missing from this host.",
        );
      throw error;
    }
  }
}
