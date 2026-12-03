import { execFile, spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  createFactoryRuntime,
  type FactoryRuntime,
  type FactoryRuntimeOptions,
} from "./factory-runtime.server";
import {
  PreviewError,
  startPreviewApp,
  stopPreviewProcess,
  type StartedPreview,
} from "./execution/start-preview.server";
import { freePort } from "./execution/free-port.server";
import { loadFloorOverlay, writeFloorOverlay } from "./projections/floor-overlay-io.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const runtimes: FactoryRuntime[] = [];
const servers: Server[] = [];
const extraChildren: ChildProcess[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  await Promise.all(
    extraChildren.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
          }
          child.once("exit", () => resolve());
          child.kill("SIGTERM");
        }),
    ),
  );
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await Promise.all(servers.splice(0).map((server) => closeServer(server)));
});

describe("Factory runtime preview lifecycle", () => {
  test("clears the persisted URL when the preview exits unexpectedly", async () => {
    const cwd = await gitRepo({ exitAfterReady: true });
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd);

    const running = await runtime.run({ cwd, factoryId: started.factoryId });
    expect(running.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    await waitForPreviewUrl(cwd, started.factoryId, null);
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: null,
      previewPort: expect.any(Number),
    });
    await expect(runtime.run({ cwd, factoryId: started.factoryId })).resolves.toMatchObject({
      previewUrl: running.previewUrl,
    });
  }, 10_000);

  test("reuses one Factory origin across replacement and runtime restart", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd);

    const first = await runtime.run({ cwd, factoryId: started.factoryId });
    const replacement = await runtime.run({ cwd, factoryId: started.factoryId });
    expect(replacement.previewUrl).toBe(first.previewUrl);

    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: replacement.previewUrl,
    });

    await runtime.shutdown();
    runtimes.splice(runtimes.indexOf(runtime), 1);
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: null,
      previewPort: Number(new URL(first.previewUrl ?? "").port),
    });

    const reopened = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    runtimes.push(reopened);
    await expect(reopened.run({ cwd, factoryId: started.factoryId })).resolves.toMatchObject({
      previewUrl: first.previewUrl,
    });
  }, 10_000);

  test("stops only the owned preview, persists the user stop, and clears it on explicit run", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_stop";
    const runtime = runtimeForWorkspace(cwd);
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);

    const running = await runtime.run({ cwd, workspaceId, factoryId: started.factoryId });
    expect(running.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toEqual({
      factoryId: started.factoryId,
      previewUrl: null,
      previewAutoStartSuppressed: true,
    });
    await expect(
      runtime.snapshot({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toMatchObject({
      previewUrl: null,
      previewAutoStartSuppressed: true,
    });

    const resumed = await runtime.run({ cwd, workspaceId, factoryId: started.factoryId });
    expect(resumed).toMatchObject({
      previewUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/$/),
      previewAutoStartSuppressed: false,
    });
    expect(resumed.previewUrl).toBe(running.previewUrl);
  }, 10_000);

  test("keeps the preferred Factory port when another local app occupies it", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_port_conflict";
    const port = await freePort();
    const foreign = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("foreign preview");
    });
    await listenServer(foreign, port);
    servers.push(foreign);

    const launches: unknown[] = [];
    const stopped: ChildProcess[] = [];
    const runtime = runtimeForWorkspace(cwd, {
      startPreviewApp: async (input) => {
        launches.push(input);
        throw new Error("A conflicting port must not start a replacement preview.");
      },
      stopPreviewProcess: async (child) => {
        stopped.push(child);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);
    const persisted = await loadFloorOverlay(cwd, started.factoryId);
    await writeFloorOverlay(
      cwd,
      { ...persisted, factoryId: started.factoryId, previewPort: port, previewUrl: null },
      started.factoryId,
    );

    await expect(
      runtime.run({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toMatchObject({
      code: "preview_port_conflict",
      message: `Port ${port} for this Factory is in use. Stop the other local app and retry; Factory did not stop it or choose a different origin.`,
    });
    expect(launches).toEqual([]);
    expect(stopped).toEqual([]);
    await expect(
      fetch(`http://127.0.0.1:${port}/`).then((response) => response.text()),
    ).resolves.toBe("foreign preview");
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: null,
      previewPort: port,
    });
  });

  test("Stop Factory clears the preview URL but retains its preferred port", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd);
    const running = await runtime.run({ cwd, factoryId: started.factoryId });
    const previewPort = Number(new URL(running.previewUrl ?? "").port);

    await expect(
      runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `archive_preview_${started.factoryId}`,
          expectedRevision: running.revision,
          kind: "archive",
        },
      }),
    ).resolves.toMatchObject({ status: "archived", previewUrl: null });
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: null,
      previewPort,
    });
  }, 10_000);

  test("keeps a preview visible after a failed stop so the user can retry", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_retry";
    let rejectStop = true;
    const runtime = runtimeForWorkspace(cwd, {
      stopPreviewProcess: async (child) => {
        if (rejectStop) throw new Error("Preview process did not stop");
        await stopPreviewProcess(child);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);
    const running = await runtime.run({ cwd, workspaceId, factoryId: started.factoryId });

    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toThrow("Preview process did not stop");
    await expect(
      runtime.snapshot({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toMatchObject({
      previewUrl: running.previewUrl,
      previewAutoStartSuppressed: false,
    });

    rejectStop = false;
    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toMatchObject({ previewAutoStartSuppressed: true, previewUrl: null });
  }, 10_000);

  test("does not hide or replace a preview owned by a previous host session", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_unowned";
    const stopped: ChildProcess[] = [];
    const runtime = runtimeForWorkspace(cwd, {
      stopPreviewProcess: async (child) => {
        stopped.push(child);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);
    await writeFloorOverlay(
      cwd,
      {
        factoryId: started.factoryId,
        previewUrl: "http://127.0.0.1:45123/",
        previewAutoStartSuppressed: false,
      },
      started.factoryId,
    );
    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toMatchObject({ code: "preview_ownership_unavailable" });
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: "http://127.0.0.1:45123/",
      previewAutoStartSuppressed: false,
    });
    await expect(
      runtime.run({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toMatchObject({
      code: "preview_ownership_unavailable",
    });

    expect(stopped).toEqual([]);
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: "http://127.0.0.1:45123/",
      previewAutoStartSuppressed: false,
    });
  });

  test("stops a preview that becomes ready after shutdown and rejects later runs", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const child = {} as ChildProcess;
    let beginPreview: (() => void) | undefined;
    const previewStarted = new Promise<void>((resolve) => {
      beginPreview = resolve;
    });
    let resolvePreview: ((value: StartedPreview) => void) | undefined;
    const previewReady = new Promise<StartedPreview>((resolve) => {
      resolvePreview = resolve;
    });
    const stopped: ChildProcess[] = [];
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      startPreviewApp: async (input) => {
        input.onSpawn?.(child);
        beginPreview?.();
        return previewReady;
      },
      stopPreviewProcess: async (owned) => {
        stopped.push(owned);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd);

    const run = runtime.run({ cwd, factoryId: started.factoryId });
    await previewStarted;
    await runtime.shutdown();
    runtimes.splice(runtimes.indexOf(runtime), 1);
    expect(stopped).toContain(child);
    resolvePreview?.({ child, httpStatus: 200, primaryPath: "/health" });

    await expect(run).rejects.toMatchObject({ code: "shutdown" });
    await expect(runtime.run({ cwd, factoryId: started.factoryId })).rejects.toMatchObject({
      code: "shutdown",
    });
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: null,
    });
  });

  test("does not launch a preview when shutdown begins during workspace authorization", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_shutdown_before_spawn";
    let holdAuthorization = false;
    let authorizationEntered: (() => void) | undefined;
    const authorizing = new Promise<void>((resolve) => {
      authorizationEntered = resolve;
    });
    let releaseAuthorization: (() => void) | undefined;
    const authorizationReleased = new Promise<void>((resolve) => {
      releaseAuthorization = resolve;
    });
    let launches = 0;
    const runtime = createFactoryRuntime({
      skipLiveModes: true,
      bindings: [],
      startPreviewApp: async () => {
        launches += 1;
        throw new Error("Preview launch must not run after shutdown.");
      },
    }).withHost({
      workspaces: {
        ref: () => ({
          refresh: async () => {
            if (holdAuthorization) {
              authorizationEntered?.();
              await authorizationReleased;
            }
            return { workspaceDirectory: cwd };
          },
        }),
      },
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "codex",
              status: "ready",
              enabled: true,
              models: [{ id: "gpt-5.4" }],
            },
          ],
        }),
      },
    } as never);
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);

    holdAuthorization = true;
    const run = runtime.run({ cwd, workspaceId, factoryId: started.factoryId });
    await authorizing;
    await runtime.shutdown();
    releaseAuthorization?.();

    await expect(run).rejects.toMatchObject({ code: "shutdown" });
    expect(launches).toBe(0);
  });

  test("keeps a readiness child after failed cleanup so explicit Stop app can retry it", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_cleanup_retry";
    const child = {} as ChildProcess;
    const stopped: ChildProcess[] = [];
    const runtime = runtimeForWorkspace(cwd, {
      startPreviewApp: async (input) => {
        input.onSpawn?.(child);
        throw new PreviewError("preview_stop_failed", "The preview did not stop during readiness.");
      },
      stopPreviewProcess: async (owned) => {
        stopped.push(owned);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);

    await expect(
      runtime.run({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toMatchObject({
      code: "preview_stop_failed",
    });
    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toEqual({
      factoryId: started.factoryId,
      previewUrl: null,
      previewAutoStartSuppressed: true,
    });
    expect(stopped).toEqual([child]);
  });

  test("starts only the recorded app and leaves an extra repository unstarted across Stop and host restart", async () => {
    const cwd = await gitRepo({ exitAfterReady: false, extraRepository: true });
    const workspaceId = "wks_preview_multi_service";
    const launches: Array<{ command: string; args: string[]; cwd: string }> = [];
    const runtime = runtimeForWorkspace(cwd, {
      startPreviewApp: async (input) => {
        launches.push({ command: input.command, args: input.args, cwd: input.cwd });
        return startPreviewApp(input);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);

    const running = await runtime.run({ cwd, workspaceId, factoryId: started.factoryId });
    expect(running.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(launches).toEqual([
      {
        command: "node",
        args: ["server.mjs"],
        cwd,
      },
    ]);
    await expect(exists(path.join(cwd, "repos", "api", "extra-started.stamp"))).resolves.toBe(
      false,
    );
    await expect(
      fetch(running.previewUrl ?? "").then((response) => response.text()),
    ).resolves.toContain("Preview");

    const extraPort = await freePort();
    const extra = spawn(process.execPath, ["repos/api/server.mjs"], {
      cwd,
      env: { ...process.env, PORT: String(extraPort) },
      stdio: "ignore",
    });
    extraChildren.push(extra);
    await waitForHttp(`http://127.0.0.1:${extraPort}/health`);
    await expect(exists(path.join(cwd, "repos", "api", "extra-started.stamp"))).resolves.toBe(true);

    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toMatchObject({ previewUrl: null, previewAutoStartSuppressed: true });
    await expect(httpOk(running.previewUrl ?? "")).resolves.toBe(false);
    await expect(httpOk(`http://127.0.0.1:${extraPort}/health`)).resolves.toBe(true);

    await runtime.shutdown();
    runtimes.splice(runtimes.indexOf(runtime), 1);
    await expect(httpOk(`http://127.0.0.1:${extraPort}/health`)).resolves.toBe(true);

    const reopened = runtimeForWorkspace(cwd, {
      startPreviewApp: async (input) => {
        launches.push({ command: input.command, args: input.args, cwd: input.cwd });
        return startPreviewApp(input);
      },
    });
    runtimes.push(reopened);
    const restarted = await reopened.run({ cwd, workspaceId, factoryId: started.factoryId });
    expect(restarted.previewUrl).toBe(running.previewUrl);
    expect(launches).toEqual([
      { command: "node", args: ["server.mjs"], cwd },
      { command: "node", args: ["server.mjs"], cwd },
    ]);
    await expect(httpOk(`http://127.0.0.1:${extraPort}/health`)).resolves.toBe(true);
    await expect(
      fetch(restarted.previewUrl ?? "").then((response) => response.text()),
    ).resolves.toContain("Preview");
  }, 15_000);

  test("keeps the owned preview retryable when clearing its persisted URL fails", async () => {
    const cwd = await gitRepo({ exitAfterReady: false });
    const workspaceId = "wks_preview_overlay_retry";
    let rejectClear = false;
    const runtime = runtimeForWorkspace(cwd, {
      writeFloorOverlay: async (targetCwd, overlay, factoryId) => {
        if (rejectClear && overlay.previewUrl === null) {
          throw new Error("Floor overlay storage is unavailable");
        }
        await writeFloorOverlay(targetCwd, overlay, factoryId);
      },
    });
    runtimes.push(runtime);
    const started = await prepareRunnable(runtime, cwd, workspaceId);
    const running = await runtime.run({ cwd, workspaceId, factoryId: started.factoryId });
    rejectClear = true;

    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).rejects.toThrow("Floor overlay storage is unavailable");
    await expect(
      runtime.snapshot({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toMatchObject({ previewUrl: running.previewUrl });
    await expect(loadFloorOverlay(cwd, started.factoryId)).resolves.toMatchObject({
      previewUrl: running.previewUrl,
    });

    rejectClear = false;
    await expect(
      runtime.previewStop({ cwd, workspaceId, factoryId: started.factoryId }),
    ).resolves.toEqual({
      factoryId: started.factoryId,
      previewUrl: null,
      previewAutoStartSuppressed: true,
    });
  }, 10_000);
});

function runtimeForWorkspace(cwd: string, options: FactoryRuntimeOptions = {}): FactoryRuntime {
  return createFactoryRuntime({ skipLiveModes: true, bindings: [], ...options }).withHost({
    workspaces: {
      ref: () => ({ refresh: async () => ({ workspaceDirectory: cwd }) }),
    },
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "codex",
            status: "ready",
            enabled: true,
            models: [{ id: "gpt-5.4" }],
          },
        ],
      }),
    },
  } as never);
}

async function prepareRunnable(runtime: FactoryRuntime, cwd: string, workspaceId?: string) {
  const started = await runtime.start({
    cwd,
    workspaceId,
    goal: "Build a small HTTP app",
    packId: "software-application.v1",
  });
  await writeFloorOverlay(
    cwd,
    {
      factoryId: started.factoryId,
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd,
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    },
    started.factoryId,
  );
  return started;
}

async function waitForPreviewUrl(
  cwd: string,
  factoryId: string,
  expected: string | null,
): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const overlay = await loadFloorOverlay(cwd, factoryId);
    if (overlay?.previewUrl === expected) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for previewUrl=${String(expected)}`);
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

async function gitRepo(options: {
  exitAfterReady: boolean;
  extraRepository?: boolean;
}): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-runtime-preview-"));
  directories.push(cwd);
  await writeFile(
    path.join(cwd, "README.md"),
    options.extraRepository
      ? "Primary: node server.mjs\nAPI repository: node repos/api/server.mjs\n"
      : "app\n",
  );
  await writeFile(path.join(cwd, "server.mjs"), previewServer(options.exitAfterReady));
  const extraPaths: string[] = [];
  if (options.extraRepository) {
    await mkdir(path.join(cwd, "repos", "api"), { recursive: true });
    extraPaths.push("repos/api/server.mjs");
    await writeFile(path.join(cwd, "repos", "api", "server.mjs"), extraRepositoryServer());
  }
  await execFileAsync("git", ["init"], { cwd });
  await execFileAsync("git", ["add", "README.md", "server.mjs", ...extraPaths], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

function previewServer(exitAfterReady: boolean): string {
  return `import http from "node:http";
const server = http.createServer((request, response) => {
  if (request.url === "/health" || request.url === "/") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<main>Preview</main>");
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(Number(process.env.PORT), "127.0.0.1", () => {
  ${exitAfterReady ? "setTimeout(() => server.close(() => process.exit(0)), 100);" : ""}
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
}

function extraRepositoryServer(): string {
  return `import http from "node:http";
import { writeFileSync } from "node:fs";
writeFileSync(new URL("./extra-started.stamp", import.meta.url), "started");
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("api");
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function httpOk(url: string): Promise<boolean> {
  try {
    const response = await fetch(url);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHttp(url: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw lastError instanceof Error ? lastError : new Error(`Timed out waiting for ${url}`);
}
