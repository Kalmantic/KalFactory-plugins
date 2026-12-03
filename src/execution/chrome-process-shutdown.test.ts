import { EventEmitter } from "node:events";
import { describe, expect, test } from "vitest";
import { trackOwnedChromeProcess } from "./chrome-process-shutdown.server";

class ChromeProcessFixture extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: NodeJS.Signals[] = [];
  private resolveKilled = () => {};
  readonly killed = new Promise<void>((resolve) => {
    this.resolveKilled = resolve;
  });

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    if (signal === "SIGKILL") this.resolveKilled();
    return true;
  }

  finish(signal: NodeJS.Signals = "SIGTERM"): void {
    this.signalCode = signal;
    this.emit("exit", null, signal);
    this.emit("close", null, signal);
  }
}

describe("owned Chrome process shutdown", () => {
  test("waits for a force-killed process to close before profile cleanup can begin", async () => {
    const child = new ChromeProcessFixture();
    let cleanupMayBegin = false;
    const stopping = trackOwnedChromeProcess(child, 0)().then(() => {
      cleanupMayBegin = true;
    });
    await child.killed;
    await Promise.resolve();
    try {
      expect(cleanupMayBegin).toBe(false);
      expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      child.finish("SIGKILL");
      await stopping;
    }
    expect(cleanupMayBegin).toBe(true);
  });

  test("does not signal a process that already terminated by signal", async () => {
    const child = new ChromeProcessFixture();
    const stop = trackOwnedChromeProcess(child, 0);
    child.finish();
    await stop();
    expect(child.signals).toEqual([]);
  });

  test("stops after graceful close without sending a force-kill", async () => {
    const child = new ChromeProcessFixture();
    const stopping = trackOwnedChromeProcess(child)();
    expect(child.signals).toEqual(["SIGTERM"]);
    child.finish();
    await stopping;
    expect(child.signals).toEqual(["SIGTERM"]);
    expect(child.listenerCount("close")).toBe(0);
  });

  test("fails without allowing cleanup when termination cannot be confirmed", async () => {
    const child = new ChromeProcessFixture();
    await expect(trackOwnedChromeProcess(child, 0, 0)()).rejects.toThrow(
      "temporary profile was retained",
    );
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.listenerCount("close")).toBe(0);
  });

  test("an exit signal alone does not allow deletion before the tracked close", async () => {
    const child = new ChromeProcessFixture();
    const stop = trackOwnedChromeProcess(child);
    child.signalCode = "SIGTERM";
    child.emit("exit", null, "SIGTERM");
    let cleanupMayBegin = false;
    const stopping = stop().then(() => {
      cleanupMayBegin = true;
    });
    await Promise.resolve();
    expect(cleanupMayBegin).toBe(false);
    expect(child.signals).toEqual([]);
    child.emit("close", null, "SIGTERM");
    await stopping;
    expect(cleanupMayBegin).toBe(true);
    expect(child.listenerCount("close")).toBe(0);
  });
});
