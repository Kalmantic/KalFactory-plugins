import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromeBinary } from "./capture-page-screenshot.server";
import { trackOwnedChromeProcess } from "./chrome-process-shutdown.server";

export interface RenderedViewportCapture {
  png: Buffer;
  width: number;
  height: number;
  renderedHtml: string;
}

type CdpEvent = { method?: string; params?: unknown };
type CdpEventHandler = (params: unknown) => void | Promise<void>;

export async function withChromePage<T>(
  chrome: string,
  width: number,
  height: number,
  work: (page: ChromeCdpPage) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "factory-browser-inspection-"));
  const profile = path.join(directory, "profile");
  let child: ChildProcess | null = null;
  let stopChild = async () => {};
  let page: ChromeCdpPage | null = null;
  let launch: ReturnType<typeof observeLaunch> | null = null;
  const abort = () => {
    page?.close();
    if (child?.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  };
  try {
    if (signal?.aborted) throw abortError();
    child = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-extensions",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`,
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    stopChild = trackOwnedChromeProcess(child);
    launch = observeLaunch(child);
    signal?.addEventListener("abort", abort, { once: true });
    const port = await devtoolsPort(profile, child, launch, signal);
    const targets = (await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.any([AbortSignal.timeout(2_000), ...(signal ? [signal] : [])]),
    }).then((response) => response.json())) as Array<{
      type?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const endpoint = targets.find(
      (target) => target.type === "page" && typeof target.webSocketDebuggerUrl === "string",
    )?.webSocketDebuggerUrl;
    if (!endpoint) throw new Error("Chrome started without an inspectable page target.");
    page = await ChromeCdpPage.connect(endpoint, width, height, signal);
    return await work(page);
  } finally {
    signal?.removeEventListener("abort", abort);
    page?.close();
    await stopChild();
    // Chromium helpers can finish their profile writes just after the browser closes.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export function installedChromeBinary(): string | null {
  return chromeBinary();
}

export class ChromeCdpPage {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly listeners = new Map<string, Set<CdpEventHandler>>();
  private readonly eventTasks = new Set<Promise<void>>();
  private readonly violations: string[] = [];
  private allowedOrigin: string | null = null;
  private mainFrameId: string | null = null;
  private defaultContextId: number | null = null;
  private closed = false;

