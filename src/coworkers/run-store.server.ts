import { constants } from "node:fs";
import { open, mkdir, rename, rm, readdir, link, lstat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
  CoworkerRunIdSchema,
  CoworkerRunSchema,
  type CoworkerLaunch,
  type CoworkerRun,
} from "./run-contracts.shared";
import { CoworkerStoreError, coworkerStoreRoot } from "./store.server";

const MAX_RUN_BYTES = 4 * 1024 * 1024;
const mutations = new Map<string, Promise<unknown>>();
export function coworkerRunIdentity(input: CoworkerLaunch) {
  return `coworker_run_${createHash("sha256").update(`${input.originWorkspaceId}\0${input.requestId}`).digest("hex").slice(0, 32)}`;
}
export function coworkerLaunchFingerprint(input: CoworkerLaunch) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
export function missingFile(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Bounded, no-follow reads are also used for progress and document evidence. */
export async function readCoworkerFile(file: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new Error(`The file must be a regular file of at most ${maxBytes} bytes.`);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (read.bytesRead === 0) throw new Error("The file changed while being read.");
      offset += read.bytesRead;
    }
    const after = await handle.stat();
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    )
      throw new Error("The file changed while being read.");
    const current = await lstat(file);
    if (
      current.isSymbolicLink() ||
      current.dev !== after.dev ||
      current.ino !== after.ino ||
      current.size !== after.size ||
      current.mtimeMs !== after.mtimeMs ||
      current.ctimeMs !== after.ctimeMs
    )
      throw new Error("The file changed while being read.");
    return bytes;
  } finally {
    await handle.close();
  }
}
export class CoworkerRunStore {
  constructor(readonly root = path.join(coworkerStoreRoot(), "runs")) {}
  private file(id: string) {
    return path.join(this.root, `${CoworkerRunIdSchema.parse(id)}.json`);
  }
  private async mutation<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const file = this.file(id),
      previous = mutations.get(file) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(operation);
    mutations.set(file, work);
    try {
      return await work;
    } finally {
      if (mutations.get(file) === work) mutations.delete(file);
    }
  }
  async get(id: string): Promise<CoworkerRun | null> {
    try {
      return CoworkerRunSchema.parse(
        JSON.parse((await readCoworkerFile(this.file(id), MAX_RUN_BYTES)).toString("utf8")),
      );
    } catch (error) {
      if (missingFile(error)) return null;
      throw new CoworkerStoreError(
        "invalid_run",
        "The saved coworker run cannot be read. Its files have not been changed.",
      );
    }
  }
  async hasIntent(id: string, operation: "workspace" | "agent"): Promise<boolean> {
    try {
      await lstat(`${this.file(id)}.${operation}-intent`);
      return true;
    } catch (error) {
      if (missingFile(error)) return false;
      throw error;
    }
  }
  /** An exclusive filesystem claim survives a lost main-record write or plugin restart. */
  async claimIntent(id: string, operation: "workspace" | "agent"): Promise<boolean> {
    const file = `${this.file(id)}.${operation}-intent`,
      temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(this.root, { recursive: true });
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({
            version: 1,
            runId: id,
            operation,
            createdAt: new Date().toISOString(),
          }) + "\n",
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temporary, file);
        return true;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
        throw error;
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async create(run: CoworkerRun): Promise<{ run: CoworkerRun; created: boolean }> {
    return this.mutation(run.id, async () => {
      const existing = await this.get(run.id);
      if (existing) {
        if (existing.fingerprint !== run.fingerprint)
          throw new CoworkerStoreError(
            "request_conflict",
            "This launch request already belongs to a different task or selection.",
          );
        return { run: existing, created: false };
      }
      const valid = CoworkerRunSchema.parse(run);
      await mkdir(this.root, { recursive: true });
      const temporary = `${this.file(run.id)}.${randomUUID()}.tmp`;
      try {
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(this.encode(valid));
          await file.sync();
        } finally {
          await file.close();
        }
        try {
          await link(temporary, this.file(run.id));
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST")
            throw error;
          const winner = await this.get(run.id);
          if (!winner || winner.fingerprint !== run.fingerprint)
            throw new CoworkerStoreError(
              "request_conflict",
              "This launch request already belongs to a different task or selection.",
            );
          return { run: winner, created: false };
        }
      } finally {
        await rm(temporary, { force: true });
      }
      return { run: valid, created: true };
    });
  }
  private encode(run: CoworkerRun) {
    const data = JSON.stringify(CoworkerRunSchema.parse(run), null, 2) + "\n";
    if (Buffer.byteLength(data) > MAX_RUN_BYTES)
      throw new CoworkerStoreError(
        "run_limit",
        "The coworker run record exceeds the supported size.",
      );
    return data;
  }
  async update(id: string, revision: number, patch: Partial<CoworkerRun>): Promise<CoworkerRun> {
    return this.mutation(id, async () => {
      const current = await this.get(id);
      if (!current)
        throw new CoworkerStoreError(
          "unknown_run",
          "This coworker run is not recorded on this host.",
        );
      if (current.revision !== revision) return current;
      for (const key of [
        "schemaVersion",
        "id",
        "requestId",
        "fingerprint",
        "originWorkspaceId",
        "snapshot",
        "task",
        "model",
        "saveFolder",
        "directory",
        "sourceDirectory",
        "systemPrompt",
        "createdAt",
      ] as const) {
        if (key in patch && JSON.stringify(patch[key]) !== JSON.stringify(current[key]))
          throw new CoworkerStoreError(
            "immutable_run",
            "Captured launch settings cannot be changed on an existing run.",
          );
      }
      for (const key of ["agentId", "workspaceId", "rootIdentity"] as const) {
        if (
          current[key] !== null &&
          key in patch &&
          JSON.stringify(patch[key]) !== JSON.stringify(current[key])
        )
          throw new CoworkerStoreError(
            "run_owner_conflict",
            "An existing run cannot change its conversation or workspace owner.",
          );
      }
      if (
        (current.createIntent && patch.createIntent === false) ||
        (current.workspaceIntent && patch.workspaceIntent === false)
      )
        throw new CoworkerStoreError(
          "run_owner_conflict",
          "A recorded creation intent cannot be cleared on an existing run.",
        );
      const next = CoworkerRunSchema.parse({
        ...current,
        ...patch,
        id: current.id,
        revision: revision + 1,
        updatedAt: new Date().toISOString(),
      });
      const temporary = `${this.file(id)}.${randomUUID()}.tmp`;
      try {
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(this.encode(next));
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, this.file(id));
      } finally {
        await rm(temporary, { force: true });
      }
      return next;
    });
  }
  async list(workspaceId: string): Promise<CoworkerRun[]> {
    let files: string[];
    try {
      files = await readdir(this.root);
    } catch (error) {
      if (missingFile(error)) return [];
      throw error;
    }
    const result: CoworkerRun[] = [];
    for (const file of files) {
      if (!/^coworker_run_[a-f0-9]{32}\.json$/.test(file)) continue;
      const run = await this.get(file.slice(0, -5));
      if (run && (run.workspaceId === workspaceId || run.originWorkspaceId === workspaceId))
        result.push(run);
    }
    return result.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
}
