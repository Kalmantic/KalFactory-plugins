import { afterEach, expect, test, vi } from "vitest";
import { retireProviderForRecovery } from "./provider-retirement.server";

const input = {
  expectedMessageId: "station-request",
  expectedBinding: "codex/gpt-6-luna",
  timeoutMs: 1000,
};
afterEach(() => {
  vi.useRealTimers();
});

test("an older host cannot simulate retirement with a foreground cancel", async () => {
  await expect(retireProviderForRecovery({}, input)).rejects.toMatchObject({
    code: "host_update_required",
  });
});

test.each([
  { kind: "changed" as const, code: "station_recovery_changed" },
  { kind: "unconfirmed" as const, code: "station_worker_cleanup_uncertain" },
])("a $kind result withholds automatic continuation", async ({ kind, code }) => {
  await expect(
    retireProviderForRecovery({ retire: async () => ({ kind }) }, input),
  ).rejects.toMatchObject({ code });
});

test("a late shutdown acknowledgement cannot turn a timed-out retirement into permission to continue", async () => {
  vi.useFakeTimers();
  let complete!: (value: { kind: "retired"; archivedAt: string }) => void;
  const pending = retireProviderForRecovery(
    {
      retire: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    },
    input,
  );
  const rejected = expect(pending).rejects.toMatchObject({
    code: "station_worker_cleanup_uncertain",
  });
  await vi.advanceTimersByTimeAsync(1000);
  await rejected;
  complete({ kind: "retired", archivedAt: "2026-11-18T00:00:00.000Z" });
  await vi.advanceTimersByTimeAsync(1000);
  expect(vi.getTimerCount()).toBe(0);
});
