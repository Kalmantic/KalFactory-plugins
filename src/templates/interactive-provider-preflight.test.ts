import { expect, test } from "vitest";
import { providerPreflightClock } from "../test-fixtures/provider-preflight-clock";
import {
  loadHostProviderUsage,
  loadInteractiveHostProviderCatalog,
  loadInteractiveHostProviderPreflight,
} from "./providers.server";

const ready = { entries: [{ provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] }] };

test("catalog scopes and usage share a single five-second interactive deadline", async () => {
  const clock = providerPreflightClock();
  const calls: string[] = [];
  let reply: Awaited<ReturnType<typeof loadInteractiveHostProviderPreflight>> | null = null;
  const operation = loadInteractiveHostProviderPreflight(
    {
      providers: {
        snapshot: async (options: { cwd?: string }) => {
          calls.push(options.cwd ?? "host");
          clock.elapse(1000);
          return ready;
        },
        listUsage: () => {
          calls.push("usage");
          return new Promise(() => {});
        },
      },
    },
    { cwd: "/controlled", clock },
  ).then((value) => {
    reply = value;
  });
  await clock.advance(5000 - clock.now());
  await operation;
  expect(clock.now()).toBe(5000);
  expect(reply).toEqual({
    catalog: {
      bindings: ["codex/gpt-5.4"],
      defaultBindings: ["codex/gpt-5.4"],
      modelOrder: ["codex/gpt-5.4"],
      providers: [{ id: "codex", ready: true, enabled: true }],
      complete: true,
      message: null,
    },
    usage: null,
  });
  expect(calls).toEqual(["host", "/controlled", "usage"]);
  expect(clock.pending()).toBe(0);
});

test("expired discovery retains real loading facts and starts no usage call", async () => {
  const clock = providerPreflightClock();
  let usageCalls = 0;
  const timeouts: number[] = [];
  const operation = loadInteractiveHostProviderPreflight(
    {
      providers: {
        snapshot: async () => ({ entries: [{ provider: "codex", status: "loading" }] }),
        waitForReady: (options: { timeoutMs: number }) => {
          timeouts.push(options.timeoutMs);
          return new Promise(() => {});
        },
        listUsage: async () => {
          usageCalls += 1;
          return { providers: [] };
        },
      },
    },
    { cwd: "/controlled", clock },
  );
  await clock.advance(5000);
  const reply = await operation;
  expect(reply.catalog).toMatchObject({
    bindings: [],
    complete: false,
    providers: [{ id: "codex", ready: false, loading: true }],
  });
  expect(reply.usage).toBeNull();
  expect(usageCalls).toBe(0);
  expect(timeouts).toEqual([5000]);
  expect(clock.pending()).toBe(0);
});

test("late usage completion cannot rewrite returned unknown usage", async () => {
  const clock = providerPreflightClock();
  let resolveUsage!: (value: unknown) => void;
  const operation = loadInteractiveHostProviderPreflight(
    {
      providers: {
        snapshot: async () => ready,
        listUsage: () =>
          new Promise((resolve) => {
            resolveUsage = resolve;
          }),
      },
    },
    { clock },
  );
  await clock.advance(5000);
  const reply = await operation;
  resolveUsage({
    providers: [{ providerId: "codex", status: "available", windows: [{ remainingPct: 0 }] }],
  });
  await clock.advance(0);
  expect(reply.usage).toBeNull();
  expect(reply.catalog.bindings).toEqual(["codex/gpt-5.4"]);
  expect(clock.pending()).toBe(0);
});

test("late usage rejection is observed without escaping the returned preflight", async () => {
  const clock = providerPreflightClock();
  let rejectUsage!: (error: Error) => void;
  const operation = loadInteractiveHostProviderPreflight(
    {
      providers: {
        snapshot: async () => ready,
        listUsage: () =>
          new Promise((_resolve, reject) => {
            rejectUsage = reject;
          }),
      },
    },
    { clock },
  );
  await clock.advance(5000);
  expect((await operation).usage).toBeNull();
  rejectUsage(new Error("Controlled late usage rejection"));
  await clock.advance(0);
  expect(clock.pending()).toBe(0);
});

test("fast usage preserves actual exhaustion facts", async () => {
  const clock = providerPreflightClock();
  const reply = await loadInteractiveHostProviderPreflight(
    {
      providers: {
        snapshot: async () => ready,
        listUsage: async () => ({
          providers: [{ providerId: "codex", status: "available", windows: [{ remainingPct: 0 }] }],
        }),
      },
    },
    { clock },
  );
  expect(reply.usage?.[0]).toMatchObject({
    providerId: "codex",
    status: "available",
    windows: [{ remainingPct: 0 }],
  });
  expect(clock.pending()).toBe(0);
});

test("catalog-only interactive observation never requests usage", async () => {
  let calls = 0;
  const reply = await loadInteractiveHostProviderCatalog(
    {
      providers: {
        snapshot: async () => ready,
        listUsage: async () => {
          calls += 1;
          return { providers: [] };
        },
      },
    },
    { clock: providerPreflightClock() },
  );
  expect(reply.complete).toBe(true);
  expect(calls).toBe(0);
});

test("legacy usage reads retain their unbounded completion policy", async () => {
  const clock = providerPreflightClock();
  let resolveUsage!: (value: unknown) => void;
  let settled = false;
  const operation = loadHostProviderUsage({
    providers: {
      listUsage: () =>
        new Promise((resolve) => {
          resolveUsage = resolve;
        }),
    },
  }).then((value) => {
    settled = true;
    return value;
  });
  await clock.advance(6000);
  expect(settled).toBe(false);
  resolveUsage({ providers: [{ providerId: "codex", status: "unavailable" }] });
  expect(await operation).toMatchObject([{ providerId: "codex", status: "unavailable" }]);
});
