import { describe, expect, test, vi } from "vitest";
import { checkpointStoppedSession } from "./factory-runtime.server";

describe("Stop Factory checkpoint ordering", () => {
  test("returns the bounded checkpoint failure without waiting on disposal", async () => {
    const dispose = vi.fn(() => new Promise<void>(() => undefined));
    const capture = Promise.reject(new Error("writer did not settle before checkpoint"));

    await expect(checkpointStoppedSession({ capture, dispose })).rejects.toThrow(
      "writer did not settle before checkpoint",
    );
    expect(dispose).not.toHaveBeenCalled();
  });

  test("does not wait forever when disposal never settles after a checkpoint", async () => {
    const dispose = vi.fn(() => new Promise<void>(() => undefined));
    await expect(
      checkpointStoppedSession({
        capture: Promise.resolve({ artifactCommit: "abc" }),
        dispose,
        disposeTimeoutMs: 20,
      }),
    ).resolves.toEqual({ artifactCommit: "abc" });
    expect(dispose).toHaveBeenCalledOnce();
  });
});
