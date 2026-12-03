import { spawn, type ChildProcess } from "node:child_process";
import { envForStartCommand } from "./python-port-env.server";

const DEFAULT_GRACEFUL_TIMEOUT_MS = 1_000;
const DEFAULT_FORCE_TIMEOUT_MS = 1_000;
const PROCESS_POLL_INTERVAL_MS = 20;

interface OwnedPreviewProcess {
  pid: number;
}

export interface StopPreviewProcessOptions {
  gracefulTimeoutMs?: number;
  forceTimeoutMs?: number;
}

const ownedPreviewProcesses = new WeakMap<ChildProcess, OwnedPreviewProcess>();
const previewStopOperations = new WeakMap<ChildProcess, Promise<void>>();

export interface StartPreviewInput {
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  readyUrl: string;
  /** Registers this runtime-owned child before readiness polling begins. */
  onSpawn?: (child: ChildProcess) => void;
  /** Only callers with inferred readiness may provide this bounded alternate path. */
  fallbackReadyUrl?: string | null;
  timeoutMs: number;
}

export interface StartedPreview {
  child: ChildProcess;
  httpStatus: number;
  primaryPath: string;
}

export async function startPreviewApp(input: StartPreviewInput): Promise<StartedPreview> {
  const child = spawn(input.command, [...input.args], {
    cwd: input.cwd,
    detached: true,
    env: { ...process.env, ...envForStartCommand(input.command, input.env) },
    stdio: "ignore",
    windowsHide: true,
  });
  if (child.pid !== undefined) {
    ownedPreviewProcesses.set(child, { pid: child.pid });
  }
  try {
    input.onSpawn?.(child);
  } catch (error) {
    await stopPreviewProcess(child);
    throw error;
  }

  let crashed = false;
  child.on("error", () => {
    crashed = true;
  });
  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null) {
      crashed = true;
    }
    if (signal === "SIGABRT" || signal === "SIGSEGV") {
      crashed = true;
    }
  });

  const deadline = Date.now() + input.timeoutMs;
  let httpStatus: number | null = null;
  let primaryPath = pathFromUrl(input.readyUrl);
  while (Date.now() < deadline && !crashed) {
    httpStatus = await probe(input.readyUrl);
    if (
      httpStatus !== null &&
      httpStatus >= 200 &&
      httpStatus < 400 &&
      previewIsAlive(child, crashed)
    ) {
      // Preview lifetime is owned explicitly by stopPreviewProcess. Do not let a
      // detached preview keep the plugin subprocess alive if host teardown has
      // already completed its bounded cleanup call.
      child.unref();
      return { child, httpStatus, primaryPath };
    }
    if (httpStatus === 404 && input.fallbackReadyUrl && previewIsAlive(child, crashed)) {
      const fallbackStatus = await probe(input.fallbackReadyUrl);
      if (
        fallbackStatus !== null &&
        fallbackStatus >= 200 &&
        fallbackStatus < 400 &&
        previewIsAlive(child, crashed)
      ) {
        child.unref();
        return {
          child,
          httpStatus: fallbackStatus,
          primaryPath: pathFromUrl(input.fallbackReadyUrl),
        };
      }
    }
    await sleep(50);
  }

  await stopPreviewProcess(child);
  if (crashed) {
    throw new PreviewError("preview_failed", "The app exited before it became ready");
  }
  throw new PreviewError(
    "preview_failed",
    "Host check timed out. The app did not become ready in time.",
  );
}

function previewIsAlive(child: ChildProcess, crashed: boolean): boolean {
  return !crashed && child.exitCode === null && child.signalCode === null;
}

function pathFromUrl(url: string): string {
  return new URL(url).pathname;
}

