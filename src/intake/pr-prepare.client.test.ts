import { describe, expect, test, vi } from "vitest";
import {
  acknowledgePrPreparation,
  preparePrWithPolling,
  type PrPrepareJob,
} from "./pr-prepare.client";

type Result = { ok: boolean; message: string; code?: string | null };
const input = {
  requestId: "pr-original",
  title: "Sensitive title",
  shortGoal: "Sensitive instruction",
  project: { cwd: "/private/project", kind: "pull_request", number: 40 },
};
const pending: PrPrepareJob<Result> = { ok: true, status: "pending", result: null };
const result: Result = { ok: true, message: "ready" };
const completed: PrPrepareJob<Result> = { ok: true, status: "complete", result };

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

describe("PR preparation polling", () => {
  test("continues polling a preparation that exceeds the host's 30-second RPC limit", async () => {
    const start = vi.fn(async () => pending);
    let elapsed = 0;
    const status = vi.fn(async () => (elapsed >= 35_000 ? completed : pending));
    const output = await preparePrWithPolling({
      hostId: "host-a",
      input,
      signal: new AbortController().signal,
      start,
      status,
      storage: null,
      wait: async () => {
        elapsed += 1_000;
      },
    });
    expect(output).toEqual(result);
    expect(elapsed).toBeGreaterThan(30_000);
    expect(start).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(35);
    expect(status).toHaveBeenLastCalledWith({ cwd: input.project.cwd, requestId: "pr-original" });
  });

  test("closing the view stops polling and a reopened view reuses the durable request", async () => {
    const storage = memoryStorage();
    const controller = new AbortController();
    const firstStart = vi.fn(async () => pending);
    const firstStatus = vi.fn(async () => pending);
    let waiting!: () => void;
    const waitStarted = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    const first = preparePrWithPolling({
      hostId: "host-a",
      input,
      signal: controller.signal,
      start: firstStart,
      status: firstStatus,
      storage,
      wait: (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("closed")), { once: true });
          waiting();
        }),
    });
    await waitStarted;
    controller.abort();
    await expect(first).rejects.toThrow("closed");
    expect(firstStatus).not.toHaveBeenCalled();
    expect(storage.entries.size).toBe(2);
    expect(JSON.stringify([...storage.entries])).not.toContain("Sensitive");
    expect(JSON.stringify([...storage.entries])).not.toContain("/private/project");

    const resumedStart = vi.fn(async () => completed);
    const onRequestIdResolved = vi.fn();
    const resumed = await preparePrWithPolling({
      hostId: "host-a",
      input: { ...input, requestId: "pr-new-renderer" },
      signal: new AbortController().signal,
      start: resumedStart,
      status: firstStatus,
      storage,
      onRequestIdResolved,
    });
    expect(resumed).toEqual(result);
    expect(resumedStart).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "pr-original" }),
    );
    expect(onRequestIdResolved).toHaveBeenCalledWith("pr-original");
    // The result remains recoverable if the renderer exits before navigation.
    expect(storage.entries.size).toBe(2);
    acknowledgePrPreparation("host-a", "pr-original", storage);
    expect(storage.entries.size).toBe(0);
    const freshStart = vi.fn(async () => completed);
    await preparePrWithPolling({
      hostId: "host-a",
      input: { ...input, requestId: "pr-explicit-new-review" },
      signal: new AbortController().signal,
      start: freshStart,
      status: firstStatus,
      storage,
    });
    expect(freshStart).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "pr-explicit-new-review" }),
    );
  });

  test("a changed request or host does not reuse another preparation identity", async () => {
    const storage = memoryStorage();
    const failure: PrPrepareJob<Result> = {
      ok: true,
      status: "failed",
      result: { ok: false, message: "retry" },
    };
    const start = vi.fn(async (_request: typeof input) => failure);
    const run = (hostId: string, data: typeof input) =>
      preparePrWithPolling({
        hostId,
        input: data,
        signal: new AbortController().signal,
        start,
        status: async () => pending,
        storage,
      });
    await run("host-a", input);
    await run("host-a", { ...input, requestId: "pr-new", shortGoal: "Different instruction" });
    await run("host-b", { ...input, requestId: "pr-other-host" });
    expect(start.mock.calls.map(([request]) => request.requestId)).toEqual([
      "pr-original",
      "pr-new",
      "pr-other-host",
    ]);
    expect(storage.entries.size).toBe(6);
  });

  test("missing status restarts the same ID, and RPC errors stop rather than spin", async () => {
    const start = vi.fn().mockResolvedValueOnce(pending).mockResolvedValueOnce(pending);
    const status = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: "missing", result: null })
      .mockRejectedValueOnce(new Error("Disconnected"));
    await expect(
      preparePrWithPolling({
        hostId: "host-a",
        input,
        signal: new AbortController().signal,
        start,
        status,
        storage: null,
        wait: async () => {},
      }),
    ).rejects.toThrow("Disconnected");
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]![0].requestId).toBe("pr-original");
    expect(status).toHaveBeenCalledTimes(2);
  });

  test("a long-running job stops polling without forgetting its identity", async () => {
    const storage = memoryStorage();
    let time = 0;
    const status = vi.fn(async () => pending);
    await expect(
      preparePrWithPolling({
        hostId: "host-a",
        input,
        signal: new AbortController().signal,
        start: async () => pending,
        status,
        storage,
        now: () => time,
        wait: async () => {
          time += 10 * 60_000;
        },
      }),
    ).rejects.toThrow("still preparing");
    expect(status).toHaveBeenCalledTimes(1);
    expect(storage.entries.size).toBe(2);
  });

  test("blocked browser storage does not prevent an ordinary preparation", async () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const start = vi.fn(async () => completed);
    await expect(
      preparePrWithPolling({
        hostId: "host-a",
        input,
        signal: new AbortController().signal,
        start,
        status: async () => pending,
        storage,
      }),
    ).resolves.toEqual(result);
    expect(start).toHaveBeenCalledWith(input);
  });

  test("without WebCrypto, preparation still uses the caller's in-memory identity", async () => {
    const storage = memoryStorage();
    const start = vi.fn(async () => completed);
    vi.stubGlobal("crypto", {});
    try {
      await expect(
        preparePrWithPolling({
          hostId: "host-a",
          input,
          signal: new AbortController().signal,
          start,
          status: async () => pending,
          storage,
        }),
      ).resolves.toEqual(result);
      expect(start).toHaveBeenCalledWith(input);
      expect(storage.entries.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("rolls back an incomplete storage write so a completed review cannot remain stale", async () => {
    const storage = memoryStorage();
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      if (key.includes(".request.")) throw new Error("Storage quota exceeded");
      setItem(key, value);
    };
    await expect(
      preparePrWithPolling({
        hostId: "host-a",
        input,
        signal: new AbortController().signal,
        start: async () => completed,
        status: async () => pending,
        storage,
      }),
    ).resolves.toEqual(result);
    expect(storage.entries.size).toBe(0);
  });

  test("a changed PR invalidates the old request before the refreshed selection", async () => {
    const storage = memoryStorage();
    const start = vi.fn(async () => ({
      ok: true,
      status: "failed" as const,
      result: { ok: false, code: "intake_pr_changed", message: "Refresh" },
    }));
    await preparePrWithPolling({
      hostId: "host-a",
      input,
      signal: new AbortController().signal,
      start,
      status: async () => pending,
      storage,
    });
    expect(storage.entries.size).toBe(0);
    const newStart = vi.fn(async () => completed);
    await preparePrWithPolling({
      hostId: "host-a",
      input: { ...input, requestId: "pr-after-refresh" },
      signal: new AbortController().signal,
      start: newStart,
      status: async () => pending,
      storage,
    });
    expect(newStart).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "pr-after-refresh" }),
    );
  });
});
