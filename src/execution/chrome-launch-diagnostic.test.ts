import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ spawn: vi.fn(), readFile: vi.fn(), stop: vi.fn(), rm: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs/promises", () => ({
  mkdtemp: async () => "/owned/test",
  readFile: mocks.readFile,
  rm: mocks.rm,
}));
vi.mock("./capture-page-screenshot.server", () => ({ chromeBinary: () => null }));
vi.mock("./chrome-process-shutdown.server", () => ({ trackOwnedChromeProcess: () => mocks.stop }));
import { withChromePage } from "./chrome-cdp-page.server";
function fakeChild() {
  return Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.readFile.mockRejectedValue(new Error("missing"));
  mocks.stop.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("canonical Chrome launch diagnostics", () => {
  it("observes launch error and still joins original cleanup without raw error text", async () => {
    const child = fakeChild();
    mocks.spawn.mockReturnValue(child);
    const outcome = withChromePage("fixed-chrome", 800, 600, async () => true).catch(
      (error) => error,
    );
    await vi.advanceTimersByTimeAsync(1);
    child.emit("error", new Error("PRIVATE_SENTINEL"));
    await vi.advanceTimersByTimeAsync(30);
    const error = await outcome;
    expect(error.diagnostics.reason).toBe("launch_error");
    expect(JSON.stringify(error)).not.toContain("PRIVATE_SENTINEL");
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.rm).toHaveBeenCalledTimes(1);
    expect(mocks.spawn.mock.calls[0][1]).not.toContain("--no-sandbox");
  });
  it("stops on actual signal termination without spending five seconds", async () => {
    const child = fakeChild();
    mocks.spawn.mockReturnValue(child);
    const outcome = withChromePage("fixed-chrome", 800, 600, async () => true).catch(
      (error) => error,
    );
    await vi.advanceTimersByTimeAsync(1);
    child.signalCode = "SIGABRT";
    child.emit("exit", null, "SIGABRT");
    await vi.advanceTimersByTimeAsync(30);
    const error = await outcome;
    expect(error.diagnostics).toMatchObject({
      reason: "signalled_before_endpoint",
      exited: true,
      signalled: true,
      deadlineReached: false,
    });
    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });
  it("keeps the five second alive timeout and drains overflow without raw bytes", async () => {
    const child = fakeChild();
    mocks.spawn.mockReturnValue(child);
    const outcome = withChromePage("fixed-chrome", 800, 600, async () => true).catch(
      (error) => error,
    );
    await vi.advanceTimersByTimeAsync(1);
    child.stderr.write(Buffer.alloc(70000, 65));
    await vi.advanceTimersByTimeAsync(4998);
    expect(mocks.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30);
    const error = await outcome;
    expect(error.diagnostics).toMatchObject({
      reason: "endpoint_timeout_running",
      stderrBytes: 70000,
      diagnosticIncomplete: true,
      deadlineReached: true,
    });
    expect(JSON.stringify(error)).not.toContain("AAAAAAAAAA");
    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });
  it("preserves endpoint acceptance and downstream failure while retaining cleanup refusal", async () => {
    const child = fakeChild();
    mocks.spawn.mockReturnValue(child);
    mocks.readFile.mockResolvedValue("12345\n/devtools/private");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => [] }));
    await expect(withChromePage("fixed-chrome", 800, 600, async () => true)).rejects.toThrow(
      "without an inspectable page target",
    );
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    mocks.stop.mockRejectedValue(new Error("owned cleanup incomplete"));
    await expect(withChromePage("fixed-chrome", 800, 600, async () => true)).rejects.toThrow(
      "owned cleanup incomplete",
    );
    expect(mocks.rm).toHaveBeenCalledTimes(1);
  });
});
