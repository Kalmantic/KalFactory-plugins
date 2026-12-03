import { execFile } from "node:child_process";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const QUERY_OPTIONS = { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 };

interface DisposableRootProcess {
  pid: number;
  ppid: number | null;
  pgid: number | null;
  executable: string;
  cwd: string;
  listeners: string[];
}

/** Read-only evidence for this POSIX real-provider fixture; never grants kill authority. */
export async function collectDisposableRootProcesses(
  root: string,
): Promise<DisposableRootProcess[]> {
  if (typeof process.getuid !== "function") {
    throw new Error("The real-provider cleanup inventory requires POSIX process inspection.");
  }
  const canonicalRoot = await realpath(root);
  const [{ stdout: cwds }, { stdout: processes }] = await Promise.all([
    execFileAsync(
      "lsof",
      ["-a", "-u", String(process.getuid()), "-d", "cwd", "-F", "pcfn"],
      QUERY_OPTIONS,
    ),
    execFileAsync("ps", ["-axo", "pid=,ppid=,pgid=,comm="], QUERY_OPTIONS),
  ]);
  const identities = new Map<number, { ppid: number; pgid: number; executable: string }>();
  for (const line of processes.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (row) {
      identities.set(Number(row[1]), {
        ppid: Number(row[2]),
        pgid: Number(row[3]),
        executable: path.basename(row[4]),
      });
    }
  }
  const found = new Map<number, DisposableRootProcess>();
  let pid: number | null = null;
  let executable = "unknown";
  let isCwd = false;
  for (const line of cwds.split("\n")) {
    if (line.startsWith("p")) {
      pid = /^p[1-9]\d*$/.test(line) ? Number(line.slice(1)) : null;
      executable = "unknown";
      isCwd = false;
    } else if (line.startsWith("c")) {
      executable = path.basename(line.slice(1));
    } else if (line.startsWith("f")) {
      isCwd = line === "fcwd";
    } else if (line.startsWith("n") && pid !== null && isCwd) {
      const observed = line.slice(1);
      if (!path.isAbsolute(observed)) continue;
      const cwd = await realpath(observed).catch(() => null);
      // Missing unrelated cwds can race process exit. A missing cwd lexically
      // inside this retained root is uncertain and must not produce a pass.
      const candidate = cwd ?? observed;
      const relative = path.relative(canonicalRoot, candidate);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        continue;
      }
      if (!cwd) throw new Error("A disposable-root process cwd could not be verified.");
      const identity = identities.get(pid);
      found.set(pid, {
        pid,
        ppid: identity?.ppid ?? null,
        pgid: identity?.pgid ?? null,
        executable: identity?.executable ?? executable,
        cwd,
        listeners: [],
      });
    }
  }
  if (found.size === 0) return [];
  let listeners: string;
  try {
    ({ stdout: listeners } = await execFileAsync(
      "lsof",
      ["-nP", "-a", "-p", [...found.keys()].join(","), "-iTCP", "-sTCP:LISTEN", "-F", "pn"],
      QUERY_OPTIONS,
    ));
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === 1 &&
      "stdout" in error &&
      error.stdout === "" &&
      "stderr" in error &&
      error.stderr === ""
    ) {
      listeners = "";
    } else {
      throw error;
    }
  }
  pid = null;
  for (const line of listeners.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null) found.get(pid)?.listeners.push(line.slice(1));
  }
  return [...found.values()].sort((a, b) => a.pid - b.pid);
}

export async function requireNoDisposableRootProcesses(root: string): Promise<void> {
  const processes = await collectDisposableRootProcesses(root);
  if (processes.length === 0) return;
  // O_EXCL + O_CREAT also rejects symlinks, including a path created after the
  // inventory. Existing evidence and any symlink target must remain untouched.
  const evidence = await open(path.join(root, "owned-leftovers.private.json"), "wx", 0o600).catch(
    (cause: unknown) => {
      throw new Error("Disposable-root cleanup evidence could not be safely created.", { cause });
    },
  );
  try {
    await evidence.writeFile(`${JSON.stringify({ schemaVersion: 1, processes }, null, 2)}\n`);
    await evidence.sync();
  } finally {
    await evidence.close();
  }
  throw new Error("Disposable-root processes remained after cleanup; private inventory preserved.");
}
