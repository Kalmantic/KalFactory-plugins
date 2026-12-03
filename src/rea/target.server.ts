import assert from "node:assert/strict";
import { constants, type Stats } from "node:fs";
import { lstat, realpath, opendir, open, mkdir, chmod } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { RelativeDirectorySchema, REA_LIMITS, utf8Size } from "./contracts.shared";
import { ReaError } from "./errors.server";
import { Operations, type ClockPorts } from "./runtime.server";
import { snapshotFileListDigest } from "./runner-runtime/protocol.server.mjs";

export interface SourceHandle {
  stat(): Promise<Stats>;
  read(maximumBytes: number): Promise<Uint8Array>;
  close(): Promise<void>;
}
export interface SnapshotInput {
  workspaceId: string;
  workspaceRoot: string;
  relativeDirectory: string;
  /** Existing exclusive durable job root; never a caller-selected parent. */
  jobDirectory: string;
  originalEnd: number;
  workEnd: number;
}
export interface DirectorySnapshot {
  jobDirectory: string;
  inputDirectory: string;
  source: {
    workspaceId: string;
    label: string;
    snapshotDigest: string;
    fileCount: number;
    bytes: number;
  };
  files: { path: string; bytes: number; sha256: string }[];
}
export interface SnapshotScope {
  completion: Promise<DirectorySnapshot>;
  join(end: number): Promise<{ joined: boolean; pendingIO: number; openFD: number }>;
  receipt(): Readonly<{
    pendingIO: number;
    openFD: number;
    uncertain: boolean;
    cancelled: boolean;
  }>;
}
const reserved = new Set([
  ".git",
  ".openfactory",
  "node_modules",
  "credentials",
  "secrets",
  "keys",
  ".ssh",
  ".aws",
  ".azure",
  ".npmrc",
  ".netrc",
  ".git-credentials",
  "credentials.json",
  "client_secret.json",
  "id_rsa",
  "id_ed25519",
]);
function reservedName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    reserved.has(lower) ||
    lower === ".env" ||
    lower.startsWith(".env.") ||
    /\.(?:pem|key|p12|pfx|crt|cer|keystore)$/u.test(lower)
  );
}
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const metadata = (value: Stats) => ({
  dev: value.dev,
  ino: value.ino,
  size: value.size,
  uid: value.uid,
  mode: value.mode,
  nlink: value.nlink,
  mtimeMs: value.mtimeMs,
  ctimeMs: value.ctimeMs,
  directory: value.isDirectory(),
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Entry = ReturnType<typeof metadata> & { relativePath: string };

/** Synchronous ownership exists before source IO. Failed or timed-out captures
 * retain their originals and exact job; this module never deletes uncertain work. */
export function createDirectorySnapshot(
  input: SnapshotInput,
  clock: ClockPorts,
  cancelled: () => boolean,
  ports: { openSource?(file: string): Promise<SourceHandle> } = {},
): SnapshotScope {
  const io = new Operations();
  const handles = new Set<SourceHandle>();
  const writeHandles = new Set<Awaited<ReturnType<typeof open>>>();
  const iterators = new Set<Awaited<ReturnType<typeof opendir>>>();
  const closeStarted = new WeakSet<object>();
  let cancellationObserved = false;
  let stopped = false;
  let jobIdentity: ReturnType<typeof metadata> | null = null;
  const destinationDirectories = new Map<string, ReturnType<typeof metadata>>();
  const fence = (cleanup = false) => {
    assert(clock.now() < (cleanup ? input.originalEnd : input.workEnd));
    if (!cleanup && (stopped || cancelled())) {
      cancellationObserved = true;
      throw new ReaError("closed");
    }
  };
  function invoke<T>(call: () => Promise<T>, cleanup = false): Promise<T> {
    fence(cleanup);
    const original = io.invoke(clock, cleanup ? input.originalEnd : input.workEnd, call);
    return io
      .bounded(clock, original, cleanup ? input.originalEnd : input.workEnd)
      .then((value) => {
        fence(cleanup);
        return value;
      });
  }
  async function closeOwned(
    owned: SourceHandle | Awaited<ReturnType<typeof opendir>> | Awaited<ReturnType<typeof open>>,
  ): Promise<void> {
    if (closeStarted.has(owned)) return;
    closeStarted.add(owned);
    try {
      await invoke(() => owned.close(), true);
      handles.delete(owned as SourceHandle);
      writeHandles.delete(owned as Awaited<ReturnType<typeof open>>);
      iterators.delete(owned as Awaited<ReturnType<typeof opendir>>);
    } catch (error) {
      io.uncertain = true;
      throw error;
    }
  }
  async function canonical(directory: string): Promise<void> {
    assert(path.isAbsolute(directory) && path.normalize(directory) === directory);
    let current = path.parse(directory).root;
    for (const name of directory.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, name);
      const observed = await invoke(() => lstat(current));
      if (observed.isSymbolicLink() || !observed.isDirectory())
        throw new ReaError("invalid_target");
    }
    if ((await invoke(() => realpath(directory))) !== directory)
      throw new ReaError("invalid_target");
  }
  async function jobGuard(directory: string): Promise<void> {
    assert(directory === input.jobDirectory || directory.startsWith(input.jobDirectory + path.sep));
    await canonical(directory);
    let current = input.jobDirectory;
    const directories = [current];
    for (const name of path
      .relative(input.jobDirectory, directory)
      .split(path.sep)
      .filter(Boolean)) {
      current = path.join(current, name);
      directories.push(current);
    }
    for (const target of directories) {
      const expected =
        target === input.jobDirectory ? jobIdentity : destinationDirectories.get(target);
      const observed = await invoke(() => lstat(target));
      assert(
        expected &&
          observed.isDirectory() &&
          !observed.isSymbolicLink() &&
          observed.dev === expected.dev &&
          observed.ino === expected.ino &&
          observed.uid === expected.uid &&
          observed.mode === expected.mode,
      );
    }
    fence();
  }
  async function createDestination(directory: string): Promise<void> {
    await jobGuard(path.dirname(directory));
    await invoke(() => mkdir(directory, { mode: 0o700 }));
    const observed = await invoke(() => lstat(directory));
    assert(
      observed.isDirectory() &&
        !observed.isSymbolicLink() &&
        observed.uid === process.getuid!() &&
        (observed.mode & 0o777) === 0o700,
    );
    destinationDirectories.set(directory, metadata(observed));
    await jobGuard(directory);
  }
  async function sealDestination(directory: string): Promise<void> {
    await jobGuard(directory);
    await invoke(() => chmod(directory, 0o500));
    const expected = destinationDirectories.get(directory)!;
    destinationDirectories.set(directory, { ...expected, mode: (expected.mode & ~0o777) | 0o500 });
    await jobGuard(directory);
  }
  async function openSource(file: string): Promise<SourceHandle> {
    if (ports.openSource) return ports.openSource(file);
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    return {
      stat: () => fd.stat(),
      close: () => fd.close(),
      async read(maximumBytes) {
        const buffer = Buffer.alloc(maximumBytes);
        let count = 0;
        while (count < maximumBytes) {
          const row = await fd.read(buffer, count, maximumBytes - count, count);
          if (!row.bytesRead) break;
          count += row.bytesRead;
        }
        return buffer.subarray(0, count);
      },
    };
  }
  async function writeOwned(file: string, bytes: Uint8Array): Promise<void> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      await jobGuard(path.dirname(file));
      fence();
      const acquired = io.track(
        open(
          file,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o400,
        ).then((value) => {
          handle = value;
          writeHandles.add(value);
          return value;
        }),
      );
      handle = await io.bounded(clock, acquired, input.workEnd);
      fence();
      await invoke(() => handle!.writeFile(bytes));
      await invoke(() => handle!.sync());
    } finally {
      if (handle) await closeOwned(handle);
    }
  }
  async function capture(): Promise<DirectorySnapshot> {
    fence();
    if (
      !RelativeDirectorySchema.safeParse(input.relativeDirectory).success ||
      input.relativeDirectory.split("/").some(reservedName)
    )
      throw new ReaError("invalid_target");
    assert(input.originalEnd - input.workEnd === 10000 && input.originalEnd - clock.now() <= 90000);
    await canonical(input.workspaceRoot);
    await canonical(input.jobDirectory);
    const jobStat = await invoke(() => lstat(input.jobDirectory));
    jobIdentity = metadata(jobStat);
    assert(jobStat.uid === process.getuid!() && (jobStat.mode & 0o777) === 0o700);
    const root = path.join(input.workspaceRoot, input.relativeDirectory);
    assert(
      input.jobDirectory !== input.workspaceRoot &&
        !input.jobDirectory.startsWith(input.workspaceRoot + path.sep),
    );
    assert(root !== input.jobDirectory && !root.startsWith(input.jobDirectory + path.sep));
    await canonical(root);
    async function inventory(): Promise<Entry[]> {
      const rows: Entry[] = [];
      let files = 0,
        bytes = 0;
      async function visit(directory: string, depth: number): Promise<void> {
        if (depth > REA_LIMITS.depth) throw new ReaError("resource_limit");
        await canonical(directory);
        const before = await invoke(() => lstat(directory));
        let iterator: Awaited<ReturnType<typeof opendir>> | null = null;
        try {
          // Registration happens in the retained original, even after a wait view expires.
          const acquired = io.track(
            opendir(directory).then((value) => {
              iterator = value;
              iterators.add(value);
              return value;
            }),
          );
          iterator = await io.bounded(clock, acquired, input.workEnd);
          fence();
          for (;;) {
            const item = await invoke(() => iterator!.read());
            if (item === null) break;
            if (rows.length >= REA_LIMITS.entries || reservedName(item.name))
              throw new ReaError(
                rows.length >= REA_LIMITS.entries ? "resource_limit" : "invalid_target",
              );
            const file = path.join(directory, item.name),
              relativePath = path.relative(root, file).split(path.sep).join("/");
            if (
              !RelativeDirectorySchema.safeParse(relativePath).success ||
              utf8Size(relativePath) > REA_LIMITS.pathBytes
            )
              throw new ReaError("invalid_target");
            const observed = await invoke(() => lstat(file));
            if (observed.isSymbolicLink() || (!observed.isFile() && !observed.isDirectory()))
              throw new ReaError("invalid_target");
            rows.push({ relativePath, ...metadata(observed) });
            if (observed.isDirectory()) await visit(file, depth + 1);
            else {
              files++;
              bytes += observed.size;
              if (
                !Number.isSafeInteger(observed.size) ||
                observed.size < 0 ||
                files > REA_LIMITS.files ||
                observed.size > REA_LIMITS.fileBytes ||
                bytes > REA_LIMITS.totalBytes
              )
                throw new ReaError("resource_limit");
            }
          }
        } finally {
          if (iterator) {
            const owned = iterator;
            await closeOwned(owned);
          }
        }
        const after = await invoke(() => lstat(directory));
        if (!same(metadata(before), metadata(after))) throw new ReaError("source_changed");
        await canonical(directory);
      }
      await visit(root, 1);
      return rows.sort((a, b) =>
        Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath)),
      );
    }
    async function read(entry: Entry): Promise<Buffer> {
      await canonical(path.dirname(path.join(root, entry.relativePath)));
      let handle: SourceHandle | null = null;
      try {
        const acquired = io.track(
          openSource(path.join(root, entry.relativePath)).then((value) => {
            handle = value;
            handles.add(value);
            return value;
          }),
        );
        handle = await io.bounded(clock, acquired, input.workEnd);
        fence();
        const before = await invoke(() => handle!.stat());
        const expected = { ...entry };
        delete (expected as Partial<Entry>).relativePath;
        if (!before.isFile() || !same(expected, metadata(before)))
          throw new ReaError("source_changed");
        const data = await invoke(() => handle!.read(REA_LIMITS.fileBytes + 1));
        const after = await invoke(() => handle!.stat()),
          current = await invoke(() => lstat(path.join(root, entry.relativePath)));
        if (
          data.byteLength !== entry.size ||
          data.byteLength > REA_LIMITS.fileBytes ||
          !same(expected, metadata(after)) ||
          !same(expected, metadata(current)) ||
          current.isSymbolicLink()
        )
          throw new ReaError("source_changed");
        await canonical(path.dirname(path.join(root, entry.relativePath)));
        return Buffer.from(data);
      } finally {
        if (handle) {
          const owned = handle;
          await closeOwned(owned);
        }
      }
    }
    const initial = await inventory();
    const inputDirectory = path.join(input.jobDirectory, "snapshot");
    await jobGuard(input.jobDirectory);
    await createDestination(inputDirectory);
    const files: DirectorySnapshot["files"] = [];
    for (const entry of initial) {
      fence();
      const destination = path.join(inputDirectory, entry.relativePath);
      await jobGuard(path.dirname(destination));
      if (entry.directory) await createDestination(destination);
      else {
        const data = await read(entry);
        await writeOwned(destination, data);
        files.push({ path: entry.relativePath, bytes: data.length, sha256: hash(data) });
      }
    }
    const final = await inventory();
    if (!same(initial, final)) throw new ReaError("source_changed");
    for (const entry of final)
      if (
        !entry.directory &&
        hash(await read(entry)) !== files.find((file) => file.path === entry.relativePath)?.sha256
      )
        throw new ReaError("source_changed");
    for (const entry of [...initial].reverse())
      if (entry.directory) await sealDestination(path.join(inputDirectory, entry.relativePath));
    await sealDestination(inputDirectory);
    const snapshotDigest = snapshotFileListDigest(files);
    await jobGuard(input.jobDirectory);
    await writeOwned(
      path.join(input.jobDirectory, "snapshot-manifest.json"),
      Buffer.from(JSON.stringify(files)),
    );
    fence();
    return {
      jobDirectory: input.jobDirectory,
      inputDirectory,
      files,
      source: {
        workspaceId: input.workspaceId,
        label: input.relativeDirectory,
        snapshotDigest,
        fileCount: files.length,
        bytes: files.reduce((sum, row) => sum + row.bytes, 0),
      },
    };
  }
  const completion = io.track(
    Promise.resolve()
      .then(capture)
      .catch((error: unknown) => {
        if (error instanceof ReaError || io.uncertain) throw error;
        throw new ReaError("invalid_target");
      }),
  );
  void completion.catch(() => undefined);
  return Object.freeze({
    completion,
    async join(end: number) {
      stopped = true;
      const limit = Math.min(end, input.originalEnd);
      try {
        for (;;) {
          assert(clock.now() < limit);
          const batch = [...io.pending];
          if (batch.length) {
            await clock.wait(Promise.allSettled(batch), limit);
            continue;
          }
          const unclosed = [...handles, ...iterators, ...writeHandles].filter(
            (owned) => !closeStarted.has(owned),
          );
          if (unclosed.length) {
            await clock.wait(Promise.allSettled(unclosed.map(closeOwned)), limit);
            continue;
          }
          assert(clock.now() < limit);
          return {
            joined:
              !io.uncertain &&
              handles.size === 0 &&
              iterators.size === 0 &&
              writeHandles.size === 0,
            pendingIO: 0,
            openFD: handles.size + iterators.size + writeHandles.size,
          };
        }
      } catch {
        io.uncertain = true;
        return {
          joined: false,
          pendingIO: io.pending.size,
          openFD: handles.size + iterators.size + writeHandles.size,
        };
      }
    },
    receipt: () =>
      Object.freeze({
        pendingIO: io.pending.size,
        openFD: handles.size + iterators.size + writeHandles.size,
        uncertain: io.uncertain,
        cancelled: cancellationObserved,
      }),
  });
}
