import { describe, expect, test, vi } from "vitest";
import { setImmediate as flushMicrotasks } from "node:timers/promises";
import {
  loadHostProviderCatalog,
  loadHostProviderUsage,
  mergeHostProviderCatalogs,
} from "./providers.server";
import type { HostProviderCatalog } from "./providers.server";

function catalogClock() {
  let elapsed = 0;
  let nextId = 0;
  const timers = new Map<number, { due: number; callback: () => void }>();
  return {
    now: () => elapsed,
    elapse(delayMs: number) {
      elapsed += delayMs;
    },
    schedule(delayMs: number, callback: () => void) {
      const id = ++nextId;
      timers.set(id, { due: elapsed + delayMs, callback });
      return () => {
        timers.delete(id);
      };
    },
    async advance(delayMs: number) {
      const end = elapsed + delayMs;
      await flushMicrotasks();
      let next = [...timers.entries()]
        .filter(([, timer]) => timer.due <= end)
        .sort((a, b) => a[1].due - b[1].due)[0];
      while (next) {
        elapsed = next[1].due;
        timers.delete(next[0]);
        next[1].callback();
        await flushMicrotasks();
        next = [...timers.entries()]
          .filter(([, timer]) => timer.due <= end)
          .sort((a, b) => a[1].due - b[1].due)[0];
      }
      elapsed = end;
      await flushMicrotasks();
    },
    pending: () => timers.size,
  };
}

