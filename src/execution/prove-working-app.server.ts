import { spawn } from "node:child_process";
import type { WorkingAppProof, WorkingAppProofInput } from "../ports.shared";
import { capturePageScreenshot } from "./capture-page-screenshot.server";
import { envForStartCommand } from "./python-port-env.server";

export async function proveWorkingApp(input: WorkingAppProofInput): Promise<WorkingAppProof> {
  const child = spawn(input.command, [...input.args], {
    cwd: input.cwd,
    env: { ...process.env, ...envForStartCommand(input.command, input.env) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let exitCode: number | null = null;
  let signal: string | null = null;
  let crashed = false;
  let ready = false;
  const exit = new Promise<void>((resolve) => {
    child.on("error", () => {
      crashed = true;
      resolve();
    });
    child.on("exit", (code, received) => {
      exitCode = code;
      signal = received;
      // After /health succeeded, SIGTERM teardown (`npm start` → 143) is not a crash.
      if (received === "SIGABRT" || received === "SIGSEGV") {
        crashed = true;
      } else if (code !== 0 && code !== null && !ready) {
        crashed = true;
      }
      resolve();
    });
  });

  if (!input.readyUrl) {
    await Promise.race([exit, sleep(input.timeoutMs)]);
    if (exitCode === null && signal === null) {
      child.kill("SIGTERM");
      await exit;
      return {
        crashed: true,
        ready: false,
        exitCode,
        signal,
        httpStatus: null,
        pageStatus: null,
        pageBody: null,
        screenshotPng: null,
      };
    }
    const commandFinished = !crashed && exitCode === 0;
    return {
      crashed: crashed || !commandFinished,
      ready: commandFinished,
      exitCode,
      signal,
      httpStatus: null,
      pageStatus: null,
      pageBody: null,
      screenshotPng: null,
    };
  }

  const deadline = Date.now() + input.timeoutMs;
  let httpStatus: number | null = null;
  let primaryPath = pathFromUrl(input.readyUrl);
  while (Date.now() < deadline && childIsAlive(child, exitCode, signal, crashed)) {
    httpStatus = await probe(input.readyUrl);
    if (httpStatus !== null && httpStatus >= 200 && httpStatus < 400) {
      ready = true;
      break;
    }
    if (
      httpStatus === 404 &&
      input.fallbackReadyUrl &&
      childIsAlive(child, exitCode, signal, crashed)
    ) {
      const fallbackStatus = await probe(input.fallbackReadyUrl);
      if (
        fallbackStatus !== null &&
        fallbackStatus >= 200 &&
        fallbackStatus < 400 &&
        childIsAlive(child, exitCode, signal, crashed)
      ) {
        httpStatus = fallbackStatus;
        primaryPath = pathFromUrl(input.fallbackReadyUrl);
        ready = true;
        break;
      }
    }
    await sleep(50);
  }

  let pageStatus: number | null = null;
  let pageBody: string | null = null;
  let screenshotPng: Buffer | null = null;
  if (ready && input.pageUrl) {
    const page = await fetchPage(input.pageUrl);
    pageStatus = page?.status ?? null;
    pageBody = page?.body ?? null;
    screenshotPng = await capturePageScreenshot(input.pageUrl);
  }

  child.kill("SIGTERM");
  await Promise.race([exit, sleep(2_000)]);
  if (exitCode === null) {
    child.kill("SIGKILL");
    await exit;
  }

  if (!ready) {
    crashed = true;
  }

  return {
    crashed,
    ready,
    exitCode,
    signal,
    httpStatus,
    pageStatus,
    pageBody,
    screenshotPng,
    primaryPath,
  };
}

function childIsAlive(
  child: ReturnType<typeof spawn>,
  exitCode: number | null,
  signal: string | null,
  crashed: boolean,
): boolean {
  return (
    !crashed &&
    exitCode === null &&
    signal === null &&
    child.exitCode === null &&
    child.signalCode === null
  );
}

function pathFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname;
  } catch {
    return null;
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

async function fetchPage(url: string): Promise<{ status: number; body: string } | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    const body = await response.text();
    return { status: response.status, body: body.slice(0, PAGE_BODY_LIMIT) };
  } catch {
    return null;
  }
}

const PAGE_BODY_LIMIT = 256_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
