import { createServer, type Server } from "node:http";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { freePort } from "./free-port.server";
import { startPreviewApp, stopPreviewProcess } from "./start-preview.server";

const fixtureApp = path.join(fileURLToPath(new URL("../fixtures/working-app", import.meta.url)));
const processTreeFixture = path.join(
  fileURLToPath(new URL("../fixtures/preview-process-tree", import.meta.url)),
);
const children: Array<Awaited<ReturnType<typeof startPreviewApp>>["child"]> = [];
const descendantPids: number[] = [];
const directories: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  const ownedChildren = children.splice(0);
  await Promise.all(ownedChildren.map((child) => stopPreviewProcess(child)));
  for (const child of ownedChildren) {
    if (child.pid !== undefined) forceKill(child.pid);
  }
  for (const pid of descendantPids.splice(0)) {
    forceKill(pid);
  }
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await Promise.all(servers.splice(0).map((server) => closeServer(server)));
});

describe("start preview app", () => {
  test("leaves a crash-free app running at a preview URL", async () => {
    const port = await freePort();
    const started = await startPreviewApp({
      cwd: fixtureApp,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      timeoutMs: 8_000,
    });
    children.push(started.child);
    expect(started.httpStatus).toBe(200);
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("ok");
  });

  test("uses a root preview only after an inferred health path returns 404", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-preview-root-"));
    directories.push(cwd);
    await writeFile(
      path.join(cwd, "server.mjs"),
      `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8000);
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(404);
    response.end("missing");
    return;
  }
  response.writeHead(200);
  response.end("ready");
}).listen(port);
`,
    );
    const port = await freePort();
    const started = await startPreviewApp({
      cwd,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      fallbackReadyUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 8_000,
    });
    children.push(started.child);

    expect(started).toMatchObject({ httpStatus: 200, primaryPath: "/" });
  });

  test("does not accept a foreign primary response after the owned child exits", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-preview-foreign-ready-"));
    directories.push(cwd);
    await writeFile(path.join(cwd, "exit.mjs"), "process.exit(0);\n");
    const port = await freePort();
    const foreign = createServer((_request, response) => {
      setTimeout(() => {
        response.writeHead(200);
        response.end("foreign");
      }, 100);
    });
    await listenServer(foreign, port);
    servers.push(foreign);

    await expect(
      startPreviewApp({
        cwd,
        command: process.execPath,
        args: ["exit.mjs"],
        env: { PORT: String(port) },
        readyUrl: `http://127.0.0.1:${port}/health`,
        timeoutMs: 1_000,
      }),
    ).rejects.toMatchObject({
      code: "preview_failed",
      message: "Host check timed out. The app did not become ready in time.",
    });
    await expect(
      fetch(`http://127.0.0.1:${port}/health`).then((response) => response.text()),
    ).resolves.toBe("foreign");
  });

  test("stops a stubborn launcher and its preview-server descendant within the deadline", async () => {
    const port = await freePort();
    const started = await startPreviewApp({
      cwd: processTreeFixture,
      command: process.execPath,
      args: ["launcher.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 8_000,
    });
    children.push(started.child);

    const response = await fetch(`http://127.0.0.1:${port}/`);
    const processTree = (await response.json()) as { pid: number; parentPid: number };
    descendantPids.push(processTree.pid);
    expect(processTree.parentPid).toBe(started.child.pid);

    const outcome = await Promise.race([
      stopPreviewProcess(started.child, { gracefulTimeoutMs: 75, forceTimeoutMs: 500 }).then(
        () => "stopped" as const,
      ),
      sleep(2_000).then(() => "timed_out" as const),
    ]);

    expect(outcome).toBe("stopped");
    expect(await waitUntilStopped(started.child.pid ?? -1)).toBe(true);
    expect(await waitUntilStopped(processTree.pid)).toBe(true);
    expect(await probe(`http://127.0.0.1:${port}/`)).toBe(false);
  });

  test("reports an unconfirmed stop and permits a later retry", async () => {
    const kill = vi.fn((_signal?: NodeJS.Signals | number) => true);
    const child = {
      pid: 42,
      exitCode: null,
      signalCode: null,
      kill,
      unref: vi.fn(),
      stdin: null,
      stdout: null,
      stderr: null,
    } as unknown as ChildProcess;

    await expect(
      stopPreviewProcess(child, { gracefulTimeoutMs: 0, forceTimeoutMs: 0 }),
    ).rejects.toMatchObject({ code: "preview_stop_failed" });
    await expect(
      stopPreviewProcess(child, { gracefulTimeoutMs: 0, forceTimeoutMs: 0 }),
    ).rejects.toMatchObject({ code: "preview_stop_failed" });

    expect(kill.mock.calls.map(([signal]) => signal)).toEqual([
      "SIGTERM",
      "SIGKILL",
      "SIGTERM",
      "SIGKILL",
    ]);
  });
});

async function waitUntilStopped(pid: number): Promise<boolean> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (!isRunning(pid)) return true;
    await sleep(20);
  }
  return !isRunning(pid);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function forceKill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

async function probe(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(200) });
    return true;
  } catch {
    return false;
  }
}

async function listenServer(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