export function stopPreviewProcess(
  child: ChildProcess,
  options: StopPreviewProcessOptions = {},
): Promise<void> {
  const existing = previewStopOperations.get(child);
  if (existing) return existing;

  const gracefulTimeoutMs = validTimeout(options.gracefulTimeoutMs, DEFAULT_GRACEFUL_TIMEOUT_MS);
  const forceTimeoutMs = validTimeout(options.forceTimeoutMs, DEFAULT_FORCE_TIMEOUT_MS);
  const owned = ownedPreviewProcesses.get(child);
  const operation = stopOwnedPreviewProcess(child, owned, gracefulTimeoutMs, forceTimeoutMs);
  previewStopOperations.set(child, operation);
  void operation.catch(() => {
    if (previewStopOperations.get(child) === operation) {
      previewStopOperations.delete(child);
    }
  });
  return operation;
}

export class PreviewError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PreviewError";
    this.code = code;
  }
}

async function probe(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(200) });
    return response.status;
  } catch {
    return null;
  }
}

async function stopOwnedPreviewProcess(
  child: ChildProcess,
  owned: OwnedPreviewProcess | undefined,
  gracefulTimeoutMs: number,
  forceTimeoutMs: number,
): Promise<void> {
  try {
    if (!owned) {
      if (child.pid === undefined) return;
      await stopSingleProcess(child, gracefulTimeoutMs, forceTimeoutMs);
      return;
    }
    if (process.platform === "win32") {
      await stopWindowsProcessTree(owned.pid, gracefulTimeoutMs, forceTimeoutMs);
      return;
    }
    await stopPosixProcessGroup(owned.pid, gracefulTimeoutMs, forceTimeoutMs);
  } finally {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
  }
}

async function stopPosixProcessGroup(
  processGroupId: number,
  gracefulTimeoutMs: number,
  forceTimeoutMs: number,
): Promise<void> {
  signalProcessGroup(processGroupId, "SIGTERM");
  if (await waitUntil(() => !processGroupIsRunning(processGroupId), gracefulTimeoutMs)) return;

  signalProcessGroup(processGroupId, "SIGKILL");
  if (!(await waitUntil(() => !processGroupIsRunning(processGroupId), forceTimeoutMs))) {
    throw new PreviewError(
      "preview_stop_failed",
      "The preview process group is still running after the force-stop deadline.",
    );
  }
}

async function stopWindowsProcessTree(
  pid: number,
  gracefulTimeoutMs: number,
  forceTimeoutMs: number,
): Promise<void> {
  await runBoundedTaskkill(pid, false, gracefulTimeoutMs);
  if (!processIsRunning(pid)) return;
  await runBoundedTaskkill(pid, true, forceTimeoutMs);
  if (processIsRunning(pid)) {
    throw new PreviewError(
      "preview_stop_failed",
      "The preview process tree is still running after the force-stop deadline.",
    );
  }
}

async function runBoundedTaskkill(pid: number, force: boolean, timeoutMs: number): Promise<void> {
  const args = ["/PID", String(pid), "/T"];
  if (force) args.push("/F");
  const taskkill = spawn("taskkill", args, { stdio: "ignore", windowsHide: true });
  const settled = new Promise<void>((resolve) => {
    taskkill.once("error", () => resolve());
    taskkill.once("exit", () => resolve());
  });
  await Promise.race([settled, sleep(timeoutMs)]);
  if (taskkill.exitCode === null && taskkill.signalCode === null) {
    taskkill.kill("SIGKILL");
  }
  taskkill.unref();
}

async function stopSingleProcess(
  child: ChildProcess,
  gracefulTimeoutMs: number,
  forceTimeoutMs: number,
): Promise<void> {
  if (!childHasExited(child)) {
    child.kill("SIGTERM");
    await waitUntil(() => childHasExited(child), gracefulTimeoutMs);
  }
  if (!childHasExited(child)) {
    child.kill("SIGKILL");
    if (!(await waitUntil(() => childHasExited(child), forceTimeoutMs))) {
      throw new PreviewError(
        "preview_stop_failed",
        "The preview process is still running after the force-stop deadline.",
      );
    }
  }
}

function signalProcessGroup(processGroupId: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-processGroupId, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
      // Teardown remains bounded even if the host denies a signal. The process
      // streams are released in the caller so plugin reload cannot hang.
    }
  }
}

function processGroupIsRunning(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function childHasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await sleep(Math.min(PROCESS_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
  }
  return condition();
}

function validTimeout(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