  private constructor(
    private readonly socket: WebSocket,
    private readonly width: number,
    private readonly height: number,
    private readonly signal?: AbortSignal,
  ) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpEvent & {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (message.method === "Runtime.executionContextCreated") {
        const payload = message.params;
        const context = isRecord(payload) ? payload.context : null;
        if (
          isRecord(context) &&
          typeof context.id === "number" &&
          isRecord(context.auxData) &&
          context.auxData.isDefault === true &&
          context.auxData.frameId === this.mainFrameId
        ) {
          this.defaultContextId = context.id;
        }
      } else if (message.method === "Runtime.executionContextsCleared") {
        this.defaultContextId = null;
      } else if (message.method === "Page.frameNavigated") {
        const payload = message.params;
        const frame = isRecord(payload) ? payload.frame : null;
        if (isRecord(frame) && !frame.parentId && typeof frame.id === "string") {
          this.mainFrameId = frame.id;
        }
      }
      if (message.id !== undefined) {
        const waiting = this.pending.get(message.id);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        this.pending.delete(message.id);
        if (message.error) {
          waiting.reject(new Error(message.error.message ?? "Chrome DevTools command failed"));
        } else {
          waiting.resolve(message.result);
        }
        return;
      }
      if (!message.method) return;
      for (const listener of this.listeners.get(message.method) ?? []) {
        const task = Promise.resolve(listener(message.params))
          .catch((error) => {
            this.violations.push(
              error instanceof Error
                ? `Browser policy enforcement failed: ${error.message}`
                : "Browser policy enforcement failed.",
            );
          })
          .finally(() => this.eventTasks.delete(task));
        this.eventTasks.add(task);
      }
    });
  }

  static async connect(
    endpoint: string,
    width: number,
    height: number,
    signal?: AbortSignal,
  ): Promise<ChromeCdpPage> {
    if (signal?.aborted) throw abortError();
    const socket = new WebSocket(endpoint);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(
        () => reject(new Error("Chrome DevTools connection timed out")),
        3_000,
      );
      const abort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.close();
        reject(abortError());
      };
      signal?.addEventListener("abort", abort, { once: true });
      socket.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve();
      });
      socket.addEventListener("error", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        reject(new Error("Chrome DevTools connection failed"));
      });
    });
    const page = new ChromeCdpPage(socket, width, height, signal);
    await page.command("Page.enable");
    const tree = await page.command("Page.getFrameTree");
    const frameTree = isRecord(tree) ? tree.frameTree : null;
    const frame = isRecord(frameTree) ? frameTree.frame : null;
    if (!isRecord(frame) || typeof frame.id !== "string") {
      page.close();
      throw new Error("Chrome page has no top-level frame");
    }
    page.mainFrameId = frame.id;
    await page.command("Runtime.enable");
    await page.command("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 500,
    });
    return page;
  }

  async restrictToOrigin(origin: string): Promise<void> {
    const allowed = new URL(origin);
    if (allowed.protocol !== "http:" || allowed.hostname !== "127.0.0.1" || !allowed.port) {
      throw new Error("Host browser origin must be an explicit 127.0.0.1 HTTP port.");
    }
    this.allowedOrigin = allowed.origin;
    this.on("Fetch.requestPaused", async (raw) => {
      const event = raw as { requestId?: unknown; request?: { url?: unknown } };
      if (typeof event.requestId !== "string" || typeof event.request?.url !== "string") return;
      let sameOrigin = false;
      try {
        sameOrigin = new URL(event.request.url).origin === allowed.origin;
      } catch {
        sameOrigin = false;
      }
      if (sameOrigin) {
        try {
          await this.command("Fetch.continueRequest", { requestId: event.requestId });
        } catch (error) {
          // Reload can retire an already-approved request before Chrome receives
          // its continuation. Keep all other errors and off-origin refusals visible.
          if (!(error instanceof Error) || error.message !== "Invalid InterceptionId.") throw error;
        }
        return;
      }
      this.violations.push(`Blocked off-origin browser request: ${safeUrl(event.request.url)}`);
      await this.command("Fetch.failRequest", {
        requestId: event.requestId,
        errorReason: "BlockedByClient",
      });
    });
    this.on("Page.javascriptDialogOpening", async () => {
      this.violations.push("Blocked a browser dialog during host verification.");
      await this.command("Page.handleJavaScriptDialog", { accept: false });
    });
    this.on("Page.windowOpen", () => {
      this.violations.push("Blocked a new browser window during host verification.");
    });
    await this.command("Browser.setDownloadBehavior", { behavior: "deny" });
    await this.command("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        Object.defineProperty(window, "open", { configurable: false, value: () => null });
        document.addEventListener("click", (event) => {
          const target = event.target instanceof Element ? event.target.closest("a[target='_blank']") : null;
          if (target) event.preventDefault();
        }, true);
      })();`,
    });
    await this.command("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  }

  async policyViolations(): Promise<string[]> {
    await Promise.allSettled(this.eventTasks);
    return [...this.violations];
  }

  async navigate(url: string): Promise<void> {
    const target = new URL(url);
    if (this.allowedOrigin && target.origin !== this.allowedOrigin) {
      throw new Error("Browser navigation must stay on the approved loopback origin.");
    }
    const previousContextId = this.defaultContextId;
    const navigation = await this.command("Page.navigate", { url });
    if (isRecord(navigation) && typeof navigation.errorText === "string") {
      throw new Error(`Browser navigation failed: ${navigation.errorText}`);
    }
    const needsNewDocument = isRecord(navigation) && typeof navigation.loaderId === "string";
    await this.waitForDocument(url, needsNewDocument ? previousContextId : undefined);
  }

  async reload(): Promise<void> {
    const previousContextId = this.defaultContextId;
    const url = await this.evaluate<string>("location.href");
    await this.command("Page.reload", { ignoreCache: true });
    await this.waitForDocument(url, previousContextId);
  }

  async waitForDocument(expectedUrl?: string, previousContextId?: number | null): Promise<void> {
    const expectedOrigin = expectedUrl ? new URL(expectedUrl).origin : null;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      this.assertOpen();
      try {
        const { state, origin } = await this.evaluate<{ state: string; origin: string }>(
          "({ state: document.readyState, origin: location.origin })",
        );
        if (
          state === "complete" &&
          (!expectedOrigin || origin === expectedOrigin) &&
          this.defaultContextId !== null &&
          (previousContextId === undefined || this.defaultContextId !== previousContextId)
        ) {
          return;
        }
      } catch {
        this.assertOpen();
        // A navigation can replace the execution context between polls.
      }
      await sleep(25);
    }
    throw new Error("Rendered page did not become ready");
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = (await this.command("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: unknown };
    if (result.exceptionDetails) throw new Error("Rendered page evaluation failed");
    return result.result?.value as T;
  }

  async call<T>(functionDeclaration: string, arguments_: unknown[] = []): Promise<T> {
    const executionContextId = await this.waitForDefaultContext();
    const result = (await this.command("Runtime.callFunctionOn", {
      functionDeclaration,
      arguments: arguments_.map((value) => ({ value })),
      executionContextId,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: unknown };
    if (result.exceptionDetails) throw new Error("Rendered page function failed");
    return result.result?.value as T;
  }

  async capture(_width?: number, _height?: number): Promise<RenderedViewportCapture> {
    const [result, renderedHtml] = await Promise.all([
      this.command("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
      }) as Promise<{ data?: string }>,
      this.evaluate<string>("document.documentElement.outerHTML"),
    ]);
    if (!result.data) throw new Error("Chrome returned no screenshot data");
    return {
      png: Buffer.from(result.data, "base64"),
      width: this.width,
      height: this.height,
      renderedHtml,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error("Chrome DevTools connection closed"));
    }
    this.pending.clear();
    this.socket.close();
  }

  private on(method: string, listener: CdpEventHandler): void {
    const listeners = this.listeners.get(method) ?? new Set<CdpEventHandler>();
    listeners.add(listener);
    this.listeners.set(method, listeners);
  }

  private async waitForDefaultContext(): Promise<number> {
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      this.assertOpen();
      if (this.defaultContextId !== null) return this.defaultContextId;
      await sleep(10);
    }
    throw new Error("Chrome page has no default execution context");
  }

  private assertOpen(): void {
    if (this.signal?.aborted) throw abortError();
    if (this.closed) throw new Error("Chrome DevTools connection is closed");
  }

  private command(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Chrome DevTools connection is closed"));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome DevTools command timed out: ${method}`));
      }, 5_000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function devtoolsPort(
  profile: string,
  child: ChildProcess,
  launch: ReturnType<typeof observeLaunch>,
  signal?: AbortSignal,
): Promise<number> {
  const activePort = path.join(profile, "DevToolsActivePort");
  const deadline = Date.now() + 5_000;
  while (
    Date.now() < deadline &&
    child.exitCode === null &&
    child.signalCode === null &&
    !launch.failed()
  ) {
    if (signal?.aborted) throw abortError();
    try {
      const first = (await readFile(activePort, "utf8")).split(/\r?\n/)[0];
      launch.endpointFileObserved = true;
      const port = Number(first);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        launch.endpointParsed = true;
        return port;
      }
    } catch {
      // Chrome writes this file after its debugging server is listening.
    }
    await sleep(25);
  }
  launch.deadlineReached = Date.now() >= deadline;
  throw new ChromeLaunchError(launch);
}

