import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  collectDisposableRootProcesses,
  requireNoDisposableRootProcesses,
} from "./public-plugin-process-inventory.fixture";

async function listener(cwd: string): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      'require("node:net").createServer().listen(0,"127.0.0.1",function(){console.log(this.address().port)})',
    ],
    { cwd, stdio: ["pipe", "pipe", "pipe"] },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      once(child.stdout, "data"),
      once(child, "error").then(([error]) => Promise.reject(error)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Fixture listener did not become ready")), 3_000);
      }),
    ]);
  } catch (error) {
    await stop(child);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return child;
}

async function stop(child: ChildProcessWithoutNullStreams | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
}

test.skipIf(process.platform === "win32")(
  "cleanup evidence detects the exact disposable-root listener without touching a sibling",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-public-inventory-"));
    const siblingRoot = await mkdtemp(path.join(tmpdir(), "factory-public-inventory-sibling-"));
    let owned: ChildProcessWithoutNullStreams | undefined;
    let sibling: ChildProcessWithoutNullStreams | undefined;
    try {
      owned = await listener(root);
      sibling = await listener(siblingRoot);
      const processes = await collectDisposableRootProcesses(root);
      expect(processes).toEqual([
        expect.objectContaining({
          pid: owned.pid,
          ppid: process.pid,
          executable: path.basename(process.execPath),
          listeners: [expect.stringMatching(/^127\.0\.0\.1:\d+$/)],
        }),
      ]);
      await expect(requireNoDisposableRootProcesses(root)).rejects.toThrow(
        "Disposable-root processes remained",
      );
      const evidence = path.join(root, "owned-leftovers.private.json");
      expect((await stat(evidence)).mode & 0o777).toBe(0o600);
      const recorded = JSON.parse(await readFile(evidence, "utf8"));
      expect(recorded.processes.map((entry: { pid: number }) => entry.pid)).toEqual([owned.pid]);
      expect(sibling.exitCode).toBeNull();
      expect(sibling.signalCode).toBeNull();
      process.kill(sibling.pid!, 0);
      await stop(owned);
      await expect(collectDisposableRootProcesses(root)).resolves.toEqual([]);
      await expect(requireNoDisposableRootProcesses(root)).resolves.toBeUndefined();
      process.kill(sibling.pid!, 0);
    } finally {
      await Promise.all([stop(owned), stop(sibling)]);
      await Promise.all([
        rm(root, { recursive: true, force: true }),
        rm(siblingRoot, { recursive: true, force: true }),
      ]);
    }
  },
  20_000,
);

test.skipIf(process.platform === "win32").each(["regular file", "symlink"] as const)(
  "cleanup evidence never overwrites a preexisting %s",
  async (kind) => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-public-inventory-existing-"));
    const targetRoot = await mkdtemp(path.join(tmpdir(), "factory-public-inventory-target-"));
    let owned: ChildProcessWithoutNullStreams | undefined;
    const evidence = path.join(root, "owned-leftovers.private.json");
    const target = kind === "symlink" ? path.join(targetRoot, "untouched.txt") : evidence;
    try {
      await writeFile(target, "original evidence must remain untouched\n", { mode: 0o644 });
      const originalMode = (await stat(target)).mode & 0o777;
      if (kind === "symlink") await symlink(target, evidence);
      owned = await listener(root);
      await expect(requireNoDisposableRootProcesses(root)).rejects.toThrow(
        "cleanup evidence could not be safely created",
      );
      expect(await readFile(target, "utf8")).toBe("original evidence must remain untouched\n");
      expect((await stat(target)).mode & 0o777).toBe(originalMode);
      expect((await lstat(evidence)).isSymbolicLink()).toBe(kind === "symlink");
      expect(owned.exitCode).toBeNull();
      process.kill(owned.pid!, 0);
    } finally {
      await stop(owned);
      await Promise.all([
        rm(root, { recursive: true, force: true }),
        rm(targetRoot, { recursive: true, force: true }),
      ]);
    }
  },
  20_000,
);