describe("loadHostProviderCatalog", () => {
  test.each([
    {
      authStatus: "unknown",
      credentialedModelIds: ["minimax/flash"],
      expected: ["pi/minimax/flash"],
    },
    { authStatus: "authenticated", credentialedModelIds: [], expected: [] },
    { authStatus: "unauthenticated", credentialedModelIds: ["minimax/flash"], expected: [] },
    { authStatus: "unknown", credentialedModelIds: undefined, expected: [] },
    {
      authStatus: "authenticated",
      credentialedModelIds: undefined,
      expected: ["pi/minimax/flash", "pi/zai/flash"],
    },
    { authStatus: "authenticated", credentialedModelIds: "malformed", expected: [] },
  ])(
    "keeps exact recovery sign-in evidence ($authStatus/$credentialedModelIds)",
    async ({ authStatus, credentialedModelIds, expected }) => {
      const catalog = await loadHostProviderCatalog({
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "pi",
                status: "ready",
                enabled: true,
                authStatus,
                credentialedModelIds,
                models: [
                  {
                    id: "minimax/flash",
                    metadata: {
                      factoryManagedGoalContext: true,
                      provider: "minimax",
                      modelId: "flash",
                    },
                  },
                  {
                    id: "zai/flash",
                    metadata: {
                      factoryManagedGoalContext: true,
                      provider: "zai",
                      modelId: "flash",
                    },
                  },
                ],
              },
            ],
          }),
        },
      });
      expect(catalog.authenticatedBindings ?? []).toEqual(expected);
      expect(catalog.bindings).toEqual(["pi/minimax/flash", "pi/zai/flash"]);
    },
  );

  test("model aliases can prove access without admitting an uncredentialed sibling", async () => {
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "codex",
              status: "ready",
              authStatus: "unknown",
              credentialedModelIds: ["luna"],
              models: [{ id: "gpt-6-luna", aliases: ["luna"] }, { id: "other" }],
            },
          ],
        }),
      },
    });
    expect(catalog.authenticatedBindings).toEqual(["codex/gpt-6-luna"]);
  });

  test("a failed workdir catalog cannot borrow host-wide sign-in evidence", async () => {
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async (options: { cwd?: string }) => {
            if (options.cwd) throw new Error("workdir unavailable");
            return {
              entries: [
                {
                  provider: "codex",
                  status: "ready",
                  authStatus: "authenticated",
                  models: [{ id: "gpt-6-luna" }],
                },
              ],
            };
          },
        },
      },
      { cwd: "/private-station" },
    );
    expect(catalog.bindings).toEqual(["codex/gpt-6-luna"]);
    expect(catalog.authenticatedBindings ?? []).toEqual([]);
  });

  test("workdir sign-in evidence supersedes host-wide evidence for that provider", () => {
    const base = { defaultBindings: [], complete: true, message: null };
    const catalog = mergeHostProviderCatalogs(
      {
        ...base,
        bindings: ["pi/minimax/flash"],
        providers: [{ id: "pi", ready: true, enabled: true, authStatus: "unknown" }],
        authenticatedBindings: [],
      },
      {
        ...base,
        bindings: ["pi/minimax/flash", "codex/gpt-6-luna"],
        providers: [
          { id: "pi", ready: true, enabled: true },
          { id: "codex", ready: true, enabled: true },
        ],
        authenticatedBindings: ["pi/minimax/flash", "codex/gpt-6-luna"],
      },
    );
    expect(catalog.authenticatedBindings ?? []).toEqual([]);
  });
  test("a scoped unusable default clears the host-wide default for that provider", () => {
    const merged = mergeHostProviderCatalogs(
      {
        bindings: ["pi/minimax/MiniMax-M2.7"],
        defaultBindings: [],
        providers: [{ id: "pi", ready: true, enabled: true }],
        complete: true,
        message: null,
      },
      {
        bindings: ["pi/minimax/MiniMax-M3"],
        defaultBindings: ["pi/minimax/MiniMax-M3"],
        providers: [{ id: "pi", ready: true, enabled: true }],
        complete: true,
        message: null,
      },
    );
    expect(merged.bindings).toEqual(["pi/minimax/MiniMax-M2.7", "pi/minimax/MiniMax-M3"]);
    expect(merged.defaultBindings).toEqual([]);
  });
  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects invalid total budget %s before provider discovery",
    async (timeoutMs) => {
      let calls = 0;
      await expect(
        loadHostProviderCatalog(
          {
            providers: {
              snapshot: async () => {
                calls += 1;
                return { entries: [] };
              },
            },
          },
          { timeoutMs, clock: catalogClock() },
        ),
      ).rejects.toThrow(RangeError);
      expect(calls).toBe(0);
    },
  );

  test("synchronous provider work cannot move the total deadline later", async () => {
    const clock = catalogClock();
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: () => {
            clock.elapse(3000);
            return new Promise<unknown>(() => {});
          },
        },
      },
      { timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(2000);
    expect(clock.now()).toBe(5000);
    expect(reply).toEqual({
      bindings: [],
      defaultBindings: [],
      providers: [],
      complete: false,
      message: "The host provider catalog could not be loaded.",
    });
    expect(clock.pending()).toBe(0);
  });

  test("a snapshot settling after its deadline cannot establish model availability", async () => {
    const clock = catalogClock();
    const request = loadHostProviderCatalog(
      {
        providers: {
          snapshot: () => {
            clock.elapse(6000);
            return Promise.resolve({
              entries: [
                { provider: "codex", status: "ready", enabled: true, models: [{ id: "too-late" }] },
              ],
            });
          },
        },
      },
      { timeoutMs: 5000, clock },
    );
    const reply = await request;
    expect(reply).toEqual({
      bindings: [],
      defaultBindings: [],
      providers: [],
      complete: false,
      message: "The host provider catalog could not be loaded.",
    });
    expect(clock.pending()).toBe(0);
  });
  test("bounds a hanging first snapshot by the total interactive budget", async () => {
    const clock = catalogClock();
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      { providers: { snapshot: () => new Promise<unknown>(() => {}) } },
      { timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(5000);
    expect(reply).toEqual({
      bindings: [],
      defaultBindings: [],
      providers: [],
      complete: false,
      message: "The host provider catalog could not be loaded.",
    });
    expect(clock.pending()).toBe(0);
  });

  test("snapshot and readiness share one deadline and readiness keeps its original snapshot", async () => {
    const clock = catalogClock();
    const readiness: unknown[] = [];
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: () =>
            new Promise((resolve) => {
              clock.schedule(3000, () =>
                resolve({ entries: [{ provider: "codex", status: "loading", enabled: true }] }),
              );
            }),
          waitForReady: (options: unknown) => {
            readiness.push(options);
            return new Promise<unknown>(() => {});
          },
        },
      },
      { timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(3000);
    expect(readiness).toEqual([{ timeoutMs: 2000 }]);
    await clock.advance(1999);
    expect(reply).toBeNull();
    await clock.advance(1);
    expect(reply).toEqual({
      bindings: [],
      defaultBindings: [],
      providers: [{ id: "codex", ready: false, enabled: true, loading: true }],
      complete: false,
      message: "Provider discovery is still in progress.",
    });
    expect(clock.pending()).toBe(0);
  });

  test("legacy model expiry keeps completed and inline bindings without later calls or late mutations", async () => {
    const clock = catalogClock();
    const modelCalls: string[] = [];
    let rejectLate: (error: Error) => void = () => {
      throw new Error("Expected the pending model request");
    };
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              { provider: "claude", status: "ready", enabled: true },
              { provider: "codex", status: "ready", enabled: true },
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "provider/actual-model" }],
              },
              { provider: "pi", status: "ready", enabled: true },
            ],
          }),
          listModels: (providerId: string) => {
            modelCalls.push(providerId);
            if (providerId === "claude")
              return Promise.resolve({ models: [{ id: "actual-opus" }] });
            return new Promise<unknown>((_resolve, reject) => {
              rejectLate = reject;
            });
          },
        },
      },
      { timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(5000);
    expect(reply).toMatchObject({
      bindings: ["claude/actual-opus", "opencode/provider/actual-model"],
      defaultBindings: ["claude/actual-opus", "opencode/provider/actual-model"],
      complete: false,
      message: "Some provider model catalogs could not be loaded.",
    });
    expect(modelCalls).toEqual(["claude", "codex"]);
    expect(clock.pending()).toBe(0);
    const originalReply = JSON.stringify(reply);
    rejectLate(new Error("Provider rejected after the caller returned"));
    await clock.advance(0);
    expect(JSON.stringify(reply)).toBe(originalReply);
    expect(modelCalls).toEqual(["claude", "codex"]);
  });

  test("host-wide and cwd snapshots share the total budget and retain host-wide models", async () => {
    const clock = catalogClock();
    const scopes: string[] = [];
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: (options: { cwd?: string }) => {
            scopes.push(options.cwd ?? "host-wide");
            if (options.cwd) return new Promise<unknown>(() => {});
            return new Promise((resolve) => {
              clock.schedule(2000, () =>
                resolve({
                  entries: [
                    {
                      provider: "codex",
                      status: "ready",
                      enabled: true,
                      models: [{ id: "actual-model" }],
                    },
                  ],
                }),
              );
            });
          },
        },
      },
      { cwd: "/controlled/project", timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(4999);
    expect(reply).toBeNull();
    expect(scopes).toEqual(["host-wide", "/controlled/project"]);
    await clock.advance(1);
    expect(reply).toEqual({
      bindings: ["codex/actual-model"],
      defaultBindings: ["codex/actual-model"],
      modelOrder: ["codex/actual-model"],
      providers: [{ id: "codex", ready: true, enabled: true }],
      complete: false,
      message: "The host provider catalog could not be loaded.",
    });
    expect(clock.pending()).toBe(0);
  });

  test("late model success cannot add availability after an incomplete reply has returned", async () => {
    const clock = catalogClock();
    let resolveLate: (value: unknown) => void = () => {
      throw new Error("Expected a pending model request");
    };
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "claude",
                status: "ready",
                enabled: true,
                models: [{ id: "actual-opus" }],
              },
              { provider: "codex", status: "ready", enabled: true },
            ],
          }),
          listModels: () =>
            new Promise((resolve) => {
              resolveLate = resolve;
            }),
        },
      },
      { timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(5000);
    expect(reply).toMatchObject({ bindings: ["claude/actual-opus"], complete: false });
    const returned = JSON.stringify(reply);
    resolveLate({ models: [{ id: "late-model" }] });
    await clock.advance(0);
    expect(JSON.stringify(reply)).toBe(returned);
    expect(clock.pending()).toBe(0);
  });

  test("readiness expiry starts no additional cwd request", async () => {
    const clock = catalogClock();
    const calls: string[] = [];
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: async (options: { cwd?: string }) => {
            calls.push(`snapshot:${options.cwd ?? "host-wide"}`);
            return { entries: [{ provider: "codex", status: "loading", enabled: true }] };
          },
          waitForReady: () => {
            calls.push("readiness");
            return new Promise<unknown>(() => {});
          },
        },
      },
      { cwd: "/controlled/project", timeoutMs: 5000, clock },
    ).then((result) => {
      reply = result;
    });
    await clock.advance(5000);
    expect(reply).toMatchObject({
      complete: false,
      bindings: [],
      defaultBindings: [],
      message: "Provider discovery is still in progress.",
    });
    expect(calls).toEqual(["snapshot:host-wide", "readiness"]);
    expect(clock.pending()).toBe(0);
  });

  test("an already expired budget starts no provider method", async () => {
    let snapshots = 0;
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => {
            snapshots += 1;
            return { entries: [] };
          },
        },
      },
      { timeoutMs: 0, cwd: "/controlled/project", clock: catalogClock() },
    );
    expect(catalog).toEqual({
      complete: false,
      bindings: [],
      defaultBindings: [],
      providers: [],
      message: "The host provider catalog could not be loaded.",
    });
    expect(snapshots).toBe(0);
  });
  test("reads exact selectable bindings from the current entries snapshot", async () => {
    const snapshot = vi.fn(async () => ({
      entries: [
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          models: [{ id: "gpt-5.4" }, { id: "internal", isSelectable: false }],
        },
        {
          provider: "claude",
          status: "unavailable",
          enabled: true,
          models: [{ id: "opus" }],
        },
        {
          provider: "unsupported",
          status: "ready",
          enabled: true,
          models: [{ id: "model" }],
        },
      ],
    }));

    const catalog = await loadHostProviderCatalog(
      { providers: { snapshot } },
      { cwd: "/repo", supportedProviderIds: ["codex", "claude"] },
    );

    expect(snapshot).toHaveBeenCalledWith({ cwd: "/repo" });
    expect(catalog).toEqual({
      bindings: ["codex/gpt-5.4"],
      defaultBindings: ["codex/gpt-5.4"],
      modelOrder: ["codex/gpt-5.4"],
      providers: [
        { id: "codex", ready: true, enabled: true },
        { id: "claude", ready: false, enabled: true },
      ],
      complete: true,
      message: null,
    });
  });

  test("retains every selectable model while exposing one canonical default per provider", async () => {
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [
                {
                  id: "minimax/MiniMax-M2.7",
                  isSelectable: true,
                  metadata: {
                    factoryManagedGoalContext: true,
                    provider: "minimax",
                    modelId: "MiniMax-M2.7",
                  },
                },
                {
                  id: "minimax/MiniMax-M3",
                  isSelectable: true,
                  isDefault: true,
                  metadata: {
                    factoryManagedGoalContext: true,
                    provider: "minimax",
                    modelId: "MiniMax-M3",
                  },
                },
                {
                  id: "openai/cn-vision",
                  isSelectable: true,
                  metadata: {
                    factoryManagedGoalContext: true,
                    provider: "openai",
                    modelId: "cn-vision",
                  },
                },
              ],
            },
            {
              provider: "factory-goose",
              status: "ready",
              enabled: true,
              models: [
                {
                  id: "zai_coding_plan/glm-5.3",
                  isSelectable: true,
                  metadata: {
                    factoryGoose: true,
                    provider: "zai",
                    backend: "zai_coding_plan",
                    modelId: "glm-5.3",
                  },
                },
                {
                  id: "zai_coding_plan/glm-5.2",
                  isSelectable: true,
                  metadata: {
                    factoryGoose: true,
                    provider: "zai",
                    backend: "zai_coding_plan",
                    modelId: "glm-5.2",
                  },
                },
              ],
            },
          ],
        }),
      },
    });

    expect(catalog.bindings).toEqual([
      "factory-goose/zai_coding_plan/glm-5.2",
      "factory-goose/zai_coding_plan/glm-5.3",
      "pi/minimax/MiniMax-M2.7",
      "pi/minimax/MiniMax-M3",
      "pi/openai/cn-vision",
    ]);
    expect(catalog.defaultBindings).toEqual([
      "factory-goose/zai_coding_plan/glm-5.3",
      "pi/minimax/MiniMax-M3",
    ]);
  });

  test("does not replace an unusable advertised default with an arbitrary sibling", async () => {
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [
                { id: "minimax/hidden", isDefault: true, isSelectable: false },
                {
                  id: "minimax/MiniMax-M3",
                  metadata: {
                    factoryManagedGoalContext: true,
                    provider: "minimax",
                    modelId: "MiniMax-M3",
                  },
                },
              ],
            },
            {
              provider: "factory-goose",
              status: "ready",
              enabled: true,
              models: [
                { id: "unknown/default", isDefault: true },
                {
                  id: "zai_coding_plan/glm-5.3",
                  metadata: {
                    factoryGoose: true,
                    provider: "zai",
                    backend: "zai_coding_plan",
                    modelId: "glm-5.3",
                  },
                },
              ],
            },
          ],
        }),
      },
    });

    expect(catalog.bindings).toEqual([
      "factory-goose/zai_coding_plan/glm-5.3",
      "pi/minimax/MiniMax-M3",
    ]);
    expect(catalog.defaultBindings).toEqual([]);
  });

  test("a cwd snapshot still keeps host-wide Claude bindings", async () => {
    const snapshot = vi.fn(async (options?: { cwd?: string }) => {
      if (options?.cwd) {
        return {
          entries: [
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/deepseek-v4-flash" }],
            },
          ],
        };
      }
      return {
        entries: [
          {
            provider: "opencode",
            status: "ready",
            enabled: true,
            models: [{ id: "opencode/deepseek-v4-flash" }],
          },
          {
            provider: "claude",
            status: "ready",
            enabled: true,
            models: [{ id: "claude-opus-5" }],
          },
        ],
      };
    });

    const catalog = await loadHostProviderCatalog(
      { providers: { snapshot } },
      { cwd: "/disposable-app", supportedProviderIds: ["opencode", "claude"] },
    );

    expect(snapshot).toHaveBeenCalledWith({ cwd: "/disposable-app" });
    expect(snapshot).toHaveBeenCalledWith({});
    expect(catalog.bindings).toEqual([
      "claude/claude-opus-5",
      "opencode/opencode/deepseek-v4-flash",
    ]);
    expect(catalog.providers).toEqual([
      { id: "opencode", ready: true, enabled: true },
      { id: "claude", ready: true, enabled: true },
    ]);
  });

  test("reads the host-wide catalog before a cwd snapshot that would hide Claude", async () => {
    let cwdSnapshotTaken = false;
    const snapshot = vi.fn(async (options?: { cwd?: string }) => {
      if (options?.cwd) {
        cwdSnapshotTaken = true;
        return {
          entries: [
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/deepseek-v4-flash" }],
            },
          ],
        };
      }
      if (cwdSnapshotTaken) {
        return {
          entries: [
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/deepseek-v4-flash" }],
            },
          ],
        };
      }
      return {
        entries: [
          {
            provider: "opencode",
            status: "ready",
            enabled: true,
            models: [{ id: "opencode/deepseek-v4-flash" }],
          },
          {
            provider: "claude",
            status: "ready",
            enabled: true,
            models: [{ id: "claude-opus-5" }],
          },
        ],
      };
    });

    const catalog = await loadHostProviderCatalog(
      { providers: { snapshot } },
      { cwd: "/disposable-app", supportedProviderIds: ["opencode", "claude"] },
    );

    expect(snapshot.mock.calls[0]?.[0]).toEqual({});
    expect(snapshot.mock.calls[1]?.[0]).toEqual({ cwd: "/disposable-app" });
    expect(catalog.bindings).toEqual([
      "claude/claude-opus-5",
      "opencode/opencode/deepseek-v4-flash",
    ]);
  });

  test("supports the legacy providers snapshot and discovers its models", async () => {
    const listModels = vi.fn(async () => ({ models: [{ id: "opus" }] }));
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          providers: [{ id: "claude", ready: true, enabled: true }],
        }),
        listModels,
      },
    });

    expect(listModels).toHaveBeenCalledWith("claude", {});
    expect(catalog).toEqual({
      bindings: ["claude/opus"],
      defaultBindings: ["claude/opus"],
      modelOrder: ["claude/opus"],
      providers: [{ id: "claude", ready: true, enabled: true }],
      complete: true,
      message: null,
    });
  });

  test("preserves OpenCode's nested provider/model id", async () => {
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "anthropic/claude-sonnet-4" }],
              },
            ],
          }),
        },
      },
      { supportedProviderIds: ["opencode"] },
    );

    expect(catalog.bindings).toEqual(["opencode/anthropic/claude-sonnet-4"]);
    expect(catalog.complete).toBe(true);
  });

  test("waits for loading host-wide and authoritative cwd snapshots before resolving models", async () => {
    const waitForReady = vi.fn(async () => ({
      entries: [
        {
          provider: "cursor",
          status: "ready",
          enabled: true,
          models: [{ id: "composer-2.5" }],
        },
      ],
    }));
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [{ provider: "cursor", status: "loading", enabled: true }],
          }),
          waitForReady,
        },
      },
      { cwd: "/repo" },
    );

    expect(waitForReady).toHaveBeenCalledWith({ timeoutMs: 30_000 });
    expect(waitForReady).toHaveBeenCalledWith({ cwd: "/repo", timeoutMs: 30_000 });
    expect(catalog.bindings).toEqual(["cursor/composer-2.5"]);
  });

  test("waits within the shared budget for a cold cwd catalog even when host-wide models are ready", async () => {
    const clock = catalogClock();
    const waitForReady = vi.fn(async (options?: { cwd?: string; timeoutMs?: number }) => ({
      entries: options?.cwd
        ? [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [
                {
                  id: "minimax/MiniMax-M2.7",
                  isDefault: true,
                  metadata: {
                    factoryManagedGoalContext: true,
                    provider: "minimax",
                    modelId: "MiniMax-M2.7",
                  },
                },
              ],
            },
            {
              provider: "factory-goose",
              status: "ready",
              enabled: true,
              models: [
                {
                  id: "zai_coding_plan/glm-5.3",
                  isDefault: true,
                  metadata: {
                    factoryGoose: true,
                    provider: "zai",
                    backend: "zai_coding_plan",
                    modelId: "glm-5.3",
                  },
                },
              ],
            },
          ]
        : [],
    }));
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async (options?: { cwd?: string }) => {
            if (options?.cwd) {
              return {
                entries: [
                  {
                    provider: "pi",
                    status: "ready",
                    enabled: true,
                    models: [
                      {
                        id: "minimax/MiniMax-M2.7",
                        isDefault: true,
                        metadata: {
                          factoryManagedGoalContext: true,
                          provider: "minimax",
                          modelId: "MiniMax-M2.7",
                        },
                      },
                    ],
                  },
                  { provider: "factory-goose", status: "loading", enabled: true },
                ],
              };
            }
            return {
              entries: [
                {
                  provider: "pi",
                  status: "ready",
                  enabled: true,
                  models: [
                    {
                      id: "minimax/MiniMax-M3",
                      isDefault: true,
                      metadata: {
                        factoryManagedGoalContext: true,
                        provider: "minimax",
                        modelId: "MiniMax-M3",
                      },
                    },
                  ],
                },
                {
                  provider: "factory-goose",
                  status: "ready",
                  enabled: true,
                  models: [
                    {
                      id: "zai_coding_plan/glm-5.3",
                      isDefault: true,
                      metadata: {
                        factoryGoose: true,
                        provider: "zai",
                        backend: "zai_coding_plan",
                        modelId: "glm-5.3",
                      },
                    },
                  ],
                },
              ],
            };
          },
          waitForReady,
        },
      },
      {
        cwd: "/disposable-app",
        supportedProviderIds: ["pi", "factory-goose"],
        timeoutMs: 5000,
        clock,
      },
    );

    expect(waitForReady).toHaveBeenCalledWith({ cwd: "/disposable-app", timeoutMs: 5000 });
    expect(catalog).toMatchObject({
      bindings: [
        "factory-goose/zai_coding_plan/glm-5.3",
        "pi/minimax/MiniMax-M2.7",
        "pi/minimax/MiniMax-M3",
      ],
      defaultBindings: ["factory-goose/zai_coding_plan/glm-5.3", "pi/minimax/MiniMax-M2.7"],
      complete: true,
      message: null,
    });
  });

  test("an exhausted shared budget keeps a cold cwd incomplete without borrowing its host default", async () => {
    const clock = catalogClock();
    const waitForReady = vi.fn(() => new Promise<unknown>(() => {}));
    let reply: HostProviderCatalog | null = null;
    void loadHostProviderCatalog(
      {
        providers: {
          snapshot: async (options?: { cwd?: string }) =>
            options?.cwd
              ? {
                  entries: [
                    { provider: "pi", status: "loading", enabled: true },
                    {
                      provider: "factory-goose",
                      status: "ready",
                      enabled: true,
                      models: [
                        {
                          id: "zai_coding_plan/glm-5.3",
                          isDefault: true,
                          metadata: {
                            factoryGoose: true,
                            provider: "zai",
                            backend: "zai_coding_plan",
                            modelId: "glm-5.3",
                          },
                        },
                      ],
                    },
                  ],
                }
              : {
                  entries: [
                    {
                      provider: "pi",
                      status: "ready",
                      enabled: true,
                      models: [
                        {
                          id: "minimax/MiniMax-M3",
                          isDefault: true,
                          metadata: {
                            factoryManagedGoalContext: true,
                            provider: "minimax",
                            modelId: "MiniMax-M3",
                          },
                        },
                      ],
                    },
                  ],
                },
          waitForReady,
        },
      },
      {
        cwd: "/disposable-app",
        supportedProviderIds: ["pi", "factory-goose"],
        timeoutMs: 5000,
        clock,
      },
    ).then((catalog) => {
      reply = catalog;
    });

    await clock.advance(4999);
    expect(reply).toBeNull();
    await clock.advance(1);
    expect(waitForReady).toHaveBeenCalledWith({ cwd: "/disposable-app", timeoutMs: 5000 });
    expect(reply).toMatchObject({
      complete: false,
      defaultBindings: ["factory-goose/zai_coding_plan/glm-5.3"],
      message: "Provider discovery is still in progress.",
    });
    expect((reply as HostProviderCatalog | null)?.defaultBindings).not.toContain(
      "pi/minimax/MiniMax-M3",
    );
    expect(clock.pending()).toBe(0);
  });

  test("does not wait for disabled or unsupported loading entries in a cwd catalog", async () => {
    const waitForReady = vi.fn(async () => {
      throw new Error("Unsupported discovery must not consume the scoped budget");
    });
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async (options?: { cwd?: string }) => ({
            entries: options?.cwd
              ? [
                  {
                    provider: "pi",
                    status: "ready",
                    enabled: true,
                    models: [
                      {
                        id: "minimax/MiniMax-M3",
                        isDefault: true,
                        metadata: {
                          factoryManagedGoalContext: true,
                          provider: "minimax",
                          modelId: "MiniMax-M3",
                        },
                      },
                    ],
                  },
                  { provider: "factory-goose", status: "loading", enabled: false },
                  { provider: "unsupported", status: "loading", enabled: true },
                ]
              : [],
          }),
          waitForReady,
        },
      },
      { cwd: "/disposable-app", supportedProviderIds: ["pi", "factory-goose"] },
    );

    expect(waitForReady).not.toHaveBeenCalled();
    expect(catalog).toMatchObject({
      bindings: ["pi/minimax/MiniMax-M3"],
      defaultBindings: ["pi/minimax/MiniMax-M3"],
      complete: true,
      message: null,
    });
  });

  test("keeps ready snapshot models when waitForReady times out", async () => {
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "claude",
                status: "ready",
                enabled: true,
                models: [{ id: "claude-opus-4-6" }],
              },
              { provider: "codex", status: "loading", enabled: true },
            ],
          }),
          waitForReady: async () => {
            throw new Error("Timed out waiting for providers: codex");
          },
        },
      },
      { supportedProviderIds: ["claude", "codex"] },
    );

    expect(catalog.bindings).toEqual(["claude/claude-opus-4-6"]);
    expect(catalog.complete).toBe(false);
    expect(catalog.message).toContain("still in progress");
  });

  test("keeps ready OpenCode models when another provider is still loading", async () => {
    const catalog = await loadHostProviderCatalog(
      {
        providers: {
          snapshot: async () => ({
            entries: [
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "opencode/gpt-5.5" }],
              },
              { provider: "copilot", status: "loading", enabled: true },
            ],
          }),
          waitForReady: async () => ({
            entries: [
              {
                provider: "opencode",
                status: "ready",
                enabled: true,
                models: [{ id: "opencode/gpt-5.5" }],
              },
              { provider: "copilot", status: "loading", enabled: true },
            ],
          }),
        },
      },
      { supportedProviderIds: ["opencode", "copilot"] },
    );

    expect(catalog.bindings).toEqual(["opencode/opencode/gpt-5.5"]);
    expect(catalog.complete).toBe(false);
    expect(catalog.message).toContain("still in progress");
  });

  test("keeps loaded providers when a sibling model list fails", async () => {
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          entries: [
            {
              provider: "opencode",
              status: "ready",
              enabled: true,
              models: [{ id: "opencode/gpt-5.5" }],
            },
            { provider: "codex", status: "ready", enabled: true },
          ],
        }),
        listModels: async (providerId: string) => {
          if (providerId === "codex") throw new Error("provider discovery failed");
          return { models: [] };
        },
      },
    });

    expect(catalog.bindings).toEqual(["opencode/opencode/gpt-5.5"]);
    expect(catalog.complete).toBe(false);
  });

  test("marks a partial model catalog incomplete instead of inventing availability", async () => {
    const catalog = await loadHostProviderCatalog({
      providers: {
        snapshot: async () => ({
          entries: [{ provider: "codex", status: "ready", enabled: true }],
        }),
        listModels: async () => {
          throw new Error("provider discovery failed");
        },
      },
    });

    expect(catalog.bindings).toEqual([]);
    expect(catalog.complete).toBe(false);
    expect(catalog.message).toContain("model catalogs");
  });

  test("reads remaining quota from the host usage list", async () => {
    const usage = await loadHostProviderUsage({
      providers: {
        listUsage: async () => ({
          fetchedAt: "2026-09-08T00:00:00.000Z",
          providers: [
            {
              providerId: "claude",
              displayName: "Claude",
              status: "available",
              windows: [
                { remainingPct: 22 },
                { id: "weekly_model_fable", remainingPct: 0, usedPct: 100 },
              ],
            },
          ],
        }),
      },
    });
    expect(usage).toEqual([
      {
        providerId: "claude",
        displayName: "Claude",
        status: "available",
        windows: [
          { remainingPct: 22, usedPct: null },
          { id: "weekly_model_fable", remainingPct: 0, usedPct: 100 },
        ],
        balances: [],
      },
    ]);
  });

  test("fails closed when the host has no usage list", async () => {
    await expect(
      loadHostProviderUsage({ providers: { snapshot: async () => ({}) } }),
    ).resolves.toBeNull();
  });
});