type LaunchReason =
  | "launch_error"
  | "exited_before_endpoint"
  | "signalled_before_endpoint"
  | "endpoint_timeout_running"
  | "endpoint_invalid";

/** Closed launch facts only; raw Chrome output has no trusted private artifact sink here. */
export class ChromeLaunchError extends Error {
  readonly diagnostics: Readonly<Record<string, unknown>>;
  constructor(launch: ReturnType<typeof observeLaunch>) {
    const reason: LaunchReason = launch.spawnError
      ? "launch_error"
      : launch.signalled
        ? "signalled_before_endpoint"
        : launch.exited || launch.closed
          ? "exited_before_endpoint"
          : launch.endpointFileObserved
            ? "endpoint_invalid"
            : "endpoint_timeout_running";
    super(`Chrome launch failed: ${reason}.`);
    this.name = "ChromeLaunchError";
    // Snapshot at observation time, not a claim that final owned cleanup already completed.
    this.diagnostics = Object.freeze(launch.snapshot(reason));
  }
}

function observeLaunch(child: ChildProcess) {
  const state = {
    spawnError: false,
    exited: false,
    closed: false,
    signalled: false,
    code: null as number | null,
    endpointFileObserved: false,
    endpointParsed: false,
    deadlineReached: false,
    stdoutEnded: false,
    stderrEnded: false,
    stdoutBytes: 0,
    stderrBytes: 0,
    capped: false,
    streamError: false,
    failed: () => state.spawnError || state.closed,
    snapshot: (reason: LaunchReason) => ({
      reason,
      returned: true,
      spawnError: state.spawnError,
      exited: state.exited,
      closed: state.closed,
      code: state.code,
      signalled: state.signalled,
      stdoutEnded: state.stdoutEnded,
      stderrEnded: state.stderrEnded,
      stdoutBytes: state.stdoutBytes,
      stderrBytes: state.stderrBytes,
      stdoutSha256: stdoutHash.copy().digest("hex"),
      stderrSha256: stderrHash.copy().digest("hex"),
      endpointFileObserved: state.endpointFileObserved,
      endpointParsed: state.endpointParsed,
      deadlineReached: state.deadlineReached,
      diagnosticIncomplete: state.capped || state.streamError,
    }),
  };
  const stdoutHash = createHash("sha256");
  const stderrHash = createHash("sha256");
  child.once("error", () => {
    state.spawnError = true;
  });
  child.once("exit", (code, signal) => {
    state.exited = true;
    state.code = code;
    state.signalled = signal !== null;
  });
  child.once("close", () => {
    state.closed = true;
  });
  for (const [stream, bytes, ended, hash] of [
    [child.stdout, "stdoutBytes", "stdoutEnded", stdoutHash],
    [child.stderr, "stderrBytes", "stderrEnded", stderrHash],
  ] as const) {
    if (!stream) {
      state.streamError = true;
      continue;
    }
    stream.on("data", (chunk: Buffer) => {
      try {
        const remaining = Math.max(0, 65536 - state[bytes]);
        state[bytes] = Math.min(Number.MAX_SAFE_INTEGER, state[bytes] + chunk.length);
        if (chunk.length > remaining) state.capped = true;
        if (remaining > 0) hash.update(chunk.subarray(0, remaining));
      } catch {
        state.streamError = true;
      }
    });
    stream.once("end", () => {
      state[ended] = true;
    });
    stream.once("error", () => {
      state.streamError = true;
    });
  }
  return state;
}

function abortError(): Error {
  return Object.assign(new Error("Host browser verification was canceled"), { name: "AbortError" });
}

function safeUrl(value: string): string {
  try {
    const parsed = new URL(value);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.slice(0, 240);
  } catch {
    return "invalid URL";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
