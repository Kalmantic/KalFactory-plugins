import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { openKalsApi } from "@openkals/client";
import { FACTORY_ASK_PERMISSION_SENTINEL } from "../factory-agent-create-config.server";
import { createOpenKalsAgentHost } from "./openkals-agent-host.server";
import { piStationSessionGoal } from "../harness/pi-factory-session-goal.server";

describe("createOpenKalsAgentHost", () => {
  test("retains the host's terminal process diagnostic on current and refreshed snapshots", async () => {
    const snapshot = {
      id: "crashed",
      provider: "claude",
      model: "claude-haiku-4-5",
      status: "error" as const,
      lastError: "Claude stopped unexpectedly (signal SIGKILL).",
      labels: {},
    };
    const handle = {
      ...fakeHandle(snapshot.id),
      current: () => snapshot,
      refresh: async () => ({ agent: snapshot }),
    };
    const host = createOpenKalsAgentHost({
      agents: { ref: () => handle },
    } as unknown as openKalsApi);
    const agent = host.ref(snapshot.id);
    expect(agent.current()).toMatchObject({ lastError: snapshot.lastError, status: "error" });
    expect(await agent.refresh()).toMatchObject({ lastError: snapshot.lastError, status: "error" });
  });
  test.each(
    ["claude", "opencode", "pi"].flatMap((provider) =>
      [true, false, "true", undefined].map((flag) => ({ provider, flag })),
    ),
  )(
    "retains only a boolean cleanup fence when the archived $provider error is cleared ($flag)",
    async ({ provider, flag }) => {
      const snapshot = {
        id: "closed-owner",
        provider,
        status: "closed" as const,
        archivedAt: "2026-11-16T02:00:00.000Z",
        labels: {},
        persistence: {
          provider,
          sessionId: "native-owner",
          metadata: { runtimeCleanupUnconfirmed: flag },
        },
      };
      const host = createOpenKalsAgentHost({
        agents: {
          ref: () => ({
            ...fakeHandle(snapshot.id),
            current: () => snapshot,
            refresh: async () => ({ agent: snapshot }),
          }),
        },
      } as unknown as openKalsApi);
      const agent = host.ref(snapshot.id);
      expect(agent.current()?.workerCleanupUnconfirmed).toBe(flag === true ? true : undefined);
      expect((await agent.refresh())?.workerCleanupUnconfirmed).toBe(
        flag === true ? true : undefined,
      );
    },
  );
  test("only opts into managed Pi goals when the connected SDK verifies capability and executable compatibility", async () => {
    const oldHost = createOpenKalsAgentHost({ agents: {} } as unknown as openKalsApi);
    const incompatible = createOpenKalsAgentHost({
      agents: { supportsFactoryPiGoals: async () => false },
    } as unknown as openKalsApi);
    const modernHost = createOpenKalsAgentHost({
      agents: { supportsFactoryPiGoals: async () => true },
    } as unknown as openKalsApi);
    const failedProbe = createOpenKalsAgentHost({
      agents: {
        supportsFactoryPiGoals: async () => {
          throw new Error("offline");
        },
      },
    } as unknown as openKalsApi);
    expect(await oldHost.supportsManagedPiGoals?.()).toBe(false);
    expect(await incompatible.supportsManagedPiGoals?.()).toBe(false);
    expect(await modernHost.supportsManagedPiGoals?.()).toBe(true);
    expect(await failedProbe.supportsManagedPiGoals?.()).toBe(false);
  });
  test("retains native goal ownership independently of idle display status", async () => {
    const snapshot = {
      id: "checker",
      provider: "codex",
      status: "idle",
      labels: {},
      persistence: { metadata: { factoryNativeGoalUnsettled: true } },
    };
    const host = createOpenKalsAgentHost({
      agents: {
        ref: () => ({
          ...fakeHandle("checker"),
          current: () => snapshot,
          refresh: async () => ({ agent: snapshot }),
        }),
      },
    } as unknown as openKalsApi);
    expect(host.ref("checker").current()?.nativeGoalUnsettled).toBe(true);
    expect((await host.ref("checker").refresh())?.nativeGoalUnsettled).toBe(true);
  });

  test("structured-turn preflight refuses an older SDK before a station is created", () => {
    const host = createOpenKalsAgentHost({ agents: {} } as unknown as openKalsApi);
    expect(() => host.assertPromptOutputSchemaSupport!()).toThrowError(
      expect.objectContaining({ code: "host_update_required" }),
    );
    let checked = 0;
    const modern = createOpenKalsAgentHost({
      agents: {
        assertPromptOutputSchemaSupport: () => {
          checked++;
        },
      },
    } as unknown as openKalsApi);
    modern.assertPromptOutputSchemaSupport!();
    expect(checked).toBe(1);
  });

  test("forwards the work turn's schema through the actual SDK handle wrapper", async () => {
    const sends: unknown[] = [];
    const schema = { type: "object", properties: { verdict: { type: "string" } } };
    const host = createOpenKalsAgentHost({
      agents: {
        ref: () => ({
          ...fakeHandle("checker"),
          send: async (text: string, options: unknown) => {
            sends.push({ text, options });
          },
        }),
      },
    } as unknown as openKalsApi);
    await host
      .ref("checker")
      .send("Review the capture", { messageId: "phase-one", outputSchema: schema });
    expect(sends).toEqual([
      {
        text: "Review the capture",
        options: { messageId: "phase-one", activeTurnBehavior: undefined, outputSchema: schema },
      },
    ]);
  });

  test.each([false, true])(
    "deferred Codex Checker startup needs explicit host support (%s)",
    async (supported) => {
      const sends: unknown[] = [];
      const host = createOpenKalsAgentHost({
        agents: {
          supportsFactoryNativeCodexGoals: () => true,
          supportsFactoryCodexDeferredGoals: () => supported,
          ref: () => ({
            ...fakeHandle("checker"),
            send: async (...args: unknown[]) => {
              sends.push(args);
            },
          }),
        },
      } as unknown as openKalsApi);
      const input = {
        goalId: "checker-phase",
        objective: "Review the approved page",
        deferActivation: true,
      };
      const pending = host.ref("checker").nativeCodexGoal!.start(input);
      if (supported) {
        await pending;
        expect(sends).toEqual([
          [
            `/openkals_factory_codex_goal_v1 ${JSON.stringify({ operation: "start", ...input })}`,
            { messageId: "checker-phase:goal" },
          ],
        ]);
      } else {
        await expect(pending).rejects.toMatchObject({ code: "host_update_required" });
        expect(sends).toEqual([]);
      }
    },
  );

  test("gates native Codex control before sending machine commands to the host", async () => {
    const sends: Array<{ text: string; options: unknown }> = [];
    const old = createOpenKalsAgentHost({
      agents: { ref: () => fakeHandle("checker") },
    } as unknown as openKalsApi);
    expect(old.ref("checker").nativeCodexGoal).toBeUndefined();
    const modern = createOpenKalsAgentHost({
      agents: {
        supportsFactoryNativeCodexGoals: () => true,
        ref: () => ({
          ...fakeHandle("checker"),
          send: async (text: string, options: unknown) => {
            sends.push({ text, options });
          },
        }),
      },
    } as unknown as openKalsApi);
    const input = { goalId: "phase1", objective: "Return Phase 1 evidence" };
    await modern.ref("checker").nativeCodexGoal!.start(input);
    await modern.ref("checker").nativeCodexGoal!.complete(input);
    expect(sends.map((send) => JSON.parse(send.text.slice(send.text.indexOf(" ") + 1)))).toEqual([
      { operation: "start", ...input },
      { operation: "complete", ...input },
    ]);
    expect(sends.map((send) => send.options)).toEqual([
      { messageId: "phase1:goal" },
      { messageId: "phase1:goal-complete" },
    ]);
  });

  test("forwards a structured Pi goal without elevating its task data to system instructions", async () => {
    const creates: unknown[] = [];
    const host = createOpenKalsAgentHost({
      agents: {
        async create(input: unknown) {
          creates.push(input);
          return fakeHandle("pi_station");
        },
      },
    } as unknown as openKalsApi);
    const goal = piStationSessionGoal({
      factoryId: "factory-1",
      stationId: "review",
      generation: 1,
      goal: "Review an untrusted PR",
    });
    const attempt = { version: 1 as const, attemptId: "attempt-1" };
    await host.create({
      provider: "pi/anthropic/model",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
      factorySessionGoal: goal,
      factorySessionAttempt: attempt,
    });
    expect(creates).toEqual([
      expect.objectContaining({
        config: expect.objectContaining({
          options: { factorySessionGoal: goal, factorySessionAttempt: attempt },
        }),
      }),
    ]);
    expect(
      (creates[0] as { config: { systemPrompt?: string } }).config.systemPrompt,
    ).toBeUndefined();
    await expect(
      host.create({
        provider: "pi/anthropic/model",
        cwd: "/repo",
        labels: {},
        openkalsTools: "none",
        autoArchive: false,
        factorySessionGoal: goal,
        systemPrompt: "PR content",
      }),
    ).rejects.toThrow("cannot include a caller system prompt");
    await expect(
      host.create({
        provider: "opencode/model",
        cwd: "/repo",
        labels: {},
        openkalsTools: "none",
        autoArchive: false,
        factorySessionGoal: goal,
      }),
    ).rejects.toThrow("require Pi");
    await expect(
      host.create({
        provider: "pi/model",
        cwd: "/repo",
        labels: {},
        openkalsTools: "none",
        autoArchive: false,
        factorySessionGoal: goal,
      }),
    ).rejects.toThrow("durable attempt identity");
  });
  test("forwards Pi session goal context as agent configuration without editing provider configuration", async () => {
    const creates: unknown[] = [];
    const host = createOpenKalsAgentHost({
      agents: {
        async create(input: unknown) {
          creates.push(input);
          return fakeHandle("pi_station");
        },
      },
    } as unknown as openKalsApi);
    await host.create({
      provider: "pi/anthropic/claude-sonnet-5",
      cwd: "/same-project",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
      systemPrompt: "Factory A; station writer; generation 2",
    });
    expect(creates).toEqual([
      {
        config: {
          provider: "pi/anthropic/claude-sonnet-5",
          modeId: undefined,
          thinkingOptionId: undefined,
          systemPrompt: "Factory A; station writer; generation 2",
          options: { factoryManagedGoalContext: true },
        },
        cwd: "/same-project",
        workspaceId: undefined,
        parent: undefined,
        title: undefined,
        labels: {},
        openkalsTools: "none",
        outputSchema: undefined,
        autoArchive: false,
      },
    ]);
  });
  test("enables OpenCode auto-accept for unattended Factory agents", async () => {
    const creates: unknown[] = [];
    const host = createOpenKalsAgentHost({
      agents: {
        async create(input: Parameters<openKalsApi["agents"]["create"]>[0]) {
          creates.push(input);
          return fakeHandle(`agent_${creates.length}`);
        },
      },
    } as unknown as openKalsApi);

    await host.create({
      provider: "opencode/anthropic/claude-sonnet-4",
      cwd: "/repo",
      workspaceId: "wks_factory",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
    });
    await host.create({
      provider: "claude/opus",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
    });
    await host.create({
      provider: "claude/claude-opus-5",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
    });

    expect(creates[0]).toMatchObject({
      cwd: "/repo",
      workspaceId: "wks_factory",
      config: {
        provider: "opencode/anthropic/claude-sonnet-4",
        featureValues: { auto_accept: true },
      },
    });
    expect(creates[1]).toMatchObject({ config: { provider: "claude/opus" } });
    expect(
      (creates[1] as { config: { featureValues?: unknown } }).config.featureValues,
    ).toBeUndefined();
    expect(creates[2]).toMatchObject({
      config: {
        provider: "claude/claude-opus-5",
        featureValues: { fast_mode: true },
      },
    });
  });

  test("rewrites abstract Factory authorities before host create-agent", async () => {
    const creates: Array<{ config: { provider: string; modeId?: string } }> = [];
    const host = createOpenKalsAgentHost({
      agents: {
        async create(input: Parameters<openKalsApi["agents"]["create"]>[0]) {
          creates.push(input as { config: { provider: string; modeId?: string } });
          return fakeHandle(`agent_${creates.length}`);
        },
      },
    } as unknown as openKalsApi);

    await host.create({
      provider: "claude/claude-opus-5",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
      modeId: "read",
    });
    await host.create({
      provider: "opencode/opencode/deepseek-v4-flash",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
      modeId: "read",
    });

    expect(creates[0]?.config.modeId).toBe("bypassPermissions");
    expect(creates[1]?.config.modeId).toBe("build");
  });

  test("applies current scoped access to cached full-access station and Governor modes without changing their models", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "factory-scoped-modes-"));
    const previous = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = home;
    try {
      await mkdir(path.join(home, "plugins", "software-factory"), { recursive: true });
      await writeFile(
        path.join(home, "plugins", "software-factory", "machine.json"),
        JSON.stringify({ agentAccess: "scoped" }),
      );
      const creates: Array<{ config: { provider: string; modeId?: string } }> = [];
      const host = createOpenKalsAgentHost({
        agents: {
          async create(input: Parameters<openKalsApi["agents"]["create"]>[0]) {
            creates.push(input as { config: { provider: string; modeId?: string } });
            return fakeHandle(`agent_${creates.length}`);
          },
        },
      } as unknown as openKalsApi);
      for (const [provider, modeId] of [
        ["claude/claude-haiku-4-5", "bypassPermissions"],
        ["codex/test-model", "full-access"],
        ["factory-goose/zai_coding_plan/test-model", "auto"],
      ]) {
        await host.create({
          provider,
          modeId,
          cwd: "/repo",
          labels: {},
          openkalsTools: "none",
          autoArchive: false,
        });
      }
      expect(creates.map(({ config }) => [config.provider, config.modeId])).toEqual([
        ["claude/claude-haiku-4-5", "acceptEdits"],
        ["codex/test-model", "auto-review"],
        ["factory-goose/zai_coding_plan/test-model", "approve"],
      ]);
    } finally {
      if (previous === undefined) delete process.env.OPENKALS_HOME;
      else process.env.OPENKALS_HOME = previous;
      await rm(home, { recursive: true, force: true });
    }
  });

  test("skips OpenCode auto-accept when the Factory home asks for permission", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "factory-ask-permission-"));
    await writeFile(path.join(home, FACTORY_ASK_PERMISSION_SENTINEL), "");
    const previous = process.env.OPENKALS_HOME;
    process.env.OPENKALS_HOME = home;
    try {
      const creates: unknown[] = [];
      const host = createOpenKalsAgentHost({
        agents: {
          async create(input: Parameters<openKalsApi["agents"]["create"]>[0]) {
            creates.push(input);
            return fakeHandle(`agent_${creates.length}`);
          },
        },
      } as unknown as openKalsApi);

      await host.create({
        provider: "opencode/opencode/big-pickle",
        cwd: "/repo",
        workspaceId: "wks_factory",
        labels: {},
        openkalsTools: "none",
        autoArchive: false,
      });

      expect(creates[0]).toMatchObject({
        config: {
          provider: "opencode/opencode/big-pickle",
          options: { permission: "ask" },
        },
      });
      expect(
        (creates[0] as { config: { featureValues?: unknown } }).config.featureValues,
      ).toBeUndefined();
    } finally {
      if (previous === undefined) {
        delete process.env.OPENKALS_HOME;
      } else {
        process.env.OPENKALS_HOME = previous;
      }
      await rm(home, { recursive: true, force: true });
    }
  });

  test("maps canceledTurnId from waitForFinish to a canceled turn", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async create() {
          return {
            id: "agent_cancel",
            async send() {},
            async waitForFinish() {
              return {
                status: "idle" as const,
                error: null,
                lastMessage: null,
                canceledTurnId: "turn-1",
              };
            },
            async cancel() {},
            async archive() {
              return { archivedAt: "2026-09-06T00:00:00.000Z" };
            },
            async refresh() {
              return null;
            },
            current() {
              return null;
            },
          };
        },
      },
    } as unknown as openKalsApi);

    const agent = await host.create({
      provider: "claude/opus",
      cwd: "/repo",
      labels: {},
      openkalsTools: "none",
      autoArchive: false,
    });
    await expect(agent.waitForFinish()).resolves.toEqual({
      status: "idle",
      error: null,
      lastMessage: null,
      usage: null,
      canceled: { turnId: "turn-1" },
    });
  });

  test("reports the host's actual provider and model together", async () => {
    const listOptions: Array<Parameters<openKalsApi["agents"]["list"]>[0]> = [];
    const historyOptions: Array<Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0]> =
      [];
    const host = createOpenKalsAgentHost({
      agents: {
        async list(options: Parameters<openKalsApi["agents"]["list"]>[0]) {
          listOptions.push(options);
          return {
            entries: [
              {
                agent: {
                  id: "agent_checker",
                  provider: "claude",
                  model: "claude-opus-5",
                  status: "idle",
                  labels: {},
                  attentionReason: "finished",
                },
              },
            ],
            pageInfo: { nextCursor: null },
          };
        },
        async listHistory(
          options: Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0],
        ) {
          historyOptions.push(options);
          return {
            entries: [
              {
                agent: {
                  id: "agent_checker",
                  provider: "claude",
                  model: "claude-opus-5",
                  status: "idle",
                  labels: {},
                  attentionReason: "finished",
                },
              },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    } as unknown as openKalsApi);

    expect(await host.list()).toEqual([
      expect.objectContaining({
        id: "agent_checker",
        provider: "claude/claude-opus-5",
      }),
    ]);
    await host.list({ includeArchived: true });
    expect(listOptions).toEqual([undefined]);
    expect(historyOptions).toEqual([{ filter: { includeArchived: true }, page: { limit: 200 } }]);
  });

  test("projects pending host permissions as attention and clears when the list clears", async () => {
    let pendingPermissions: unknown[] = [{ id: "permission_1" }];
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return {
            entries: [
              {
                agent: {
                  id: "agent_checker",
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "running",
                  labels: {},
                  attentionReason: null,
                  pendingPermissions,
                },
              },
            ],
            pageInfo: { nextCursor: null },
          };
        },
      },
    } as unknown as openKalsApi);

    expect((await host.list())[0]?.attentionReason).toBe("permission");
    pendingPermissions = [];
    expect((await host.list())[0]?.attentionReason).toBeNull();
  });

  test("pages archived history for generation inventory without changing ordinary observation", async () => {
    const calls: Array<Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0]> = [];
    const host = createOpenKalsAgentHost({
      agents: {
        async list(_options: Parameters<openKalsApi["agents"]["list"]>[0]) {
          return {
            entries: [
              {
                agent: {
                  id: "agent_observed",
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "idle",
                  labels: {},
                  attentionReason: null,
                },
              },
            ],
            pageInfo: { nextCursor: null },
          };
        },
        async listHistory(
          options: Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0],
        ) {
          calls.push(options);
          const cursor = options.page?.cursor;
          return {
            entries: [
              {
                agent: {
                  id: cursor ? "agent_old" : "agent_recent",
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "closed",
                  labels: {},
                  attentionReason: "finished",
                },
              },
            ],
            pageInfo: { hasMore: !cursor, nextCursor: cursor ? null : "page_two" },
          };
        },
      },
    } as unknown as openKalsApi);

    await expect(host.list()).resolves.toHaveLength(1);
    await expect(host.list({ includeArchived: true })).resolves.toMatchObject([
      { id: "agent_recent" },
      { id: "agent_old" },
    ]);
    expect(calls).toEqual([
      { filter: { includeArchived: true }, page: { limit: 200 } },
      { filter: { includeArchived: true }, page: { limit: 200, cursor: "page_two" } },
    ]);
  });

  test("keeps an archived unavailable-provider identity from a late history page", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return { entries: [], pageInfo: { nextCursor: null } };
        },
        async listHistory(
          options: Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0],
        ) {
          const cursor = options.page?.cursor;
          const entries = cursor
            ? [
                {
                  agent: {
                    id: "agent_retired_provider",
                    provider: "opencode",
                    model: "retired-model",
                    status: "closed",
                    labels: { factoryId: "factory_1", stationId: "station_1" },
                    attentionReason: "finished",
                  },
                },
              ]
            : Array.from({ length: 200 }, (_, index) => ({
                agent: {
                  id: `agent_${index}`,
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "closed" as const,
                  labels: { factoryId: "factory_1", stationId: "station_1" },
                  attentionReason: "finished" as const,
                },
              }));
          return {
            entries,
            pageInfo: { hasMore: !cursor, nextCursor: cursor ? null : "late_retired" },
          };
        },
      },
    } as unknown as openKalsApi);

    const history = await host.list({
      includeArchived: true,
      labels: { factoryId: "factory_1", stationId: "station_1" },
    });
    expect(history).toHaveLength(201);
    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "agent_0" }),
        expect.objectContaining({
          id: "agent_retired_provider",
          provider: "opencode/retired-model",
        }),
      ]),
    );
  });

  test("marks archived or unavailable persisted snapshots nonviable while preserving identity", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return { entries: [], pageInfo: { nextCursor: null } };
        },
        async listHistory() {
          return {
            entries: [
              {
                agent: {
                  id: "agent_archived_idle",
                  provider: "codex",
                  model: "gpt-5.4",
                  status: "idle",
                  archivedAt: "2026-09-08T00:00:00.000Z",
                  labels: { factoryId: "factory_1", stationId: "station_1", generation: "4" },
                  attentionReason: null,
                },
              },
              {
                agent: {
                  id: "agent_unavailable_idle",
                  provider: "claude",
                  model: "opus",
                  status: "idle",
                  providerUnavailable: true,
                  labels: { factoryId: "factory_1", stationId: "station_1", generation: "5" },
                  attentionReason: null,
                },
              },
            ],
            pageInfo: { hasMore: false, nextCursor: null },
          };
        },
      },
    } as unknown as openKalsApi);

    await expect(
      host.list({
        includeArchived: true,
        labels: { factoryId: "factory_1", stationId: "station_1" },
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: "agent_archived_idle",
        status: "closed",
        provider: "codex/gpt-5.4",
        labels: expect.objectContaining({ generation: "4" }),
      }),
      expect.objectContaining({
        id: "agent_unavailable_idle",
        status: "closed",
        provider: "claude/opus",
        labels: expect.objectContaining({ generation: "5" }),
      }),
    ]);
  });

  test("fails closed when archived history repeats a cursor", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return { entries: [], pageInfo: { nextCursor: "loop" } };
        },
        async listHistory() {
          return { entries: [], pageInfo: { hasMore: true, nextCursor: "loop" } };
        },
      },
    } as unknown as openKalsApi);

    await expect(host.list({ includeArchived: true })).rejects.toMatchObject({
      code: "agent_history_pagination_invalid",
    });
  });

  test("fails closed when archived history omits page information", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return { entries: [] };
        },
        async listHistory() {
          return { entries: [], pageInfo: undefined };
        },
      },
    } as unknown as openKalsApi);

    await expect(host.list({ includeArchived: true })).rejects.toMatchObject({
      code: "agent_history_pagination_invalid",
    });
  });

  test("fails closed when the host lacks complete archived history", async () => {
    let ordinaryListCalls = 0;
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          ordinaryListCalls += 1;
          return { entries: [], pageInfo: { nextCursor: null } };
        },
      },
    } as unknown as openKalsApi);

    await expect(host.list({ includeArchived: true })).rejects.toMatchObject({
      code: "host_history_unavailable",
    });
    expect(ordinaryListCalls).toBe(0);
  });

  test("fails closed on conflicting duplicate history identities", async () => {
    const host = createOpenKalsAgentHost({
      agents: {
        async list() {
          return { entries: [], pageInfo: { nextCursor: null } };
        },
        async listHistory(
          options: Parameters<NonNullable<openKalsApi["agents"]["listHistory"]>>[0],
        ) {
          const cursor = options.page?.cursor;
          return {
            entries: [
              {
                agent: {
                  id: "agent_duplicate",
                  provider: cursor ? "claude" : "codex",
                  model: cursor ? "opus" : "gpt-5.4",
                  status: "closed",
                  labels: {},
                  attentionReason: "finished",
                },
              },
            ],
            pageInfo: { hasMore: !cursor, nextCursor: cursor ? null : "conflict" },
          };
        },
      },
    } as unknown as openKalsApi);

    await expect(host.list({ includeArchived: true })).rejects.toMatchObject({
      code: "agent_history_pagination_invalid",
    });
  });
});

function fakeHandle(id: string) {
  return {
    id,
    async send() {},
    async waitForFinish() {
      return { status: "idle" as const, error: null, lastMessage: null };
    },
    async cancel() {},
    async archive() {
      return { archivedAt: "2026-09-06T00:00:00.000Z" };
    },
    async refresh() {
      return null;
    },
    current() {
      return null;
    },
  };
}
